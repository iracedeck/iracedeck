import { ContextSettings } from "@iracedeck/deck-core/testing";
import { silentLogger } from "@iracedeck/logger";
import { describe, expect, it, vi } from "vitest";

import { legacyDialSettingSeed, seedDialFromLegacySetting } from "./legacy-dial-seed.js";

/** What `seedDialFromLegacySetting` returns for a payload with something to carry over. */
const seeded = { setting: "rear-wing", dial: { setting: "rear-wing" } };

describe("legacyDialSettingSeed (#1794)", () => {
  it("is null when the builder judged the delivered payload not eligible", () => {
    expect(legacyDialSettingSeed(null)).toBeNull();
  });

  it.each([
    ["no dial", { setting: "rear-wing" }],
    ["a dial without a setting", { dial: { pressAction: "none" } }],
    ["a dial that is not an object", { dial: "rear-wing" }],
    ["a dial that is an array", { dial: ["rear-wing"] }],
  ])("is null for a builder result with %s", (_case, result) => {
    expect(legacyDialSettingSeed(result)).toBeNull();
  });

  it("adds the dial setting to a record with no dial, keeping every key there", () => {
    const seed = legacyDialSettingSeed(seeded)!;
    const record = { addedWithVersion: "3.10.0", setting: "rear-wing", keyStyle: "split" };

    expect(seed(record)).toEqual({ ...record, dial: { setting: "rear-wing" } });
    expect(record).toEqual({ addedWithVersion: "3.10.0", setting: "rear-wing", keyStyle: "split" });
  });

  it("merges onto a stored dial that has no setting, keeping its other keys", () => {
    const seed = legacyDialSettingSeed(seeded)!;
    const record = { setting: "rear-wing", dial: { pressAction: "toggle", tapAction: "none" } };

    expect(seed(record)).toEqual({
      setting: "rear-wing",
      dial: { pressAction: "toggle", tapAction: "none", setting: "rear-wing" },
    });
    expect(record.dial).toEqual({ pressAction: "toggle", tapAction: "none" });
  });

  it.each([
    ["its own setting", { dial: { setting: "front-wing" } }],
    ["a null setting", { dial: { setting: null } }],
    ["a dial that is not an object", { dial: "garbage" }],
    ["a null dial", { dial: null }],
  ])("writes nothing onto a record whose dial holds %s", (_case, record) => {
    expect(legacyDialSettingSeed(seeded)!({ setting: "rear-wing", ...record })).toBeUndefined();
  });

  it("takes the setting from the builder's result, not from the record", () => {
    // The record a parked or held seed re-runs on may carry a newer flat
    // setting; the seed still writes what was delivered.
    expect(legacyDialSettingSeed(seeded)!({ setting: "front-wing" })).toEqual({
      setting: "front-wing",
      dial: { setting: "rear-wing" },
    });
  });

  it("passes the record's add-only check onto a stored dial, and is held for the appearance", async () => {
    const logger = { ...silentLogger, warn: vi.fn() };
    const contextSettings = new ContextSettings(logger);
    const setSettings = vi.fn(async (_settings: Record<string, unknown>) => {});
    const action = { id: "ctx", setSettings };
    const ev = (settings: Record<string, unknown>) => ({ action, payload: { settings } }) as never;
    const stored = { setting: "rear-wing", dial: { pressAction: "toggle" } };

    contextSettings.appear(ev(stored));
    await contextSettings.seed(ev(stored), legacyDialSettingSeed(seeded)!);
    // A PI whole-form write from an older view drops the dial: the held seed re-adds it.
    await contextSettings.receive(ev({ setting: "rear-wing" }));

    expect(setSettings.mock.calls).toEqual([
      [{ setting: "rear-wing", dial: { pressAction: "toggle", setting: "rear-wing" } }],
      [{ setting: "rear-wing", dial: { setting: "rear-wing" } }],
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe("seedDialFromLegacySetting", () => {
  const turned = ["tc-slot-1", "tc-slot-2"];

  it("carries over the setting of a dial placed before dials had their own", () => {
    expect(seedDialFromLegacySetting({ setting: "tc-slot-2", flagsOverlay: true }, turned)).toEqual({
      setting: "tc-slot-2",
      flagsOverlay: true,
      dial: { setting: "tc-slot-2" },
    });
  });

  it.each([
    ["a dial with settings of its own", { setting: "tc-slot-2", dial: {} }],
    ["a setting a dial can't turn", { setting: "tc-toggle" }],
    ["no setting", {}],
    ["something else than settings", ["tc-slot-2"]],
    ["nothing", null],
  ])("leaves %s alone", (_case, raw) => {
    expect(seedDialFromLegacySetting(raw, turned)).toBeNull();
  });
});
