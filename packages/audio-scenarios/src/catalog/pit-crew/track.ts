/**
 * The vocabulary about the track itself (issue #934), for any line of any
 * family: today one condition, whether the track is an oval. It belongs to no
 * callout family, because the track answers the same whatever the line is
 * about; the first scripts to use it are the fuel calls, which say "pit" on an
 * oval and "box" on a road course.
 */
import type { IScenarioEngine } from "../../interpreter.js";

/** Whether the session is on an oval; `null` while unknown. */
export type OvalTrackResolver = () => boolean | null;

/**
 * Register `track.isOval`. The answer is read each time a line is expanded,
 * so a queued line takes the wording of the track it is spoken on. An unknown
 * track reads false here and nowhere earlier: the resolver keeps its `null`,
 * and only the condition settles it, on the road-course wording.
 */
export function registerTrackVocabulary(
  engine: Pick<IScenarioEngine, "defineCond">,
  getOvalTrack: OvalTrackResolver,
): void {
  engine.defineCond(
    "track.isOval",
    () => getOvalTrack() === true,
    "The track is an oval, paved or dirt. False on a road course, and while the track is not known.",
  );
}
