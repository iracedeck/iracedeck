/**
 * iRacing SDK car-capability detection.
 *
 * iRacing only exposes a driver-control (`dc*`) telemetry field when the car actually
 * has that control, so the *presence* of a field — not its value — signals whether the
 * car has the feature. These pure helpers wrap that field-presence check so consumers
 * (actions, audio-scenarios, tests) can ask "does this car have X?" consistently.
 */
import { EngineWarnings, Flags, SessionState, type TelemetryData, TrkLoc } from "@iracedeck/iracing-native";

import { YELLOW_FLAGS } from "./flag-utils.js";
import { isReplayOnlySession } from "./session-utils.js";
import { hasAnyFlag } from "./utils.js";

/**
 * Check whether the current car has a pit speed limiter.
 *
 * iRacing only exposes `dcPitSpeedLimiterToggle` on cars equipped with a limiter, so
 * the field's presence is the capability signal (its boolean value is the on/off state).
 *
 * @param t - The latest telemetry snapshot, or null when no telemetry is available
 * @returns true if the car has a pit limiter, false otherwise (including for null)
 *
 * @example
 * if (!hasPitLimiter(getLatestTelemetry())) {
 *     // skip pit-limiter callouts / grey out the limiter button
 * }
 */
export function hasPitLimiter(t: TelemetryData | null): boolean {
  return t?.dcPitSpeedLimiterToggle !== undefined;
}

/**
 * Check whether the pit speed limiter is engaged — actually limiting the car.
 *
 * Reads the `EngineWarnings.PitSpeedLimiter` bit. It is the one read of the engaged
 * state, and every limiter reader calls it rather than testing the bit inline: the
 * translator's limiter diff (`limiter.missing` / `limiter.dropped`), its toggle diff
 * (the limiter-on beep), its pit-speeding and pit-readback diffs, the Car Control
 * key, and the Race Engineer's two delayed limiter re-checks.
 * `dcPitSpeedLimiterToggle`'s VALUE is not that state — it is the driver control, which
 * can disagree with the bit (iRacing's pit-limiter helper may engage the limiter on
 * its own), and a reader of it fires on a state the others never saw (issue #1548).
 * The toggle's PRESENCE stays the capability signal: see {@link hasPitLimiter}.
 *
 * @param t - The latest telemetry snapshot, or null when no telemetry is available
 * @returns true if the limiter bit is set, false otherwise (including for null
 *   telemetry or a snapshot without `EngineWarnings`)
 *
 * @example
 * if (hasPitLimiter(t) && isPitLimiterEngaged(t) && t?.OnPitRoad !== true) {
 *     // the limiter is still on out on the track
 * }
 */
export function isPitLimiterEngaged(t: TelemetryData | null): boolean {
  return ((t?.EngineWarnings ?? 0) & EngineWarnings.PitSpeedLimiter) !== 0;
}

/**
 * Check whether the current car has a tear-off visor (typically open-cockpit cars).
 *
 * iRacing only exposes `dcTearOffVisor` on cars with a visor. Visor and wipers are
 * mutually exclusive per car, so {@link hasVisor} and {@link hasWipers} are complementary.
 *
 * @param t - The latest telemetry snapshot, or null when no telemetry is available
 * @returns true if the car has a tear-off visor, false otherwise (including for null)
 */
export function hasVisor(t: TelemetryData | null): boolean {
  return t?.dcTearOffVisor !== undefined;
}

/**
 * Check whether the current car has windshield wipers (typically closed-cockpit cars).
 *
 * iRacing exposes either `dcToggleWindshieldWipers` (on/off) or `dcTriggerWindshieldWipers`
 * (momentary) on cars with wipers; presence of either signals the capability. Wipers and
 * a tear-off visor are mutually exclusive per car, so {@link hasWipers} and {@link hasVisor}
 * are complementary.
 *
 * @param t - The latest telemetry snapshot, or null when no telemetry is available
 * @returns true if the car has windshield wipers, false otherwise (including for null)
 */
export function hasWipers(t: TelemetryData | null): boolean {
  return t?.dcToggleWindshieldWipers !== undefined || t?.dcTriggerWindshieldWipers !== undefined;
}

/**
 * The finest unit the current car's pit crew can change tires in:
 * `"corner"` (any single tire), `"side"` (left or right pair) or `"all"`
 * (all four at once).
 */
export type TireChangeGranularity = "corner" | "side" | "all";

/**
 * Detect the current car's tire-change granularity (#954).
 *
 * iRacing publishes only the `dp*TireChange` fields that match what the car's
 * pit crew can do: the four corner fields (`dpLFTireChange` …), the two side
 * fields (`dpLTireChange` / `dpRTireChange`) or the single `dpTireChange`. The
 * fields' presence is the capability; their values are never read.
 *
 * The FINEST level any present field implies wins, so an unexpected mix (a
 * corner field beside `dpTireChange`, say) resolves to the finer level: that
 * way a wrong reading only fails to expand a request, which is what the sim
 * received before, rather than changing tires the user did not ask for.
 *
 * @param t - The latest telemetry snapshot, or null when unavailable
 * @returns the granularity, or null when disconnected or when the car publishes none of the fields
 */
export function getTireChangeGranularity(t: TelemetryData | null | undefined): TireChangeGranularity | null {
  if (!t) return null;

  if (
    t.dpLFTireChange !== undefined ||
    t.dpRFTireChange !== undefined ||
    t.dpLRTireChange !== undefined ||
    t.dpRRTireChange !== undefined
  ) {
    return "corner";
  }

  if (t.dpLTireChange !== undefined || t.dpRTireChange !== undefined) return "side";

  if (t.dpTireChange !== undefined) return "all";

  return null;
}

/**
 * Whether the session is in a PRE-GREEN phase — the grid / warmup / formation
 * (parade) lap before the green flag, plus `Invalid` (telemetry settling /
 * unknown). During these phases neither iRacing's live-standings position
 * fields (`PlayerCarPosition` / `CarIdxPosition`) nor the lap-distance-derived
 * running order are meaningful: on a rolling-start formation lap the whole
 * field reads `0` until cars cross the start/finish line. Callers use this to
 * suppress position-change callouts and to show the qualifying grid slot
 * instead of a churning/zero live position (issue #647).
 *
 * Defined as the EXPLICIT set of pre-racing states, NOT `!== Racing`:
 *   - a missing `SessionState` yields `false` (back-compat — callers/tests that
 *     don't supply it keep their prior behavior), and
 *   - the post-racing states (`Checkered` / `CoolDown`) are not pre-green, so
 *     legitimate late-race passes are never suppressed.
 *
 * NOTE: this is distinct from the translator's fresh-connect race-start gate,
 * which deliberately treats `Invalid` as "telemetry still settling, keep
 * waiting" rather than pre-green (issue #604) — that gate is a separate 3-state
 * predicate and intentionally does not use this helper.
 *
 * @param t - The latest telemetry snapshot, or null when unavailable
 * @returns true during Invalid / GetInCar / Warmup / ParadeLaps; false otherwise
 */
export function isPreGreen(t: TelemetryData | null | undefined): boolean {
  const state = t?.SessionState;

  return (
    state === SessionState.Invalid ||
    state === SessionState.GetInCar ||
    state === SessionState.Warmup ||
    state === SessionState.ParadeLaps
  );
}

/**
 * Whether the driver is genuinely live in their own car on track — i.e. driving,
 * not watching a replay, spectating, or sitting in the session menu / on the
 * grid out of the car (where iRacing reports `IsReplayPlaying: true` and/or
 * `IsOnTrack: false`). Mirrors the translator's `driver.firstOnTrack` gate.
 *
 * Race-engineer callouts that only make sense to a driver in the car (start
 * lights, the race-formation flags) gate on this so they stay silent while the
 * user is out of the car at the grid / in a replay.
 *
 * @param t - The latest telemetry snapshot, or null when unavailable
 * @returns true only when `IsOnTrack` is true and `IsReplayPlaying` is not true
 */
export function isLiveOnTrack(t: TelemetryData | null | undefined): boolean {
  return t?.IsOnTrack === true && t?.IsReplayPlaying !== true;
}

/**
 * Whether the player's car is in its pit stall — the one reading of that fact
 * every consumer shares (issue #1742), so no two of them can disagree on a tick.
 *
 * `PlayerCarInPitStall` decides whenever the tick sends it as a boolean. Only a
 * tick without it falls back to `PlayerTrackSurface === TrkLoc.InPitStall`.
 * With the flag sent `false` the surface is deliberately not read: it can still
 * say `InPitStall` for up to 0.7 s after the car has driven out of its box
 * (and rises 0.9–1.5 s before the flag on the way in), measured over the
 * 2026-10-03 captures, all on pit road below 5 m/s.
 *
 * **The fallback is unconfirmed.** No real tick has exercised it: the flag was
 * present on all of the ~410,000 frames measured (six captures, 2026-09-19 to
 * 2026-10-11). Synthetic ticks cover it. The capture that would confirm it is
 * `pnpm telemetry-watch --mode=all --vars=PlayerCarInPitStall,PlayerTrackSurface,OnPitRoad,IsOnTrack,IsReplayPlaying`,
 * recorded through joining a session in the stall, a tow and a reset to the
 * stall, driving out and back in, and a switch from the replay view to live.
 *
 * Missing telemetry reads `false`, as does a tick with neither field. Which
 * surface counts as the stall for an overshooting car is a different question
 * (`sim-events-iracing`'s `pit-status.ts` reads the surface on purpose).
 *
 * @param t - The latest telemetry snapshot, or null when unavailable
 * @returns the flag when sent as a boolean, else whether the surface reads `InPitStall`
 */
export function isPlayerInPitStall(t: TelemetryData | null | undefined): boolean {
  const flag = t?.PlayerCarInPitStall;

  return typeof flag === "boolean" ? flag : t?.PlayerTrackSurface === TrkLoc.InPitStall;
}

/**
 * The replay frame the moment on screen has — the ONE position read every
 * replay-marker and lap-record consumer measures against (#1162, #1203).
 *
 * In a replay (`IsReplayPlaying === true`, paused included) it is
 * `ReplayFrameNum`, the absolute position over the whole recording. While
 * driving, `ReplayFrameNum` reads a constant 0 and the frame the recording is
 * at is its current length, `ReplayFrameNumEnd` — which grows at 60 frames per
 * second of session time. Both are frames of the same absolute numbering, so a
 * marker set from the car and a jump made from the replay agree.
 *
 * Returns `null` when the field the mode needs is missing or not a finite
 * number — a consumer then does nothing, rather than jumping to frame 0.
 *
 * @param t - The latest telemetry snapshot, or null when unavailable
 */
export function resolveReplayFrame(t: TelemetryData | null | undefined): number | null {
  if (!t) return null;

  const frame = t.IsReplayPlaying === true ? t.ReplayFrameNum : t.ReplayFrameNumEnd;

  return typeof frame === "number" && Number.isFinite(frame) ? frame : null;
}

/**
 * How long (ms) `IsReplayPlaying` must read false before the replay counts as
 * left for the car. For roughly 300 ms after every `setPlayPosition` iRacing
 * reports it false (measured 2026-10-04, #1324), so a consumer reading the raw
 * flag per tick took every seek for a trip to live: the translator ran its
 * live diffs over replay telemetry, Session Info flashed an incident and the
 * replay surfaces refused a press as "from the car". The 1 s is #1230's
 * measured margin over the blip, moved here from Replay Markers.
 */
export const REPLAY_EXIT_GRACE_MS = 1_000;

/**
 * How long (ms) the sim's clock must stand still, with iRacing connected and
 * the live car view on screen, before the sim counts as paused (#1759): no
 * read carrying a `SessionTick` other than the last one seen for this long,
 * counted from the return when the clock stopped out of the live view. Half
 * a second is 30 missed iRacing frames, a freeze the driver sees on screen as
 * well. Shorter stops audio sooner and turns more sim hitches into dropped
 * lines; longer leaves more audio over a paused game. See
 * {@link nextPauseState}.
 */
export const SIM_PAUSE_THRESHOLD_MS = 500;

/**
 * How far from the end of the tape, in frames, the cursor of a replay watched
 * inside a live session may sit and still count as at the live edge — 2 s.
 * There the tick shows the live session, so its per-car arrays and session
 * identity are the replay's own; scrubbed back further they still read the
 * live field (#1281). Out of the car `ReplayFrameNumEnd` counts the frames
 * from the cursor to the end of the tape: measured over ten snapshots
 * (#1426), it reads 1 at the live edge and 1201 at the nearest scrubbed-back
 * reading, 21 s back. The one bound the replay recorders' live-edge gate
 * (`sim-events-iracing`'s `replay-record-gate.ts`) and Replay Control's Track
 * Order neighbours (#801) share.
 */
export const REPLAY_LIVE_EDGE_MAX_FRAMES = 120;

/**
 * Whether a replay is on screen and the frame it shows, debounced (#1324). The
 * one instance lives on `SDKController`, stepped by {@link nextReplayState}
 * on every poll that reads telemetry (before the `SessionTick` dedupe, so a
 * repeated tick counts too) and read through {@link replayStateAt}, so the
 * translator, the keys and the dials cannot disagree about it.
 *
 * `inReplay` and `frame` are the answer as of the time the state was last
 * evaluated at; the other fields are what a later evaluation needs, since the
 * grace expires between ticks too (a press lands at any time).
 */
export interface ReplayState {
  /**
   * Whether a replay is on screen: the tick read `IsReplayPlaying === true`,
   * the last tick that did is less than {@link REPLAY_EXIT_GRACE_MS} ago, a
   * seek of the plugin's own holds that sighting ({@link seekHeldUntil}), or
   * the session is a saved replay. Entering a replay counts at once.
   */
  readonly inReplay: boolean;
  /**
   * The frame on screen: `ReplayFrameNum` on a replay tick, the last frame a
   * replay tick showed through the grace and the seek hold, and
   * `ReplayFrameNumEnd` live, as in {@link resolveReplayFrame}. Null when the
   * field is missing or not finite.
   */
  readonly frame: number | null;
  /**
   * The frame on screen as a cursor a step can be measured from (#1660):
   * `ReplayFrameNum` on a tick that reads a replay, the last frame a replay
   * tick showed while the sighting holds (the grace, and the seek hold of
   * #1429), else null. Null past both with the flag false: in a live session
   * the frame is then the live edge (`ReplayFrameNumEnd`), which is a frame
   * but never a cursor, and in a saved replay it is the tick's
   * `ReplayFrameNum`, which reads 0 while iRacing carries out a seek that is
   * not the plugin's. {@link frame} keeps both, since filing at the live edge
   * is deliberate; a walk through a recorded list reads this instead.
   */
  readonly cursorFrame: number | null;
  /** Whether the loaded session is a saved replay (`WeekendInfo.SimMode === "replay"`), never live. */
  readonly replayOnlySession: boolean;
  /** The last tick's raw `IsReplayPlaying` read. */
  readonly tickReplayPlaying: boolean;
  /**
   * The last tick's own frame: `ReplayFrameNum` while the flag is true or the
   * session is a saved replay, `ReplayFrameNumEnd` otherwise. What `frame`
   * falls back to once the grace has run out.
   */
  readonly tickFrame: number | null;
  /** When the last tick that read `IsReplayPlaying === true` was, or null since the replay was left (or never seen). */
  readonly replaySeenAt: number | null;
  /** The frame that tick showed — the one held through the grace. */
  readonly replaySeenFrame: number | null;
  /**
   * When {@link replayLeftForLive} was applied, until the first tick that has
   * left the replay. iRacing applies `goToEnd` a tick or two later, so the
   * ticks in between still read as a replay; recording them would revive the
   * grace the exit just dropped. It lapses after {@link REPLAY_EXIT_GRACE_MS}
   * all the same, so a `goToEnd` iRacing ignored cannot leave replay ticks
   * unrecorded, and the next seek's blip without a grace.
   */
  readonly liveExitAt: number | null;
  /**
   * Until when (ms, this state's clock) a seek of the plugin's own holds the
   * replay sighting, or null (#1429). While iRacing carries a seek out the
   * tick reads as the car (`IsReplayPlaying` false, `ReplayFrameNum` 0) until
   * the cursor lands, which outlasts the grace on a long jump or a sustained
   * dial spin; the replay engine, which knows its own seek is under way,
   * sets this through {@link replaySeekHeld}. It only extends a sighting the
   * ticks made: with no sighting it is inert, so it never makes the car read
   * as a replay. {@link seekHoldMaxPastSightingMs} caps it, and its end, by
   * lapse, release or cap, is where a full grace restarts from. As asked for,
   * not capped: the cap is applied when the state is read, against the
   * sighting of that moment. {@link replayLeftForLive} clears it.
   */
  readonly seekHeldUntil: number | null;
  /**
   * How far past the last replay sighting (ms) the seek hold may reach, or
   * null with no hold ever set (#1429): the longest any seek on the tape can
   * take, which the engine works out from the tape's length. It is what stops
   * moves sent from the car from renewing the hold for ever: while the state
   * holds, a dial still sends, and iRacing ignores a replay command from the
   * car, so each move would push a later hold over a sighting that never
   * comes again. The grace after the hold is not capped: it renews nothing,
   * and a read-back that releases a hold near its capped end still gets its
   * full second. So the replay holds at most the cap plus the grace past the
   * last sighting. Each new sighting re-anchors the cap, so a sustained spin,
   * whose landings sight the replay every ~400 ms, and a long jump, held from
   * its send while the sighting is fresh, are not cut short.
   */
  readonly seekHoldMaxPastSightingMs: number | null;
}

/**
 * A seek hold as the replay engine asks for it (#1429): it holds for
 * `untilMs` on the state's clock, and never past the last replay sighting
 * plus `maxPastSightingMs`, the longest any seek on the tape can take.
 */
export interface ReplaySeekHoldUntil {
  readonly untilMs: number;
  readonly maxPastSightingMs: number;
}

/** The state before any tick: live, no frame, nothing sighted. */
export function initialReplayState(): ReplayState {
  return {
    inReplay: false,
    frame: null,
    cursorFrame: null,
    replayOnlySession: false,
    tickReplayPlaying: false,
    tickFrame: null,
    replaySeenAt: null,
    replaySeenFrame: null,
    liveExitAt: null,
    seekHeldUntil: null,
    seekHoldMaxPastSightingMs: null,
  };
}

/** `value` as a finite frame number, else null. */
function finiteFrame(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * When the seek hold ends (#1429): its own time, capped at the last replay
 * sighting plus {@link ReplayState.seekHoldMaxPastSightingMs}; uncapped with
 * no sighting, where it is inert. Null with no hold.
 */
function seekHoldEnd(state: ReplayState): number | null {
  const { seekHeldUntil, replaySeenAt, seekHoldMaxPastSightingMs } = state;

  if (seekHeldUntil === null) return null;

  if (replaySeenAt === null || seekHoldMaxPastSightingMs === null) return seekHeldUntil;

  return Math.min(seekHeldUntil, replaySeenAt + seekHoldMaxPastSightingMs);
}

/**
 * Whether the last replay sighting still holds at `nowMs`: inside the grace,
 * which runs from the later of the sighting and the seek hold's capped end
 * (#1429), so a standing hold keeps it and its end restarts a full grace. No
 * sighting, no hold: the seek hold never makes a replay out of nothing.
 */
function withinReplayGrace(state: ReplayState, nowMs: number): boolean {
  const seenAt = state.replaySeenAt;

  if (seenAt === null) return false;

  const holdEnd = seekHoldEnd(state);

  return nowMs - (holdEnd === null ? seenAt : Math.max(seenAt, holdEnd)) < REPLAY_EXIT_GRACE_MS;
}

/** Whether a seek hold stands at `nowMs`: set, and its capped end not yet reached. */
function seekHoldStands(state: ReplayState, nowMs: number): boolean {
  const end = seekHoldEnd(state);

  return end !== null && nowMs < end;
}

/**
 * The state's `inReplay`, `frame` and `cursorFrame` re-evaluated at
 * `nowMs`: the grace runs on wall time, so a read between ticks (a key press,
 * a dial turn) sees it expire without waiting for the next tick. Pure; the
 * sighting fields are untouched, and the same object comes back when nothing
 * changed.
 *
 * In a saved replay past the grace the frame is the tick's `ReplayFrameNum`
 * (the `tickFrame` {@link nextReplayState} stored for it); whether iRacing
 * keeps that field meaningful while the flag reads false there is
 * unverified against the sim, and it reads 0 mid-seek, so it is no cursor
 * (#1660).
 */
export function replayStateAt(state: ReplayState, nowMs: number): ReplayState {
  const held = withinReplayGrace(state, nowMs);
  const inReplay = state.tickReplayPlaying || held || state.replayOnlySession;
  const frame = !state.tickReplayPlaying && held ? state.replaySeenFrame : state.tickFrame;
  const cursorFrame = cursorOf(state, held);

  return inReplay === state.inReplay && frame === state.frame && cursorFrame === state.cursorFrame
    ? state
    : { ...state, inReplay, frame, cursorFrame };
}

/**
 * The cursor read ({@link ReplayState.cursorFrame}): the tick's frame when it
 * reads a replay, the sighting's frame while `held`, else none.
 */
function cursorOf(state: ReplayState, held: boolean): number | null {
  if (state.tickReplayPlaying) return state.tickFrame;

  return held ? state.replaySeenFrame : null;
}

/**
 * The rule (#1324): the state after a tick. A tick is in a replay when it
 * reads `IsReplayPlaying === true`, when the last tick that did is less than
 * {@link REPLAY_EXIT_GRACE_MS} ago, or when the session is a saved replay. A
 * replay tick records the sighting the grace runs from (unless a live exit
 * is pending, see {@link replayLeftForLive}); a tick that has left the replay
 * drops it. `nowMs` is the tick's wall time, injectable for tests.
 *
 * A null or undefined `sessionInfo` is not a session: `getSessionInfo()`
 * reads null on an empty or unparsable YAML read, and one such tick would
 * otherwise drop a paused saved replay out of every guard. The saved-replay
 * answer is kept from `prev` until a session-info read says otherwise; only a
 * reset clears it.
 */
export function nextReplayState(
  prev: ReplayState,
  telemetry: TelemetryData,
  sessionInfo: unknown,
  nowMs: number,
): ReplayState {
  const replayOnlySession = sessionInfo == null ? prev.replayOnlySession : isReplayOnlySession(sessionInfo);
  const tickReplayPlaying = telemetry.IsReplayPlaying === true;
  const tickFrame = finiteFrame(
    tickReplayPlaying || replayOnlySession ? telemetry.ReplayFrameNum : telemetry.ReplayFrameNumEnd,
  );
  let { replaySeenAt, replaySeenFrame } = prev;
  const liveExitAt =
    prev.liveExitAt !== null && nowMs - prev.liveExitAt < REPLAY_EXIT_GRACE_MS ? prev.liveExitAt : null;

  if (tickReplayPlaying && liveExitAt === null) {
    replaySeenAt = nowMs;
    replaySeenFrame = tickFrame;
  }

  const stepped: ReplayState = {
    ...prev,
    replayOnlySession,
    tickReplayPlaying,
    tickFrame,
    replaySeenAt,
    replaySeenFrame,
    liveExitAt,
  };

  if (!tickReplayPlaying && !withinReplayGrace(stepped, nowMs) && !replayOnlySession) {
    // Left for the car: the grace has run out (or a live exit dropped it), so
    // the sighting goes, and any pending live exit has now happened.
    return replayStateAt({ ...sightingDropped(stepped, nowMs), liveExitAt: null }, nowMs);
  }

  return replayStateAt(stepped, nowMs);
}

/**
 * `state` with its replay sighting dropped at `nowMs`, as a tick that has
 * left the replay drops it. A seek hold that stands survives only where there
 * was no sighting to hold (a jump sent from the car, whose first replay tick
 * it then extends); one that has ended goes with the sighting (#1429).
 */
function sightingDropped(state: ReplayState, nowMs: number): ReplayState {
  return {
    ...state,
    replaySeenAt: null,
    replaySeenFrame: null,
    ...(seekHoldStands(state, nowMs) ? {} : { seekHeldUntil: null, seekHoldMaxPastSightingMs: null }),
  };
}

/**
 * The state with what the clock alone decided since the last tick committed
 * (#1759 review): once the exit grace has run out after a tick that no longer
 * showed the replay, outside a saved replay, the sighting it ran from is
 * dropped, as the next tick that has left the replay would drop it. The
 * answer read at `nowMs` is unchanged (it already reads live); what changes
 * is that nothing can revive the sighting any more. Left in place, a seek
 * hold set afterwards ({@link replaySeekHeld}) extends a sighting the clock
 * has already let go, and the replay reads as open again with no tick having
 * shown it. Nothing else changes: the tick's own fields stay, and so does a
 * pending live exit of the plugin's own ({@link replayLeftForLive}), which
 * only a tick that has left the replay clears, since one that still shows it
 * is a tick from before iRacing applied the command.
 *
 * `SDKController` calls it on a poll that read nothing, before it commits the
 * return to the live view that poll sees, so the view it tells its listeners
 * and the state its subscribers read cannot part afterwards. Inside the
 * grace, after a tick that shows the replay, or in a saved replay, the state
 * comes back only re-evaluated at `nowMs`.
 */
export function replaySettledAt(state: ReplayState, nowMs: number): ReplayState {
  if (
    state.replaySeenAt === null ||
    state.tickReplayPlaying ||
    state.replayOnlySession ||
    withinReplayGrace(state, nowMs)
  ) {
    return replayStateAt(state, nowMs);
  }

  return replayStateAt(sightingDropped(state, nowMs), nowMs);
}

/**
 * The state after the replay engine says how long a seek of its own still
 * holds the replay (#1429): `hold.untilMs` is the time on this state's clock
 * it holds until, capped at the last replay sighting plus
 * `hold.maxPastSightingMs`, or null when none is under way. A later time sets
 * or moves the hold, a shorter one shortens it, and the cap given with it
 * replaces the last. Null, or a time not after `nowMs`, while a hold stands
 * releases it at `nowMs`, so the exit grace restarts from the release rather
 * than from the last replay tick: the engine settles a landing on a reading
 * of its own, fresher than the last tick stepped here, and the hand-over from
 * the hold to the ticks is then seamless. A release that comes after the
 * capped end still brings the asked-for time down to `nowMs`: left in the
 * future, the next sighting would re-anchor the cap and revive a hold the
 * engine has already let go of and will not release again. With no hold
 * standing the grace is left as it was.
 *
 * The hold only extends a sighting the ticks made (see
 * {@link withinReplayGrace}); it never makes the car read as a replay, and
 * the cap keeps moves sent from the car from renewing it past the longest
 * seek the tape allows. `nowMs` is the call's time, injectable for tests.
 */
export function replaySeekHeld(state: ReplayState, hold: ReplaySeekHoldUntil | null, nowMs: number): ReplayState {
  let { seekHeldUntil, seekHoldMaxPastSightingMs } = state;

  if (hold !== null && hold.untilMs > nowMs) {
    seekHeldUntil = hold.untilMs;
    seekHoldMaxPastSightingMs = hold.maxPastSightingMs;
  } else if (seekHeldUntil !== null && seekHeldUntil > nowMs) {
    // While it stands this restarts the grace from now; past the capped end
    // `seekHoldEnd` stays the capped end, and only the revival goes.
    seekHeldUntil = nowMs;
  }

  const unchanged =
    seekHeldUntil === state.seekHeldUntil && seekHoldMaxPastSightingMs === state.seekHoldMaxPastSightingMs;

  return replayStateAt(unchanged ? state : { ...state, seekHeldUntil, seekHoldMaxPastSightingMs }, nowMs);
}

/**
 * The state after the plugin's own `goToEnd` was sent (#1230, #1324). In a
 * session that can go live the command leaves the replay for the car at once,
 * so the sighting is dropped and no grace follows, and a seek hold goes with
 * it (#1429): a false read straight after it is the car, not the post-seek
 * blip, and holding the old replay frame would file a marker at that frame
 * instead of the live edge. Until the first tick that has left the replay,
 * replay ticks are not recorded: they are the ticks before iRacing applies
 * the command. In a saved replay the same command only seeks to the end of
 * the file and the replay stays open, so the state is returned as is. Call it
 * only for a command that was actually sent; `nowMs` is the send time,
 * injectable for tests.
 */
export function replayLeftForLive(state: ReplayState, nowMs: number): ReplayState {
  if (state.replayOnlySession) return state;

  return {
    ...state,
    inReplay: state.tickReplayPlaying,
    frame: state.tickFrame,
    cursorFrame: cursorOf(state, false),
    replaySeenAt: null,
    replaySeenFrame: null,
    liveExitAt: nowMs,
    seekHeldUntil: null,
    seekHoldMaxPastSightingMs: null,
  };
}

/**
 * The last moment the replay can be taken to have been on screen (#1656), on
 * the state's clock: the later of the last replay sighting and the seek
 * hold's capped end, the point the exit grace runs from; with no sighting, the
 * time of a pending live exit of the plugin's own ({@link replayLeftForLive});
 * else null. Read it before the step that drops the sighting: when the grace
 * runs out the replay was left at this moment, a second before the step that
 * says so, and anything sent after it was sent outside the replay.
 */
export function replayLastShownAt(state: ReplayState): number | null {
  const seenAt = state.replaySeenAt;

  if (seenAt === null) return state.liveExitAt;

  const holdEnd = seekHoldEnd(state);

  return holdEnd === null ? seenAt : Math.max(seenAt, holdEnd);
}

/**
 * Whether the state holds a replay the last tick no longer showed (#1656):
 * `inReplay` only through the exit grace or a seek hold, outside a saved
 * replay. That is a seek's blip, a seek of the plugin's own under way, or the
 * replay left with iRacing's own controls, and only the grace running out
 * tells the last apart from the others: until it does, nobody knows whether
 * the camera is in the replay or live. A saved replay has no live to leave
 * for, so it is never unsettled.
 */
export function isReplayExitUnsettled(state: ReplayState): boolean {
  return state.inReplay && !state.tickReplayPlaying && !state.replayOnlySession;
}

/**
 * Whether the sim's clock stands still in the live view (#1759), and what
 * deciding it again needs. The one instance lives on `SDKController`, stepped
 * by {@link nextPauseState} on every poll that reads, with whether that
 * poll's debounced replay state reads live, before the `SessionTick` dedupe
 * and before the re-delivery of a null read, and reset to running with the
 * connection. Out of the live view it reads running with nothing read, as
 * after the reset.
 */
export interface PauseState {
  /** Whether the sim counts as paused: no `SessionTick` advance for {@link SIM_PAUSE_THRESHOLD_MS} in the live view, read on a poll. */
  readonly paused: boolean;
  /**
   * When {@link paused} last changed (the poll that decided the pause or the
   * resume, the first poll out of the live view that ended a pause, or the
   * connection reset that ended one), or null when it has not changed since
   * the state was created or last reset.
   */
  readonly sinceMs: number | null;
  /** The last numeric `SessionTick` read in the live view, or null: none since the reset or the return to the live view, or the last read had no such field. */
  readonly lastTick: number | null;
  /**
   * When a read last advanced `SessionTick`, or null: no read has since the
   * reset or the return to the live view, or the last read had no
   * `SessionTick` field, which turns the rule off. Never decided paused while
   * null.
   */
  readonly lastAdvanceAt: number | null;
}

/** The state before any read, and after a connection reset: running, nothing read. */
export function initialPauseState(): PauseState {
  return { paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null };
}

/**
 * The state out of the live view (#1759, amended 2026-11-30): running with
 * nothing read, as after a connection reset, with `sinceMs` stamped `nowMs`
 * when that ended a pause. The same object comes back when it already reads
 * so.
 */
function pauseRuleOutOfLiveView(prev: PauseState, nowMs: number): PauseState {
  if (!prev.paused && prev.lastTick === null && prev.lastAdvanceAt === null) return prev;

  return { ...initialPauseState(), sinceMs: prev.paused ? nowMs : prev.sinceMs };
}

/** `SessionTick` as the pause rule reads it: a finite number, else null (the field absent or unusable). */
function pauseRuleTick(telemetry: TelemetryData): number | null {
  const tick = telemetry.SessionTick;

  return typeof tick === "number" && Number.isFinite(tick) ? tick : null;
}

/**
 * The state with one live-view read recorded and nothing decided (#1759): a
 * read whose `SessionTick` differs from the last one seen is an advance,
 * stamped `nowMs`. "Differs", not "is greater": a session change may restart
 * the counter. A read without the field turns the rule off until a read
 * carries it again, the first of which is an advance. A null read, or one
 * repeating the last tick, changes nothing. `paused` and `sinceMs` are left
 * as they were; {@link nextPauseState} decides them.
 */
function pauseReadRecorded(prev: PauseState, telemetry: TelemetryData | null, nowMs: number): PauseState {
  if (telemetry === null) return prev;

  const tick = pauseRuleTick(telemetry);

  if (tick === null) {
    return prev.lastTick === null && prev.lastAdvanceAt === null
      ? prev
      : { ...prev, lastTick: null, lastAdvanceAt: null };
  }

  if (tick === prev.lastTick) return prev;

  return { ...prev, lastTick: tick, lastAdvanceAt: nowMs };
}

/**
 * The pause rule (#1759): the state after one poll that read, `telemetry`
 * being that read, or null when the read returned nothing, and `live` whether
 * the poll's debounced replay state reads live (`ReplayState.inReplay` false).
 * In the live view the read is recorded (`pauseReadRecorded`), and the
 * state is then paused when the last advance is
 * {@link SIM_PAUSE_THRESHOLD_MS} or more before `nowMs`, and running
 * otherwise, including while the rule is off (no advance to measure from:
 * before the first read with the field since the reset or the return to the
 * live view, or after a read without it). The first read after a connect is
 * an advance, so a sim already paused when iRaceDeck connects reads paused
 * half a second later.
 *
 * Out of the live view (the garage, the in-session replay view, a saved
 * replay) the rule decides nothing (amended 2026-11-30): the state is running
 * with nothing read, as after a connection reset, so a pause already decided
 * ends on the first such poll, and the first read with the field back in the
 * live view is an advance. A stall begun out of the live view is therefore
 * measured from the return, never from its start. What forced it: getting
 * out of the car loads the garage view, and the load stalled `SessionTick`
 * for about 0.9 s, which read as a pause and cut a fresh connect's radio
 * check. A pause by hand shows no replay view, so it is still decided.
 *
 * The decision is taken on a poll's read, never on the time since the last
 * poll: after a stall of the plugin's own thread the first poll reads a
 * `SessionTick` the sim advanced meanwhile, which is an advance, so a stalled
 * plugin never reads as a paused sim. A hung sim does, which is right: the
 * screen stopped too. The same object comes back when nothing changed.
 * `nowMs` is the poll's wall time, injectable for tests.
 */
export function nextPauseState(
  prev: PauseState,
  telemetry: TelemetryData | null,
  nowMs: number,
  live: boolean,
): PauseState {
  if (!live) return pauseRuleOutOfLiveView(prev, nowMs);

  const noted = pauseReadRecorded(prev, telemetry, nowMs);
  const paused = noted.lastAdvanceAt !== null && nowMs - noted.lastAdvanceAt >= SIM_PAUSE_THRESHOLD_MS;

  if (paused === noted.paused) return noted;

  return { ...noted, paused, sinceMs: nowMs };
}

/**
 * Whether the session is in a POST-RACE phase — the checkered flag is out or the
 * field is in cool-down. The mirror image of {@link isPreGreen}: both are
 * defined as EXPLICIT state sets (not a `=== Racing` negation) so a missing
 * `SessionState` yields `false` (back-compat for callers/tests that don't supply
 * it), and only the genuinely-finished states match.
 *
 * Race-progression / formation callouts (the rolling-start "one pace lap to go",
 * "green's coming", crossed flags, ten/five-to-go) gate on `!isPostRace` so they
 * stay silent once the race is over — iRacing re-asserts some of the grid bits
 * (e.g. `OneLapToGreen`) during cool-down / next-session grid formation, which
 * otherwise re-fired "one pace lap to go" after the checkered (issue #657).
 *
 * @param t - The latest telemetry snapshot, or null when unavailable
 * @returns true during Checkered / CoolDown; false otherwise
 */
export function isPostRace(t: TelemetryData | null | undefined): boolean {
  const state = t?.SessionState;

  return state === SessionState.Checkered || state === SessionState.CoolDown;
}

/** The session-flag bits {@link isPenaltyFlagActive} answers to. */
const PENALTY_FLAGS = [Flags.Black, Flags.Disqualify] as const;

/**
 * Whether a driver-penalty flag — `Black` or `Disqualify` — is currently shown
 * to the player. This is THE definition of "the furled warning escalated into
 * an actual penalty" (issue #846): iRacing raises the real black flag by
 * clearing `Furled` and setting `Black` in the same transition, so the
 * translator's same-tick cleared-suppression and the audio layer's speak-time
 * gate must agree on what counts as a penalty — both call this predicate so
 * the two layers cannot silently diverge.
 *
 * Missing telemetry or a missing `SessionFlags` yields `false` (not escalated)
 * — don't punish missing data; a consumer that needs a different unknown-state
 * answer should check for null before calling.
 *
 * @param t - The latest telemetry snapshot, or null when unavailable
 * @returns true when the Black or Disqualify session-flag bit is set
 */
export function isPenaltyFlagActive(t: TelemetryData | null | undefined): boolean {
  return hasAnyFlag(t?.SessionFlags, PENALTY_FLAGS);
}

/**
 * Whether any yellow — a local yellow or a full-course caution, standing or
 * waving — is currently shown to the player. This is THE definition of "a
 * yellow is out": the translator's validated all-clear and the audio layer's
 * speak-time gate on "Yellow cleared." both call it, so the two layers cannot
 * silently diverge (issue #1871).
 *
 * Missing telemetry or a missing `SessionFlags` yields `false` (no yellow) —
 * don't punish missing data; a consumer that needs a different unknown-state
 * answer should check for null before calling.
 *
 * @param t - The latest telemetry snapshot, or null when unavailable
 * @returns true when any yellow or caution session-flag bit is set
 */
export function isYellowFlagActive(t: TelemetryData | null | undefined): boolean {
  return hasAnyFlag(t?.SessionFlags, YELLOW_FLAGS);
}
