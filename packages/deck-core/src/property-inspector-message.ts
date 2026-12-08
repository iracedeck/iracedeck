/**
 * The one test of whether a Property Inspector's `sendToPlugin` payload is
 * delivered to an action (#1864). `IDeckActionHandler.onSendToPlugin`'s
 * contract is that an adapter delivers a payload that is a plain object and
 * drops any other (an array, a string, `null`), so every adapter asks this one
 * predicate rather than each writing its own.
 *
 * Design: docs/superpowers/specs/2026-11-30-issue-1864-plugin-to-pi-channel.md (decision 2).
 */

/**
 * Whether `payload` is a plain object: not `null`, not an array, and with
 * `Object.prototype` or `null` as its prototype, which is what `JSON.parse`
 * makes of a `{…}`. Never throws.
 */
export function isPropertyInspectorMessage(payload: unknown): payload is Record<string, unknown> {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return false;

  try {
    const prototype: unknown = Object.getPrototypeOf(payload);

    return prototype === Object.prototype || prototype === null;
  } catch {
    // A proxy whose `getPrototypeOf` trap throws is no plain object.
    return false;
  }
}
