import { isPlainJsonObject } from "@iracedeck/app-constants";
import { describe, expect, it } from "vitest";

import { isPropertyInspectorMessage } from "./property-inspector-message.js";

/**
 * The predicate itself is `isPlainJsonObject`, tested once in
 * `@iracedeck/app-constants`' `effective-settings.test.ts`. What is held here
 * is the delegation: the adapters' test answers exactly as that one does.
 */
describe("isPropertyInspectorMessage (#1864)", () => {
  const hostile = new Proxy(
    {},
    {
      getPrototypeOf(): never {
        throw new Error("boom");
      },
    },
  );

  const payloads: ReadonlyArray<readonly [string, unknown]> = [
    ["a plain object", { event: "effectiveSettingsRequest", version: 1 }],
    ["one parsed from JSON", JSON.parse('{"event":"openSettings"}')],
    ["one with a null prototype", Object.create(null)],
    ["null", null],
    ["an array", ["openSettings"]],
    ["a string", "openSettings"],
    ["a number", 42],
    ["a Map", new Map()],
    ["a class instance", new (class Message {})()],
    ["a proxy whose prototype read throws", hostile],
  ];

  it.each(payloads)("answers as isPlainJsonObject for %s", (_what, payload) => {
    expect(isPropertyInspectorMessage(payload)).toBe(isPlainJsonObject(payload));
  });

  it("accepts a plain object and refuses an array, so the delegation is not vacuous", () => {
    expect(isPropertyInspectorMessage({})).toBe(true);
    expect(isPropertyInspectorMessage([])).toBe(false);
    expect(isPropertyInspectorMessage(hostile)).toBe(false);
  });
});
