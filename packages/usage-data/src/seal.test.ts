import { GlobalSettingsSchema } from "@iracedeck/settings";
import {
  ActionSettingsSchema,
  ENVELOPE_PACKING_BYTES,
  INSTALL_REPORT_CAPS,
  type InstallReportV1,
  InstallReportV1Schema,
  MINUTES_PER_DAY,
} from "@iracedeck/usage-report";
import { describe, expect, it, vi } from "vitest";

import { createDayAggregate, type DayAggregate } from "./day-aggregate.js";
import {
  actionSettingsHistogram,
  bindingStateOf,
  buildInstallReport,
  envelopeBytes,
  readSealInputs,
  reportedMinutes,
  sealDay,
  type SealInputs,
  truncateToCaps,
} from "./seal.js";
import { createTraitTallies, tallySession } from "./trait-tallies.js";
import type { UsageSources } from "./types.js";

const INSTALL_ID = "3b241101-e2bb-4255-8caf-4136c566a962";
const DATE = "2026-11-30";

/** Global settings as the cache holds them, with three bindings stored beside them. */
function globalSettings(): Record<string, unknown> {
  return {
    ...GlobalSettingsSchema.parse({ driverName: "Jane Doe", simHubHost: "my-pc.local" }),
    blackBoxLapTiming: JSON.stringify({ type: "keyboard", key: "f1", modifiers: ["ctrl"], code: "F1" }),
    pitBoxFuel: { type: "simhub", role: "Fuel" },
  };
}

function inputs(overrides: Partial<SealInputs> = {}): SealInputs {
  return {
    installId: INSTALL_ID,
    build: {
      pluginVersion: "3.11.0",
      channel: "stable",
      platform: "stream-deck",
      host: { name: "Stream Deck", version: "7.1.0" },
      windows: "10.0.26300",
      arch: "x64",
    },
    globalSettings: globalSettings(),
    bindingKeys: ["blackBoxLapTiming", "pitBoxFuel", "blackBoxStandings"],
    voicePack: "default::shawn",
    displayUnits: "metric",
    nativeAddons: [
      { addon: "iracing-native", kind: "native" },
      { addon: "audio-native", kind: "mock" },
    ],
    traits: createTraitTallies(),
    ...overrides,
  };
}

/** A day with one of everything. */
function aDay(): DayAggregate {
  return {
    ...createDayAggregate(DATE),
    sim: "iracing",
    minutes: { plugin: 250, sim: 104 },
    presses: [
      { action: "fuel-service", mode: "add-fuel", surface: "key", length: "3-6h", count: 40 },
      { action: "fuel-service", mode: "add-fuel", surface: "key", length: "no-session", count: 2 },
    ],
    dialTicks: [{ action: "black-box", mode: "-", length: "lt20m", ticks: 12 }],
    callouts: [{ callout: "spotter.clear", length: "20-45m", count: 3 }],
    errors: [{ kind: "warning:settings-window-open", count: 1 }],
    layout: [{ action: "fuel-service", mode: "add-fuel", surface: "key", contexts: ["a", "b"] }],
    devices: [{ model: "elgato:stream-deck-plus", decks: ["deck-a"] }],
    contextSettings: [
      { context: "a", action: "fuel-service", values: { mode: "add-fuel", amount: 5 } },
      { context: "b", action: "fuel-service", values: { mode: "add-fuel", amount: 10 } },
    ],
    sessions: { byKind: [{ kind: "race", count: 1 }], byScheduled: [{ scheduled: "3-6h", count: 1 }] },
  };
}

describe("reportedMinutes", () => {
  it.each([
    [0, 0],
    [1, 0],
    [2, 0],
    [2.49, 0],
    [2.5, 5],
    [3, 5],
    [7, 5],
    [7.5, 10],
    [8, 10],
    [12, 10],
    [13, 15],
    [104, 105],
    [250, 250],
    [1437, 1435],
    [1438, MINUTES_PER_DAY],
    [1439, MINUTES_PER_DAY],
    [MINUTES_PER_DAY, MINUTES_PER_DAY],
    [5000, MINUTES_PER_DAY],
    [-3, 0],
    [Number.NaN, 0],
  ])("rounds %d minutes to %d", (minutes, expected) => {
    expect(reportedMinutes(minutes)).toBe(expected);
  });
});

describe("bindingStateOf", () => {
  it.each([
    ["absent", undefined, "unbound"],
    ["empty", "", "unbound"],
    ["not JSON", "{oops", "unbound"],
    [
      "a keyboard binding as JSON",
      JSON.stringify({ type: "keyboard", key: "f1", modifiers: [], code: "F1" }),
      "keyboard",
    ],
    ["a legacy keyboard binding without a type", { key: "f2", code: "F2" }, "keyboard"],
    [
      "a keyboard binding with modifiers it can send",
      { key: "f1", code: "F1", modifiers: ["ctrl", "alt"] },
      "keyboard",
    ],
    ["a keyboard binding with no code", { key: "f2" }, "unbound"],
    ["a keyboard binding with an empty code", { key: "f2", code: "" }, "unbound"],
    ["a keyboard binding with a code that has no scan code", { key: "f13", code: "F13" }, "unbound"],
    [
      "a keyboard binding with a modifier that cannot be sent",
      { key: "f1", code: "F1", modifiers: ["meta"] },
      "unbound",
    ],
    ["a keyboard binding with no key", { type: "keyboard", key: "" }, "unbound"],
    ["a SimHub binding", { type: "simhub", role: "Fuel" }, "simhub"],
    ["a SimHub binding without a role", { type: "simhub" }, "unbound"],
    ["a number", 5, "unbound"],
  ])("%s is %s", (_name, raw, expected) => {
    expect(bindingStateOf(raw)).toBe(expected);
  });
});

describe("actionSettingsHistogram", () => {
  it("counts the contexts holding each action, path and value", () => {
    expect(
      actionSettingsHistogram([
        { context: "a", action: "x", values: { mode: "m", on: true } },
        { context: "b", action: "x", values: { mode: "m", on: false } },
      ]),
    ).toEqual([
      { action: "x", path: "mode", value: "m", contexts: 2 },
      { action: "x", path: "on", value: true, contexts: 1 },
      { action: "x", path: "on", value: false, contexts: 1 },
    ]);
  });

  it("keeps the 20 most held numbers of a path and folds the rest into `other`", () => {
    const contextSettings: DayAggregate["contextSettings"] = [];

    // Values 0..24; value v is held by v + 1 contexts, so 5..24 are the most held.
    for (let value = 0; value < 25; value += 1) {
      for (let n = 0; n <= value; n += 1) {
        contextSettings.push({ context: `c${value}-${n}`, action: "x", values: { amount: value, mode: "m" } });
      }
    }

    const histogram = actionSettingsHistogram(contextSettings);
    const amounts = histogram.filter((entry) => entry.path === "amount");
    const numbers = amounts.filter((entry) => typeof entry.value === "number").map((entry) => entry.value);

    expect(numbers.sort((a, b) => Number(a) - Number(b))).toEqual(Array.from({ length: 20 }, (_, i) => i + 5));
    expect(amounts.find((entry) => entry.value === "other")).toEqual({
      action: "x",
      path: "amount",
      value: "other",
      contexts: 1 + 2 + 3 + 4 + 5,
    });
    expect(histogram.find((entry) => entry.path === "mode")?.contexts).toBe(contextSettings.length);
    expect(ActionSettingsSchema.safeParse(histogram).success).toBe(true);
  });

  it("the fold is what makes such a path valid (the control)", () => {
    const entries = Array.from({ length: 21 }, (_, value) => ({ action: "x", path: "amount", value, contexts: 1 }));

    expect(ActionSettingsSchema.safeParse(entries).success).toBe(false);
  });
});

describe("sealDay", () => {
  it("builds a valid install report from the day and what is read at seal", () => {
    const report = sealDay(aDay(), inputs());

    expect(report).not.toBeNull();
    expect(InstallReportV1Schema.safeParse(report).success).toBe(true);
    expect(report).toMatchObject({
      installId: INSTALL_ID,
      date: DATE,
      sim: "iracing",
      minutes: { plugin: 250, sim: 105 },
      devices: [{ model: "elgato:stream-deck-plus", decks: 1 }],
      layout: [{ action: "fuel-service", mode: "add-fuel", surface: "key", contexts: 2 }],
      bindings: { blackBoxLapTiming: "keyboard", pitBoxFuel: "simhub", blackBoxStandings: "unbound" },
      voicePack: "default::shawn",
      displayUnits: "metric",
      nativeAddons: [
        { addon: "audio-native", kind: "mock" },
        { addon: "iracing-native", kind: "native" },
      ],
      traits: { raceLength: "none", eventMix: "none", team: "none" },
    });
    expect(report!.actionSettings).toEqual(
      expect.arrayContaining([
        { action: "fuel-service", path: "mode", value: "add-fuel", contexts: 2 },
        { action: "fuel-service", path: "amount", value: 5, contexts: 1 },
      ]),
    );
  });

  it("reports global settings by the type rule: no typed text, no passthrough key", () => {
    const report = sealDay(aDay(), inputs())!;
    const serialized = JSON.stringify(report);

    // The control: the text is in what the seal read.
    expect(JSON.stringify(inputs().globalSettings)).toContain("Jane Doe");
    expect(serialized).not.toContain("Jane Doe");
    expect(serialized).not.toContain("my-pc.local");
    expect(serialized).not.toContain("f1");
    expect(Object.keys(report.settings)).not.toContain("blackBoxLapTiming");
    expect(Object.keys(report.settings).length).toBeGreaterThan(10);
  });

  it("takes the day's last seen units over the sim's current answer, and `unknown` when neither said", () => {
    expect(sealDay({ ...aDay(), displayUnits: "imperial" }, inputs())!.displayUnits).toBe("imperial");
    expect(sealDay(aDay(), inputs({ displayUnits: null }))!.displayUnits).toBe("unknown");
  });

  it("reports `none` for a day without a sim, and `custom` for a voice outside the grammar", () => {
    const report = sealDay({ ...aDay(), sim: null }, inputs({ voicePack: "C:/Users/me/voice" }))!;

    expect(report.sim).toBe("none");
    expect(report.voicePack).toBe("custom");
  });

  it("derives the traits as of the sealed day", () => {
    const traits = Array.from({ length: 5 }).reduce<ReturnType<typeof createTraitTallies>>(
      (tallies) =>
        tallySession(tallies, DATE, {
          week: DATE,
          sim: "iracing",
          eventType: "league",
          kind: "race",
          team: true,
          scheduled: 240,
          scheduledLaps: null,
          driven: 240,
          track: { id: "1", name: "", config: "" },
          car: null,
          carClass: "",
          raceEvents: null,
        }),
      createTraitTallies(),
    );

    expect(sealDay(aDay(), inputs({ traits }))!.traits).toEqual({
      raceLength: "endurance",
      eventMix: "league",
      team: "team",
    });
  });

  it("drops an entry outside the wire's grammar rather than the day", () => {
    const day = aDay();

    day.presses.push({ action: "Not A Slug", mode: "-", surface: "key", length: "no-session", count: 9 });
    day.devices.push({ model: "nonsense", decks: ["x"] });

    const report = sealDay(day, inputs())!;

    expect(report.presses).toHaveLength(2);
    expect(report.devices).toHaveLength(1);
  });

  it("is null, with a debug line naming paths and never values, when the report does not validate", () => {
    const debug = vi.fn();
    const report = sealDay(aDay(), inputs({ installId: "not-a-uuid", logger: { debug } as never }));

    expect(report).toBeNull();
    expect(debug).toHaveBeenCalledTimes(1);
    expect(debug.mock.calls[0][0]).toContain("installId");
    expect(debug.mock.calls[0][0]).not.toContain("not-a-uuid");
  });

  it("is deterministic, whatever order the day's entries were stored in", () => {
    const day = aDay();
    const reversed: DayAggregate = {
      ...day,
      presses: [...day.presses].reverse(),
      contextSettings: [...day.contextSettings].reverse(),
    };

    expect(sealDay(reversed, inputs())).toEqual(sealDay(day, inputs()));
  });
});

describe("sealDay — caps", () => {
  /** A day over every count cap, each entry's count its index, so the highest are known. */
  function overCapDay(): DayAggregate {
    const day = aDay();
    const range = (n: number) => Array.from({ length: n }, (_, i) => i);

    day.presses = range(INSTALL_REPORT_CAPS.presses + 5).map((i) => ({
      action: `a${i}`,
      mode: "-",
      surface: "key" as const,
      length: "no-session" as const,
      count: i,
    }));
    day.dialTicks = range(INSTALL_REPORT_CAPS.dialTicks + 5).map((i) => ({
      action: `a${i}`,
      mode: "-",
      length: "no-session" as const,
      ticks: i,
    }));
    day.errors = range(INSTALL_REPORT_CAPS.errors + 5).map((i) => ({ kind: `e${i}`, count: i }));
    day.devices = range(INSTALL_REPORT_CAPS.devices + 5).map((i) => ({
      model: `elgato:type-${i}`,
      decks: range(i).map(String),
    }));

    return day;
  }

  it("the positive control: the same day built without truncation fails validation", () => {
    const untruncated = buildInstallReport(overCapDay(), inputs());

    expect(untruncated.presses).toHaveLength(INSTALL_REPORT_CAPS.presses + 5);
    expect(InstallReportV1Schema.safeParse(untruncated).success).toBe(false);
  });

  it("truncates every array to its cap, keeping the highest counts", () => {
    const report = sealDay(overCapDay(), inputs())!;

    expect(report).not.toBeNull();
    expect(report.presses).toHaveLength(INSTALL_REPORT_CAPS.presses);
    expect(Math.min(...report.presses.map((p) => p.count))).toBe(5);
    expect(report.dialTicks).toHaveLength(INSTALL_REPORT_CAPS.dialTicks);
    expect(Math.min(...report.dialTicks.map((d) => d.ticks))).toBe(5);
    expect(report.errors).toHaveLength(INSTALL_REPORT_CAPS.errors);
    expect(Math.min(...report.errors.map((e) => e.count))).toBe(5);
    expect(report.devices).toHaveLength(INSTALL_REPORT_CAPS.devices);
    expect(Math.min(...report.devices.map((d) => d.decks))).toBe(5);
  });

  it("breaks ties by the entry's key, so the same day always keeps the same entries", () => {
    const day = aDay();

    day.errors = Array.from({ length: INSTALL_REPORT_CAPS.errors + 1 }, (_, i) => ({ kind: `e${1000 + i}`, count: 1 }));

    const kept = sealDay(day, inputs())!.errors.map((e) => e.kind);

    expect(kept).not.toContain(`e${1000 + INSTALL_REPORT_CAPS.errors}`);
    expect(sealDay({ ...day, errors: [...day.errors].reverse() }, inputs())!.errors.map((e) => e.kind)).toEqual(kept);
  });

  it("cuts the settings and bindings maps to their caps", () => {
    const bindingKeys = Array.from({ length: INSTALL_REPORT_CAPS.bindings + 3 }, (_, i) => `binding${i}`);
    const report = truncateToCaps(buildInstallReport(aDay(), inputs({ bindingKeys })));

    expect(Object.keys(report.bindings)).toHaveLength(INSTALL_REPORT_CAPS.bindings);
  });
});

describe("sealDay — the packing size", () => {
  /** A day whose action settings alone overflow an envelope, under every count cap. */
  function heavyDay(): DayAggregate {
    const day = aDay();
    const longPath = (i: number) => `aSettingPathLongEnoughToWeighOnTheEnvelopeNumber${String(i).padStart(4, "0")}`;

    day.contextSettings = Array.from({ length: INSTALL_REPORT_CAPS.actionSettings }, (_, i) => ({
      context: `c${i}`,
      action: "a-long-action-key-for-the-test",
      values: { [longPath(i)]: true },
    }));
    // One path held by many contexts: the entry the trim must keep.
    day.contextSettings.push(
      ...Array.from({ length: 50 }, (_, i) => ({ context: `held${i}`, action: "x", values: { popular: true } })),
    );

    return day;
  }

  it("the positive control: capped but not trimmed, the report is over the packing size", () => {
    const capsOnly = buildInstallReport(heavyDay(), inputs());

    capsOnly.actionSettings = capsOnly.actionSettings.slice(0, INSTALL_REPORT_CAPS.actionSettings);
    expect(envelopeBytes(capsOnly)).toBeGreaterThan(ENVELOPE_PACKING_BYTES);
  });

  it("trims the lowest action settings first, until it fits, and leaves the layout and counts alone", () => {
    const report = sealDay(heavyDay(), inputs())!;

    expect(report).not.toBeNull();
    expect(envelopeBytes(report)).toBeLessThanOrEqual(ENVELOPE_PACKING_BYTES);
    expect(report.actionSettings.length).toBeLessThan(INSTALL_REPORT_CAPS.actionSettings);
    expect(report.actionSettings[0]).toEqual({ action: "x", path: "popular", value: true, contexts: 50 });
    expect(report.layout).toEqual(aDayReport().layout);
    expect(report.presses).toEqual(aDayReport().presses);
  });

  it("trims the layout only once the action settings are gone", () => {
    const day = aDay();

    day.contextSettings = [];
    day.layout = Array.from({ length: INSTALL_REPORT_CAPS.layout }, (_, i) => ({
      action: `a-long-action-key-for-the-layout-test-${String(i).padStart(4, "0")}`,
      mode: `a-long-mode-for-the-layout-test-${String(i).padStart(4, "0")}`,
      surface: "key" as const,
      contexts: Array.from({ length: 1 + (i % 3) }, (_, n) => `c${i}-${n}`),
    }));
    day.presses = Array.from({ length: INSTALL_REPORT_CAPS.presses }, (_, i) => ({
      action: `a-long-action-key-for-the-press-test-${String(i).padStart(4, "0")}`,
      mode: `a-long-mode-for-the-press-test-${String(i).padStart(4, "0")}`,
      surface: "key" as const,
      length: "no-session" as const,
      count: 1,
    }));

    // The control: untrimmed, the day is over the packing size.
    const untrimmed = buildInstallReport(day, inputs());

    expect(envelopeBytes(untrimmed)).toBeGreaterThan(ENVELOPE_PACKING_BYTES);

    const report = sealDay(day, inputs())!;

    expect(report.layout.length).toBeLessThan(INSTALL_REPORT_CAPS.layout);
    expect(report.presses).toHaveLength(INSTALL_REPORT_CAPS.presses);
  });
});

describe("readSealInputs", () => {
  it("reads every seal input from the sources, the sim and the settings port at the moment it is called", () => {
    const classifyVoice = vi.fn(() => "custom");
    const readGlobalSettings = vi.fn(() => ({ a: 1 }));
    const nativeAddons = vi.fn(() => inputs().nativeAddons);
    const sources = {
      build: inputs().build,
      nativeAddons,
      bindingKeys: ["k"],
      classifyVoice,
    } as unknown as UsageSources;
    const traits = createTraitTallies();

    const read = readSealInputs(
      sources,
      { getUnitSystem: () => "imperial" },
      { read: readGlobalSettings },
      { installId: INSTALL_ID, traits },
    );

    expect(read).toMatchObject({
      installId: INSTALL_ID,
      voicePack: "custom",
      globalSettings: { a: 1 },
      displayUnits: "imperial",
      bindingKeys: ["k"],
      nativeAddons: inputs().nativeAddons,
      traits,
    });
    expect(nativeAddons).toHaveBeenCalledTimes(1);
    expect(classifyVoice).toHaveBeenCalledTimes(1);
    expect(readGlobalSettings).toHaveBeenCalledTimes(1);
  });
});

/** `aDay()` sealed, for comparing the parts a trim must not touch. */
function aDayReport(): InstallReportV1 {
  return sealDay(aDay(), inputs())!;
}
