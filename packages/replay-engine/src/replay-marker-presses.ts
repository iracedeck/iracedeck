/**
 * What a press for the session's markers does (#1162, #1230): a step to the
 * next or the previous one, by a key or a dial's turn, and adding and deleting
 * one, which send iRacing nothing.
 */
import type { ILogger } from "@iracedeck/logger";

import { now } from "./engine-clock.js";
import type { ReplayPressResult } from "./replay-command-gate.js";
import { engineLogger, engineReads } from "./replay-engine-env.js";
import type { ReplayKeyPress } from "./replay-key-presses.js";
import {
  addMarkerAt,
  awaitMarkerStepStart,
  deleteMarkerAt,
  followMarkerJump,
  jumpToMarkerFrame,
  type MarkerDirection,
  readReplayContext,
  type ReplayContext,
  type ReplayContextResult,
  resolveJumpTarget,
  walkMarkers,
} from "./replay-markers.js";
import type { SettledReplayWalkStart } from "./replay-record-walk.js";

/** What wants to know that a marker came or went, which no tick tells of. */
const listeners = new Set<() => void>();

/** Calls `listener` after a press has added or deleted a marker. Returns what ends it. */
export function onMarkersChange(listener: () => void): () => void {
  listeners.add(listener);

  return () => void listeners.delete(listener);
}

/** @internal For tests. */
export function _resetMarkerPresses(): void {
  listeners.clear();
}

const log = (): ILogger => engineLogger("ReplayMarkers");

const SENT: ReplayPressResult = { kind: "sent", ok: true };

function notSent(what: string, reason: string): ReplayPressResult {
  log().debug(`${what}: ${reason}; nothing sent`);

  return { kind: "not-sent", reason };
}

/**
 * A step to the next or the previous marker, `by.steps` of them on, stopping at
 * the end of the list. It starts where every step through the recording starts
 * ({@link awaitMarkerStepStart}): the replay's pending target while it hasn't
 * been reached (#1230, #1430), so a press right after a turn or another press
 * steps on; while a search of the plugin's is on its way, its landing, which
 * the press waits for; else the cursor. The jump goes on after the step has
 * resolved, and a further step before it has landed takes over from it.
 */
export async function pressMarkerStep(direction: MarkerDirection, by: ReplayKeyPress): Promise<ReplayPressResult> {
  const what = `${by.isDial ? "Dial " : ""}${direction} marker`;
  const context = readReplayContext();

  if (!context.ok) return notSent(what, context.reason);

  if (!context.inReplay) return notSent(what, "no replay on screen, and iRacing ignores replay commands from the car");

  return awaitMarkerStepStart(
    readReplayContext,
    (settled, start) => step(direction, by, what, settled, start),
    by.origin,
  );
}

/** The step from its settled start. All it decides and sends happens before it returns, so that the next one waiting reads its target. */
function step(
  direction: MarkerDirection,
  { origin, isDial, steps = 1 }: ReplayKeyPress,
  what: string,
  context: ReplayContextResult,
  start: SettledReplayWalkStart,
): ReplayPressResult {
  if (!context.ok) return notSent(what, context.reason);

  if (start.frame === null) return notSent(what, start.reason);

  const first = resolveJumpTarget(direction, context, start.frame);

  if (!first) return notSent(what, `none that way from ${start.frame}`);

  const { frame } = walkMarkers(context.store.markers.list(context.scope), first, direction, steps);
  const jump = jumpToMarkerFrame(
    isDial ? `dial-${direction}` : direction,
    frame,
    () => engineReads().readTelemetry(),
    now(),
    origin,
  );

  log().info(`Jumped to ${what}`);
  log().debug(`current=${context.frame}, from=${start.frame} (${start.from}), steps=${steps}, target=${frame}`);
  followMarkerJump(log(), what, frame, jump);

  return SENT;
}

/** Runs one that changes the list, and tells of it when it did. */
function change(what: string, act: (context: ReplayContext) => string | null): ReplayPressResult {
  const context = readReplayContext();

  if (!context.ok) return notSent(what, context.reason);

  const failure = act(context);

  if (failure !== null) return notSent(what, failure);

  for (const listener of listeners) {
    try {
      listener();
    } catch (err) {
      log().debug(`Replay marker listener failed: ${String(err)}`);
    }
  }

  return SENT;
}

/** Marks the moment `secondsBack` before the one on screen, which from the car is now. */
export function pressAddMarker(secondsBack: number): ReplayPressResult {
  return change("Add marker", (context) => {
    const { marker, added } = addMarkerAt(context, secondsBack);

    log().info(added ? "Marker added" : "Marker not added");
    log().debug(`frame=${marker.frame} current=${context.frame} secondsBack=${secondsBack}`);

    return added ? null : "marked already, or the session isn't recorded";
  });
}

/** Deletes the nearest marker no more than `within` seconds away. */
export function pressDeleteMarker(which: {
  readonly within: number;
  readonly sparesIncidents: boolean;
}): ReplayPressResult {
  return change("Delete marker", (context) => {
    const deleted = deleteMarkerAt(context, which);

    log().info(deleted ? "Marker deleted" : "No marker near the current frame");
    log().debug(`current=${context.frame} within=${which.within}s deleted=${deleted?.frame ?? "none"}`);

    return deleted ? null : "none near enough";
  });
}
