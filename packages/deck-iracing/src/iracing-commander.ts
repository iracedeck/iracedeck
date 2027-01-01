/**
 * iRacing's commander (#714): its table of routes, and the functions that send
 * what no binding carries out. A replay command is the replay engine's, so the
 * engine must be configured before the first key is pressed.
 */
import { createRoutedCommander } from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import type { SimCommander } from "@iracedeck/sim-contract";

import { type CameraSenderReads, createCameraSenders } from "./camera-senders.js";
import { COMMAND_PROGRESS } from "./command-progress.js";
import { IRACING_ROUTES } from "./intent-routes.js";
import { PIT_SENDERS } from "./pit-senders.js";
import { REPLAY_SENDERS } from "./replay-senders.js";
import { SIM_APP_SENDERS } from "./sim-app-senders.js";

export function createIracingCommander(logger: ILogger, reads: CameraSenderReads): SimCommander {
  const camera = createCameraSenders(logger, reads);

  return createRoutedCommander(
    IRACING_ROUTES,
    { ...PIT_SENDERS, ...REPLAY_SENDERS, ...SIM_APP_SENDERS, ...camera.senders },
    logger,
    {
      guards: camera.guards,
      progress: COMMAND_PROGRESS,
    },
  );
}
