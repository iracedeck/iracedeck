/**
 * iRacing's commander (#714): its table of routes, and the functions that send
 * what no binding carries out. There is none of those yet.
 */
import { createRoutedCommander } from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import type { SimCommander } from "@iracedeck/sim-contract";

import { IRACING_ROUTES } from "./intent-routes.js";

export function createIracingCommander(logger: ILogger): SimCommander {
  return createRoutedCommander(IRACING_ROUTES, {}, logger);
}
