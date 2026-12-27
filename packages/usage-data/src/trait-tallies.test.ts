import type { SessionReportV2 } from "@iracedeck/usage-report";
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

const session = (overrides: Partial<SessionReportV2> = {}): SessionReportV2 => ({
  week: "2026-11-30",
  sim: "iracing",
  eventType: "official",
  kind: "race",
  team: false,
  scheduled: 30,
  scheduledLaps: null,
  driven: 25,
  track: { id: "341", name: "Adelaide", config: "" },
  car: { id: "67" },
  carClass: "GT3",
  raceEvents: null,
  ...overrides,
});

function tallyAll(reports: readonly SessionReportV2[], date = DAY, start = createTraitTallies()): TraitTallies {
  return reports.reduce((tallies, report) => tallySession(tallies, date, report), start);
}

const times = (n: number, overrides: Partial<SessionReportV2> = {}): SessionReportV2[] =>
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

  it("classes a race by the bucket of its scheduled minutes, or by the bucket of its driven minutes when it has no time limit", () => {
    const tallies = tallyAll([
      ...times(3, { scheduled: 240 }),
      ...times(2, { scheduled: "laps-only", scheduledLaps: 200, driven: 400 }),
      session({ scheduled: "unlimited", driven: "none" }),
    ]);

    expect(tallies.days[0].raceLength).toEqual({ sprint: 0, mid: 0, endurance: 5 });
    expect(deriveTraits(tallies, DAY).raceLength).toBe("endurance");
  });

  it("classes a laps-only race by the bucket of its driven minutes, split at 45 minutes and three hours", () => {
    const lapsOnly = (driven: SessionReportV2["driven"]): SessionReportV2 =>
      session({ scheduled: "laps-only", scheduledLaps: 20, driven });
    const tallies = tallyAll([
      lapsOnly(15),
      lapsOnly(40),
      lapsOnly(45),
      lapsOnly(175),
      lapsOnly(180),
      lapsOnly(400),
      lapsOnly("none"),
    ]);

    expect(tallies.days[0]).toMatchObject({ sessions: 7, raceLength: { sprint: 2, mid: 2, endurance: 2 } });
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

  it.each(["2026-11-31", "2026-02-29", "2026-13-01", "2026-00-10"])(
    "refuses a day dated %s, no calendar date",
    (date) => {
      expect(TraitTalliesSchema.safeParse({ days: [{ ...day(DAY), date }] }).success).toBe(false);
    },
  );

  it("control: a leap day in a leap year parses", () => {
    expect(TraitTalliesSchema.safeParse({ days: [{ ...day(DAY), date: "2028-02-29" }] }).success).toBe(true);
  });

  describe("a day whose counts cannot come from tallying its sessions", () => {
    // One session tallied: at most one race length and one event type, and
    // exactly one of solo or team.
    const one = (): TraitTallies["days"][number] => tallyAll([session()]).days[0];

    it("refuses more race lengths than sessions, which would read one race as a trait", () => {
      const bad = { ...one(), raceLength: { sprint: 5, mid: 0, endurance: 0 } };

      expect(TraitTalliesSchema.safeParse({ days: [bad] }).success).toBe(false);
    });

    it("refuses more event types than sessions", () => {
      const bad = { ...one(), eventMix: { official: 1, league: 1, hosted: 0, ai: 0 } };

      expect(TraitTalliesSchema.safeParse({ days: [bad] }).success).toBe(false);
    });

    it.each([
      ["more", { solo: 1, team: 1 }],
      ["fewer", { solo: 0, team: 0 }],
    ])("refuses %s solo and team sessions than sessions", (_name, team) => {
      expect(TraitTalliesSchema.safeParse({ days: [{ ...one(), team }] }).success).toBe(false);
    });

    it("control: every day the tally writes parses, a practice and a test session among them", () => {
      const tallies = tallyAll([
        ...times(3),
        session({ kind: "practice" }),
        session({ eventType: "test", team: true }),
        session({ scheduled: "unlimited", driven: "none" }),
      ]);

      expect(TraitTalliesSchema.safeParse(tallies).success).toBe(true);
      expect(tallies.days[0]).toMatchObject({ sessions: 6, team: { solo: 5, team: 1 } });
    });
  });
});
