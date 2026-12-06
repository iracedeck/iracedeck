/**
 * The device model slug of the install report's `devices` (spec §3):
 * `<host>:<model>`, the model being the deck-core `DeviceType` member's name in
 * kebab case (`elgato:stream-deck-plus`), `<host>:unknown` where the host
 * reports no type (Mirabox and Ulanzi today).
 *
 * The names are spelled out here rather than derived from the enum at run
 * time, for two reasons: a model slug is a published wire value, which a
 * rename of an enum member must not silently change; and `deck-core` stays a
 * type-only dependency of this package (spec §2). The `satisfies` makes a
 * member added to `DeviceType` a compile error here until it has a slug.
 */
import type { DeviceType } from "@iracedeck/deck-core";
import { DEVICE_MODEL_PATTERN } from "@iracedeck/usage-report";

/** Each Elgato `DeviceType` id's model slug: the member name in kebab case. */
export const DEVICE_MODEL_SLUGS = {
  0: "stream-deck",
  1: "stream-deck-mini",
  2: "stream-deck-xl",
  3: "stream-deck-mobile",
  4: "corsair-g-keys",
  5: "stream-deck-pedal",
  6: "corsair-voyager",
  7: "stream-deck-plus",
  8: "scuf-controller",
  9: "stream-deck-neo",
  10: "stream-deck-studio",
  11: "virtual-stream-deck",
  12: "galleon100-sd",
  13: "stream-deck-plus-xl",
} as const satisfies Record<DeviceType, string>;

/** The model part when the host reports no device type. */
export const UNKNOWN_DEVICE_MODEL = "unknown";

/**
 * The `<host>:<model>` slug of a deck. `deviceType` is the Elgato `DeviceType`
 * id `IDeckActionContext.deviceType` carries; an id this table does not know
 * (a deck newer than this build) becomes `type-<id>`, so it still shows up
 * rather than folding into `unknown`. `null` when `host` makes no valid slug.
 */
export function deviceModelSlug(host: string, deviceType: number | undefined): string | null {
  let model: string = UNKNOWN_DEVICE_MODEL;

  if (deviceType !== undefined && Number.isSafeInteger(deviceType) && deviceType >= 0) {
    model = (DEVICE_MODEL_SLUGS as Readonly<Record<number, string>>)[deviceType] ?? `type-${deviceType}`;
  }

  const slug = `${host}:${model}`;

  return DEVICE_MODEL_PATTERN.test(slug) ? slug : null;
}
