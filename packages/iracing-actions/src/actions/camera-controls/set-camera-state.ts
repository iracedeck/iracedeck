/**
 * Set Camera State (#803): the flags of iRacing's own camera tool, such as the
 * hidden UI, as the user added them up. No other sim has them, so they are no
 * intent. Nothing says a seek drops them either, so they go out at once and
 * never wait behind one as a switch of the camera does.
 */
import { getCommands } from "@iracedeck/deck-iracing";
import type { ILogger } from "@iracedeck/logger";

export function setCameraState(state: number, logger: ILogger): void {
  const success = getCommands().camera.setState(state);

  logger.info("Set camera state executed");
  logger.debug(`Result: ${success}, state: ${state}`);
}
