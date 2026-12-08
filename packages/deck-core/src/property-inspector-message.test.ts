import { describe, expect, it } from "vitest";

import { isPropertyInspectorMessage } from "./property-inspector-message.js";

describe("isPropertyInspectorMessage (#1864)", () => {
  it("accepts a plain object, one parsed from JSON and one with a null prototype", () => {
    expect(isPropertyInspectorMessage({})).toBe(true);
    expect(isPropertyInspectorMessage({ event: "effectiveSettingsRequest", version: 1 })).toBe(true);
    expect(isPropertyInspectorMessage(JSON.parse('{"event":"openSettings"}'))).toBe(true);
    expect(isPropertyInspectorMessage(Object.create(null))).toBe(true);
  });

  it("refuses every payload that is not a plain object", () => {
    for (const payload of [null, undefined, "openSettings", 0, 1, true, [], [{ event: "x" }], () => undefined]) {
      expect(isPropertyInspectorMessage(payload), String(payload)).toBe(false);
    }

    expect(isPropertyInspectorMessage(new Map())).toBe(false);
    expect(isPropertyInspectorMessage(new Date())).toBe(false);
    expect(isPropertyInspectorMessage(new (class Message {})())).toBe(false);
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

    expect(isPropertyInspectorMessage(hostile)).toBe(false);
  });
});
