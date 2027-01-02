/**
 * Maps how iRacing's session string parsed (#1916) to a PI warning record.
 *
 * iRacing's default, legacy mode leaves names unquoted, which breaks its own
 * YAML once a name holds the wrong character. Most sessions never notice, so
 * the warning is raised only for one that did, never for the mode itself. A
 * string in the newer format is not helped by the setting: a repair there says
 * nothing, and one that could not be read asks for a report instead.
 */
import type { PiWarning } from "@iracedeck/app-constants";
import type { SessionInfoHealth } from "@iracedeck/iracing-sdk";

export const SESSION_STRING_WARNING_ID = "session-info-legacy-mode";

const REMEDY =
  "To fix this, close iRacing, set irsdkUTF8SessionStr=1 in Documents\\iRacing\\app.ini and start iRacing again.";

export const SESSION_STRING_REPAIRED_MESSAGE =
  "iRacing sent names in this session in its older text format, and iRaceDeck had to repair some of them. " + REMEDY;

const FAILED = "iRaceDeck could not read the session info iRacing sent, so driver names and positions are missing. ";

export const SESSION_STRING_FAILED_MESSAGE = FAILED + "iRacing's older text format is the usual cause. " + REMEDY;

export const SESSION_STRING_FAILED_UTF8_MESSAGE =
  FAILED + "Please press a Telemetry Control key set to Take Snapshot and send us the files it saves.";

export function evaluateSessionStringWarning(health: SessionInfoHealth): PiWarning | null {
  if (health.failed !== null) {
    const message = health.legacyMode ? SESSION_STRING_FAILED_MESSAGE : SESSION_STRING_FAILED_UTF8_MESSAGE;

    return { id: SESSION_STRING_WARNING_ID, level: "warning", message };
  }

  if (health.repairedKeys.length > 0 && health.legacyMode) {
    return { id: SESSION_STRING_WARNING_ID, level: "warning", message: SESSION_STRING_REPAIRED_MESSAGE };
  }

  return null;
}
