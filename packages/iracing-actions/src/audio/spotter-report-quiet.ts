/**
 * The Race Engineer keeps quiet while iRacing's own spotter reads out a
 * damage report (issue #1996), so the two don't talk over each other. iRacing
 * says neither when the report starts nor when it ends, so the silence is a
 * fixed time from the request.
 */
import { getScenarioEngine, isAudioScenariosInitialized, SPOTTER_REPORT_QUIET_MS } from "@iracedeck/audio-scenarios";
import { AudioBus } from "@iracedeck/audio-service";
import { getGlobalSettings } from "@iracedeck/settings";

/**
 * Call once a damage report has been asked for and the request was sent. Does
 * nothing with the setting off, or before the scenario engine is up.
 */
export function keepQuietForDamageReport(): void {
  if (!getGlobalSettings().raceEngineerQuietOnDamageReport || !isAudioScenariosInitialized()) return;

  getScenarioEngine().openQuietWindow(AudioBus.Voice, SPOTTER_REPORT_QUIET_MS);
}
