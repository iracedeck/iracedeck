/**
 * The sdpi-components Stream Deck client, as the `ird-*` components see it.
 *
 * sdpi-components exposes `window.SDPIComponents.streamDeckClient` once it has
 * loaded; several components (`ird-profile-switch`, `ird-open-settings`,
 * `ird-audio-test`, the external-link handler) send fire-and-forget frames
 * through it. This is the one place that shape and lookup live, so a change —
 * e.g. also accepting the settings-window bridge's socket, or logging a missing
 * client — is made once.
 */

/** Minimal shape of the sdpi-components client the `ird-*` components depend on. */
export interface StreamDeckClientLike {
  send(event: string, payload?: Record<string, unknown>): unknown;
  /**
   * The PI's registration, as sdpi received it in `connectElgatoStreamDeckSocket`.
   * Resolves once the host has connected the page. Optional in the type because
   * a test double, or a host build without it, may leave it out.
   */
  getConnectionInfo?(): Promise<unknown>;
  /**
   * The event sdpi dispatches each inbound `sendToPropertyInspector` frame on,
   * the whole frame as the argument (its `payload` is what the plugin sent).
   * Its dispatcher calls the handlers in turn with no try/catch and replays
   * nothing to a late subscriber. Optional for the same reason as above.
   */
  sendToPropertyInspector?: PluginMessageEventLike;
}

/** The part of sdpi's event manager a listener uses (`subscribe` / `unsubscribe`). */
export interface PluginMessageEventLike {
  subscribe(handler: (message: unknown) => void): void;
  unsubscribe?(handler: (message: unknown) => void): void;
}

/**
 * The part of the PI registration the components read: the action's UUID and
 * the controller it sits on. Every field is optional, since each is a host's
 * to send: Elgato and the Mirabox host send `actionInfo` natively, the Ulanzi
 * bridge synthesises it (with no controller), and the settings window's page
 * registers with no action at all.
 */
export interface ConnectionInfoLike {
  actionInfo?: {
    /** The action UUID, e.g. `com.iracedeck.sd.core.replay-transport`. */
    action?: unknown;
    payload?: { controller?: unknown };
  };
}

/** The surface a PI belongs to: a dial (`Encoder`) or anything else (`Keypad`). */
export type ResolvedController = "Encoder" | "Keypad";

interface SDPIComponentsGlobal {
  SDPIComponents?: { streamDeckClient?: StreamDeckClientLike };
}

/** Read the sdpi-components client off the global scope, if it has loaded. */
export function getStreamDeckClient(): StreamDeckClientLike | undefined {
  return (globalThis as SDPIComponentsGlobal).SDPIComponents?.streamDeckClient;
}

/**
 * Send a `sendToPlugin` frame, fire-and-forget: no client (sdpi-components
 * unavailable) is a silent no-op, and a rejected send never surfaces as an
 * unhandled promise rejection. Returns whether a client was there to send to.
 */
export function sendToPlugin(payload: Record<string, unknown>): boolean {
  const client = getStreamDeckClient();

  if (!client) return false;

  void Promise.resolve(client.send("sendToPlugin", payload)).catch(() => {});

  return true;
}

/**
 * The client's connection info, read without catching: no client resolves to
 * `undefined`, a client whose lookup throws (or which lacks the method) throws.
 * `resolveController` needs the two told apart; everyone else wants
 * `getConnectionInfo`.
 */
async function readConnectionInfo(): Promise<ConnectionInfoLike | undefined> {
  const client = getStreamDeckClient();

  if (!client) return undefined;

  // Called as a method, so a client that lacks it throws here, as the inline
  // resolver's `client.getConnectionInfo()` did.
  const info: unknown = await (client as { getConnectionInfo(): Promise<unknown> }).getConnectionInfo();

  return typeof info === "object" && info !== null ? (info as ConnectionInfoLike) : undefined;
}

/**
 * The PI's registration (`streamDeckClient.getConnectionInfo()`), or `null`
 * when sdpi-components is unavailable, the info is not an object, or the
 * lookup throws. Never rejects.
 */
export async function getConnectionInfo(): Promise<ConnectionInfoLike | null> {
  try {
    return (await readConnectionInfo()) ?? null;
  } catch {
    return null;
  }
}

/**
 * Which surface a reported controller means (#759, #1329): `"Encoder"` for a
 * Stream Deck + dial and for the Mirabox host's `"Knob"`, `"Keypad"` for
 * anything else, a missing controller included (a host that declares no dials
 * sends none). Pure.
 */
export function classifyController(controller: unknown): ResolvedController {
  return controller === "Encoder" || controller === "Knob" ? "Encoder" : "Keypad";
}

/**
 * The surface this PI instance sits on, from the registration's
 * `actionInfo.payload.controller`. No sdpi client resolves to `"Keypad"`; a
 * lookup that throws resolves to `null`, the surface being unknown then. A
 * caller that only asks `=== "Encoder"` keeps the keypad view on a `null`;
 * Audio Controls also wires neither surface on one (#1196).
 *
 * The bundle installs this as `window.irdResolveController` on load
 * (`installResolveController`), which every dial PI's inline script calls;
 * before #1813 it was an inline script in `dial-controller.ejs`, which only
 * the dial PIs included, so the banner of a key-only PI could not share it.
 */
export async function resolveController(): Promise<ResolvedController | null> {
  try {
    return classifyController((await readConnectionInfo())?.actionInfo?.payload?.controller);
  } catch {
    return null;
  }
}

declare global {
  interface Window {
    /** The controller this PI sits on (#1329, from the bundle since #1813). */
    irdResolveController?: () => Promise<ResolvedController | null>;
  }
}

/**
 * Expose `resolveController` as `window.irdResolveController`, for the dial
 * PIs' inline scripts. Idempotent, so a bundle evaluated twice installs once.
 */
export function installResolveController(win: Pick<Window, "irdResolveController"> = window): void {
  if (win.irdResolveController) return;

  win.irdResolveController = resolveController;
}
