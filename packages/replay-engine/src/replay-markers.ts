/**
 * What can be done with a session's markers (#1162): reading the replay they
 * are measured from, adding one, deleting one, where a step to the next or the
 * previous one lands, and the jump itself. A press (`replay-marker-presses.ts`)
 * and what every button reads of them (`replay-markers-view.ts`) call the same
 * functions, so no button shows a jump that a press won't make.
 *
 * A jump is the shared replay jump sequence (`replay-jump-playback.ts`,
 * #1276): it pauses a moving replay, seeks, waits for the landing and then
 * leaves the replay the way the Replay jump playback setting says. So it
 * outlives the press that started it, and {@link jumpToMarkerFrame} returns a
 * promise of how it ended.
 */
import { readSubSessionId, type ReplayState, type TelemetryData } from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import {
  getReplaySessionStore,
  isReplaySessionStoreInitialized,
  MARKER_DELETE_WINDOW_FRAMES,
  MARKER_ORIGIN_INCIDENT,
  markerLandingFrame,
  type ReplayMarker,
  type ReplaySessionStore,
  type SubSessionScoped,
} from "@iracedeck/replay-store";
import type { MarkerOrigin } from "@iracedeck/sim-contract";

import { now } from "./engine-clock.js";
import { readSessionInfo } from "./lap-press.js";
import { engineEnv, engineReads } from "./replay-engine-env.js";
import { beginReplayJump, describeReplayJump, type ReplayJumpOutcome, runReplayJump } from "./replay-jump-playback.js";
import { beginMarkerView, readMarkerView, type StoredMarkerView } from "./replay-marker-view.js";
import {
  recordedIndexAt,
  type ReplayWalkDirection,
  walkRecordedEntries,
  walkRecordedIndex,
} from "./replay-record-walk.js";
import { awaitReplayWalkStart, resolveReplayWalkStart, type SettledReplayWalkStart } from "./replay-walk-start.js";

/** Replay frames per second — the recording's fixed rate. */
export const FRAMES_PER_SECOND = 60;

/** The two ways a jump goes: forward (Next, a clockwise turn) or back (Previous, counter-clockwise). */
export type MarkerDirection = ReplayWalkDirection;

/**
 * @internal Exported for testing
 *
 * The marker an Add press names: `secondsBack` before the current frame,
 * clamped at the recording's start. `pressFrame` keeps the frame the key was
 * pressed at, so Delete from the same spot reaches a marker set far back.
 * Session number and time are descriptive only (a person reading the file),
 * taken from the replay's own session while a replay plays and from the live
 * session otherwise. `inReplay` is the context's debounced flag, so a press in
 * the post-seek blip still names the replay's session. `view` is whose moment
 * it is, read at the press too ({@link readMarkerView}).
 */
export function buildMarker(
  telemetry: TelemetryData,
  currentFrame: number,
  secondsBack: number,
  inReplay: boolean,
  view: StoredMarkerView = {},
): ReplayMarker {
  const sessionNum = (inReplay ? telemetry.ReplaySessionNum : telemetry.SessionNum) ?? 0;
  const sessionTime = (inReplay ? telemetry.ReplaySessionTime : telemetry.SessionTime) ?? 0;

  return {
    frame: Math.max(0, currentFrame - secondsBack * FRAMES_PER_SECOND),
    pressFrame: currentFrame,
    sessionNum,
    sessionTimeMs: Math.max(0, Math.round((sessionTime - secondsBack) * 1000)),
    ...view,
  };
}

/** A marker at the frame it is at on what is on screen. */
export interface PlacedMarker {
  readonly frame: number;
  readonly marker: ReplayMarker;
}

/**
 * Each marker with its place on what is on screen (#1641): in a replay where a
 * jump to it lands, from the car the frame it is stored at, since the live
 * frame is numbered as the record is. The order stays the list's.
 */
export function placeMarkers(markers: readonly ReplayMarker[], inReplay: boolean): readonly PlacedMarker[] {
  return markers.map((marker) => ({ frame: inReplay ? markerLandingFrame(marker) : marker.frame, marker }));
}

/** The context's markers, each in its place. */
function placedMarkersOf({ store, scope, inReplay }: ReplayContext): readonly PlacedMarker[] {
  return placeMarkers(store.markers.list(scope), inReplay);
}

/** A marker, and how many frames from it the replay is. */
export interface NearestMarker {
  readonly marker: ReplayMarker;
  readonly distance: number;
}

/**
 * The marker nearest `current`, measured to the marker's place or to the frame
 * its Add was pressed at (`pressFrame`), whichever is closer. The second
 * distance is what lets Delete from the car reach a marker set with a long
 * Seconds back: the car sits at the live edge, the marker well behind it.
 * Markers without a numeric `pressFrame` (older files) use the place alone. On
 * a tie the earlier one is it.
 */
export function nearestMarker(markers: readonly PlacedMarker[], current: number): NearestMarker | null {
  let nearest: NearestMarker | null = null;

  for (const { frame, marker } of markers) {
    const toFrame = Math.abs(current - frame);
    const { pressFrame } = marker;
    const distance =
      typeof pressFrame === "number" && Number.isFinite(pressFrame)
        ? Math.min(toFrame, Math.abs(current - pressFrame))
        : toFrame;

    if (nearest === null || distance < nearest.distance) nearest = { marker, distance };
  }

  return nearest;
}

/** The markers that weren't added at an incident (#1854). */
export function ownMarkers(markers: readonly PlacedMarker[]): readonly PlacedMarker[] {
  return markers.filter(({ marker }) => marker.origin !== MARKER_ORIGIN_INCIDENT);
}

/** Everything a press reads before it acts: telemetry and its frame, the store, and the SubSessionID scope. */
export interface ReplayContext {
  ok: true;
  telemetry: TelemetryData;
  /**
   * Whether a replay is on screen, debounced (the controller's replay state):
   * true from the first replay tick, false only once `IsReplayPlaying` has read
   * false for {@link REPLAY_EXIT_GRACE_MS}, and always true in a saved replay.
   * Every "in a replay" decision reads this, never `telemetry.IsReplayPlaying`,
   * which drops for ~300 ms after each seek.
   */
  inReplay: boolean;
  /**
   * The frame on screen: `ReplayFrameNum` in a replay (through the grace and
   * the seek hold, the last one a replay read showed) and `ReplayFrameNumEnd`
   * live. Never `ReplayFrameNumEnd` in a replay, where it is the frames left,
   * not a position. What Add and Delete measure from; a Next / Previous step
   * reads {@link cursorFrame} instead.
   */
  frame: number;
  /**
   * The frame on screen as a cursor a step can be measured from (#1660,
   * `ReplayState.cursorFrame`): the frame a replay tick shows, or the one the
   * state holds through the grace and the seek hold; null otherwise — the live
   * edge, or a saved replay's tick read mid-seek past both, whose frame reads 0.
   */
  cursorFrame: number | null;
  /** The session as it stood when the context was read. */
  sessionInfo: unknown;
  store: ReplaySessionStore;
  scope: SubSessionScoped | undefined;
}

/** Why there is no replay context; `reason` names what was missing. */
export interface ReplayContextMissing {
  ok: false;
  reason: string;
}

export type ReplayContextResult = ReplayContext | ReplayContextMissing;

/** Where the context is read from. */
export interface ReplayContextSource {
  getConnectionStatus(): boolean;
  getCurrentTelemetry(): TelemetryData | null;
  getSessionInfo(): unknown;
  /**
   * Whether a replay is on screen, the frame it shows and that frame as a
   * cursor, debounced, as of `nowMs`: `SDKController.getReplayState()`
   * (#1324), the one instance every replay consumer reads.
   */
  getReplayState(nowMs: number): Pick<ReplayState, "inReplay" | "frame" | "cursorFrame">;
  isStoreInitialized(): boolean;
  getStore(): ReplaySessionStore;
}

/** What the engine was given to read. */
const ENGINE_SOURCE: ReplayContextSource = {
  // An engine with no controller has nothing to read, though its own `connected` says yes until told otherwise.
  getConnectionStatus: () => engineEnv().controller !== null && engineReads().connected(),
  getCurrentTelemetry: () => engineReads().readTelemetry(),
  getSessionInfo: readSessionInfo,
  getReplayState: (nowMs) =>
    engineEnv().controller?.getReplayState(nowMs) ?? { inReplay: false, frame: null, cursorFrame: null },
  isStoreInitialized: isReplaySessionStoreInitialized,
  getStore: getReplaySessionStore,
};

/**
 * Reads the replay context fresh: connected, a store, telemetry, whether a
 * replay is on screen, the frame it shows and its cursor (the controller's
 * debounced replay state, which holds the last replay frame through the exit
 * grace and, while a seek of the plugin's is out, the seek hold, #1429, so a
 * press in the post-seek blip or during a long jump still reads the replay and
 * its held frame), and the scope. `nowMs` is injectable for tests; the state
 * is evaluated at it, so a press between ticks sees the grace expire.
 */
export function readReplayContext(
  source: ReplayContextSource = ENGINE_SOURCE,
  nowMs: number = now(),
): ReplayContextResult {
  if (!source.getConnectionStatus()) return { ok: false, reason: "Not connected to iRacing" };

  if (!source.isStoreInitialized()) return { ok: false, reason: "Replay session store not initialized" };

  const telemetry = source.getCurrentTelemetry();
  const state = source.getReplayState(nowMs);

  if (!telemetry || state.frame === null) return { ok: false, reason: "No replay frame in telemetry" };

  const sessionInfo = source.getSessionInfo();
  const subSessionId = readSubSessionId(sessionInfo);

  return {
    ok: true,
    telemetry,
    inReplay: state.inReplay,
    frame: state.frame,
    cursorFrame: state.cursorFrame,
    sessionInfo,
    store: source.getStore(),
    scope: subSessionId === null ? undefined : { subSessionId },
  };
}

/**
 * The marker a Next / Previous jump from `fromFrame` lands on, or null when it
 * would send nothing, as with no frame to step from (`fromFrame` null). The
 * one predicate behind the keypad's greyed Next / Previous keys, the dial's
 * first step and the dial's side marks:
 *
 * - out of a replay (the context's debounced `inReplay`) it is always null — iRacing honours replay commands only
 *   out of the car (irsdk_defines.h: "camera and replay commands only work
 *   when you are out of your car"), so from the car a jump would be sent,
 *   ignored, and logged as done;
 * - otherwise the shared walk's first step over the store's markers
 *   (`walkRecordedEntries`, `replay-record-walk.ts`, #1426): Next is
 *   the first marker more than 1 s ahead, Previous the media-player rule, its
 *   2 s window measured from the anchor marker. The windows live in that one
 *   walk for every surface — Replay Markers and Replay Control's lap and
 *   session steps. Each marker is walked at the frame a jump to it lands on
 *   ({@link placeMarkers}), so no offset is added and no span rule applies.
 *
 * `fromFrame` defaults to where a view measures a step from
 * ({@link resolveMarkerViewStart}); a press passes the start it settled
 * ({@link awaitMarkerStepStart}). Never the context's `frame`, which is the
 * live edge from the car and 0 on a saved replay's tick read mid-seek.
 */
export function resolveJumpTarget(
  direction: MarkerDirection,
  context: ReplayContext,
  fromFrame: number | null = resolveMarkerViewStart(context),
): PlacedMarker | null {
  if (!context.inReplay || fromFrame === null) return null;

  const walked = walkRecordedEntries(placedMarkersOf(context), fromFrame, direction, 1);

  return walked.hit ? walked.entry : null;
}

/** {@link resolveJumpTarget}, `steps` markers on, stopping at the end of the list ({@link walkMarkers}). */
export function resolveStepTarget(
  direction: MarkerDirection,
  context: ReplayContext,
  fromFrame: number,
  steps: number,
): PlacedMarker | null {
  const first = resolveJumpTarget(direction, context, fromFrame);

  return first && walkMarkers(placedMarkersOf(context), first, direction, steps);
}

/**
 * The marker `steps` markers on from `first` in `direction`, stopping at the
 * end of the list rather than wrapping — a wrap would jump from the last lap to
 * the first without the driver seeing why. `steps` of 1 (or less) is `first`
 * itself. A `first` missing from the list (it cannot be, but the list is a
 * copy read separately) is returned as is. The walk is the shared one
 * (`replay-record-walk.ts`, #1426).
 */
export function walkMarkers(
  markers: readonly PlacedMarker[],
  first: PlacedMarker,
  direction: MarkerDirection,
  steps: number,
): PlacedMarker {
  const start = markers.findIndex((m) => m.frame === first.frame);

  if (start === -1 || steps <= 1) return first;

  return markers[walkRecordedIndex(markers.length, start, direction, steps).index] ?? first;
}

/**
 * @internal Exported for testing
 *
 * The index of the marker whose moment is playing at `frame` — at it, or up to
 * two seconds past it, the window Previous treats as "still playing" — or -1.
 * `markers` is ordered by frame. The shared walk's rule
 * (`recordedIndexAt`, #1426).
 */
export function markerIndexAt(markers: readonly PlacedMarker[], frame: number): number {
  return recordedIndexAt(
    markers.map((m) => m.frame),
    frame,
  );
}

/**
 * Where a view — a greyed Next / Previous key, the dial's side marks and its
 * `k / N` — measures a step from, read synchronously (#1660): the pending
 * target while it stands, else the cursor ({@link ReplayContext.cursorFrame}),
 * which is also what it reads while a search of the plugin's is on its way:
 * a view does not wait for the landing, and redraws when it comes. Null with
 * neither (outside a replay, or a saved replay's tick read mid-seek past the
 * grace with no hold), where a view has nothing to step from.
 */
export function resolveMarkerViewStart(context: ReplayContext): number | null {
  const start = resolveReplayWalkStart(context, context.telemetry);

  if (start.frame !== null) return start.frame;

  return start.reason === "search on its way" && context.inReplay ? context.cursorFrame : null;
}

/**
 * Where one marker came from (#1854), or null for an origin only a newer build
 * knows. A marker without an origin is one somebody pressed a button for. A key
 * draws this for the marker its press acts on.
 */
export function markerOriginOf(marker: ReplayMarker): MarkerOrigin | null {
  if (marker.origin === undefined) return { kind: "manual" };

  if (marker.origin !== MARKER_ORIGIN_INCIDENT) return null;

  const { incidentCount } = marker;

  return {
    kind: "incident",
    count: typeof incidentCount === "number" && Number.isFinite(incidentCount) ? incidentCount : null,
  };
}

/**
 * Where the marker being reviewed came from (#1854), or null with none: the
 * last marker at or before `frame`, while that is no more than
 * {@link MARKER_DELETE_WINDOW_FRAMES} (ten seconds) past it. That covers an
 * automatic marker's five-second lead-in and the incident after it, where
 * {@link markerIndexAt}'s two seconds would end before the incident is on
 * screen.
 */
export function reviewedMarkerOrigin(markers: readonly PlacedMarker[], frame: number): MarkerOrigin | null {
  const reviewed = markers.findLast((m) => m.frame <= frame);

  if (reviewed === undefined || frame - reviewed.frame > MARKER_DELETE_WINDOW_FRAMES) return null;

  return markerOriginOf(reviewed.marker);
}

/**
 * Where a Next / Previous press steps from (#1660), handed to `act` with the
 * context read at that moment: within the call when nothing is on its way
 * and no command pressed before it waits in the gate's slot, else once a
 * search of the plugin's on its way has landed or ended, or that command
 * has gone out
 * (`awaitReplayWalkStart`, which resolves the waiting presses of every
 * surface in press order). The start is the pending target, the landing, the
 * cursor, or why there is none (`not in a replay`, `no cursor`), never the
 * context's `frame`. `act` decides and sends synchronously — a jump records
 * its target before it returns ({@link jumpToMarkerFrame}) — so a press
 * waiting behind it steps on from that target. While it waits the press
 * shows as `waiting` for `origin`, the pressed key's or the turned dial's
 * context id (the replay command gate's state seam), so the surface draws its
 * still mark as Replay Control's do, handed straight over to the jump `act`
 * sends. Resolves with what `act` returns; a throw in `act` rejects it.
 */
export function awaitMarkerStepStart<T>(
  readContext: () => ReplayContextResult,
  act: (context: ReplayContextResult, start: SettledReplayWalkStart) => T,
  origin: string,
): Promise<Awaited<T>> {
  return awaitReplayWalkStart(
    () => {
      const context = readContext();

      // No context (not connected, no store, no frame) is nothing to step from; `act` reads why.
      return context.ok ? context : { inReplay: false, cursorFrame: null };
    },
    () => {
      const context = readContext();

      return context.ok ? context.telemetry : null;
    },
    (start) => act(readContext(), start),
    { origin },
  );
}

/** Whether an Add stores anything: only with an active record that a call with `context.scope` reaches. */
export function canAddMarker(context: ReplayContext): boolean {
  const active = context.store.getActiveSession();

  if (active === null) return false;

  return context.scope?.subSessionId === undefined || context.scope.subSessionId === active.subSessionId;
}

/** Adds the marker `secondsBack` before the context's frame; `added` is false for a duplicate. */
export function addMarkerAt(context: ReplayContext, secondsBack: number): { marker: ReplayMarker; added: boolean } {
  const { telemetry, inReplay } = context;
  const view = readMarkerView(telemetry, context.sessionInfo, inReplay);
  const marker = buildMarker(telemetry, context.frame, secondsBack, inReplay, view);

  return { marker, added: context.store.markers.add(marker, context.scope) };
}

/** Deletes the nearest marker no more than `within` seconds away; null when there is none. */
export function deleteMarkerAt(
  context: ReplayContext,
  { within, sparesIncidents }: { readonly within: number; readonly sparesIncidents: boolean },
): ReplayMarker | null {
  const listed = placedMarkersOf(context);
  const nearest = nearestMarker(sparesIncidents ? ownMarkers(listed) : listed, context.frame);

  if (nearest === null || nearest.distance > within * FRAMES_PER_SECOND) return null;

  // Deleting at the frame the chosen marker is stored at removes exactly that
  // one: it is at distance 0, and Add keeps any other off that frame.
  return context.store.markers.deleteNearest(nearest.marker.frame, context.scope);
}

/**
 * Jumps the replay to where the marker lands with the shared jump sequence and
 * resolves with how it ended. The replay finishes the way the Replay jump playback setting
 * says: `readTelemetry` is read at the press for the speed to restore, then
 * polled while the sequence waits for the pause and for the landing. Call it
 * only when a jump is meant to be sent, and read where the step starts
 * ({@link awaitMarkerStepStart}) first: the jump replaces the target.
 *
 * Everything up to the sequence's first wait happens within the call:
 *
 * 1. The replay cursor is claimed in `owner`'s name (#1203). That stops an
 *    in-flight Jump to Fastest Lap walk, or an earlier marker jump — whose
 *    captured speed this one inherits — rather than racing it.
 * 2. `frame` is recorded as the replay's pending target, which the next jump
 *    of any surface measures from (#1230, #1430). At the press, not at the
 *    seek: a moving replay is paused first, so its seek goes out a poll or
 *    more later, and a dial detent arriving in between must already step on
 *    from here.
 * 3. A replay that is paused, and was before the press, gets its seek at once.
 *
 * The camera follows the marker once the jump has landed, when the Marker jump
 * camera setting asks for it ({@link beginMarkerView}).
 *
 * `origin` is the press's origin token (the replay command gate's state seam):
 * the key's context id, or the dial's own.
 */
export async function jumpToMarkerFrame(
  owner: string,
  { frame, marker }: PlacedMarker,
  readTelemetry: () => TelemetryData | null,
  nowMs: number = now(),
  origin?: string,
): Promise<ReplayJumpOutcome> {
  const afterLanding = beginMarkerView(marker);
  const jump = beginReplayJump(owner, readTelemetry(), undefined, nowMs, { frame, origin, afterLanding });

  try {
    return await runReplayJump(jump, { frame, readTelemetry, afterLanding });
  } finally {
    jump.end();
  }
}

/**
 * Logs how a marker jump ended once it has, through the surface's own logger:
 * a warning when something went wrong, and the details at debug either way,
 * each led by `what` (the surface's name for the jump). Nothing waits on a
 * jump, so a rejection is caught here and logged as an error.
 */
export function followMarkerJump(
  logger: Pick<ILogger, "debug" | "warn" | "error">,
  what: string,
  frame: number,
  jump: Promise<ReplayJumpOutcome>,
): void {
  void jump.then(
    (outcome) => {
      const report = describeReplayJump(outcome, frame);

      if (report.warn !== null) logger.warn(`${what}: ${report.warn}`);

      logger.debug(`${what}: ${report.detail}`);
    },
    (err: unknown) => logger.error(`${what}: jump failed: ${String(err)}`),
  );
}
