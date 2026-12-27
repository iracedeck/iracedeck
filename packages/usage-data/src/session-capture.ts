/**
 * The session capture (spec §5.4): turns the sim's sessions, read through
 * {@link UsageSim}, into anonymous session reports, and holds the session
 * length key the recorder counts under.
 *
 * **Boundaries.** A session opens on the first sampled tick with a
 * descriptor, and closes on `onSessionChanged` (the catalog's own boundary),
 * on disconnect, on `onSimTerminated` and on {@link SessionCapture.closeForExit}.
 * Disconnect is seen two ways, because the sim's ticks may simply stop when it
 * goes: a sampled tick that finds `isConnected()` false, and
 * {@link SessionCapture.poll}, which the service calls from its minute timer.
 * A session closed by a disconnect ends at its last sample, not at the moment
 * the poll noticed.
 *
 * **Sampling.** A tick is sampled at most once a second: an unsampled tick
 * costs one boolean read and one timestamp compare. Presence is wall time from
 * open to close; driven time is the time between samples while
 * `isPlayerOnTrack()` is true, each gap capped at {@link MAX_SAMPLE_GAP_MS} so
 * a stall (a load, a paused process) is not counted as driving.
 *
 * **What a session holds.** The open session ({@link OpenSession}) is its
 * descriptor, its times and whether the player's car was ever on track:
 * plain JSON the usage file persists, and never a usage count. Presses, dial
 * turns and callouts are counted on the install aggregate only, keyed by
 * {@link UsageRecorder.sessionLength}, which this class sets on open and
 * clears on close (spec §1).
 *
 * **Race events (#1883).** While a race is open and usage data is on, the
 * player's own pit stops and incidents are counted on the open session
 * ({@link RaceCountsSchema}), as plain numbers that survive a crash with it;
 * {@link finishSession} turns them into the note's ranges, and into `null` for
 * any other session. They are facts of the race, not usage counts, and the
 * callouts about them are never counted on the install aggregate
 * (`withheld-callouts.ts`). Counting starts when the capture does.
 *
 * **Reporting.** A session is reported when it lasted at least two minutes
 * and, if live (not a replay), the player's car was on track at some sample.
 * Driven time is reported in minutes rounded up to a multiple of five
 * (`usage-report`'s `drivenMinutesOf`): `none` under a minute, and always
 * `none` for a replay. Beside the scheduled minutes the report carries the
 * session's lap limit (`scheduledLapsOf`), `null` when it has none. A report
 * whose week is outside the window the endpoint takes today
 * (`usage-report`'s `sessionWeekWindow`, the one the queue drops by) is
 * `out-of-window`: neither tallied nor handed on, so a report is tallied
 * exactly when it is queued. Only a session a crashed run left open, closed
 * at a later start, can end up there.
 */
import type { SessionDescriptor, SessionKind } from "@iracedeck/event-bus";
import type { ILogger } from "@iracedeck/logger";
import { silentLogger } from "@iracedeck/logger";
import {
  CONTROL_CHARACTER_PATTERN,
  DRIVEN_NONE,
  type DrivenMinutes,
  drivenMinutesOf,
  type EventType,
  incidentRangeOf,
  isInDateWindow,
  NO_SESSION,
  OTHER,
  type RaceEvents,
  scheduledLapsOf,
  scheduledLengthKey,
  scheduledMinutesOf,
  type SessionLengthKey,
  type SessionReportV2,
  SessionReportV2Schema,
  sessionWeekWindow,
  stopRangeOf,
  truncateUncontrolled,
  type WireSessionKind,
} from "@iracedeck/usage-report";
import { z } from "zod";

import type { UsageRecorder } from "./recorder.js";
import { type Clock, isoWeekMonday, utcDateOf } from "./time.js";
import type { UsageIncident, UsagePitStop, UsageRaceFacts, UsageSim } from "./types.js";

/** Ticks are sampled at most this often. */
export const SAMPLE_INTERVAL_MS = 1_000;

/** The longest gap between two samples counted as driving. */
export const MAX_SAMPLE_GAP_MS = 5_000;

/** A session present for less than this is not reported. */
export const MIN_PRESENCE_MS = 2 * 60 * 1000;

/**
 * The wire's session kind of each catalog kind. One-way and exhaustive: a kind
 * added to the catalog fails to compile here until the wire has a value for
 * it, while the wire keeps `other`, which the catalog never has.
 */
export const WIRE_KIND = {
  test: "test",
  practice: "practice",
  qualifying: "qualifying",
  race: "race",
  replay: "replay",
} as const satisfies Record<SessionKind, WireSessionKind>;

/** The descriptor's event types, without its `null`. */
export type DescriptorEventType = NonNullable<SessionDescriptor["eventType"]>;

/** The wire's event type of each descriptor event type; exhaustive like {@link WIRE_KIND}. */
export const WIRE_EVENT_TYPE = {
  official: "official",
  hosted: "hosted",
  league: "league",
  ai: "ai",
  test: "test",
} as const satisfies Record<DescriptorEventType, EventType>;

/** The wire's kind of a descriptor's kind; `null` is `other`. */
export function wireKindOf(kind: SessionKind | null): WireSessionKind {
  return kind === null ? OTHER : WIRE_KIND[kind];
}

/** The wire's event type of a descriptor's event type; `null` is `other`. */
export function wireEventTypeOf(eventType: DescriptorEventType | null): EventType {
  return eventType === null ? OTHER : WIRE_EVENT_TYPE[eventType];
}

// ---------------------------------------------------------------------------
// The open session: plain JSON, persisted by the usage file
// ---------------------------------------------------------------------------

const DescriptorSchema = z
  .object({
    sim: z.string(),
    kind: z.enum(["test", "practice", "qualifying", "race", "replay"]).nullable(),
    eventType: z.enum(["official", "hosted", "league", "ai", "test"]).nullable(),
    team: z.boolean(),
    scheduledSeconds: z.number().nullable(),
    scheduledLaps: z.number().nullable(),
    track: z
      .object({ sim: z.string(), trackId: z.number(), trackName: z.string(), trackConfigName: z.string() })
      .strict(),
    trackDisplayName: z.string(),
    car: z.object({ sim: z.string(), carId: z.number(), carName: z.string() }).strict().nullable(),
    carClass: z.string(),
  })
  .strict();

const CountSchema = z.number().int().min(0);

/** The player's own stops and incidents since the session opened (#1883). */
const RaceCountsSchema = z
  .object({
    /** Stops that took fuel; null when the sim cannot say, or once a stop's readings did not, for the rest of the race. */
    refuelStops: CountSchema.nullable(),
    /** Stops that changed tires; null as above. */
    tireStops: CountSchema.nullable(),
    /** The incidents at their last value; null, all three, when the sim cannot say. */
    incidents1x: CountSchema.nullable(),
    incidents2x: CountSchema.nullable(),
    incidents4x: CountSchema.nullable(),
  })
  .strict();

type RaceCounts = z.output<typeof RaceCountsSchema>;

/** The counts a race opens with: zero for what the sim reports, null for what it cannot. */
function noRaceCounts({ incidents, refuelling, tires }: UsageRaceFacts): RaceCounts {
  const from = (reported: boolean): number | null => (reported ? 0 : null);

  return {
    refuelStops: from(refuelling),
    tireStops: from(tires),
    incidents1x: from(incidents),
    incidents2x: from(incidents),
    incidents4x: from(incidents),
  };
}

/** A count changed by `by`, one that cannot be told staying so. */
const plus = (count: number | null, by: number): number | null => (count === null ? null : count + by);

/** A count as its range, one that cannot be told staying null. */
const asRange = <R>(count: number | null, rangeOf: (count: number) => R): R | null =>
  count === null ? null : rangeOf(count);

/** The count an incident of `points` goes to; null for a value the note has no field for. */
function incidentCountOf(points: number | null): "incidents1x" | "incidents2x" | "incidents4x" | null {
  switch (points) {
    case 1:
      return "incidents1x";
    case 2:
      return "incidents2x";
    case 4:
      return "incidents4x";
    default:
      return null;
  }
}

/** A stop count after one more stop, which did it, did not, or did not say. */
function afterStop(count: number | null, did: boolean | null): number | null {
  if (count === null || did === null) return null;

  return did ? count + 1 : count;
}

export const OpenSessionSchema = z
  .object({
    /** The descriptor as last sampled. */
    descriptor: DescriptorSchema,
    /** When the session opened (ms since the epoch). */
    openedAt: z.number(),
    /** The last sample (ms since the epoch). */
    lastSampleAt: z.number(),
    /** Time on track, from the samples. */
    drivenMs: z.number().min(0),
    /** Whether any sample found the player's car on track. */
    everOnTrack: z.boolean(),
    /** The race events counted so far; absent from a session a version before 3.12 saved. */
    raceCounts: RaceCountsSchema.optional(),
  })
  .strict();

export type OpenSession = z.output<typeof OpenSessionSchema>;

/** Why a session closed. */
export type SessionCloseReason = "session-changed" | "disconnected" | "sim-terminated" | "exit" | "restored";

/** What became of a closed session. */
export type SessionOutcome =
  | { readonly kind: "reported"; readonly report: SessionReportV2 }
  | { readonly kind: "too-short" }
  | { readonly kind: "never-on-track" }
  | { readonly kind: "invalid"; readonly issue: string }
  /** Reportable, but its week is outside the endpoint's window today: not tallied, not queued. */
  | { readonly kind: "out-of-window" };

const CONTROL_CHARACTERS = new RegExp(CONTROL_CHARACTER_PATTERN.source, "gu");

/** A string the sim controls, fitted to the wire: control characters dropped, cut to the cap. */
export function uncontrolledForWire(value: string): string {
  return truncateUncontrolled(value.replace(CONTROL_CHARACTERS, ""));
}

/** The driven minutes of a closed session: a replay's are `none` whatever its time on track. */
function drivenOf(session: OpenSession): DrivenMinutes {
  if (session.descriptor.kind === "replay") return DRIVEN_NONE;

  return drivenMinutesOf(session.drivenMs / 1000);
}

/** A race's counts as the note's ranges; null for any other session, and for one saved before they were counted. */
function raceEventsOf({ descriptor, raceCounts }: OpenSession): RaceEvents | null {
  if (descriptor.kind !== "race" || raceCounts === undefined) return null;

  return {
    refuelStops: asRange(raceCounts.refuelStops, stopRangeOf),
    tireStops: asRange(raceCounts.tireStops, stopRangeOf),
    incidents1x: asRange(raceCounts.incidents1x, incidentRangeOf),
    incidents2x: asRange(raceCounts.incidents2x, incidentRangeOf),
    incidents4x: asRange(raceCounts.incidents4x, incidentRangeOf),
  };
}

/**
 * The session report of `session` ended at `endedAt`, or why there is none.
 * Pure. The week is the ISO Monday of the UTC day it ended on.
 */
export function finishSession(session: OpenSession, endedAt: number): SessionOutcome {
  if (endedAt - session.openedAt < MIN_PRESENCE_MS) return { kind: "too-short" };

  const { descriptor } = session;

  if (descriptor.kind !== "replay" && !session.everOnTrack) return { kind: "never-on-track" };

  const candidate = {
    week: isoWeekMonday(endedAt),
    sim: descriptor.sim,
    eventType: wireEventTypeOf(descriptor.eventType),
    kind: wireKindOf(descriptor.kind),
    team: descriptor.team,
    scheduled: scheduledMinutesOf(descriptor),
    scheduledLaps: scheduledLapsOf(descriptor),
    driven: drivenOf(session),
    track: {
      id: String(descriptor.track.trackId),
      name: uncontrolledForWire(descriptor.trackDisplayName),
      config: uncontrolledForWire(descriptor.track.trackConfigName),
    },
    car: descriptor.car === null ? null : { id: String(descriptor.car.carId) },
    carClass: uncontrolledForWire(descriptor.carClass),
    raceEvents: raceEventsOf(session),
  };

  const parsed = SessionReportV2Schema.safeParse(candidate);

  if (!parsed.success) {
    return { kind: "invalid", issue: parsed.error.issues.map((issue) => issue.path.join(".")).join(", ") };
  }

  return { kind: "reported", report: parsed.data };
}

/** A plain-JSON copy of a descriptor: the translator's objects are frozen and may carry more. */
function snapshotDescriptor(descriptor: SessionDescriptor): OpenSession["descriptor"] {
  return {
    sim: descriptor.sim,
    kind: descriptor.kind,
    eventType: descriptor.eventType,
    team: descriptor.team,
    scheduledSeconds: descriptor.scheduledSeconds,
    scheduledLaps: descriptor.scheduledLaps,
    track: {
      sim: descriptor.track.sim,
      trackId: descriptor.track.trackId,
      trackName: descriptor.track.trackName,
      trackConfigName: descriptor.track.trackConfigName,
    },
    trackDisplayName: descriptor.trackDisplayName,
    car:
      descriptor.car === null
        ? null
        : { sim: descriptor.car.sim, carId: descriptor.car.carId, carName: descriptor.car.carName },
    carClass: descriptor.carClass,
  };
}

// ---------------------------------------------------------------------------
// The capture
// ---------------------------------------------------------------------------

export interface SessionCaptureOptions {
  readonly sim: UsageSim;
  readonly clock: Clock;
  /** Counts under the session length key; tallies each reported session. */
  readonly recorder: UsageRecorder;
  /** Told of each reported session; the service queues it. A throw is contained. */
  readonly onReport?: (report: SessionReportV2) => void;
  readonly logger?: ILogger;
}

export class SessionCapture {
  private readonly sim: UsageSim;
  private readonly clock: Clock;
  private readonly recorder: UsageRecorder;
  private readonly onReport: ((report: SessionReportV2) => void) | undefined;
  private readonly logger: ILogger;

  private session: OpenSession | null = null;
  private nextSampleAt = 0;
  /** The points of the last incident seen in the open session; null before the first. */
  private lastIncident: number | null = null;

  constructor(options: SessionCaptureOptions) {
    this.sim = options.sim;
    this.clock = options.clock;
    this.recorder = options.recorder;
    this.onReport = options.onReport;
    this.logger = options.logger ?? silentLogger;
  }

  /** The open session, for the usage file; null when none is open. Do not mutate. */
  get openSession(): OpenSession | null {
    return this.session;
  }

  /** The session length key of the open session, or `no-session`. */
  get lengthKey(): SessionLengthKey {
    return this.session === null ? NO_SESSION : scheduledLengthKey(this.session.descriptor);
  }

  /**
   * Subscribe to the sim's ticks, session changes and exits. Returns the
   * function that unsubscribes; it does not close an open session.
   */
  start(): () => void {
    const stops = [
      this.sim.onTick(() => this.onTick()),
      this.sim.onSessionChanged(() => this.guard(() => this.close("session-changed", this.clock.now()))),
      this.sim.onIncident((incident) => this.guard(() => this.countIncident(incident))),
      this.sim.onPitStop((stop) => this.guard(() => this.countPitStop(stop))),
      this.sim.onSimTerminated(() => this.guard(() => this.close("sim-terminated", this.clock.now()))),
    ];

    return () => {
      for (const stop of stops) stop();
    };
  }

  /**
   * Close the session when the sim has disconnected; the service calls this
   * from its minute timer, since a gone sim may tick no more.
   */
  poll(): void {
    this.guard(() => {
      if (this.session !== null && !this.sim.isConnected()) this.close("disconnected", this.session.lastSampleAt);
    });
  }

  /** Close the open session at plugin exit; the exit flush queues its report. */
  closeForExit(): SessionOutcome | null {
    return this.guard(() => this.close("exit", this.clock.now())) ?? null;
  }

  /**
   * Close a session persisted by an earlier run that ended without its exit
   * flush (a crash): it ends at its last sample, and is reported (and tallied)
   * like any other.
   */
  closeRestored(session: OpenSession): SessionOutcome {
    const outcome = this.inWindow(finishSession(session, session.lastSampleAt));

    this.deliver(outcome, "restored");

    return outcome;
  }

  /** Drop the open session unreported (opt-out). */
  discard(): void {
    this.session = null;
    this.recorder.sessionLength = NO_SESSION;
    this.nextSampleAt = 0;
  }

  /**
   * The open race's counts; null while usage data is off or anything but a race
   * is open. A session whose kind the sim has not said yet may turn out to be a
   * race, so it counts too; `raceEventsOf` asks the kind again at the end.
   */
  private raceCounts(): RaceCounts | null {
    if (!this.recorder.enabled || this.session === null) return null;

    const { kind } = this.session.descriptor;

    return kind === "race" || kind === null ? (this.session.raceCounts ?? null) : null;
  }

  private countPitStop(stop: UsagePitStop): void {
    const counts = this.raceCounts();

    if (counts === null) return;

    counts.refuelStops = afterStop(counts.refuelStops, stop.refuelled);
    counts.tireStops = afterStop(counts.tireStops, stop.tiresChanged);
  }

  /**
   * Count an incident at its value. One that grew worse takes back what was
   * counted for it before, but only when that step is the last incident seen
   * here: an earlier step from before the capture was never counted, and taking
   * it back would remove another incident.
   */
  private countIncident({ points, replaces }: UsageIncident): void {
    const counts = this.raceCounts();

    if (counts === null) return;

    const before = incidentCountOf(replaces);
    const now = incidentCountOf(points);

    if (before !== null && replaces === this.lastIncident) counts[before] = plus(counts[before], -1);

    if (now !== null) counts[now] = plus(counts[now], 1);

    this.lastIncident = points;
  }

  private onTick(): void {
    if (!this.recorder.enabled) return;

    const now = this.clock.now();

    // Before the deadline by more than one interval, the wall clock was set
    // back since it was set: sample now, rather than not until the clock
    // catches up again.
    if (now < this.nextSampleAt && this.nextSampleAt - now <= SAMPLE_INTERVAL_MS) return;

    this.nextSampleAt = now + SAMPLE_INTERVAL_MS;
    this.guard(() => this.sample(now));
  }

  private sample(now: number): void {
    if (!this.sim.isConnected()) {
      if (this.session !== null) this.close("disconnected", this.session.lastSampleAt);

      return;
    }

    const units = this.sim.getUnitSystem();

    if (units !== null) this.recorder.noteUnits(units);

    const descriptor = this.sim.getSessionDescriptor();
    const onTrack = this.sim.isPlayerOnTrack() === true;

    if (this.session === null) {
      if (descriptor === null) return;

      this.session = {
        descriptor: snapshotDescriptor(descriptor),
        openedAt: now,
        lastSampleAt: now,
        drivenMs: 0,
        everOnTrack: onTrack,
        raceCounts: noRaceCounts(this.sim.raceFacts),
      };
      this.lastIncident = null;
      this.recorder.noteSim(descriptor.sim);
      this.recorder.sessionLength = this.lengthKey;

      return;
    }

    const session = this.session;

    if (onTrack) {
      session.drivenMs += Math.min(Math.max(0, now - session.lastSampleAt), MAX_SAMPLE_GAP_MS);
      session.everOnTrack = true;
    }

    session.lastSampleAt = now;

    if (descriptor !== null) {
      // The latest description wins (a car named late, say); the session's
      // boundaries are the catalog's, never a change of description.
      session.descriptor = snapshotDescriptor(descriptor);
      this.recorder.sessionLength = this.lengthKey;
      // Every sample, not only the opening one: a session that crosses UTC
      // midnight marks the new day too, whose aggregate starts with no sim
      // (`noteSim` rolls the day and writes only a change).
      this.recorder.noteSim(descriptor.sim);
    }
  }

  private close(reason: SessionCloseReason, endedAt: number): SessionOutcome | null {
    const session = this.session;

    this.session = null;
    this.recorder.sessionLength = NO_SESSION;
    this.nextSampleAt = 0;

    if (session === null) return null;

    const outcome = this.inWindow(finishSession(session, endedAt));

    this.deliver(outcome, reason);

    return outcome;
  }

  /**
   * `outcome`, or `out-of-window` when it is a report whose week the endpoint
   * would not take today: the one decision both the tally and the queue follow.
   */
  private inWindow(outcome: SessionOutcome): SessionOutcome {
    if (outcome.kind !== "reported") return outcome;

    const weeks = sessionWeekWindow(utcDateOf(this.clock.now()));

    return isInDateWindow(outcome.report.week, weeks) ? outcome : { kind: "out-of-window" };
  }

  private deliver(outcome: SessionOutcome, reason: SessionCloseReason): void {
    if (outcome.kind !== "reported") {
      this.logger.debug(
        `Usage data: session closed (${reason}) and not reported: ${outcome.kind}${outcome.kind === "invalid" ? ` (${outcome.issue})` : ""}`,
      );

      return;
    }

    this.recorder.sessionReported(outcome.report);

    if (this.onReport) {
      try {
        this.onReport(outcome.report);
      } catch (err) {
        this.logger.debug(`Usage data: queueing a session report failed: ${String(err)}`);
      }
    }
  }

  private guard<R>(run: () => R): R | undefined {
    try {
      return run();
    } catch (err) {
      this.logger.debug(`Usage data: session capture failed: ${String(err)}`);

      return undefined;
    }
  }
}
