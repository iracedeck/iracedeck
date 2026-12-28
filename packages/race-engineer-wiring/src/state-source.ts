/**
 * iRacing's neutral state source (#714), put together from the groups its
 * packages fill. Beside `createIracingSimRuntime` because the plugins and the
 * scenario harness both need it and both hand it to that.
 */
import { createErrorBoundary, type ILogger } from "@iracedeck/logger";
import { createSimStateSource, type SimStateSource } from "@iracedeck/sim-contract";
import { getLatestTelemetry, TRANSLATOR_STATE_GROUPS } from "@iracedeck/sim-events-iracing";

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
