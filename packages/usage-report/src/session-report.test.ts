import { describe, expect, it } from "vitest";
import { z } from "zod";

import { SessionReportV1Schema, SessionTrackSchema } from "./session-report.js";
import { leafKeys, plainObjectsIn, schemaKeyPaths, validSessionReport } from "./test-fixtures.js";

const parses = (report: unknown): boolean => SessionReportV1Schema.safeParse(report).success;

function withField(field: string, value: unknown): Record<string, unknown> {
  return { ...validSessionReport(), [field]: value };
}

describe("SessionReportV1Schema", () => {
  it("accepts the valid fixture (the control every refusal below is measured against)", () => {
    expect(parses(validSessionReport())).toBe(true);
  });

  it("holds exactly the raced fields", () => {
    expect(Object.keys(SessionReportV1Schema.shape).sort()).toEqual(
      [
        "week",
        "sim",
        "eventType",
        "kind",
        "team",
        "scheduled",
        "scheduledLaps",
        "driven",
        "track",
        "car",
        "carClass",
      ].sort(),
    );
  });

  it.each(["presses", "dialTicks", "callouts"])("refuses a session report carrying %s", (field) => {
    expect(parses(withField(field, []))).toBe(false);
  });

  describe("every key path, nested ones included", () => {
    const EXPECTED_PATHS = [
      "week",
      "sim",
      "eventType",
      "kind",
      "team",
      "scheduled",
      "scheduledLaps",
      "driven",
      "track",
      "track.id",
      "track.name",
      "track.config",
      "car",
      "car.id",
      "carClass",
    ].sort();

    it("holds exactly the 15 raced paths", () => {
      expect(schemaKeyPaths(SessionReportV1Schema).sort()).toEqual(EXPECTED_PATHS);
    });

    it("fails the same comparison for a schema with a planted nested field (control)", () => {
      const planted = SessionReportV1Schema.safeExtend({
        track: SessionTrackSchema.extend({ requestId: z.string() }),
      });

      expect(schemaKeyPaths(planted).sort()).not.toEqual(EXPECTED_PATHS);
      expect(schemaKeyPaths(planted)).toContain("track.requestId");
    });
  });

  it("the key walk names a closed record's keys and refuses an object that admits unnamed ones", () => {
    const events = z.object({ events: z.record(z.enum(["refuels", "stops"]), z.number()) });

    expect(schemaKeyPaths(events)).toEqual(["events", "events.refuels", "events.stops"]);
    expect(schemaKeyPaths(z.record(z.string(), z.number()))).toEqual([]);
    expect(() => schemaKeyPaths(z.object({}).catchall(z.number()))).toThrow(/admits keys/);
  });

  it("holds no count, id or version field at any depth", () => {
    const keys = leafKeys(schemaKeyPaths(SessionReportV1Schema));

    // Control: the walk does reach nested keys.
    expect(keys).toEqual(expect.arrayContaining(["track", "name", "config", "id"]));
    expect(keys.filter((key) => /count|ticks|press|callout|install|version|date|time/i.test(key))).toEqual([]);
  });

  it("refuses an unknown key on every object it holds", () => {
    const objects = plainObjectsIn(validSessionReport());

    expect(objects.map(([path]) => path)).toEqual(["$", "$.track", "$.car"]);

    for (let index = 0; index < objects.length; index++) {
      const report = validSessionReport();
      const [path, target] = plainObjectsIn(report)[index];

      target["not-a-field!"] = 1;

      expect(parses(report), path).toBe(false);
    }
  });

  describe("track and car ids", () => {
    it.each(["341", "7", "spa-francorchamps", "Track_2.v1", "a".repeat(64)])("accepts the id %s", (id) => {
      expect(parses(withField("track", { id, name: "Spa", config: "GP" }))).toBe(true);
      expect(parses(withField("car", { id }))).toBe(true);
    });

    it.each(["", "34 1", "341/2", "a".repeat(65), "car#1", "ü1"])("refuses the id %j", (id) => {
      expect(parses(withField("track", { id, name: "Spa", config: "GP" }))).toBe(false);
      expect(parses(withField("car", { id }))).toBe(false);
    });

    it("refuses a numeric id: ids are strings on the wire", () => {
      expect(parses(withField("car", { id: 67 }))).toBe(false);
    });

    it("accepts car null when the sim did not say", () => {
      expect(parses(withField("car", null))).toBe(true);
    });

    it("refuses a car carrying more than its id", () => {
      expect(parses(withField("car", { id: "67", name: "Porsche 911 GT3 R" }))).toBe(false);
    });
  });

  describe("strings the client cannot control", () => {
    it("accepts 100 characters and refuses 101", () => {
      expect(parses(withField("carClass", "x".repeat(100)))).toBe(true);
      expect(parses(withField("carClass", "x".repeat(101)))).toBe(false);
      expect(parses(withField("track", { id: "1", name: "x".repeat(101), config: "" }))).toBe(false);
      expect(parses(withField("track", { id: "1", name: "Spa", config: "x".repeat(101) }))).toBe(false);
    });

    it.each(["\u0000", "\n", "\t", "\u001b[31m", "\u007f", "\u0085"])("refuses a control character (%j)", (control) => {
      expect(parses(withField("carClass", `GT${control}3`))).toBe(false);
      expect(parses(withField("track", { id: "1", name: `Spa${control}`, config: "" }))).toBe(false);
      expect(parses(withField("track", { id: "1", name: "Spa", config: `GP${control}` }))).toBe(false);
    });

    it.each(["\ud800", "GT\udc003", "Spa\ud83d", "\ude00x"])("refuses a lone surrogate (%j)", (text) => {
      // Control: the text really holds a lone surrogate, not a replacement character.
      expect(text.isWellFormed()).toBe(false);
      expect(parses(withField("carClass", text))).toBe(false);
      expect(parses(withField("track", { id: "1", name: text, config: "" }))).toBe(false);
      expect(parses(withField("track", { id: "1", name: "Spa", config: text }))).toBe(false);
    });

    it("accepts a surrogate pair and counts it as one character", () => {
      const car = "\u{1F3CE}";

      expect(car).toHaveLength(2);
      expect(parses(withField("carClass", car))).toBe(true);
      expect(parses(withField("carClass", car.repeat(100)))).toBe(true);
      expect(parses(withField("carClass", car.repeat(101)))).toBe(false);
    });

    it("accepts non-ASCII names and an empty configuration", () => {
      expect(parses(withField("track", { id: "1", name: "Nürburgring Nordschleife", config: "" }))).toBe(true);
      expect(parses(withField("carClass", ""))).toBe(true);
    });
  });

  describe("the week", () => {
    it.each(["2026-11-30", "2027-01-04", "2024-02-26"])("accepts the Monday %s", (week) => {
      expect(parses(withField("week", week))).toBe(true);
    });

    it.each(["2026-12-01", "2026-11-29", "2026-02-30", "2026-11-30T00:00:00Z", "30.11.2026", ""])(
      "refuses %j",
      (week) => {
        expect(parses(withField("week", week))).toBe(false);
      },
    );
  });

  describe("closed enums", () => {
    it.each([
      ["eventType", "official"],
      ["eventType", "other"],
      ["kind", "replay"],
      ["kind", "other"],
      ["driven", "none"],
    ])("accepts %s %s", (field, value) => {
      expect(parses(withField(field, value))).toBe(true);
    });

    it.each([
      ["eventType", "endurance"],
      ["eventType", null],
      ["kind", "warmup"],
      ["kind", "Race"],
      ["scheduled", "none"],
      ["scheduled", "no-session"],
      ["scheduled", "20-45m"],
      ["driven", "laps-only"],
      ["driven", "lt10m"],
      ["driven", "gt6h"],
      ["driven", "20-45m"],
      ["team", "true"],
    ])("refuses %s %j", (field, value) => {
      expect(parses(withField(field, value))).toBe(false);
    });
  });

  describe("the scheduled minutes", () => {
    it.each([5, 10, 25, 30, 40, 45, 1440, 10_075, 10_080])("accepts %d", (minutes) => {
      expect(parses(withField("scheduled", minutes))).toBe(true);
    });

    it.each([0, -5, 7, 12, 22.5, 30.5, 10_085, 1e9, Number.NaN, Number.POSITIVE_INFINITY, "30", null])(
      "refuses %j",
      (minutes) => {
        expect(parses(withField("scheduled", minutes))).toBe(false);
      },
    );
  });

  describe("the driven minutes (#1933)", () => {
    it.each([5, 10, 25, 60, 1440, 10_075, 10_080])("accepts %d", (minutes) => {
      expect(parses(withField("driven", minutes))).toBe(true);
    });

    it.each([0, -5, 1, 7, 12, 22.5, 10_085, 1e9, Number.NaN, Number.POSITIVE_INFINITY, "25", null])(
      "refuses %j",
      (minutes) => {
        expect(parses(withField("driven", minutes))).toBe(false);
      },
    );
  });

  describe("the lap limit (#1933)", () => {
    it.each([null, 1, 2, 30, 10_000])("accepts %j beside a time limit", (laps) => {
      expect(parses(withField("scheduledLaps", laps))).toBe(true);
    });

    it.each([0, -1, 2.5, 10_001, Number.NaN, Number.POSITIVE_INFINITY, "2"])("refuses %j", (laps) => {
      expect(parses(withField("scheduledLaps", laps))).toBe(false);
    });

    it("refuses a report without the field: none is written as null", () => {
      const { scheduledLaps: _dropped, ...withoutLaps } = validSessionReport();

      expect(parses(withoutLaps)).toBe(false);
    });

    it.each([
      ["laps-only", 30],
      ["unlimited", null],
      [10, 2],
      [10, null],
    ])("accepts scheduled %j with scheduledLaps %j", (scheduled, laps) => {
      expect(parses({ ...validSessionReport(), scheduled, scheduledLaps: laps })).toBe(true);
    });

    it.each([
      ["laps-only", null],
      ["unlimited", 30],
    ])("refuses scheduled %j with scheduledLaps %j, which contradict each other", (scheduled, laps) => {
      expect(parses({ ...validSessionReport(), scheduled, scheduledLaps: laps })).toBe(false);
    });
  });

  describe("the sim", () => {
    it.each(["iracing", "acc", "rfactor-2", "lmu"])("accepts a sim not yet known, %s, under schema 1", (sim) => {
      expect(parses(withField("sim", sim))).toBe(true);
    });

    it.each(["iRacing", "r factor", "-acc", "a".repeat(33), "none!", ""])("refuses the sim %j", (sim) => {
      expect(parses(withField("sim", sim))).toBe(false);
    });
  });
});
