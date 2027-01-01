/**
 * Imperative spotter engine — the Race Engineer's spoken side-awareness
 * family (issue #651; scripted since #1065). Like the radar engine it owns a
 * state machine over `RadarState` driven off the existing `radar.changed`
 * event, but unlike radar (which plays directly on `AudioChannel.Radar`) it
 * schedules every callout through the #652 interpreter via `engine.fire(...)`.
 *
 * The two contracts it fires carry no `when` — nothing on the bus triggers
 * them, this engine does, imperatively — and no sequence: what a fire says is
 * the active voice's `callouts.json` under the same ids
 * (`scenarios["pit-crew.spotter-call"]`, `…-info`), paired at `setScripts`
 * time, and the bundled script is the one step `{{spotterClip}}`. The var's
 * value is a `pool:spotter/<base>` reference this engine chooses per
 * transition (issue #1718), so WHICH line is said stays engine-driven while
 * the clip that says it is the pool store's pick, like every other line: a
 * pack may ship the bare `<base>.mp3`, `-NN` takes, or both, and a take is
 * consumed only when the fire is accepted. A pack rephrases around the call
 * (a lead-in, a beat) rather than re-recording the twenty-four terms, and the
 * var declares those twenty-four pools (`draws`, {@link SPOTTER_CLIP_DRAWS}),
 * each scoped to the contract that fires it, so the pack linter and the
 * first-party completeness test know them — and know a pack that scripts
 * only the call does not need the info lines.
 * `engine.fire(id)` resolves a contract through the same registration path
 * as a bus-triggered one: a voice whose script has no entry is silent for
 * it, a scripted one plays.
 *
 * Scheduling splits into two contracts (issue #867): every car-presence
 * transition call ("Car left", "Two cars right", "Three wide", the combined
 * swaps, the 2→1 de-escalation) fires through `pit-crew.spotter-call` at
 * `WEIGHT.PROXIMITY` — strictly above CRITICAL, so it cuts ANY in-flight
 * line; a missed proximity call is the most dangerous silence the engineer
 * can produce. The informational fires — "Clear." and the still-there
 * reminder loop — go through `pit-crew.spotter-info` at `WEIGHT.SAFETY`, so
 * they can never chop up a CRITICAL line (meatball, fuel-critical, start
 * gantry). The two carry DIFFERENT families ("spotter" vs "spotter-info") so
 * the same-family wholesale-replace rule — which runs before any weight
 * comparison — can never let a SAFETY info fire replace an in-flight
 * PROXIMITY call: a call cuts a playing info line via weight + interrupt,
 * an info fire arriving during a call clip simply drops (the reminder loop
 * retries a cadence later), and each scenario still replaces its own
 * in-flight fires via its family.
 *
 * While a car is alongside the engine holds an exclusive-focus floor
 * (`WEIGHT.SAFETY`) on `AudioBus.Voice` so routine chatter is held back while
 * safety-band callouts (flags) still break through — only while the active
 * voice's script has a body for the call (`engine.isScripted`), since a floor
 * protecting a call that will never be made would just mute everything else
 * — and runs a "still there" reminder loop (default 3 s, user-configurable
 * 1–10 s via the `spotterStillThereSeconds` global setting). It reads
 * `getTrackDirection()` to swap road (left/right) terminology for oval
 * (inside/outside) terminology.
 *
 * A call may wait for a line that is almost done (issue #1998), unless the
 * user has the spotter always cut in. What it says is settled when it starts:
 * the engine keeps what the driver was last told ({@link toldBeforeWaiting}),
 * and a change meanwhile takes the waiting call back and words a new one from
 * there. A car that came and went while it waited is not spoken of at all, and
 * the still-there reminder skips a beat rather than take the call's words.
 *
 * Two sim edges reach it on the bus (issue #1759). **A pause**
 * (`sim.pauseChanged → true`) freezes the still-there loop and the → clear
 * confirmation poll and keeps everything else: the state, the pending clear
 * with the poll time it had counted, and the focus floor, since the car is
 * still alongside on the frozen screen. Nothing fires while paused. The
 * resume restarts the loop, its first reminder one interval later, when the
 * state is not clear, and the poll where it stopped. **Leaving the live view**
 * (`sim.liveViewChanged → true`, a replay opened or the driver out of the car)
 * clears the spotter without a "Clear.": loop, poll and floor go, as at a
 * pit-road suppression. The translator publishes that edge before its
 * teardown's `radar.changed → clear`, which then finds the spotter clear and
 * says nothing.
 *
 * **A disconnect** (issue #1890) has no edge of its own: with no telemetry
 * there is no sim, so the spotter is suppressed, and the teardown's
 * `radar.changed → clear` says nothing. A clear still being confirmed ends at
 * the poll that finds no telemetry; one confirmed before the controller has
 * noticed the loss (up to 2 s) is still said, for a car that did leave.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import type { IEventBus, RadarState, SessionClass, SimEventOf } from "@iracedeck/event-bus";
import type { ILogger } from "@iracedeck/logger";
import type { TelemetryData } from "@iracedeck/sim-events-iracing";

import type { ScenarioContract } from "../../dsl.js";
import { NO_FRAME, poolRef, WEIGHT } from "../../dsl.js";
import { getScenarioEngine, type VarDraw } from "../../interpreter.js";
import { isUrgentLimiterLine } from "./pit-limiter.js";

export const SPOTTER_FOCUS_OWNER = "spotter";
export const SPOTTER_CALL_SCENARIO_ID = "pit-crew.spotter-call";
export const SPOTTER_INFO_SCENARIO_ID = "pit-crew.spotter-info";

/** "Still there" reminder cadence bounds (issue #651), user-configurable in the PI. */
export const SPOTTER_STILL_THERE_MIN_SECONDS = 1;
export const SPOTTER_STILL_THERE_MAX_SECONDS = 10;
export const SPOTTER_STILL_THERE_DEFAULT_SECONDS = 3;
export const SPOTTER_STILL_THERE_DEFAULT_MS = SPOTTER_STILL_THERE_DEFAULT_SECONDS * 1000;

/**
 * Coerce a raw global-settings value (seconds) to a clamped loop interval in
 * milliseconds. Plugins wire `getStillThereIntervalMs` to this against the live
 * `spotterStillThereSeconds` setting; a missing / NaN / out-of-range value falls
 * back to the default cadence.
 */
export function resolveStillThereIntervalMs(rawSeconds: unknown): number {
  const s = Number(rawSeconds);

  if (!Number.isFinite(s)) return SPOTTER_STILL_THERE_DEFAULT_MS;

  return Math.min(Math.max(s, SPOTTER_STILL_THERE_MIN_SECONDS), SPOTTER_STILL_THERE_MAX_SECONDS) * 1000;
}

/**
 * → clear confirmation buffer (issue #651). `CarLeftRight` flickers at the
 * lateral detection boundary, so announcing "clear" the instant it goes clear
 * stutters ("Cle…car right…clear"). Instead, on a → clear transition the engine
 * holds the call and polls the gap to the nearest car; "clear" only fires once
 * that gap has grown by {@link SPOTTER_CLEAR_BUFFER_METERS}, confirming the car
 * genuinely separated. {@link SPOTTER_CLEAR_FALLBACK_MS} is a safety net for the
 * rare case where a car steps sideways at a matched longitudinal position, so
 * the lap-distance gap never grows.
 */
export const SPOTTER_CLEAR_BUFFER_METERS = 0.5;
export const SPOTTER_CLEAR_POLL_MS = 200;
export const SPOTTER_CLEAR_FALLBACK_MS = 1500;

/**
 * The track's rotation direction as the spotter reads it (issue #651): a
 * left-going oval makes the left side "inside", a right-going oval reverses
 * it, and `"neutral"` — a road course, or unknown — keeps left/right.
 * Declared structurally (#1378), so the catalog names no translator enum for
 * it; the wiring converts the sim's own value.
 */
export type SpotterTrackDirection = "neutral" | "left" | "right";

/** Plugin-supplied accessors the engine consults live on every event/tick. */
export type SpotterDeps = {
  /**
   * Race Engineer master gate (`pitCrewRaceEngineerEnabled`). The spotter is a
   * Race Engineer callout family, not a standalone toggle — it rides the same
   * master as the flag / position / lap-time callouts.
   */
  getMasterEnabled: () => boolean;
  /** "Cars" opt-in (`calloutEnabledSpotterCars`) — every transition call. */
  getCarsEnabled: () => boolean;
  /** "Still there" opt-in (`calloutEnabledSpotterStillThere`) — the repeating loop. */
  getStillThereEnabled: () => boolean;
  /** Loop cadence in ms (`spotterStillThereSeconds` × 1000), read live each tick. */
  getStillThereIntervalMs: () => number;
  /** Road (left/right) vs oval (inside/outside) terminology. */
  getTrackDirection: () => SpotterTrackDirection;
  /**
   * Distance (m) to the nearest car on track, or `null` when unavailable. Drives
   * the → clear confirmation buffer: "clear" is held until this grows by
   * {@link SPOTTER_CLEAR_BUFFER_METERS}. Default `() => null` disables the buffer
   * (immediate clear), so tests and unwired callers keep the prior behavior.
   */
  getNearestCarGapMeters: () => number | null;
  /**
   * The latest telemetry tick, for the pit-road read (#1378); `null` before
   * the first tick and once the sim disconnects, when the spotter is silent
   * (#1890). Default `() => null`, the translator's own answer when it was
   * never initialised.
   */
  getLatestTelemetry: () => TelemetryData | null;
  /**
   * The classified session, for the Lone Qualify silence (#1378, #1587);
   * `null` when unavailable. Default `() => null`, the translator's own
   * answer when it was never initialised.
   */
  getSessionClass: () => SessionClass | null;
  /** "Spotter calls always cut in" (issue #1998): whether a call stops a line that is almost done. */
  getAlwaysCutsIn: () => boolean;
  logger?: ILogger;
};

/**
 * The transition-call contract — every car-presence transition fires through
 * it. The voice script's `{{spotterClip}}` step plays the pool reference the
 * engine stashed in `pendingSpotterClip` for this transition;
 * `focusOwner: "spotter"` lets the engine's own fires bypass the SAFETY floor
 * it holds while a car is alongside. Unframed (decision D1): no radio
 * open/close ticks. Since issue #1064 the engine applies the frame itself,
 * so it is the contract's `frame: NO_FRAME` (`"none"`) that enforces this
 * now — on the informational sibling below too. No `when`: only this
 * engine's `fire()` ever triggers it.
 *
 * `WEIGHT.PROXIMITY` + `interrupt: true` (issue #867): a proximity transition
 * must always be heard immediately, cutting even an in-flight CRITICAL line.
 * `queueable: false` stays — a stale proximity call must never replay late;
 * the guarantee comes from winning the bus now.
 *
 * `passes: ["quiet"]` on both contracts (issue #1996): a car alongside is
 * called even while the sim's own spotter reads out a damage report.
 */
const SPOTTER_CALL_CONTRACT: ScenarioContract = {
  id: SPOTTER_CALL_SCENARIO_ID,
  channel: AudioChannel.Voice,
  bus: AudioBus.Voice,
  weight: WEIGHT.PROXIMITY,
  interrupt: true,
  cutsAtOnce: () => deps.getAlwaysCutsIn(),
  queueable: false,
  family: "spotter",
  focusOwner: SPOTTER_FOCUS_OWNER,
  passes: ["quiet"],
  frame: NO_FRAME,
  description:
    "The cars alongside you change — one arrives, a second joins it, one of two drops away, or they swap sides — in any session but Lone Qualify, while you are not on pit road.",
};

/**
 * The informational sibling (issue #867): "Clear." and the still-there
 * reminder loop. Identical shape but `WEIGHT.SAFETY` — informational lines
 * must never chop up a CRITICAL call (meatball, fuel-critical, the start
 * gantry), and the 1–10 s reminder cadence would do exactly that at
 * PROXIMITY. Deliberately NOT in `family: "spotter"`: same-family preemption
 * replaces the in-flight family-mate regardless of weight, so sharing the
 * call scenario's family would let a reminder tick chop a still-playing
 * transition call — the exact "always heard" inversion the review of #867
 * flagged. With its own `family: "spotter-info"` the call still cuts a
 * playing info line (PROXIMITY > SAFETY + interrupt), info fires still
 * replace each other ("Clear." over a playing reminder), and an info fire
 * arriving during a call clip drops harmlessly (the loop retries next tick).
 */
const SPOTTER_INFO_CONTRACT: ScenarioContract = {
  id: SPOTTER_INFO_SCENARIO_ID,
  channel: AudioChannel.Voice,
  bus: AudioBus.Voice,
  weight: WEIGHT.SAFETY,
  interrupt: true,
  cutsAtOnce: () => deps.getAlwaysCutsIn(),
  queueable: false,
  family: "spotter-info",
  focusOwner: SPOTTER_FOCUS_OWNER,
  passes: ["quiet"],
  frame: NO_FRAME,
  description:
    "The last car alongside has truly separated after the radar reads clear, or a car is still alongside when the reminder interval (default three seconds) is due; never in Lone Qualify or on pit road.",
};

/**
 * Both spotter contracts, in registration order — the transition call and
 * the informational sibling. Exported so the catalog's completeness tests
 * can pair them with the bundled script; the engine registers them itself
 * in {@link registerSpotterEngine}.
 */
export const SPOTTER_CONTRACTS: readonly ScenarioContract[] = [SPOTTER_CALL_CONTRACT, SPOTTER_INFO_CONTRACT];

export const SPOTTER_SCENARIO_IDS: readonly string[] = SPOTTER_CONTRACTS.map((c) => c.id);

// ─── Clip catalog: bases of the `spotter` group (issue #1718) ────────────────
//
// The engine names a LINE (a base); the pool store picks the clip for it from
// the active voice's manifest — the bare `<base>.mp3` and every `<base>-NN.mp3`
// take — at fire time, consuming the take only when the fire is accepted.

/** The voice clip group every spotter line lives in. */
const SPOTTER_GROUP = "spotter";

/** Spoken side term per physical side, given the track rotation direction. */
type SpokenTerm = "left" | "right" | "inside" | "outside";

const THREE_WIDE = "three-wide";

/** "Clear." — one line; variety comes from takes of `spotter/clear`. */
const CLEAR = "clear";

/**
 * The still-there reminder's two LINES ("Still there." / "Hold your line."),
 * which a pack may record separately. The engine alternates between the
 * bases with no repeat; the take within a base is the pool store's pick.
 */
const STILL_THERE_BASES: readonly string[] = ["still-there", "hold-your-line"];

/** The pool reference the `spotterClip` var hands the script for a base. */
function spotterRef(base: string): string {
  return poolRef(SPOTTER_GROUP, base);
}

// ─── Module state ────────────────────────────────────────────────────────────

type BasePick = { readonly bases: readonly string[]; lastIndex: number };

let state: RadarState = "clear";
let loopTimer: ReturnType<typeof setTimeout> | null = null;
let clearPollTimer: ReturnType<typeof setTimeout> | null = null;
/** In-flight → clear confirmation: the gap baseline + elapsed poll time. */
let pendingClear: { baselineGap: number; elapsedMs: number } | null = null;
let registeredBus: IEventBus | null = null;
/** The `pool:spotter/<base>` reference the next fire's `{{spotterClip}}` resolves to. */
let pendingSpotterClip = "";
/**
 * What the driver had been told when the call now waiting for a line to end
 * was made (issue #1998). Means nothing once that call has started or gone,
 * which only the scenario engine knows: read it through {@link takeBackWaiting}.
 */
let toldBeforeWaiting: RadarState = "clear";
const stillTherePick: BasePick = { bases: STILL_THERE_BASES, lastIndex: -1 };
/**
 * The sim's clock has stopped (issue #1759), from `sim.pauseChanged` alone:
 * the two timers are frozen and no line fires while it is set.
 */
let simPaused = false;

/** Permissive defaults until a plugin wires real accessors via registerSpotterEngine. */
const DEFAULT_DEPS: SpotterDeps = {
  getMasterEnabled: () => true,
  getCarsEnabled: () => true,
  getStillThereEnabled: () => true,
  getStillThereIntervalMs: () => SPOTTER_STILL_THERE_DEFAULT_MS,
  getTrackDirection: () => "neutral",
  getNearestCarGapMeters: () => null,
  getLatestTelemetry: () => null,
  getSessionClass: () => null,
  getAlwaysCutsIn: () => false,
};

let deps: SpotterDeps = DEFAULT_DEPS;

// ─── Per-side car counts ─────────────────────────────────────────────────────

type Side = "left" | "right";
type Counts = { left: number; right: number };

function counts(s: RadarState): Counts {
  switch (s) {
    case "left":
      return { left: 1, right: 0 };
    case "right":
      return { left: 0, right: 1 };
    case "both":
      return { left: 1, right: 1 };
    case "two-left":
      return { left: 2, right: 0 };
    case "two-right":
      return { left: 0, right: 2 };
    case "clear":
    default:
      return { left: 0, right: 0 };
  }
}

/** Map a physical side to its spoken term given the track rotation direction. */
function termFor(side: Side, dir: SpotterTrackDirection): SpokenTerm {
  if (dir === "left") return side === "left" ? "inside" : "outside";

  if (dir === "right") return side === "left" ? "outside" : "inside";

  // Neutral / unknown (road course): physical side is the spoken side.
  return side;
}

/**
 * Level line for one side: `car-<term>` (1 car), `two-cars-<term>` (2 cars),
 * or `one-car-<term>` (de-escalation 2→1). `<term> = termFor(side, dir)`.
 * Returns the base; the fire wraps it in its pool reference.
 */
function levelClip(side: Side, count: number, dir: SpotterTrackDirection, oneCar = false): string {
  const term = termFor(side, dir);

  if (oneCar) return `one-car-${term}`;

  if (count === 2) return `two-cars-${term}`;

  return `car-${term}`;
}

/**
 * Combined de-escalation/swap line carrying both cues in one clip:
 * `clear-<termCleared>-{car|two-cars}-<termRemaining>`. Returns the base.
 */
function combinedClip(
  clearedSide: Side,
  remainingSide: Side,
  remainingCount: number,
  dir: SpotterTrackDirection,
): string {
  const termCleared = termFor(clearedSide, dir);
  const termRemaining = termFor(remainingSide, dir);
  const word = remainingCount === 2 ? "two-cars" : "car";

  return `clear-${termCleared}-${word}-${termRemaining}`;
}

const SIDES: readonly Side[] = ["left", "right"];
const DIRECTIONS: readonly SpotterTrackDirection[] = ["neutral", "left", "right"];

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Every base the engine fires through the CALL contract
 * (`pit-crew.spotter-call`, {@link fireCallClip}), DERIVED by running the
 * naming functions over every input they can receive — each side and count
 * through {@link levelClip} with and without the de-escalation flag, each
 * cleared/remaining pair (always opposite sides) and remaining count through
 * {@link combinedClip}, for every {@link SpotterTrackDirection} — plus
 * three-wide. Deduped and sorted by code point. Derived rather than written
 * out so it cannot drift from what a transition says.
 */
export const SPOTTER_CALL_BASES: readonly string[] = (() => {
  const bases = new Set<string>([THREE_WIDE]);

  for (const dir of DIRECTIONS) {
    for (const side of SIDES) {
      const other: Side = side === "left" ? "right" : "left";

      for (const count of [1, 2]) {
        bases.add(levelClip(side, count, dir));
        bases.add(levelClip(side, count, dir, true));
        bases.add(combinedClip(other, side, count, dir));
      }
    }
  }

  return [...bases].sort(byCodePoint);
})();

/**
 * Every base the engine fires through the INFO contract
 * (`pit-crew.spotter-info`, {@link fireInfoClip}): the clear and both
 * still-there lines, sorted by code point. Read from the same constants the
 * fires use.
 */
export const SPOTTER_INFO_BASES: readonly string[] = [CLEAR, ...STILL_THERE_BASES].sort(byCodePoint);

/**
 * Every base the engine can name (issue #1718): the call and info bases
 * together, sorted by code point — the twenty-four lines the default voice
 * ships. The `spotterClip` var declares them as its `draws`, each scoped to
 * the contract that fires it, which is what the pack linter and the
 * first-party completeness test read: a pack that scripts only the call is
 * not asked for "Clear.".
 */
export const SPOTTER_CLIP_BASES: readonly string[] = [...SPOTTER_CALL_BASES, ...SPOTTER_INFO_BASES].sort(byCodePoint);

/** The `draws` the `spotterClip` var declares: every base, scoped to the contract that fires it (#1718). */
export const SPOTTER_CLIP_DRAWS: readonly VarDraw[] = SPOTTER_CLIP_BASES.map((base) => ({
  group: SPOTTER_GROUP,
  base,
  contracts: [SPOTTER_INFO_BASES.includes(base) ? SPOTTER_INFO_SCENARIO_ID : SPOTTER_CALL_SCENARIO_ID],
}));

// ─── Engine-owned no-repeat line pick ────────────────────────────────────────
//
// Only the still-there reminder has a choice of LINE; the take within a line is
// the pool store's no-repeat pick at fire time.

function pickNoRepeat(pick: BasePick): string {
  let idx = Math.floor(Math.random() * pick.bases.length);

  if (idx === pick.lastIndex && pick.bases.length > 1) idx = (idx + 1) % pick.bases.length;

  pick.lastIndex = idx;

  return pick.bases[idx];
}

// ─── Firing + focus + loop ───────────────────────────────────────────────────

/**
 * A paused sim fires nothing (issue #1759). The scheduler refuses every fire
 * while paused too; this engine keeps its own flag rather than lean on that.
 */
function refusedWhilePaused(base: string): boolean {
  if (simPaused) deps.logger?.debug(`Spotter line ${base} skipped: the sim is paused`);

  return simPaused;
}

/** Fire a car-presence transition call at PROXIMITY — always heard, cuts anything (#867). */
function fireCallClip(base: string): void {
  if (refusedWhilePaused(base)) return;

  pendingSpotterClip = spotterRef(base);
  getScenarioEngine().fire(SPOTTER_CALL_SCENARIO_ID);
}

/** Fire an informational line ("Clear.", still-there) at SAFETY — never cuts a CRITICAL line. */
function fireInfoClip(base: string): void {
  if (refusedWhilePaused(base)) return;

  pendingSpotterClip = spotterRef(base);
  getScenarioEngine().fire(SPOTTER_INFO_SCENARIO_ID);
}

/** Whether the spotter is saying a car-presence call right now. */
function saysCall(): boolean {
  return getScenarioEngine().playingOn(AudioBus.Voice) === SPOTTER_CALL_SCENARIO_ID;
}

/** The spotter's own call waiting for a line to end (issue #1998), or `null`. */
function waitingSpotterCall(): string | null {
  const id = getScenarioEngine().waitingForLineEnd(AudioBus.Voice);

  return id !== null && SPOTTER_SCENARIO_IDS.includes(id) ? id : null;
}

/**
 * Take back the spotter's waiting call, if it has one. Returns what the
 * driver has actually been told: `current` when nothing was waiting.
 */
function takeBackWaiting(current: RadarState): RadarState {
  const id = waitingSpotterCall();

  return id !== null && getScenarioEngine().withdraw(AudioBus.Voice, id) ? toldBeforeWaiting : current;
}

// Re-assert the focus floor on every non-clear transition rather than caching a
// local "held" flag: the interpreter's stopAll() (Race Engineer master toggled
// off, issue #587) clears the bus focus WITHOUT notifying this engine, so a
// cached flag would desync and the floor would never be restored while a car is
// still alongside. acquireFocus is idempotent and releaseFocus is a no-op when
// another owner holds the bus, so re-asserting/releasing unconditionally is safe
// and keeps the engine and the interpreter in sync.
//
// Only for a call the active voice will actually make (issue #1065). The floor
// keeps chatter from talking over the proximity call this engine is about to
// fire; a pack whose script omits the spotter is silent for it — a pack is
// never punished for what it does not say — and with no call to protect, the
// floor would only mute every lower-weight callout for as long as a car is
// alongside. So the same transition that would raise it lets it go instead,
// which also drops a floor raised under a voice that scripted the spotter
// before a rescan or a voice change took the entry away mid-episode.
function acquireFocus(): void {
  if (!getScenarioEngine().isScripted(SPOTTER_CALL_SCENARIO_ID)) {
    releaseFocus();

    return;
  }

  getScenarioEngine().acquireFocus(AudioBus.Voice, SPOTTER_FOCUS_OWNER, WEIGHT.SAFETY);
}

function releaseFocus(): void {
  getScenarioEngine().releaseFocus(AudioBus.Voice, SPOTTER_FOCUS_OWNER);
}

function resetLoopTimer(): void {
  if (loopTimer !== null) {
    clearTimeout(loopTimer);
    loopTimer = null;
  }
}

/** Live loop cadence in ms; falls back to the default for a degenerate value. */
function loopIntervalMs(): number {
  const ms = deps.getStillThereIntervalMs();

  return Number.isFinite(ms) && ms > 0 ? ms : SPOTTER_STILL_THERE_DEFAULT_MS;
}

/** (Re)start the still-there loop, its first reminder one interval away; frozen while paused (#1759). */
function startLoop(): void {
  resetLoopTimer();

  if (simPaused) return;

  loopTimer = setTimeout(tick, loopIntervalMs());
}

/** Live suppression: master off, both opt-ins off, no sim connected (#1890), on pit road, or Lone Qualify. */
function suppressed(): boolean {
  return (
    !deps.getMasterEnabled() ||
    !spotterActive() ||
    deps.getLatestTelemetry() === null ||
    deps.getSessionClass()?.soloQualifying === true ||
    isOnPitRoad()
  );
}

function tick(): void {
  // Master can drop mid-loop, or the driver can enter the pits / a lone-qualify
  // session without a fresh radar.changed — re-check live and tear down loudly,
  // else the reminder keeps speaking on pit road when the relative position
  // hasn't changed (no event would drive forceClear).
  if (suppressed()) {
    forceClear();

    return;
  }

  // The "still there" opt-in is read live: when off, keep the loop scheduled but
  // fire nothing, so re-enabling mid-session resumes the reminder. Also hold the
  // reminder while a → clear is being confirmed (pendingClear), so a short
  // cadence can't speak "still there" moments before the buffered "clear".
  // And while a limiter line plays (#2157): it is the heavier of the two and
  // would cut that line again at every interval, so it could never be heard
  // whole at a pit entry with a car alongside. The next interval says it.
  // Nor while a call of its own waits for a line to end (#1998): both take
  // their words from the one var.
  if (
    pendingClear === null &&
    deps.getStillThereEnabled() &&
    !isUrgentLimiterLine(getScenarioEngine().playingOn(AudioBus.Voice)) &&
    waitingSpotterCall() === null
  ) {
    toldBeforeWaiting = state;
    fireInfoClip(pickNoRepeat(stillTherePick));
  }

  loopTimer = setTimeout(tick, loopIntervalMs());
}

/** Master off / sim gone / pit road / Lone Qualify: tear everything down, no clip. */
function forceClear(): void {
  takeBackWaiting(state);
  abandonPendingClear();
  resetLoopTimer();
  releaseFocus();
  state = "clear";
}

// ─── → clear confirmation buffer ──────────────────────────────────────────────

function stopClearPoll(): void {
  if (clearPollTimer !== null) {
    clearTimeout(clearPollTimer);
    clearPollTimer = null;
  }
}

/** Abandon an in-flight → clear confirmation (a car is back, or we're tearing down). */
function abandonPendingClear(): void {
  pendingClear = null;
  stopClearPoll();
}

/** Confirm the buffered clear: announce it, release focus, settle to "clear". */
function confirmClear(): void {
  abandonPendingClear();
  handleTransition(state, "clear", deps.getTrackDirection());
  state = "clear";
}

function clearPollTick(): void {
  if (pendingClear === null) return;

  // Re-check suppression live — the driver can pit / a session can flip while we wait.
  if (suppressed()) {
    forceClear();

    return;
  }

  pendingClear.elapsedMs += SPOTTER_CLEAR_POLL_MS;

  const gap = deps.getNearestCarGapMeters();

  // "Clear." can't cut the spotter's own call, and would be lost (#1998: a
  // call that waited for a line starts later, so a quick pass ends during it).
  if (saysCall()) {
    startClearPoll();

    return;
  }

  const grewEnough = gap !== null && gap >= pendingClear.baselineGap + SPOTTER_CLEAR_BUFFER_METERS;

  // Confirm when the nearest car has pulled SPOTTER_CLEAR_BUFFER_METERS clear, the
  // distance data drops out, or the fallback elapses (sideways separation that
  // never grows the lap-distance gap).
  if (grewEnough || gap === null || pendingClear.elapsedMs >= SPOTTER_CLEAR_FALLBACK_MS) {
    confirmClear();

    return;
  }

  startClearPoll();
}

/**
 * Enter the → clear confirmation buffer: keep the alongside state + loop + focus,
 * and poll the nearest-car gap until it grows by {@link SPOTTER_CLEAR_BUFFER_METERS}.
 * With no distance data the buffer is skipped — "clear" fires now, or once the
 * spotter's own call has been said.
 */
function beginPendingClear(): void {
  const baseline = deps.getNearestCarGapMeters();

  if (baseline === null && !saysCall()) {
    handleTransition(state, "clear", deps.getTrackDirection());
    state = "clear";

    return;
  }

  abandonPendingClear();
  pendingClear = { baselineGap: baseline ?? 0, elapsedMs: 0 };
  startClearPoll();
}

/** Schedule the next → clear poll; frozen while paused, the resume schedules it (#1759). */
function startClearPoll(): void {
  stopClearPoll();

  if (simPaused) return;

  clearPollTimer = setTimeout(clearPollTick, SPOTTER_CLEAR_POLL_MS);
}

// ─── State machine ───────────────────────────────────────────────────────────

/**
 * The cars alongside changed from `oldState`, as last acted on, to `newState`.
 * The words go by what the driver was told, which is older while a call waits.
 */
function handleTransition(oldState: RadarState, newState: RadarState, dir: SpotterTrackDirection): void {
  resetLoopTimer();

  const told = takeBackWaiting(oldState);
  toldBeforeWaiting = told;
  const carsEnabled = deps.getCarsEnabled() && told !== newState;

  if (newState === "clear") {
    if (carsEnabled) fireInfoClip(CLEAR);

    releaseFocus();

    return;
  }

  acquireFocus();

  if (newState === "both") {
    if (carsEnabled) fireCallClip(THREE_WIDE);

    startLoop();

    return;
  }

  // new is one-sided (left / right / two-left / two-right).
  const newCounts = counts(newState);
  const occupied: Side = newCounts.left > 0 ? "left" : "right";
  const other: Side = occupied === "left" ? "right" : "left";
  const n = newCounts[occupied]; // 1 or 2
  const old = counts(told);

  if (carsEnabled) {
    if (old[other] > 0) {
      // Other side just cleared while occupied keeps car(s) → combined clip.
      fireCallClip(combinedClip(other, occupied, n, dir));
    } else if (old[occupied] === 0) {
      // 0 → 1 car / 0 → 2 two-cars.
      fireCallClip(levelClip(occupied, n, dir));
    } else if (n > old[occupied]) {
      // 1 → 2 two-cars escalation (n is 2 here; pass it rather than a literal).
      fireCallClip(levelClip(occupied, n, dir));
    } else {
      // 2 → 1 de-escalation: "One car <side>."
      fireCallClip(levelClip(occupied, 1, dir, true));
    }
  }

  startLoop();
}

function isOnPitRoad(): boolean {
  const telemetry = deps.getLatestTelemetry();

  return telemetry?.OnPitRoad === true;
}

/**
 * The spotter is active only when at least one of its callout opt-ins is on.
 * With neither enabled it would never speak, so the engine stays fully clear
 * (no focus floor, no loop) rather than silently holding back other chatter.
 */
function spotterActive(): boolean {
  return deps.getCarsEnabled() || deps.getStillThereEnabled();
}

function handleRadarChanged(ev: SimEventOf<"radar.changed">): void {
  // Gated live by the Race Engineer master + the spotter opt-ins (the spotter is
  // a Race Engineer callout family) and suppressed on pit road / Lone Qualify —
  // `radar.changed` is NOT pre-suppressed for those (diffRadar emits raw
  // CarLeftRight transitions), so the guard is required here, not just defensive.
  if (suppressed()) {
    forceClear();

    return;
  }

  const to = ev.data.to;

  if (pendingClear !== null) {
    // We're confirming a buffered clear. `radar.changed` only fires on change, so
    // any event here means CarLeftRight left "clear" — the car is back / the
    // proximity changed. Abandon the pending clear (the still-there loop kept
    // running throughout, so a flicker back to the same side says nothing).
    abandonPendingClear();

    if (to === state) return;

    handleTransition(state, to, deps.getTrackDirection());
    state = to;

    return;
  }

  if (to === state) return;

  if (to === "clear") {
    // A call about these cars that is still waiting is not made (#1998).
    state = takeBackWaiting(state);

    if (state === "clear") {
      deps.logger?.debug("Spotter: the cars were gone before the line in their way had ended");
      resetLoopTimer();
      releaseFocus();

      return;
    }

    // Don't announce "clear" the instant CarLeftRight flickers clear — buffer it
    // until the car has actually pulled away (anti-stutter, issue #651).
    beginPendingClear();

    return;
  }

  handleTransition(state, to, deps.getTrackDirection());
  state = to;
}

// ─── Sim edges (issue #1759) ─────────────────────────────────────────────────

/**
 * `sim.pauseChanged`. The pause freezes both timers and keeps the state, the
 * pending clear (its `elapsedMs` is the poll time counted, so it resumes where
 * it stopped) and the focus floor. The resume restarts the loop when a car is
 * alongside, its first reminder one interval away, and the poll when a clear
 * was pending; each re-checks the live suppression when it runs.
 */
function handlePauseChanged(ev: SimEventOf<"sim.pauseChanged">): void {
  if (ev.data.to === simPaused) return;

  simPaused = ev.data.to;

  if (simPaused) {
    resetLoopTimer();
    stopClearPoll();

    return;
  }

  if (pendingClear !== null) startClearPoll();

  if (state !== "clear") startLoop();
}

/**
 * `sim.liveViewChanged`. Leaving the live view clears the spotter without a
 * "Clear." call, as a pit-road suppression does; the teardown's
 * `radar.changed → clear` that follows then finds it clear. The return does
 * nothing: the next `radar.changed` starts afresh.
 */
function handleLiveViewChanged(ev: SimEventOf<"sim.liveViewChanged">): void {
  if (!ev.data.to) return;

  if (state !== "clear" || pendingClear !== null) {
    deps.logger?.debug("Spotter cleared without a call: the live view was left");
  }

  forceClear();
}

// ─── Public surface ──────────────────────────────────────────────────────────

/**
 * Define the spotter var + scenario and subscribe the engine to the event
 * bus. Idempotent as long as every call passes the same bus instance —
 * re-registering with a different bus would leave the handler attached to the
 * original one and silently break spotter events, so we throw loudly instead.
 * Invoked once from `registerPitCrew(bus, …)`, which runs after
 * `initializeAudioScenarios`, so `getScenarioEngine()` is available.
 */
export function registerSpotterEngine(bus: IEventBus, nextDeps: SpotterDeps): void {
  if (registeredBus !== null) {
    if (registeredBus !== bus) {
      throw new Error(
        "registerSpotterEngine called with a different event bus than the initial registration. All callers must share the same bus instance.",
      );
    }

    // Same-bus re-registration just refreshes the live accessors — only mutate
    // state after the guard so a rejected (different-bus) call leaves it intact.
    deps = nextDeps;

    return;
  }

  deps = nextDeps;
  const engine = getScenarioEngine();
  // The vocabulary before the contracts, so the first `setScripts` compile
  // sees it (issue #1065). The engine stashes the pool reference for the
  // transition it is about to fire; the var hands it to whichever contract
  // fires, unchanged. `draws` declares every pool it can name, each for the
  // contract that fires it (#1718).
  engine.defineVar(
    "spotterClip",
    () => pendingSpotterClip,
    'The spotter call for the car-presence change that just happened, drawn from the spotter group: "Car left", "Two cars right", "Three wide", the combined swaps ("Clear right, car left"), the 2-to-1 de-escalation, "Clear", and the still-there reminders — inside/outside terms on an oval. Chosen by the spotter engine per transition and read when it fires, so it is the whole call.',
    { draws: SPOTTER_CLIP_DRAWS },
  );

  for (const contract of SPOTTER_CONTRACTS) engine.defineContract(contract);

  registeredBus = bus;
  bus.subscribe("radar.changed", handleRadarChanged);
  bus.subscribe("sim.pauseChanged", handlePauseChanged);
  bus.subscribe("sim.liveViewChanged", handleLiveViewChanged);
}

/** @internal Exported for test isolation only. */
export function _resetSpotterEngine(): void {
  resetLoopTimer();
  abandonPendingClear();
  state = "clear";
  registeredBus = null;
  pendingSpotterClip = "";
  toldBeforeWaiting = "clear";
  stillTherePick.lastIndex = -1;
  simPaused = false;
  deps = DEFAULT_DEPS;
}

/**
 * This file's module state, for the Telemetry Snapshot (issue #1387). A pure
 * read, and safe before `registerSpotterEngine`. The two timers are reported
 * as `looping` (the still-there reminder) and `clearPolling` (the → clear
 * confirmation), the bus as `registered`, the next fire's
 * `pool:spotter/<base>` reference as `pendingSpotterClip`, and the still-there
 * line pick by its last index alone (the take within a line is the pool
 * store's); `deps` is closures and is left out. The focus floor the spotter
 * holds is the engine's to report (`describeState`). `simPaused` is this
 * engine's own view of `sim.pauseChanged` (issue #1759).
 */
export function readSpotterDebugState(): {
  registered: boolean;
  state: RadarState;
  looping: boolean;
  clearPolling: boolean;
  pendingClear: { baselineGap: number; elapsedMs: number } | null;
  pendingSpotterClip: string;
  stillTherePick: { lastIndex: number };
  simPaused: boolean;
} {
  return {
    registered: registeredBus !== null,
    state,
    looping: loopTimer !== null,
    clearPolling: clearPollTimer !== null,
    pendingClear,
    pendingSpotterClip,
    stillTherePick: { lastIndex: stillTherePick.lastIndex },
    simPaused,
  };
}
