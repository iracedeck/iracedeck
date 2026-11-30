import type { SessionReportV1 } from "@iracedeck/usage-report";
import { describe, expect, it } from "vitest";

import {
  createTraitTallies,
  deriveTraits,
  pruneTraitTallies,
  tallySession,
  type TraitTallies,
  TraitTalliesSchema,
} from "./trait-tallies.js";

const DAY = "2026-11-30";

const session = (overrides: Partial<SessionReportV1> = {}): SessionReportV1 => ({
  week: "2026-11-30",
  sim: "iracing",
  eventType: "official",
  kind: "race",
  team: false,
  scheduled: 30,
  driven: "20-45m",
  track: { id: "341", name: "Adelaide", config: "" },
  car: { id: "67" },
  carClass: "GT3",
  ...overrides,
});

function tallyAll(reports: readonly SessionReportV1[], date = DAY, start = createTraitTallies()): TraitTallies {
  return reports.reduce((tallies, report) => tallySession(tallies, date, report), start);
}

const times = (n: number, overrides: Partial<SessionReportV1> = {}): SessionReportV1[] =>
  Array.from({ length: n }, () => session(overrides));

describe("tallySession", () => {
  it("is pure, and its result is valid persisted state", () => {
    const before = createTraitTallies();
    const after = tallySession(before, DAY, session());

    expect(before).toEqual({ days: [] });
    expect(after.days).toHaveLength(1);
    expect(TraitTalliesSchema.safeParse(JSON.parse(JSON.stringify(after))).success).toBe(true);
  });

  it("does not tally a replay", () => {
    expect(tallySession(createTraitTallies(), DAY, session({ kind: "replay" }))).toEqual({ days: [] });
  });

  it("drops days older than the 28-day window ending on the tallied day", () => {
    const old = tallyAll([session()], "2026-11-02");
    const edge = tallyAll([session()], "2026-11-03", old);
    const now = tallySession(edge, DAY, session());

    expect(now.days.map((day) => day.date)).toEqual(["2026-11-03", DAY]);
  });
});

describe("pruneTraitTallies", () => {
  it("keeps the 28 days ending on the given day", () => {
    const tallies = tallyAll([session()], "2026-11-03", tallyAll([session()], "2026-11-02"));

    expect(pruneTraitTallies(tallies, DAY).days.map((day) => day.date)).toEqual(["2026-11-03"]);
  });
});

describe("deriveTraits", () => {
  it("is `none` for every trait below five sessions, and a value at five", () => {
    expect(deriveTraits(tallyAll(times(4)), DAY)).toEqual({ raceLength: "none", eventMix: "none", team: "none" });
    expect(deriveTraits(tallyAll(times(5)), DAY)).toEqual({ raceLength: "sprint", eventMix: "official", team: "solo" });
  });

  it("is the value carried by at least 60 %, `mixed` otherwise", () => {
    const sixty = tallyAll([...times(3, { eventType: "league" }), ...times(2, { eventType: "hosted" })]);
    const fifty = tallyAll([...times(3, { eventType: "league" }), ...times(3, { eventType: "hosted" })]);

    expect(deriveTraits(sixty, DAY).eventMix).toBe("league");
    expect(deriveTraits(fifty, DAY).eventMix).toBe("mixed");
  });

  it("reads race length from races only, the floor counting races", () => {
    // Five sessions, four of them races: the race-length population is four.
    const tallies = tallyAll([...times(4), session({ kind: "practice", scheduled: 400 })]);

    expect(deriveTraits(tallies, DAY)).toEqual({ raceLength: "none", eventMix: "official", team: "solo" });
  });

  it("classes a race by the bucket of its scheduled minutes, or by its driven bucket when it has no time limit", () => {
    const tallies = tallyAll([
      ...times(3, { scheduled: 240 }),
      ...times(2, { scheduled: "laps-only", driven: "gt6h" }),
      session({ scheduled: "unlimited", driven: "none" }),
    ]);

    expect(tallies.days[0].raceLength).toEqual({ sprint: 0, mid: 0, endurance: 5 });
    expect(deriveTraits(tallies, DAY).raceLength).toBe("endurance");
  });

  it("splits sprint, mid and endurance at 45 minutes and three hours of scheduled minutes", () => {
    const tallies = tallyAll([
      session({ scheduled: 5 }),
      session({ scheduled: 40 }),
      session({ scheduled: 45 }),
      session({ scheduled: 175 }),
      session({ scheduled: 180 }),
      session({ scheduled: 1440 }),
    ]);

    expect(tallies.days[0].raceLength).toEqual({ sprint: 2, mid: 2, endurance: 2 });
    expect(deriveTraits(tallies, DAY).raceLength).toBe("mixed");
  });

  it("leaves test and unclassified sessions out of the event mix, and counts them for team", () => {
    const tallies = tallyAll([...times(5, { eventType: "test" }), ...times(2, { eventType: "other" })]);

    expect(deriveTraits(tallies, DAY)).toEqual({ raceLength: "sprint", eventMix: "none", team: "solo" });
  });

  it("reads team from every session", () => {
    expect(deriveTraits(tallyAll(times(5, { team: true, kind: "practice" })), DAY).team).toBe("team");
  });

  it("reads only the window ending on the sealed day, never a later day", () => {
    const tallies = tallyAll(times(5), "2026-12-01");

    expect(deriveTraits(tallies, DAY).team).toBe("none");
    expect(deriveTraits(tallies, "2026-12-01").team).toBe("solo");
    expect(deriveTraits(tallies, "2026-12-28").team).toBe("solo");
    expect(deriveTraits(tallies, "2026-12-29").team).toBe("none");
  });
});

describe("TraitTalliesSchema", () => {
  const day = (date: string): TraitTallies["days"][number] => tallyAll(times(6), date).days[0];

  it("refuses two records of one UTC date, which would count that day's sessions twice", () => {
    const parsed = TraitTalliesSchema.safeParse({ days: [day(DAY), day(DAY)] });

    expect(parsed.success).toBe(false);
  });

  it("control: one record per date parses", () => {
    expect(TraitTalliesSchema.safeParse({ days: [day("2026-11-29"), day(DAY)] }).success).toBe(true);
  });
});
