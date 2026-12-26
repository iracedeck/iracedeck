import { describe, expect, it } from "vitest";

import { INSTALL_REPORT_CAPS, InstallReportV1Schema, MINUTES_PER_DAY, SessionTalliesSchema } from "./install-report.js";
import { SessionReportV2Schema } from "./session-report.js";
import { leafKeys, plainObjectsIn, schemaKeyPaths, validInstallReport } from "./test-fixtures.js";
import { NATIVE_ADDON_KINDS, REPORTED_MINUTES_STEP, SCHEDULED_LENGTHS, SESSION_KINDS } from "./vocabulary.js";

const parses = (report: unknown): boolean => InstallReportV1Schema.safeParse(report).success;

function withField(field: string, value: unknown): Record<string, unknown> {
  return { ...validInstallReport(), [field]: value };
}

function withBuild(field: string, value: unknown): Record<string, unknown> {
  const report = validInstallReport();

  return { ...report, build: { ...(report.build as Record<string, unknown>), [field]: value } };
}

/** The `index`-th unique, valid entry of each capped array. */
const ARRAY_ENTRY = {
  devices: (index: number) => ({ model: `elgato:model-${index}`, decks: 1 }),
  layout: (index: number) => ({ action: `action-${index}`, mode: "-", surface: "key", contexts: 1 }),
  presses: (index: number) => ({ action: `action-${index}`, mode: "-", surface: "key", length: "lt20m", count: 1 }),
  dialTicks: (index: number) => ({ action: `action-${index}`, mode: "-", length: "lt20m", ticks: 1 }),
  callouts: (index: number) => ({ callout: `callout-${index}`, length: "lt20m", count: 1 }),
  actionSettings: (index: number) => ({ action: `action-${index}`, path: "mode", value: "a", contexts: 1 }),
  nativeAddons: (index: number) => ({ addon: `addon-${index}`, kind: "native" }),
  errors: (index: number) => ({ kind: `error-${index}`, count: 1 }),
} as const;

/** The `index`-th unique, valid entry of each capped map. */
const MAP_ENTRY = {
  settings: (index: number) => [`setting${index}`, true] as const,
  bindings: (index: number) => [`binding${index}`, "unbound"] as const,
} as const;

describe("InstallReportV1Schema", () => {
  it("accepts the valid fixture (the control every refusal below is measured against)", () => {
    expect(InstallReportV1Schema.parse(validInstallReport())).toEqual(validInstallReport());
  });

  it("refuses an unknown key on every object it holds, the maps included", () => {
    const objects = plainObjectsIn(validInstallReport());

    // Control: the walk reaches nested objects and array entries.
    expect(objects.map(([path]) => path)).toEqual(
      expect.arrayContaining(["$", "$.build", "$.build.host", "$.presses[0]", "$.sessions.byKind[1]", "$.settings"]),
    );

    for (let index = 0; index < objects.length; index++) {
      const report = validInstallReport();
      const [path, target] = plainObjectsIn(report)[index];

      target["not-a-field!"] = 1;

      expect(parses(report), path).toBe(false);
    }
  });

  describe("caps", () => {
    it.each(Object.keys(ARRAY_ENTRY) as Array<keyof typeof ARRAY_ENTRY>)(
      "accepts %s at its cap and refuses one more",
      (field) => {
        const cap = INSTALL_REPORT_CAPS[field];
        const entries = Array.from({ length: cap + 1 }, (_, index) => ARRAY_ENTRY[field](index));

        expect(parses(withField(field, entries.slice(0, cap)))).toBe(true);
        expect(parses(withField(field, entries))).toBe(false);
      },
    );

    it.each(Object.keys(MAP_ENTRY) as Array<keyof typeof MAP_ENTRY>)(
      "accepts %s at its cap and refuses one more",
      (field) => {
        const cap = INSTALL_REPORT_CAPS[field];
        const entries = Array.from({ length: cap + 1 }, (_, index) => MAP_ENTRY[field](index));

        expect(parses(withField(field, Object.fromEntries(entries.slice(0, cap))))).toBe(true);
        expect(parses(withField(field, Object.fromEntries(entries)))).toBe(false);
      },
    );

    it("caps the session tallies at their vocabularies", () => {
      const byKind = SESSION_KINDS.map((kind) => ({ kind, count: 1 }));
      const byScheduled = SCHEDULED_LENGTHS.map((scheduled) => ({ scheduled, count: 1 }));

      expect(parses(withField("sessions", { byKind, byScheduled }))).toBe(true);
      expect(parses(withField("sessions", { byKind: [...byKind, byKind[0]], byScheduled }))).toBe(false);
      expect(parses(withField("sessions", { byKind, byScheduled: [...byScheduled, byScheduled[0]] }))).toBe(false);
    });

    it(`accepts ${INSTALL_REPORT_CAPS.numericValuesPerPath} numeric values per action and path, and refuses one more`, () => {
      const numeric = (count: number) =>
        Array.from({ length: count }, (_, value) => ({ action: "fuel-service", path: "amount", value, contexts: 1 }));
      const other = { action: "fuel-service", path: "amount", value: "other", contexts: 3 };
      const elsewhere = { action: "fuel-service", path: "laps", value: 1, contexts: 1 };
      const cap = INSTALL_REPORT_CAPS.numericValuesPerPath;

      expect(parses(withField("actionSettings", [...numeric(cap), other, elsewhere]))).toBe(true);
      expect(parses(withField("actionSettings", [...numeric(cap + 1), other]))).toBe(false);
    });

    it("caps minutes at a day", () => {
      // Over the cap by one step, so the step alone would not refuse it.
      const over = MINUTES_PER_DAY + REPORTED_MINUTES_STEP;

      expect(parses(withField("minutes", { plugin: MINUTES_PER_DAY, sim: MINUTES_PER_DAY }))).toBe(true);
      expect(parses(withField("minutes", { plugin: over, sim: 0 }))).toBe(false);
      expect(parses(withField("minutes", { plugin: 10, sim: over }))).toBe(false);
    });

    it.each([0, 120, 1440])("accepts %i minutes, a multiple of the reported step", (minutes) => {
      expect(parses(withField("minutes", { plugin: minutes, sim: minutes }))).toBe(true);
    });

    it.each([
      ["plugin", { plugin: 121, sim: 0 }],
      ["sim", { plugin: 120, sim: 121 }],
      ["plugin", { plugin: 1, sim: 0 }],
      ["sim", { plugin: 120, sim: 1439 }],
    ])("refuses %s minutes off the 5-minute step: %j", (_counter, minutes) => {
      expect(REPORTED_MINUTES_STEP).toBe(5);
      expect(parses(withField("minutes", minutes))).toBe(false);
    });
  });

  describe("unique keys", () => {
    it("refuses two press entries with the same action, mode, surface and length", () => {
      const entry = { action: "pit-crew", mode: "-", surface: "key", length: "lt20m", count: 1 };

      expect(parses(withField("presses", [entry, { ...entry, length: "gt6h" }]))).toBe(true);
      expect(parses(withField("presses", [entry, { ...entry, count: 4 }]))).toBe(false);
    });

    it("refuses a repeated device model, layout entry and error kind", () => {
      const device = { model: "elgato:stream-deck", decks: 1 };
      const layout = { action: "a", mode: "-", surface: "key", contexts: 1 };
      const error = { kind: "sdk-controller", count: 1 };

      expect(parses(withField("devices", [device, { ...device, decks: 2 }]))).toBe(false);
      expect(parses(withField("layout", [layout, { ...layout, surface: "dial" }]))).toBe(true);
      expect(parses(withField("layout", [layout, layout]))).toBe(false);
      expect(parses(withField("errors", [error, error]))).toBe(false);
    });

    it("tells a numeric setting value from its string spelling", () => {
      const entry = { action: "a", path: "amount", value: 5, contexts: 1 };

      expect(parses(withField("actionSettings", [entry, { ...entry, value: "5" }]))).toBe(true);
      expect(parses(withField("actionSettings", [entry, entry]))).toBe(false);
    });
  });

  describe("counts", () => {
    it.each([0, 1, Number.MAX_SAFE_INTEGER])("accepts %s", (count) => {
      expect(parses(withField("errors", [{ kind: "sdk-controller", count }]))).toBe(true);
    });

    it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY, "3"])(
      "refuses %s",
      (count) => {
        expect(parses(withField("errors", [{ kind: "sdk-controller", count }]))).toBe(false);
      },
    );
  });

  describe("identity and time", () => {
    it.each([
      "3B241101-E2BB-4255-8CAF-4136C566A962",
      "3b241101-e2bb-1255-8caf-4136c566a962",
      "3b241101e2bb42558caf4136c566a962",
      "not-a-uuid",
    ])("refuses the install id %s", (installId) => {
      expect(parses(withField("installId", installId))).toBe(false);
    });

    it.each(["2024-02-29", "2026-12-31"])("accepts the date %s", (date) => {
      expect(parses(withField("date", date))).toBe(true);
    });

    it.each(["2026-02-29", "2026-13-01", "2026-11-29T00:00:00Z", "29.11.2026"])("refuses the date %s", (date) => {
      expect(parses(withField("date", date))).toBe(false);
    });
  });

  describe("build", () => {
    it.each(["3.11.0", "3.11.0-dev.0", "3.11.0-rc.1+build.5"])("accepts the version %s", (version) => {
      expect(parses(withBuild("pluginVersion", version))).toBe(true);
    });

    it.each(["v3.11.0", "3.11", "3.11.0 beta", ""])("refuses the version %j", (version) => {
      expect(parses(withBuild("pluginVersion", version))).toBe(false);
    });

    it("accepts a host the adapter cannot name, and a host without a version", () => {
      expect(parses(withBuild("host", null))).toBe(true);
      expect(parses(withBuild("host", { name: "UlanziStudio", version: null }))).toBe(true);
    });

    it("refuses a host name with a control character or over 100 characters", () => {
      expect(parses(withBuild("host", { name: "Stream\nDeck", version: null }))).toBe(false);
      expect(parses(withBuild("host", { name: "x".repeat(101), version: null }))).toBe(false);
    });

    it.each([
      ["channel", "beta"],
      ["platform", "Stream Deck"],
      ["arch", "X64"],
      ["windows", "10.0 build 26300"],
    ])("refuses %s %j", (field, value) => {
      expect(parses(withBuild(field, value))).toBe(false);
    });
  });

  describe("settings and bindings", () => {
    it("accepts booleans, finite numbers and enum spellings under dotted camelCase paths", () => {
      expect(
        parses(withField("settings", { "dial.pressAction": "mute", simHubEnabled: false, volume: 0.5, mode: "Auto" })),
      ).toBe(true);
    });

    it.each([
      ["_lastSeenVersion", true],
      ["simHub Host", true],
      ["dial..mode", true],
      [".mode", true],
      ["driverName", "Jane Doe"],
      ["simHubHost", "192.168.1.20 "],
      ["setupWarning", null],
      ["profile", { name: "x" }],
      ["volume", Number.POSITIVE_INFINITY],
    ])("refuses the setting %j = %j", (path, value) => {
      expect(parses(withField("settings", { [path]: value }))).toBe(false);
    });

    it.each([
      ["blackBoxLapTiming", "gamepad"],
      ["blackBoxLapTiming", "F1"],
      ["black box", "keyboard"],
      ["1binding", "keyboard"],
    ])("refuses the binding %j = %j", (key, state) => {
      expect(parses(withField("bindings", { [key]: state }))).toBe(false);
    });
  });

  describe("the remaining closed fields", () => {
    it.each(["default::shawn", "voices-two::mike", "custom", "none"])("accepts the voice pack %s", (voicePack) => {
      expect(parses(withField("voicePack", voicePack))).toBe(true);
    });

    it.each(["My Voice", "default::", "default", "::shawn", "default:shawn"])(
      "refuses the voice pack %j",
      (voicePack) => {
        expect(parses(withField("voicePack", voicePack))).toBe(false);
      },
    );

    it("names the five native component kinds", () => {
      expect([...NATIVE_ADDON_KINDS]).toEqual(["native", "mock", "load-failed", "blocked", "disabled"]);
    });

    it.each(NATIVE_ADDON_KINDS)("accepts the native component kind %s", (kind) => {
      expect(parses(withField("nativeAddons", [{ addon: "rasterizer", kind }]))).toBe(true);
    });

    it.each([
      ["blocked", "disabled", "load-failed"],
      ["disabled", "blocked", "native"],
      ["native", "mock", "blocked"],
      ["mock", "native", "disabled"],
    ])("accepts iracing %s, audio %s and rasterizer %s in one report", (iracing, audio, rasterizer) => {
      const nativeAddons = [
        { addon: "iracing", kind: iracing },
        { addon: "audio", kind: audio },
        { addon: "rasterizer", kind: rasterizer },
      ];

      expect(InstallReportV1Schema.parse(withField("nativeAddons", nativeAddons)).nativeAddons).toEqual(nativeAddons);
    });

    it.each(["crashed", "Blocked", "application-control", "other", ""])(
      "refuses the native component kind %j, outside the five",
      (kind) => {
        expect(parses(withField("nativeAddons", [{ addon: "rasterizer", kind }]))).toBe(false);
        // Control: the same report with a listed kind parses.
        expect(parses(withField("nativeAddons", [{ addon: "rasterizer", kind: "blocked" }]))).toBe(true);
      },
    );

    it.each([
      ["displayUnits", "si"],
      ["traits", { raceLength: "rookie", eventMix: "none", team: "none" }],
      ["traits", { raceLength: "none", eventMix: "test", team: "none" }],
      ["traits", { raceLength: "none", eventMix: "none", team: "duo" }],
      ["nativeAddons", [{ addon: "iracing", kind: "crashed" }]],
      ["nativeAddons", [{ addon: "iracing", kind: "load-failed", error: "EPERM C:\\Users\\x" }]],
      ["presses", [{ action: "a", mode: "-", surface: "pedal", length: "lt20m", count: 1 }]],
      ["presses", [{ action: "a", mode: "-", surface: "key", length: "lt10m", count: 1 }]],
      ["layout", [{ action: "a", mode: "-", surface: "touch", contexts: 1 }]],
      ["sim", "iRacing"],
    ])("refuses %s %j", (field, value) => {
      expect(parses(withField(field, value))).toBe(false);
    });
  });

  describe("slugs: a new value is not a new schema version", () => {
    it("accepts an unseen action, mode, deck model, sim, callout and error kind under schema 1", () => {
      const report = {
        ...validInstallReport(),
        sim: "rfactor-2",
        devices: [{ model: "elgato:stream-deck-hyper", decks: 1 }],
        layout: [{ action: "brand-new-action", mode: "new-mode", surface: "dial", contexts: 1 }],
        presses: [{ action: "brand-new-action", mode: "other", surface: "touch", length: "gt6h", count: 1 }],
        callouts: [{ callout: "pit-crew.brand-new-callout", length: "laps-only", count: 1 }],
        errors: [{ kind: "translator-step:readNewThing", count: 1 }],
      };

      expect(parses(report)).toBe(true);
    });

    it.each([
      ["layout", [{ action: "Fuel Service", mode: "-", surface: "key", contexts: 1 }]],
      ["layout", [{ action: "fuel-service", mode: "Add Fuel", surface: "key", contexts: 1 }]],
      ["layout", [{ action: "fuel-service", mode: "", surface: "key", contexts: 1 }]],
      ["devices", [{ model: "elgato", decks: 1 }]],
      ["devices", [{ model: "Elgato:Plus", decks: 1 }]],
      ["devices", [{ model: "elgato:plus:x", decks: 1 }]],
      ["callouts", [{ callout: "Pit Crew", length: "lt20m", count: 1 }]],
      ["errors", [{ kind: "Event Bus", count: 1 }]],
      ["errors", [{ kind: "event-bus:has space", count: 1 }]],
      ["errors", [{ kind: "a:b:c", count: 1 }]],
    ])("refuses a non-slug %s value %j", (field, value) => {
      expect(parses(withField(field, value))).toBe(false);
    });
  });

  describe("what it never holds", () => {
    it("has no track or car field at any depth", () => {
      const installKeys = leafKeys(schemaKeyPaths(InstallReportV1Schema));
      const sessionKeys = leafKeys(schemaKeyPaths(SessionReportV2Schema));

      // Control: the same detector finds them on the session report.
      expect(sessionKeys.filter((key) => /track|car/i.test(key))).toEqual(["track", "car", "carClass"]);
      // Control: the walk reaches array entries, maps and nested objects.
      expect(installKeys).toEqual(expect.arrayContaining(["installId", "pluginVersion", "action", "byKind", "kind"]));
      expect(installKeys.filter((key) => /track|car/i.test(key))).toEqual([]);
    });

    it("has no incident, stop or race event field at any depth (#1883)", () => {
      const raceEvent = /incident|stop|raceEvent/i;

      // Control: the same detector finds them on the session report.
      expect(leafKeys(schemaKeyPaths(SessionReportV2Schema)).filter((key) => raceEvent.test(key))).toHaveLength(6);
      expect(leafKeys(schemaKeyPaths(InstallReportV1Schema)).filter((key) => raceEvent.test(key))).toEqual([]);
    });

    it("tallies sessions with no event-type key", () => {
      const tallyKeys = leafKeys(schemaKeyPaths(SessionTalliesSchema));

      // Control: the detector finds the event type where it is.
      expect(leafKeys(schemaKeyPaths(SessionReportV2Schema)).filter((key) => /event/i.test(key))).toEqual([
        "eventType",
        "raceEvents",
      ]);
      expect(tallyKeys).toEqual(expect.arrayContaining(["byKind", "kind", "byScheduled", "scheduled", "count"]));
      expect(tallyKeys.filter((key) => /event/i.test(key))).toEqual([]);
    });

    it("refuses a session tally keyed by event type", () => {
      const report = validInstallReport();

      expect(parses({ ...report, sessions: { ...(report.sessions as object), byEventType: [] } })).toBe(false);
    });
  });
});
