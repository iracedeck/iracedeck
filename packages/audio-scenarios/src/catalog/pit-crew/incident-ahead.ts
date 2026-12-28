/**
 * Incident-ahead callout (issue #1979, detection in #1978): "Seems there's an
 * incident in Eau Rouge. Involving multiple cars.", warning the driver of a
 * stopped or crashed car on the road ahead before the yellow shows.
 *
 * One contract, fired by `incidentAhead.raised`. Which cars count as an
 * incident, how far ahead it is raised and when the sim stays silent live in
 * the translator diff (`diff/incident-ahead.ts`), so the contract stays
 * firable from the scenario harness. WHAT is said lives in the active voice's
 * `callouts.json` under the same id.
 *
 * **The warning survives a missing name.** `{ optional: … }` would only drop
 * the corner clause and leave "Seems there's an incident in" without its end,
 * so the script branches on `incidentAhead.cornerNamed` instead: true only
 * when the event names a corner AND the active voice records that name. A
 * track without corner data, or a corner a pack has no clip for, takes the
 * standalone "ahead" line. So does a corner the player has already reached,
 * when the call is raised (`cornersAhead` 0) or by the time it is spoken:
 * naming that on the straight after it would point behind them.
 *
 * **Scheduling.** `WEIGHT.SAFETY` without `interrupt`, and `queueable`: the
 * event is raised once per incident, so a fire dropped on a busy bus would be
 * lost for good. No `family` and no supersede group, so a second incident
 * neither chops the line about the first one nor takes its place in the queue:
 * both are heard, in the order they were raised (the nearer first when that
 * was at once).
 *
 * **The local yellow wins, at speak time too** (the epic's decision 4). The
 * translator raises nothing under a yellow; the `speakGate` refuses a line
 * that is due while one is out, one about a place the player has passed
 * meanwhile or is about to (within three seconds), one about a car that is gone
 * (towed, or in the pits), and one due in the pit lane or after the player's
 * own finish, where the translator raises none. The leader's finish ends only
 * the calls about a place past the line (#2114). A line the spotter cut is
 * asked again before it replays. A refused line does not come back.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { type CalloutIdOf, INCIDENT_AHEAD_CALLOUTS } from "@iracedeck/callout-settings";
import { INCIDENT_AHEAD_MIN_SECONDS, type SessionClass, type SimEventOf } from "@iracedeck/event-bus";
import { isPostRace, isYellowFlagActive, SessionState, TrkLoc } from "@iracedeck/iracing-sdk";
import type { TelemetryData } from "@iracedeck/sim-events-iracing";

import type { ScenarioContext, ScenarioContract } from "../../dsl.js";
import { poolRef, WEIGHT } from "../../dsl.js";
import type { IScenarioEngine } from "../../interpreter.js";
import { isRaceSession } from "./race-start.js";

export type IncidentAheadCalloutId = CalloutIdOf<typeof INCIDENT_AHEAD_CALLOUTS>;

/** The family's sim reads (#1378), for what must still hold at speak time. */
export type IncidentAheadDeps = {
  getLatestTelemetry: () => TelemetryData | null;
  /** Whether the player is in the pit lane, `null` when that is not known. */
  getPlayerInPitLane: () => boolean | null;
  /** Whether the player has finished the race, `race.finished` latched (#569). */
  getRaceFinishedFired: () => boolean;
  getSessionClass: () => SessionClass | null;
};

type IncidentAheadData = SimEventOf<"incidentAhead.raised">["data"];

const SCENARIO_ID = "pit-crew.incident-ahead";

/** The group the corner names are recorded in, shared with the corner-name callout (#888). */
const CORNER_NAME_GROUP = "corner-names";

/** The expanding fire's payload, or `null` for any other fire (an imperative one included). */
function incidentData(ctx: ScenarioContext): IncidentAheadData | null {
  if (ctx.event?.event !== "incidentAhead.raised") return null;

  return (ctx.data as IncidentAheadData | null | undefined) ?? null;
}

/** The slug of the corner the incident is in, or `null` when none is known that still lies ahead of the player. */
function cornerSlug(ctx: ScenarioContext, deps: IncidentAheadDeps): string | null {
  const data = incidentData(ctx);

  if (!data?.corner || data.cornersAhead === 0) return null;

  return isBehind(deps.getLatestTelemetry()?.LapDistPct, data.corner.startPct) ? null : data.corner.slug || null;
}

function lapPositionOf(telemetry: TelemetryData | null, carIdx: number): number | undefined {
  return (telemetry?.CarIdxLapDistPct as number[] | undefined)?.[carIdx];
}

/**
 * Whether a place on the lap is no longer ahead of the player: past half a lap
 * "ahead" it is nearer behind. The detection never raises an incident further
 * ahead than that. An unreadable position is no evidence.
 */
function isBehind(player: unknown, place: unknown): boolean {
  const ahead = lapFractionAhead(player, place);

  return ahead !== null && ahead > 0.5;
}

/** How far ahead of the player a place is, as a lap fraction in [0, 1); `null` when either can't be read. */
function lapFractionAhead(player: unknown, place: unknown): number | null {
  if (typeof player !== "number" || typeof place !== "number" || !(player >= 0) || !(place >= 0)) return null;

  return (((place - player) % 1) + 1) % 1;
}

/**
 * Whether the player reaches the place too soon for the line to help, at their
 * speed now. The track's length comes from the event: the distance it was
 * raised at, over the same stretch as a part of the lap.
 */
function isTooClose(
  data: IncidentAheadData,
  raised: TelemetryData | null,
  now: TelemetryData | null,
  place: unknown,
): boolean {
  const atRaise = lapFractionAhead(raised?.LapDistPct, place);
  const ahead = lapFractionAhead(now?.LapDistPct, place);
  const speed = now?.Speed;

  if (atRaise === null || atRaise === 0 || ahead === null || typeof speed !== "number") return false;

  return (ahead / atRaise) * data.distanceMeters < speed * INCIDENT_AHEAD_MIN_SECONDS;
}

/**
 * Whether the place lies past the line at which the player's race ends: the
 * leader has finished, and the place was over the line from the player when
 * the call was raised. Read from there, as the player may have finished since.
 */
function isPastTheFlag(raised: TelemetryData | null, now: TelemetryData | null, place: unknown): boolean {
  const player = raised?.LapDistPct ?? now?.LapDistPct;

  return isPostRace(now) && typeof player === "number" && typeof place === "number" && place >= 0 && place < player;
}

/** Whether the incident's only car has been towed or is in the pits. Others may still stand there when it had several. */
function isGone(data: IncidentAheadData, telemetry: TelemetryData | null): boolean {
  if (data.carCount > 1) return false;

  return (
    (telemetry?.CarIdxTrackSurface as number[] | undefined)?.[data.carIdx] === TrkLoc.NotInWorld ||
    (telemetry?.CarIdxOnPitRoad as boolean[] | undefined)?.[data.carIdx] === true
  );
}

/**
 * The speak-time gate: no yellow or caution is out, and the incident is still
 * there and far enough ahead of a player who is racing. Its place is where the car was
 * when the call was raised, since the car may have driven on or been towed to
 * its pit stall while others still stand there. Missing telemetry disproves
 * none of it, so it admits. Pure.
 *
 * @internal Exported for testing.
 */
export function incidentStillAhead(ctx: ScenarioContext, deps: IncidentAheadDeps): boolean {
  const telemetry = deps.getLatestTelemetry();
  const data = incidentData(ctx);

  // In a race the chequered state is the leader's finish; the player races on to their own.
  const over = isRaceSession(deps.getSessionClass())
    ? deps.getRaceFinishedFired() || telemetry?.SessionState === SessionState.CoolDown
    : isPostRace(telemetry);

  if (isYellowFlagActive(telemetry) || over || deps.getPlayerInPitLane() === true) return false;

  if (data === null) return true;

  const raised = (ctx.event?.telemetry ?? null) as TelemetryData | null;
  const place = lapPositionOf(raised, data.carIdx) ?? lapPositionOf(telemetry, data.carIdx);

  return (
    !isGone(data, telemetry) &&
    !isPastTheFlag(raised, telemetry, place) &&
    !isBehind(telemetry?.LapDistPct, place) &&
    !isTooClose(data, raised, telemetry, place)
  );
}

/** Registers what the script may name. Must run before the contract is defined. */
export function registerIncidentAheadVocabulary(
  engine: Pick<IScenarioEngine, "defineVar" | "defineCond" | "recordedBases">,
  deps: IncidentAheadDeps,
): void {
  engine.defineVar(
    "incidentAhead.corner",
    (ctx) => {
      const slug = cornerSlug(ctx, deps);

      return slug === null ? null : poolRef(CORNER_NAME_GROUP, slug);
    },
    "The name of the corner the incident is in, drawn from the corner-names group (corner-names/eau-rouge). Part of the sentence, so a corner that is not known or not recorded skips the whole warning: name it only under incidentAhead.cornerNamed.",
  );
  engine.defineCond(
    "incidentAhead.cornerNamed",
    (ctx) => {
      const slug = cornerSlug(ctx, deps);

      return slug !== null && engine.recordedBases(CORNER_NAME_GROUP).has(slug);
    },
    "The incident is in a corner that is known, lies ahead of you and has a clip for its name in this voice. False on a track without corner data and for a car stopped before the next corner; give that branch a line that needs no name.",
  );
  engine.defineCond(
    "incidentAhead.multipleCars",
    (ctx) => (incidentData(ctx)?.carCount ?? 1) > 1,
    "Two or more cars are stopped or nearly stopped at the incident.",
  );
}

export function buildIncidentAheadContract(deps: IncidentAheadDeps): ScenarioContract {
  return {
    id: SCENARIO_ID,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: WEIGHT.SAFETY,
    interrupt: false,
    queueable: true,
    supersedeGroup: null,
    description:
      "A car stands still or crawls on the circuit, from three seconds to a kilometer or three corners ahead of you, once per incident and corner, before any yellow flag is out; never in the pit lane.",
    when: { event: "incidentAhead.raised" },
    speakGate: {
      description:
        "No yellow or caution flag is out, you are not in the pit lane, the session is not over for you, and the incident is still there, three seconds or more ahead, when the call comes to speak.",
      admit: (ctx) => incidentStillAhead(ctx, deps),
      // A warning the spotter cut is replayed only while it is still true.
      readmit: (ctx) => incidentStillAhead(ctx, deps),
    },
  };
}

export const SCENARIO_ID_TO_INCIDENT_AHEAD_ID: Record<string, IncidentAheadCalloutId> = {
  [SCENARIO_ID]: "incident-ahead",
};

export const INCIDENT_AHEAD_SCENARIO_IDS: readonly string[] = [SCENARIO_ID];

/**
 * The clip sources the script addresses directly, as a literal list: the
 * bundled voices must ship a clip for each and reference exactly this set. A
 * `(group, base)` a script addresses is published. The corner name is not a
 * source: it is the `incidentAhead.corner` var.
 */
export const INCIDENT_AHEAD_CLIP_SOURCES: readonly { group: "incident-ahead"; base: string }[] = [
  { group: "incident-ahead", base: "in-corner" },
  { group: "incident-ahead", base: "ahead" },
  { group: "incident-ahead", base: "multiple-cars" },
];
