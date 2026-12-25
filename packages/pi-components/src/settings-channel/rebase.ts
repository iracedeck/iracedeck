/**
 * The rebase every page applies to its global-settings saves (issue #1931).
 *
 * sdpi-components keeps one snapshot of the global settings per page and sends
 * the WHOLE of it on every save. A page whose snapshot is older than the
 * plugin's store would so write back every key that changed elsewhere since,
 * a withdrawn consent (`usageDataEnabled`) among them. The plugin cannot see
 * that: it knows what it sent to a page, not what the page had received when
 * its user saved. The page does, so the page sends only the keys that differ
 * from the last `didReceiveGlobalSettings` it was handed, and the plugin's
 * fake host merges that partial into the store.
 *
 * Only for the plugin's loopback server. The deck host REPLACES its copy with
 * what it is sent, so a frame that goes there stays whole.
 *
 * Pure: no DOM, no sockets. The settings-channel router (every Property
 * Inspector) and the settings-window bridge each hold one per page.
 */

export type PiFrame = Record<string, unknown> & { event?: unknown; payload?: unknown };

export interface SettingsRebaser {
  /**
   * Every frame handed to sdpi; a `didReceiveGlobalSettings` becomes the base.
   *
   * `true` when it holds another value for a key this page has saved since the
   * push before it. The two may have crossed on the way, and the plugin never
   * echoes a save to its writer, so the page would go on showing the old value
   * over a store that holds the new one: ask for the settings once more. The
   * socket keeps order, so that answer is from after the save. A change made
   * elsewhere after the save looks the same, and then the extra read changes
   * nothing.
   */
  received(frame: PiFrame): boolean;
  /**
   * The frame to send for one sdpi sent: a `setGlobalSettings` cut to the keys
   * that differ from the base, `undefined` when none does, any other frame as
   * it is. What is returned counts as sent, so it moves the base: the plugin
   * never echoes a page's own write back to it, and a key saved once must
   * neither be sent again with a later save nor be mistaken for untouched when
   * the user changes it back.
   */
  toSend(frame: PiFrame): PiFrame | undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function createSettingsRebaser(): SettingsRebaser {
  // Each value as JSON, never by reference: sdpi writes a change into the very
  // object it was handed.
  const base = new Map<string, string | undefined>();
  /** What this page has saved since the last push. */
  const saved = new Map<string, string | undefined>();

  return {
    received(frame) {
      if (frame.event !== "didReceiveGlobalSettings") return false;

      const settings = asRecord(asRecord(frame.payload)?.settings);

      if (settings === undefined) return false;

      base.clear();

      for (const [key, value] of Object.entries(settings)) base.set(key, JSON.stringify(value));

      const crossed = [...saved].some(([key, json]) => base.get(key) !== json);

      saved.clear();

      return crossed;
    },

    toSend(frame) {
      if (frame.event !== "setGlobalSettings") return frame;

      const settings = asRecord(frame.payload);

      if (settings === undefined) return frame;

      const changed: Record<string, unknown> = {};

      for (const [key, value] of Object.entries(settings)) {
        const json = JSON.stringify(value);

        if (base.has(key) && base.get(key) === json) continue;

        changed[key] = value;
        base.set(key, json);
        saved.set(key, json);
      }

      return Object.keys(changed).length === 0 ? undefined : { ...frame, payload: changed };
    },
  };
}
