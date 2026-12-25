import { describe, expect, it } from "vitest";

import { createSettingsRebaser, type PiFrame } from "./rebase.js";

const push = (settings: Record<string, unknown>): PiFrame => ({
  event: "didReceiveGlobalSettings",
  payload: { settings },
});
const save = (payload: unknown): PiFrame => ({ event: "setGlobalSettings", context: "c", payload });

describe("createSettingsRebaser", () => {
  it("sends only the keys that differ from the last settings received", () => {
    const rebaser = createSettingsRebaser();

    rebaser.received(push({ consent: true, volume: 10, colors: { a: 1 } }));

    expect(rebaser.toSend(save({ consent: true, volume: 20, colors: { a: 1 }, added: "x" }))).toEqual(
      save({ volume: 20, added: "x" }),
    );
  });

  it("sends nothing when nothing differs", () => {
    const rebaser = createSettingsRebaser();

    rebaser.received(push({ volume: 10 }));

    expect(rebaser.toSend(save({ volume: 10 }))).toBeUndefined();
  });

  it("sees a change sdpi wrote into the very object it was handed, nested ones too", () => {
    const rebaser = createSettingsRebaser();
    const settings = { volume: 10, colors: { a: 1 } };

    rebaser.received(push(settings));
    settings.volume = 20;
    settings.colors.a = 2;

    expect(rebaser.toSend(save(settings))).toEqual(save({ volume: 20, colors: { a: 2 } }));
  });

  it("sends a key once, and again when it is changed back: the plugin echoes no write to its writer", () => {
    const rebaser = createSettingsRebaser();

    rebaser.received(push({ a: 1, b: 1 }));
    rebaser.toSend(save({ a: 2, b: 1 }));

    // An unrelated save does not repeat `a`, which may have changed elsewhere since.
    expect(rebaser.toSend(save({ a: 2, b: 2 }))).toEqual(save({ b: 2 }));
    expect(rebaser.toSend(save({ a: 1, b: 2 }))).toEqual(save({ a: 1 }));
  });

  it("says when a push disagrees with a save made since the last one, once", () => {
    const rebaser = createSettingsRebaser();

    expect(rebaser.received(push({ a: 1, b: 1 }))).toBe(false);
    rebaser.toSend(save({ a: 2, b: 1 }));
    expect(rebaser.received(push({ a: 1, b: 5 }))).toBe(true);
    expect(rebaser.received(push({ a: 1, b: 6 }))).toBe(false);

    rebaser.toSend(save({ a: 3, b: 6 }));
    expect(rebaser.received(push({ a: 3, b: 7 }))).toBe(false);
  });

  it("a new push replaces the base whole", () => {
    const rebaser = createSettingsRebaser();

    rebaser.received(push({ a: 1, b: 1 }));
    rebaser.received(push({ a: 2 }));

    expect(rebaser.toSend(save({ a: 1, b: 1 }))).toEqual(save({ a: 1, b: 1 }));
  });

  it("sends everything before anything was received, and other frames and odd payloads as they are", () => {
    const rebaser = createSettingsRebaser();
    const read: PiFrame = { event: "getGlobalSettings" };

    expect(rebaser.toSend(save({ a: 1 }))).toEqual(save({ a: 1 }));
    expect(rebaser.toSend(read)).toBe(read);
    expect(rebaser.toSend(save([1]))).toEqual(save([1]));

    rebaser.received({ event: "didReceiveGlobalSettings", payload: null });
    rebaser.received({ event: "didReceiveSettings", payload: { settings: { a: 2 } } });
    expect(rebaser.toSend(save({ a: 1 }))).toBeUndefined();
  });
});
