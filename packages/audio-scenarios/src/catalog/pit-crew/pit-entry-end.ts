/**
 * The end the calls made on the way into the pits share (issue #2034): the
 * driver stays out after all. The limiter reminder, its no-limiter sibling and
 * the entry readback are about a stop that will not happen, so one still
 * waiting is dropped and one being spoken is cut, with the words of the
 * voice's `pit-entry` frame.
 */
import type { EndsOn } from "../../dsl.js";

export const PIT_ENTRY_ENDS_ON: EndsOn = {
  event: "pitLane.entryAbandoned",
  description: "You stay out after all while the call is waiting or still being spoken.",
};
