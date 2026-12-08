import { describe, expect, it } from "vitest";

import {
  EFFECTIVE_SETTINGS_EVENT,
  EFFECTIVE_SETTINGS_REQUEST_EVENT,
  EFFECTIVE_SETTINGS_VERSION,
  isEffectiveSettingsRequest,
  isPlainJsonObject,
  parseEffectiveSettingsMessage,
} from "./effective-settings.js";

/** A payload whose `event` getter throws, standing in for anything hostile a host might hand over. */
function throwingPayload(): object {
  return Object.defineProperty({}, "event", {
    enumerable: true,
    get(): never {
      throw new Error("boom");
    },
  });
}

describe("the effective-settings vocabulary (#1864)", () => {
  it("names the two events and version 1", () => {
    expect(EFFECTIVE_SETTINGS_REQUEST_EVENT).toBe("effectiveSettingsRequest");
    expect(EFFECTIVE_SETTINGS_EVENT).toBe("effectiveSettings");
    expect(EFFECTIVE_SETTINGS_VERSION).toBe(1);
  });
});

describe("isPlainJsonObject (#1864)", () => {
  it("accepts a plain object, one parsed from JSON and one with a null prototype", () => {
    expect(isPlainJsonObject({})).toBe(true);
    expect(isPlainJsonObject({ event: "effectiveSettingsRequest", version: 1 })).toBe(true);
    expect(isPlainJsonObject(JSON.parse('{"event":"openSettings"}'))).toBe(true);
    expect(isPlainJsonObject(Object.create(null))).toBe(true);
  });

  it("refuses every value that is not a plain object", () => {
    for (const value of [null, undefined, "openSettings", 0, 1, true, [], [{ event: "x" }], () => undefined]) {
      expect(isPlainJsonObject(value), String(value)).toBe(false);
    }

    expect(isPlainJsonObject(new Map())).toBe(false);
    expect(isPlainJsonObject(new Date())).toBe(false);
    expect(isPlainJsonObject(new (class Message {})())).toBe(false);
    expect(isPlainJsonObject(Object.create({ inherited: true }))).toBe(false);
  });

  it("refuses, without throwing, a proxy whose prototype read throws", () => {
    const hostile = new Proxy(
      {},
      {
        getPrototypeOf(): never {
          throw new Error("boom");
        },
      },
    );

    expect(() => isPlainJsonObject(hostile)).not.toThrow();
    expect(isPlainJsonObject(hostile)).toBe(false);
  });

  it("refuses, without throwing, a revoked proxy, on which Array.isArray itself throws", () => {
    const { proxy, revoke } = Proxy.revocable({}, {});

    revoke();

    expect(() => Array.isArray(proxy)).toThrow(TypeError);
    expect(() => isPlainJsonObject(proxy)).not.toThrow();
    expect(isPlainJsonObject(proxy)).toBe(false);
  });
});

describe("isEffectiveSettingsRequest", () => {
  it("accepts a version-1 request", () => {
    expect(isEffectiveSettingsRequest({ event: EFFECTIVE_SETTINGS_REQUEST_EVENT, version: 1 })).toBe(true);
  });

  it("ignores unknown fields", () => {
    expect(
      isEffectiveSettingsRequest({ event: EFFECTIVE_SETTINGS_REQUEST_EVENT, version: 1, paths: ["dial.mode"], x: {} }),
    ).toBe(true);
  });

  it("accepts a request parsed from JSON, and one with a null prototype", () => {
    expect(isEffectiveSettingsRequest(JSON.parse('{"event":"effectiveSettingsRequest","version":1}'))).toBe(true);
    expect(
      isEffectiveSettingsRequest(
        Object.assign(Object.create(null) as object, { event: EFFECTIVE_SETTINGS_REQUEST_EVENT, version: 1 }),
      ),
    ).toBe(true);
  });

  it("refuses another event, another version and a missing version", () => {
    expect(isEffectiveSettingsRequest({ event: EFFECTIVE_SETTINGS_EVENT, version: 1 })).toBe(false);
    expect(isEffectiveSettingsRequest({ event: "switchToProfile", profile: "x" })).toBe(false);
    expect(isEffectiveSettingsRequest({ event: EFFECTIVE_SETTINGS_REQUEST_EVENT, version: 2 })).toBe(false);
    expect(isEffectiveSettingsRequest({ event: EFFECTIVE_SETTINGS_REQUEST_EVENT, version: "1" })).toBe(false);
    expect(isEffectiveSettingsRequest({ event: EFFECTIVE_SETTINGS_REQUEST_EVENT })).toBe(false);
  });

  it("refuses a payload that is not a plain object, without throwing", () => {
    for (const payload of [
      null,
      undefined,
      "effectiveSettingsRequest",
      1,
      true,
      [],
      [EFFECTIVE_SETTINGS_REQUEST_EVENT],
    ]) {
      expect(isEffectiveSettingsRequest(payload), JSON.stringify(payload)).toBe(false);
    }

    expect(isEffectiveSettingsRequest(new Map([["event", EFFECTIVE_SETTINGS_REQUEST_EVENT]]))).toBe(false);
    expect(isEffectiveSettingsRequest(throwingPayload())).toBe(false);
  });
});

describe("parseEffectiveSettingsMessage", () => {
  const message = (values: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    event: EFFECTIVE_SETTINGS_EVENT,
    version: 1,
    values,
    ...extra,
  });

  it("accepts a version-1 message and returns its values", () => {
    expect(parseEffectiveSettingsMessage(message({ "dial.mode": "cycle-driving", ticks: 2, on: false }))).toEqual({
      "dial.mode": "cycle-driving",
      ticks: 2,
      on: false,
    });
  });

  it("accepts empty values", () => {
    expect(parseEffectiveSettingsMessage(message({}))).toEqual({});
  });

  it("ignores unknown top-level fields", () => {
    expect(
      parseEffectiveSettingsMessage(message({ a: "b" }, { context: "ctx-1", sentAt: 12, meta: { x: 1 } })),
    ).toEqual({ a: "b" });
  });

  it("skips entries whose value is not a string, a finite number or a boolean, keeping the rest", () => {
    expect(
      parseEffectiveSettingsMessage(
        message({
          keep: "yes",
          zero: 0,
          nested: { mode: "x" },
          list: ["x"],
          none: null,
          missing: undefined,
          nan: Number.NaN,
          inf: Number.POSITIVE_INFINITY,
          big: 1n,
          also: true,
        }),
      ),
    ).toEqual({ keep: "yes", zero: 0, also: true });
  });

  it("keeps a __proto__ path as a path, never as the result's prototype", () => {
    const parsed = parseEffectiveSettingsMessage(
      JSON.parse('{"event":"effectiveSettings","version":1,"values":{"__proto__":"x","a":"b"}}'),
    );

    expect(parsed).not.toBeNull();
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(Object.keys(parsed ?? {}).sort()).toEqual(["__proto__", "a"]);
  });

  it("refuses another event and another version", () => {
    expect(
      parseEffectiveSettingsMessage({ ...message({ a: "b" }), event: EFFECTIVE_SETTINGS_REQUEST_EVENT }),
    ).toBeNull();
    expect(parseEffectiveSettingsMessage({ ...message({ a: "b" }), event: "other" })).toBeNull();
    expect(parseEffectiveSettingsMessage({ ...message({ a: "b" }), version: 2 })).toBeNull();
    expect(parseEffectiveSettingsMessage({ ...message({ a: "b" }), version: "1" })).toBeNull();
    expect(parseEffectiveSettingsMessage({ event: EFFECTIVE_SETTINGS_EVENT, values: { a: "b" } })).toBeNull();
  });

  it("refuses a values that is not a plain object", () => {
    for (const values of [undefined, null, "dial.mode", 1, [], [["dial.mode", "x"]], new Map([["a", "b"]])]) {
      expect(parseEffectiveSettingsMessage(message(values)), String(values)).toBeNull();
    }
  });

  it("refuses a payload that is not a plain object, without throwing", () => {
    for (const payload of [null, undefined, "effectiveSettings", 1, false, [message({ a: "b" })]]) {
      expect(parseEffectiveSettingsMessage(payload), JSON.stringify(payload)).toBeNull();
    }

    expect(parseEffectiveSettingsMessage(throwingPayload())).toBeNull();
  });
});
