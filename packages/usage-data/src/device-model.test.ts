import { DeviceType } from "@iracedeck/deck-core";
import { DEVICE_MODEL_PATTERN } from "@iracedeck/usage-report";
import { describe, expect, it } from "vitest";

import { DEVICE_MODEL_SLUGS, deviceModelSlug } from "./device-model.js";

/** The kebab case of an enum member's name, as the wire spells a model. */
const kebab = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();

describe("deviceModelSlug", () => {
  it("spells every DeviceType member as its name in kebab case", () => {
    const members = Object.entries(DeviceType).filter(([, value]) => typeof value === "number");

    expect(members.length).toBeGreaterThan(0);

    for (const [name, id] of members) {
      expect(DEVICE_MODEL_SLUGS[id as DeviceType], name).toBe(kebab(name));
      expect(deviceModelSlug("elgato", id as number)).toMatch(DEVICE_MODEL_PATTERN);
    }
  });

  it("names the host and the model", () => {
    expect(deviceModelSlug("elgato", DeviceType.StreamDeckPlus)).toBe("elgato:stream-deck-plus");
    expect(deviceModelSlug("elgato", DeviceType.StreamDeckXL)).toBe("elgato:stream-deck-xl");
  });

  it("is `<host>:unknown` when the host reports no type", () => {
    expect(deviceModelSlug("mirabox", undefined)).toBe("mirabox:unknown");
  });

  it("names a type newer than this build by its id rather than folding it into unknown", () => {
    expect(deviceModelSlug("elgato", 99)).toBe("elgato:type-99");
    expect(deviceModelSlug("elgato", -1)).toBe("elgato:unknown");
    expect(deviceModelSlug("elgato", 1.5)).toBe("elgato:unknown");
  });

  it("is null when the host makes no valid slug", () => {
    expect(deviceModelSlug("Elgato Inc", 7)).toBeNull();
  });
});
