/**
 * The log line that says the Race Engineer's test mode is on (#2200), so a
 * tester's log explains why every call played. Written when the settings
 * store first answers with it on, and at every change after that; a start with
 * it off, which is nearly every start, writes nothing.
 */
import type { ILogger } from "@iracedeck/logger";
import { type GlobalSettings, isSettingsStoreReady } from "@iracedeck/settings";

export interface CalloutTestModeLog {
  /** Log test mode if it differs from what was last logged. Waits for the settings store. */
  update(settings: Pick<GlobalSettings, "raceEngineerCalloutTestMode">): void;
}

export function createCalloutTestModeLog(createLogger: () => ILogger): CalloutTestModeLog {
  let logged = false;
  let logger: ILogger | undefined;

  return {
    update({ raceEngineerCalloutTestMode: on }) {
      // Before the store has loaded the value is the schema default, not the user's.
      if (on === logged || !isSettingsStoreReady()) return;

      logged = on;
      logger ??= createLogger();
      logger.info(on ? "Test mode is on: every call plays" : "Test mode is off: the chosen calls play");
    },
  };
}
