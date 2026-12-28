/**
 * iRacing's neutral state source (#714), put together from the groups its
 * packages fill. Here because the translator fills all of them but the replay's,
 * and the plugins and the scenario harness both need it.
 */
import { createErrorBoundary, type ILogger } from "@iracedeck/logger";
import { createSimStateSource, type SimStateSource } from "@iracedeck/sim-contract";

import { TRANSLATOR_STATE_GROUPS } from "./state-groups.js";
import { getLatestTelemetry } from "./translator.js";

/** The one id every listener is called under: a source is handed out as an interface, so its listeners have no names. */
const LISTENER_ID = "simState:listener";

/**
 * One per process, built right after the translator is initialised: it hears
 * of a tick in the order it subscribed, and a reader that heard first would
 * read the tick before.
 */
export function createIracingStateSource(logger: ILogger): SimStateSource {
  const boundary = createErrorBoundary({ name: "sim-state", logger });

  return createSimStateSource({
    isPresent: () => getLatestTelemetry() !== null,
    groups: TRANSLATOR_STATE_GROUPS,
    runListener: (listener) => {
      boundary.call(LISTENER_ID, listener);
    },
  });
}
