/**
 * The effective-settings messages between an action and its Property Inspector
 * (issue #1864), in the `app-constants` leaf so the plugin side that answers
 * them (deck-core's `EffectiveSettingsChannel`) and the Property Inspector
 * bundle that asks (`pi-components`' `irdEffectiveSettings`) name one shape
 * without depending on one another, as `CameraCatalogView` does for #1653.
 *
 * The PI sends one {@link EffectiveSettingsRequest} through `sendToPlugin` once
 * it is listening; the plugin answers with an {@link EffectiveSettingsMessage}
 * through `sendToPropertyInspector`, and pushes another whenever the values it
 * reports change. Messages are told apart by `event`, as every `sendToPlugin`
 * command is.
 *
 * **Versioning.** `version` is 1, and a reader refuses any other version: a
 * refused message renders as if none came, and the plugin ignores a request
 * whose version it does not know. Adding a setting path or a top-level field
 * is not a version change; `version` changes only for a breaking one (a field's
 * meaning changes, or a field is removed or renamed). So both readers here are
 * lenient about what they do not know.
 *
 * Design: docs/superpowers/specs/2026-11-30-issue-1864-plugin-to-pi-channel.md (decision 5).
 */

/** The `event` of a PI's request for the settings its action actually uses. */
export const EFFECTIVE_SETTINGS_REQUEST_EVENT = "effectiveSettingsRequest";

/** The `event` of the plugin's answer, and of each later push. */
export const EFFECTIVE_SETTINGS_EVENT = "effectiveSettings";

/** The one version this build writes and reads. */
export const EFFECTIVE_SETTINGS_VERSION = 1;

/** PI to plugin, through `sendToPlugin`. */
export interface EffectiveSettingsRequest {
  event: typeof EFFECTIVE_SETTINGS_REQUEST_EVENT;
  version: typeof EFFECTIVE_SETTINGS_VERSION;
}

/** Plugin to PI, through `sendToPropertyInspector`. */
export interface EffectiveSettingsMessage {
  event: typeof EFFECTIVE_SETTINGS_EVENT;
  version: typeof EFFECTIVE_SETTINGS_VERSION;
  /**
   * Setting path, as an sdpi `setting` attribute spells it (`dial.mode`), to
   * the value the action uses for it, for the paths where that can differ from
   * what the stored settings say. JSON primitives only, since a control's
   * `default` attribute is a string.
   */
  values: Record<string, string | number | boolean>;
}

/**
 * Whether `value` is a plain object: not `null`, not an array, and with
 * `Object.prototype` or `null` as its prototype, which is what `JSON.parse`
 * makes of a `{…}`. A `Map`, a `Date` or a class instance is not one. Never
 * throws: a revoked proxy, or one whose `getPrototypeOf` trap throws, is no
 * plain object.
 *
 * The one test of a JSON object payload on both sides of the Property
 * Inspector channel (#1864): these readers, and deck-core's
 * `isPropertyInspectorMessage`, which every adapter asks before delivering a
 * PI's `sendToPlugin`.
 */
export function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;

  try {
    // Inside the guard: `Array.isArray` throws on a revoked proxy.
    if (Array.isArray(value)) return false;

    const prototype: unknown = Object.getPrototypeOf(value);

    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

/** A value `values` may carry: a string, a finite number or a boolean. */
function isEffectiveValue(value: unknown): value is string | number | boolean {
  return (
    typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))
  );
}

/**
 * Whether a PI message is a request this build answers: a plain object whose
 * `event` is {@link EFFECTIVE_SETTINGS_REQUEST_EVENT} and whose `version` is
 * {@link EFFECTIVE_SETTINGS_VERSION}. Unknown fields are ignored. Pure; never
 * throws.
 */
export function isEffectiveSettingsRequest(message: unknown): message is EffectiveSettingsRequest {
  try {
    return (
      isPlainJsonObject(message) &&
      message.event === EFFECTIVE_SETTINGS_REQUEST_EVENT &&
      message.version === EFFECTIVE_SETTINGS_VERSION
    );
  } catch {
    return false;
  }
}

/**
 * The `values` of a message this build reads, or `null`. Returns `null` only
 * for a payload that is not a plain object, another `event`, another `version`,
 * or a `values` that is not a plain object. Unknown top-level fields are
 * ignored, and a `values` entry whose value is not a string, a finite number or
 * a boolean is skipped rather than refusing the message. Pure; never throws.
 */
export function parseEffectiveSettingsMessage(payload: unknown): Record<string, string | number | boolean> | null {
  try {
    if (!isPlainJsonObject(payload)) return null;

    if (payload.event !== EFFECTIVE_SETTINGS_EVENT || payload.version !== EFFECTIVE_SETTINGS_VERSION) return null;

    const values = payload.values;

    if (!isPlainJsonObject(values)) return null;

    // `Object.fromEntries` defines each key as an own property, so a `__proto__`
    // path stays a path rather than reaching the prototype.
    return Object.fromEntries(Object.entries(values).filter(([, value]) => isEffectiveValue(value))) as Record<
      string,
      string | number | boolean
    >;
  } catch {
    return null;
  }
}
