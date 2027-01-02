/**
 * Keeps the legacy-session-string banner in line with iRacing's latest session
 * string (#1916): the thin adapter over `evaluateSessionStringWarning`.
 */
import { evaluateSessionStringWarning, SESSION_STRING_WARNING_ID } from "@iracedeck/deck-iracing";
import type { SDKController, SessionInfoHealth } from "@iracedeck/iracing-sdk";
import { clearWarning, setWarning } from "@iracedeck/settings";

/**
 * Create the `controller.subscribe` callback. It writes only when the health
 * object changes, which it does once per parsed update at most, and again on
 * the next tick after a write that threw, whose throw the controller reports.
 *
 * A disconnect leaves the banner up: closing iRacing is the first step of the
 * remedy it names. The next session string that needs no repair clears it.
 */
export function createSessionStringSubscriber(
  controller: Pick<SDKController, "getSessionInfo" | "getSessionInfoHealth">,
): (telemetry: unknown, isConnected: boolean) => void {
  let published: SessionInfoHealth | null = null;

  return (_telemetry, isConnected) => {
    if (!isConnected) {
      published = null;

      return;
    }

    const sessionInfo = controller.getSessionInfo();
    const health = controller.getSessionInfoHealth();

    // No string has been read on this connection yet, which says nothing about it
    if (sessionInfo === null && health.failed === null) return;

    if (health === published) return;

    const warning = evaluateSessionStringWarning(health);

    if (warning) {
      setWarning(warning.id, warning.level, warning.message);
    } else {
      clearWarning(SESSION_STRING_WARNING_ID);
    }

    published = health;
  };
}
