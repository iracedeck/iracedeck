/**
 * The recorder (spec §5.3, §5.5): counts presses, dial ticks, callouts heard
 * and errors into today's install aggregate under the current session length
 * key, and keeps the day's layout, devices and action settings.
 *
 * - **Off costs one boolean read per count.** Every counting member (a press,
 *   dial ticks, a callout, an error, a minute, a session) returns at its first
 *   line while {@link UsageRecorder.enabled} is false, and the counting
 *   wrapper reads the same field before it calls one.
 * - **The deck is tracked whatever the toggle.** The live contexts (what is on
 *   the deck, in which mode) are kept current on every appear, settings change
 *   and disappear, on or off, so the day that begins at an opt-in, at a start
 *   or at the UTC roll is seeded with the deck as it is, never as it was when
 *   usage data was last on. While off a context is kept undescribed (the
 *   wrapper's deferred description: a map write, no settings parse) and is
 *   described when it is first needed, when the recorder records the deck.
 * - **O(1) per count.** The aggregate's arrays are indexed by their key fields
 *   in memory; a count is a clock read, a map lookup and an increment.
 * - **Nothing here counts into a session.** The session capture only sets
 *   {@link UsageRecorder.sessionLength}, the one field a count reads to key
 *   itself, and hands the recorder each reported session to tally.
 * - **The UTC day is checked on every write.** The first write at or after
 *   midnight UTC ends the day: `onDayEnded` receives the finished aggregate
 *   (the service seals and queues it) and a new one begins, seeded with the
 *   contexts still on the deck, which are part of the new day's layout too.
 *   {@link UsageRecorder.rollIfDayChanged} does the same from a timer or at a
 *   start that loads an older day.
 */
import type { UnitSystem } from "@iracedeck/app-constants";
import type { ILogger } from "@iracedeck/logger";
import { silentLogger } from "@iracedeck/logger";
import {
  ERROR_KIND_PATTERN,
  isSlug,
  type LayoutSurface,
  MINUTES_PER_DAY,
  NO_SESSION,
  OTHER,
  type PressSurface,
  type ReportableValues,
  scheduledLengthOf,
  type SessionLengthKey,
  type SessionReportV2,
} from "@iracedeck/usage-report";

import {
  type CalloutCount,
  calloutKey,
  createDayAggregate,
  type DayAggregate,
  type DeviceRecord,
  type DialTickCount,
  dialTickKey,
  type ErrorCount,
  layoutKey,
  type LayoutRecord,
  normalizeDayAggregate,
  type PressCount,
  pressKey,
} from "./day-aggregate.js";
import { deviceModelSlug } from "./device-model.js";
import { type Clock, DAY_MS, utcDateOf, utcDateStart } from "./time.js";
import { createTraitTallies, tallySession, type TraitTallies } from "./trait-tallies.js";
import type { UsageSources } from "./types.js";
import { WITHHELD_CALLOUTS } from "./withheld-callouts.js";

/** The error kind prefix of a raised warning banner: `warning:<id>`, or `warning:other`. */
export const WARNING_ERROR_KIND = "warning";

/** One context as it appeared: what every later press on it is counted under. */
export interface ContextAppearance {
  /** The host's context id; never reported. */
  readonly context: string;
  /** The action key (`usageKeyOf(uuid)`). */
  readonly action: string;
  /** The reported mode: a closed value, `other`, or `-`. */
  readonly mode: string;
  readonly surface: LayoutSurface;
  /** The Elgato `DeviceType` id, when the host reports one. */
  readonly deviceType?: number;
  /** The host's device id; never reported, only counted. */
  readonly deviceId?: string;
  /** The context's settings that pass the type rule. */
  readonly settings: ReportableValues;
}

/** What the recorder needs. */
export interface UsageRecorderOptions {
  readonly clock: Clock;
  /** `UsageSources.deviceHost`. */
  readonly deviceHost: string;
  /** `UsageSources.calloutIds`. */
  readonly calloutIds: readonly string[];
  /** `UsageSources.warningIds`. */
  readonly warningIds: readonly string[];
  /**
   * Told when the UTC day ends, with the finished aggregate, before the next
   * day begins. The service seals and queues it here. A throw is contained.
   */
  readonly onDayEnded?: (ended: DayAggregate) => void;
  readonly logger?: ILogger;
}

/** The counting surface `withUsageCounting` calls. */
export interface UsageCounter {
  /** Read first by every counting path: while false nothing else is touched. */
  readonly enabled: boolean;
  knowsContext(context: string): boolean;
  /**
   * A context appeared or its settings changed, on or off. `describe` is
   * called at once while on; while off it is kept, and called only once the
   * deck is recorded (an opt-in), so an install that never opts in never
   * parses a context's settings.
   */
  contextSeen(context: string, describe: () => ContextAppearance): void;
  /** A context, already described, appeared or changed (see {@link contextSeen}). */
  contextAppeared(appearance: ContextAppearance): void;
  /** A context left the deck, on or off. */
  contextDisappeared(context: string): void;
  press(context: string, surface: PressSurface): void;
  dialTicks(context: string, ticks: number): void;
  /** Where a failure inside a counting path goes; never throws. */
  countingFailed(error: unknown): void;
}

interface LiveContext {
  readonly action: string;
  readonly mode: string;
  readonly surface: LayoutSurface;
  readonly model: string | null;
  readonly deck: string;
  readonly settings: ReportableValues;
}

/** A context seen while off: described when it is first needed. */
interface UndescribedContext {
  readonly describe: () => ContextAppearance;
}

type LiveEntry = LiveContext | UndescribedContext;

const isUndescribed = (entry: LiveEntry): entry is UndescribedContext => "describe" in entry;

export class UsageRecorder implements UsageCounter {
  /** Whether usage data is on. The one field every counting path reads first. */
  enabled = false;

  /**
   * The session length key counts are made under: the open session's
   * scheduled length, or `no-session`. Set by the session capture only.
   */
  sessionLength: SessionLengthKey = NO_SESSION;

  private readonly clock: Clock;
  private readonly deviceHost: string;
  private readonly calloutIds: ReadonlySet<string>;
  private readonly warningIds: ReadonlySet<string>;
  private readonly onDayEnded: ((ended: DayAggregate) => void) | undefined;
  private readonly logger: ILogger;

  private day: DayAggregate;
  private dayStart = 0;
  private dayEnd = 0;
  private traitTallies: TraitTallies = createTraitTallies();
  private dirty = false;
  private revisionCount = 0;

  /** Every context on the deck, as last seen, on or off. */
  private readonly live = new Map<string, LiveEntry>();

  private pressIndex = new Map<string, PressCount>();
  private dialIndex = new Map<string, DialTickCount>();
  private calloutIndex = new Map<string, CalloutCount>();
  private errorIndex = new Map<string, ErrorCount>();
  private layoutIndex = new Map<string, LayoutRecord>();
  private deviceIndex = new Map<string, DeviceRecord>();

  constructor(options: UsageRecorderOptions) {
    this.clock = options.clock;
    this.deviceHost = options.deviceHost;
    this.calloutIds = new Set(options.calloutIds);
    this.warningIds = new Set(options.warningIds);
    this.onDayEnded = options.onDayEnded;
    this.logger = options.logger ?? silentLogger;
    this.day = createDayAggregate(utcDateOf(this.clock.now()));
    this.reindex();
  }

  // -------------------------------------------------------------------------
  // State the service persists
  // -------------------------------------------------------------------------

  /**
   * Today's aggregate, live: the service serialises it (JSON) to persist it
   * and must not mutate it.
   */
  get aggregate(): DayAggregate {
    return this.day;
  }

  /** The trait tallies, as of the last reported session. */
  get traits(): TraitTallies {
    return this.traitTallies;
  }

  /**
   * Adopt a persisted aggregate (a copy, duplicates merged). An aggregate of an
   * earlier day is not sealed here: call {@link rollIfDayChanged} after, which
   * hands it to `onDayEnded`.
   */
  loadAggregate(aggregate: DayAggregate): void {
    this.day = normalizeDayAggregate(aggregate);
    this.reindex();
    this.revisionCount += 1;
  }

  /** Adopt persisted trait tallies. */
  loadTraits(tallies: TraitTallies): void {
    this.traitTallies = structuredClone(tallies);
    this.revisionCount += 1;
  }

  /**
   * Drop today's counts and start the day over (opt-in, opt-out, delete).
   * While on, the live contexts seed it again; while off they wait for
   * {@link recordLiveContexts}, which the service calls when collecting starts.
   */
  discardDay(): void {
    this.day = createDayAggregate(utcDateOf(this.clock.now()));
    this.reindex();

    if (this.enabled) this.recordLiveContexts();

    this.changed();
  }

  /** Drop the trait tallies. */
  discardTraits(): void {
    this.traitTallies = createTraitTallies();
    this.changed();
  }

  /** Whether anything changed since {@link markClean}. */
  isDirty(): boolean {
    return this.dirty;
  }

  markClean(): void {
    this.dirty = false;
  }

  /**
   * A number that moves on every change to {@link aggregate} or
   * {@link traits}, loads included, and on nothing else: equal revisions mean
   * equal contents. Unlike the dirty flag, a persist does not reset it, so it
   * keys the service's preview cache.
   */
  get revision(): number {
    return this.revisionCount;
  }

  /** The day or the traits changed: dirty for the next persist, and a new revision. */
  private changed(): void {
    this.dirty = true;
    this.revisionCount += 1;
  }

  /**
   * End the day when the clock has left it: hands the finished aggregate to
   * `onDayEnded` and begins today's. Returns whether it did. Called on every
   * write, and by the service's timer and start.
   */
  rollIfDayChanged(): boolean {
    const now = this.clock.now();

    if (now >= this.dayStart && now < this.dayEnd) return false;

    const ended = this.day;

    this.day = createDayAggregate(utcDateOf(now));
    this.reindex();

    if (this.enabled) this.recordLiveContexts();

    this.changed();

    if (this.onDayEnded) {
      try {
        this.onDayEnded(ended);
      } catch (err) {
        this.logger.debug(`Usage data: sealing ${ended.date} failed: ${String(err)}`);
      }
    }

    return true;
  }

  // -------------------------------------------------------------------------
  // Contexts and counts (the wrapper's surface)
  // -------------------------------------------------------------------------

  knowsContext(context: string): boolean {
    return this.live.has(context);
  }

  /**
   * A context appeared or its settings changed (see {@link UsageCounter.contextSeen}):
   * described and recorded at once while on, kept undescribed while off.
   */
  contextSeen(context: string, describe: () => ContextAppearance): void {
    if (this.enabled) this.contextAppeared(describe());
    else this.live.set(context, { describe });
  }

  /**
   * Register a context as it appeared or its settings changed: its action,
   * mode and surface for later presses, on or off; and, while on, today's
   * layout and devices and its reportable settings.
   */
  contextAppeared(appearance: ContextAppearance): void {
    if (this.enabled) this.rollIfDayChanged();

    const live = this.liveContextOf(appearance);

    this.live.set(appearance.context, live);

    if (this.enabled) this.recordContext(appearance.context, live);
  }

  /** Forget a context that left the deck, on or off; today's records of it stay. */
  contextDisappeared(context: string): void {
    this.live.delete(context);
  }

  /**
   * Record every context on the deck into today's layout, devices and
   * settings, describing those seen while off. The day's roll and a discard
   * do it while on; the service calls it when collecting starts (an opt-in, a
   * start that restores the day), so the day holds the deck as it is now.
   */
  recordLiveContexts(): void {
    for (const context of [...this.live.keys()]) {
      const live = this.describedContext(context);

      if (live !== undefined) this.recordContext(context, live);
    }
  }

  /** One press on a context's surface (`key`, `dial` or `touch`). An unknown context is not counted. */
  press(context: string, surface: PressSurface): void {
    if (!this.enabled) return;

    const live = this.countedContext(context);

    if (live === undefined) return;

    this.rollIfDayChanged();

    const length = this.sessionLength;
    const key = pressKey(live.action, live.mode, surface, length);
    const entry = this.pressIndex.get(key);

    if (entry) entry.count += 1;
    else
      this.add(this.day.presses, this.pressIndex, key, {
        action: live.action,
        mode: live.mode,
        surface,
        length,
        count: 1,
      });

    this.changed();
  }

  /** A dial rotation: its absolute ticks. */
  dialTicks(context: string, ticks: number): void {
    if (!this.enabled) return;

    const live = this.countedContext(context);
    const amount = Math.round(Math.abs(ticks));

    if (live === undefined || !Number.isFinite(amount) || amount === 0) return;

    this.rollIfDayChanged();

    const length = this.sessionLength;
    const key = dialTickKey(live.action, live.mode, length);
    const entry = this.dialIndex.get(key);

    if (entry) entry.ticks += amount;
    else
      this.add(this.day.dialTicks, this.dialIndex, key, {
        action: live.action,
        mode: live.mode,
        length,
        ticks: amount,
      });

    this.changed();
  }

  /**
   * A callout started on the Voice bus: its contract id when it is a known slug,
   * otherwise `other`. One about an incident or a pit stop is not counted at
   * all, not even as `other` ({@link WITHHELD_CALLOUTS}, #1883).
   */
  callout(contractId: string): void {
    if (!this.enabled || WITHHELD_CALLOUTS.has(contractId)) return;

    this.rollIfDayChanged();

    const callout = this.calloutIds.has(contractId) && isSlug(contractId) ? contractId : OTHER;
    const length = this.sessionLength;
    const key = calloutKey(callout, length);
    const entry = this.calloutIndex.get(key);

    if (entry) entry.count += 1;
    else this.add(this.day.callouts, this.calloutIndex, key, { callout, length, count: 1 });

    this.changed();
  }

  /**
   * An error boundary's caught throw: counted as `name:subKey`, or `name` when
   * that is no valid error kind, or `other` when neither is.
   *
   * One with a sub key, a sim event or a step of the tick that reads one, counts
   * once a day (#1883): a handler that fails on every pit stop would otherwise
   * report the exact number of stops, which the session note says roughly. That
   * it fails is what the summary is for.
   */
  boundaryReport(name: string, subKey?: string): void {
    if (!this.enabled) return;

    const full = subKey === undefined ? name : `${name}:${subKey}`;
    const oncePerDay = subKey !== undefined;

    if (ERROR_KIND_PATTERN.test(full)) this.countError(full, oncePerDay);
    else if (ERROR_KIND_PATTERN.test(name) && !name.includes(":")) this.countError(name, oncePerDay);
    else this.countError(OTHER, oncePerDay);
  }

  /** A warning banner raised: `warning:<id>` when the id is known, otherwise `warning:other`. */
  warningRaised(id: string): void {
    if (!this.enabled) return;

    const known = `${WARNING_ERROR_KIND}:${id}`;

    this.countError(
      this.warningIds.has(id) && ERROR_KIND_PATTERN.test(known) ? known : `${WARNING_ERROR_KIND}:${OTHER}`,
    );
  }

  /** One minute of the plugin running, and of the sim connected when `simConnected`. */
  addMinute(simConnected: boolean): void {
    if (!this.enabled) return;

    this.rollIfDayChanged();

    const minutes = this.day.minutes;

    minutes.plugin = Math.min(MINUTES_PER_DAY, minutes.plugin + 1);

    if (simConnected) minutes.sim = Math.min(MINUTES_PER_DAY, minutes.sim + 1);

    this.changed();
  }

  /** The sim of a session that opened today. */
  noteSim(sim: string): void {
    if (!this.enabled) return;

    this.rollIfDayChanged();

    if (this.day.sim !== sim) {
      this.day.sim = sim;
      this.changed();
    }
  }

  /** The sim's reported unit system. */
  noteUnits(units: UnitSystem): void {
    if (!this.enabled) return;

    this.rollIfDayChanged();

    if (this.day.displayUnits !== units) {
      this.day.displayUnits = units;
      this.changed();
    }
  }

  /**
   * A session the capture reported: today's two tallies and the trait
   * tallies. The scheduled tally is the bucket of the report's minutes
   * (`scheduledLengthOf`), the value the session's counts were keyed by.
   */
  sessionReported(report: SessionReportV2): void {
    if (!this.enabled) return;

    this.rollIfDayChanged();

    const { byKind, byScheduled } = this.day.sessions;
    const length = scheduledLengthOf(report.scheduled);
    const kind = byKind.find((entry) => entry.kind === report.kind);
    const scheduled = byScheduled.find((entry) => entry.scheduled === length);

    if (kind) kind.count += 1;
    else byKind.push({ kind: report.kind, count: 1 });

    if (scheduled) scheduled.count += 1;
    else byScheduled.push({ scheduled: length, count: 1 });

    this.traitTallies = tallySession(this.traitTallies, this.day.date, report);
    this.changed();
  }

  /** Never throws. */
  countingFailed(error: unknown): void {
    try {
      this.logger.debug(`Usage data: counting failed: ${String(error)}`);
    } catch {
      // A logger that throws must not reach the press.
    }
  }

  /**
   * Subscribe to the callout, boundary and warning observers of `sources`.
   * Returns the function that unsubscribes all three. A throw inside a count
   * is contained here, never reaching the observer's dispatcher.
   */
  attach(sources: Pick<UsageSources, "onCalloutStarted" | "onBoundaryReport" | "onWarningRaised">): () => void {
    const guarded =
      <A extends unknown[]>(count: (...args: A) => void) =>
      (...args: A): void => {
        if (!this.enabled) return;

        try {
          count(...args);
        } catch (err) {
          this.countingFailed(err);
        }
      };

    const stops = [
      sources.onCalloutStarted(guarded((id: string) => this.callout(id))),
      sources.onBoundaryReport(guarded((name: string, subKey?: string) => this.boundaryReport(name, subKey))),
      sources.onWarningRaised(guarded((id: string) => this.warningRaised(id))),
    ];

    return () => {
      for (const stop of stops) stop();
    };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private countError(kind: string, oncePerDay = false): void {
    this.rollIfDayChanged();

    const entry = this.errorIndex.get(kind);

    if (entry && oncePerDay) return;

    if (entry) entry.count += 1;
    else this.add(this.day.errors, this.errorIndex, kind, { kind, count: 1 });

    this.changed();
  }

  private add<T>(list: T[], index: Map<string, T>, key: string, entry: T): void {
    list.push(entry);
    index.set(key, entry);
  }

  /** Today's layout, device and settings records of one context. */
  private recordContext(context: string, live: LiveContext): void {
    const lKey = layoutKey(live.action, live.mode, live.surface);
    const layout = this.layoutIndex.get(lKey);

    if (layout === undefined) {
      this.add(this.day.layout, this.layoutIndex, lKey, {
        action: live.action,
        mode: live.mode,
        surface: live.surface,
        contexts: [context],
      });
    } else if (!layout.contexts.includes(context)) {
      layout.contexts.push(context);
    }

    if (live.model !== null) {
      const device = this.deviceIndex.get(live.model);

      if (device === undefined) {
        this.add(this.day.devices, this.deviceIndex, live.model, { model: live.model, decks: [live.deck] });
      } else if (!device.decks.includes(live.deck)) {
        device.decks.push(live.deck);
      }
    }

    const settings = this.day.contextSettings.find((entry) => entry.context === context);

    if (settings === undefined) {
      this.day.contextSettings.push({ context, action: live.action, values: { ...live.settings } });
    } else {
      settings.action = live.action;
      settings.values = { ...live.settings };
    }

    this.changed();
  }

  private liveContextOf(appearance: ContextAppearance): LiveContext {
    return {
      action: appearance.action,
      mode: appearance.mode,
      surface: appearance.surface,
      model: deviceModelSlug(this.deviceHost, appearance.deviceType),
      deck: appearance.deviceId ?? "",
      settings: appearance.settings,
    };
  }

  /**
   * The live context, described now when it was seen while off. A description
   * that throws (an action's migration) forgets the context, as an appear
   * that throws while on never registers one.
   */
  private describedContext(context: string): LiveContext | undefined {
    const entry = this.live.get(context);

    if (entry === undefined || !isUndescribed(entry)) return entry;

    let appearance: ContextAppearance;

    try {
      appearance = entry.describe();
    } catch (err) {
      this.live.delete(context);
      this.countingFailed(err);

      return undefined;
    }

    const live = this.liveContextOf(appearance);

    this.live.set(context, live);

    return live;
  }

  /**
   * The live context a count is made under. One still undescribed while on
   * is described and recorded into today first; collecting starts by
   * recording the deck, so this is a safety net rather than a path.
   */
  private countedContext(context: string): LiveContext | undefined {
    const entry = this.live.get(context);

    if (entry === undefined || !isUndescribed(entry)) return entry;

    const live = this.describedContext(context);

    if (live !== undefined) this.recordContext(context, live);

    return live;
  }

  private reindex(): void {
    this.dayStart = utcDateStart(this.day.date);
    this.dayEnd = this.dayStart + DAY_MS;

    if (!Number.isFinite(this.dayStart)) {
      // A date that does not parse never matches the clock: the next write rolls it.
      this.dayStart = 0;
      this.dayEnd = 0;
    }

    this.pressIndex = new Map(this.day.presses.map((e) => [pressKey(e.action, e.mode, e.surface, e.length), e]));
    this.dialIndex = new Map(this.day.dialTicks.map((e) => [dialTickKey(e.action, e.mode, e.length), e]));
    this.calloutIndex = new Map(this.day.callouts.map((e) => [calloutKey(e.callout, e.length), e]));
    this.errorIndex = new Map(this.day.errors.map((e) => [e.kind, e]));
    this.layoutIndex = new Map(this.day.layout.map((e) => [layoutKey(e.action, e.mode, e.surface), e]));
    this.deviceIndex = new Map(this.day.devices.map((e) => [e.model, e]));
  }
}
