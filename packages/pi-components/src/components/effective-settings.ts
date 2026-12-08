/**
 * The PI's side of the effective-settings channel (issue #1864, decision 7):
 * the values an action actually uses for setting paths where they can differ
 * from what its stored settings say (a Camera Controls dial's remembered Mode).
 *
 * The plugin never pushes on the host's "PI appeared" notice, because that
 * notice can reach a page that has not subscribed yet and sdpi replays nothing
 * (decision 1). So the page subscribes to sdpi's `sendToPropertyInspector`
 * event FIRST, and only then, once the connection info has resolved, sends one
 * request; the plugin answers it and pushes again whenever a value changes.
 * Every message `parseEffectiveSettingsMessage` accepts reaches the callback;
 * everything else on the event (other commands, other versions, malformed
 * payloads) is ignored.
 *
 * It never retries: a host with no route never answers, and the PI keeps
 * drawing what it draws without one. It saves nothing; it only reports. It is a
 * no-op without an sdpi client (or one without the event) and in the settings
 * window, whose page belongs to no action.
 *
 * Inline PI scripts call `window.irdEffectiveSettings((values) => …)`.
 *
 * Design: docs/superpowers/specs/2026-11-30-issue-1864-plugin-to-pi-channel.md (decisions 1, 5 and 7).
 */
import {
  EFFECTIVE_SETTINGS_REQUEST_EVENT,
  EFFECTIVE_SETTINGS_VERSION,
  parseEffectiveSettingsMessage,
} from "@iracedeck/app-constants";

import { getConnectionInfo, getStreamDeckClient, sendToPlugin } from "./sdpi-client.js";
import { inSettingsWindow } from "./settings-window-context.js";

/** The values the plugin reports: setting path (`dial.mode`) to the value the action uses. */
export type EffectiveValues = Record<string, string | number | boolean>;

/** What `irdEffectiveSettings` calls with each accepted answer and push. */
export type EffectiveValuesCallback = (values: EffectiveValues) => void;

/** Stops listening. A request not yet sent is then never sent. Idempotent. */
export type StopListening = () => void;

const NOTHING: StopListening = () => {};

/** The `payload` of an sdpi frame, or `undefined` for anything that is not an object. */
function payloadOf(message: unknown): unknown {
  return typeof message === "object" && message !== null ? (message as { payload?: unknown }).payload : undefined;
}

/**
 * Listen for the effective settings of this PI's action: subscribe, then ask
 * once the connection info has resolved, and call `onValues` with the answer
 * and with every later push.
 */
export function listenForEffectiveSettings(onValues: EffectiveValuesCallback): StopListening {
  if (inSettingsWindow()) return NOTHING;

  const event = getStreamDeckClient()?.sendToPropertyInspector;

  // No client, or one without the event: nothing could hear an answer, so
  // nothing is asked.
  if (!event) return NOTHING;

  let listening = true;

  // sdpi's dispatcher has no try/catch, so a throw here would starve the
  // handlers after this one: nothing escapes.
  const handler = (message: unknown): void => {
    // An event without `unsubscribe` keeps calling a stopped listener.
    if (!listening) return;

    try {
      const values = parseEffectiveSettingsMessage(payloadOf(message));

      if (values !== null) onValues(values);
    } catch (error) {
      console.error("irdEffectiveSettings: a listener failed", error);
    }
  };

  event.subscribe(handler);

  // `getConnectionInfo` never rejects; whatever it resolves to, the page is
  // past its registration and listening, which is all the wait is for.
  void getConnectionInfo().then(() => {
    if (listening) sendToPlugin({ event: EFFECTIVE_SETTINGS_REQUEST_EVENT, version: EFFECTIVE_SETTINGS_VERSION });
  });

  return () => {
    if (!listening) return;

    listening = false;
    event.unsubscribe?.(handler);
  };
}

/** The window surface `installEffectiveSettings` needs; injectable for testing. */
type InstallTarget = { irdEffectiveSettings?: (onValues: EffectiveValuesCallback) => StopListening };

declare global {
  interface Window {
    /** Report the values this PI's action actually uses, as the plugin answers and pushes them (issue #1864). */
    irdEffectiveSettings?: (onValues: EffectiveValuesCallback) => StopListening;
  }
}

/** Expose the listener as `window.irdEffectiveSettings`. Idempotent. */
export function installEffectiveSettings(win: InstallTarget = window): void {
  if (win.irdEffectiveSettings) return;

  win.irdEffectiveSettings = (onValues) => listenForEffectiveSettings(onValues);
}
