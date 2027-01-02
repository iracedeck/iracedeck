/** A key that steps something once per press, and again and again for as long as it is held (#1453, #1585). */
import { getDualPressThresholdMs } from "@iracedeck/deck-core";

import { ADJUST_REPEAT_INTERVAL_MS, ADJUST_REPEAT_SAFETY_MS } from "./adjust-styles.js";
import type { RepeatController, RepeatOptions } from "./repeat-controller.js";

/**
 * Takes the press's own step, and repeats it until the key is released. A step
 * that did not go out ends the repeat.
 *
 * @param step - Takes one step. Whether it went out
 */
export async function stepWhileHeld(
  repeat: RepeatController,
  contextId: string,
  step: (isRepeat: boolean) => Promise<boolean>,
): Promise<void> {
  const options: RepeatOptions = {
    holdMs: getDualPressThresholdMs(),
    intervalMs: ADJUST_REPEAT_INTERVAL_MS,
    safetyMs: ADJUST_REPEAT_SAFETY_MS,
    execute: () => step(true),
  };

  // Before anything is awaited, so that a release during the first step finds the timers to clear.
  repeat.onKeyDown(contextId, options);

  // Through the controller, so that the first repeat waits for this step however slow it is (#1693).
  const sent = await repeat.runFirstPress(contextId, () => step(false));

  // Only this press's own repeat: the key may have been released and pressed again meanwhile.
  if (!sent && repeat.timers.get(contextId)?.options === options) repeat.clear(contextId);
}
