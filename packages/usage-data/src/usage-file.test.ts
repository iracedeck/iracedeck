import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { createDayAggregate } from "./day-aggregate.js";
import {
  addMonths,
  createUsageState,
  parseUsageFile,
  pruneRetiredIds,
  resolveUsageDataPath,
  retireId,
  serializeUsageFile,
  USAGE_DATA_COLLISION_FILE_NAME,
  usageFileProblem,
  UsageFileSchema,
  type UsageState,
} from "./usage-file.js";
import { aSealedReport, aSessionReport, ID_A, ID_B, ID_C } from "./usage-service-fakes.test-support.js";

const TODAY = "2026-11-30";

function aFullState(): UsageState {
  const report = aSealedReport("2026-11-29", ID_A);

  return {
    ...createUsageState(),
    installId: ID_A,
    retiredIds: [{ id: ID_B, retiredOn: "2026-10-01" }],
    pendingErase: [ID_C],
    today: createDayAggregate(TODAY),
    queue: { installReports: [report], sessionReports: [{ queuedOn: "2026-11-29", report: aSessionReport() }] },
    lastSent: { date: "2026-11-28", envelope: { schema: 2, installReports: [], sessionReports: [aSessionReport()] } },
    stoppedForVersion: "3.11.0",
    nextSendAt: Date.parse("2026-12-01T00:00:00Z"),
  };
}

describe("resolveUsageDataPath", () => {
  it("is usage-data.json beside the settings file", () => {
    const settings = join("C:", "Users", "x", "AppData", "Local", "iRaceDeck", "settings.json");

    // Built with join alone: resolve() would anchor this drive-letter path under the cwd on Linux.
    expect(resolveUsageDataPath(settings)).toBe(
      join("C:", "Users", "x", "AppData", "Local", "iRaceDeck", "usage-data.json"),
    );
  });

  it("takes another name when the settings file itself is called usage-data.json", () => {
    const settings = join("C:", "tmp", "USAGE-DATA.json");

    expect(resolveUsageDataPath(settings)).toBe(join("C:", "tmp", USAGE_DATA_COLLISION_FILE_NAME));
  });
});

describe("the file round trip", () => {
  it("parses what it serialises, and what it serialises validates", () => {
    const state = aFullState();
    const file = serializeUsageFile(state);

    expect(UsageFileSchema.safeParse(file).success).toBe(true);

    const parsed = parseUsageFile(JSON.parse(JSON.stringify(file)) as Record<string, unknown>, TODAY);

    expect(parsed).toEqual({
      kind: "ok",
      state,
      droppedFields: [],
      droppedReports: 0,
      recoveredIds: [],
      orphanedReports: 0,
    });
  });

  it("a fresh state is a valid file", () => {
    expect(UsageFileSchema.safeParse(serializeUsageFile(createUsageState())).success).toBe(true);
  });
});

describe("usageFileProblem (the store's validate)", () => {
  it.each([
    [{}, true],
    [{ version: "1" }, true],
    [{ version: 1.5 }, true],
    [{ version: 0 }, true],
    [{ version: 1 }, false],
    [{ version: 2 }, false],
  ])("%j is rejected: %s", (raw, rejected) => {
    expect(usageFileProblem(raw) !== undefined).toBe(rejected);
  });
});

describe("parseUsageFile", () => {
  it("answers newer for a newer build's file", () => {
    expect(parseUsageFile({ version: 2, installId: ID_A }, TODAY)).toEqual({ kind: "newer", version: 2 });
  });

  it("a bad field costs only that field", () => {
    const file = serializeUsageFile(aFullState()) as unknown as Record<string, unknown>;
    const parsed = parseUsageFile({ ...file, installId: "not-a-uuid", today: { date: 5 } }, TODAY);

    expect(parsed.kind).toBe("ok");

    if (parsed.kind !== "ok") return;

    expect(parsed.droppedFields).toEqual(["installId", "today"]);
    expect(parsed.state.installId).toBeNull();
    expect(parsed.state.today).toBeNull();
    // Positive control: everything else survived. The queued install report
    // was made under the id that is now lost, so that id is retired for
    // Delete my data and its report is not sent under the next one.
    expect(parsed.state.pendingErase).toEqual([ID_C]);
    expect(parsed.state.retiredIds.map((entry) => entry.id)).toEqual([ID_B, ID_A]);
    expect(parsed.state.queue.installReports).toEqual([]);
    expect(parsed.state.queue.sessionReports).toHaveLength(1);
    expect(parsed.state.stoppedForVersion).toBe("3.11.0");
  });

  it("a bad pending erase entry costs only that entry: the valid ids are kept, deduplicated", () => {
    const file = serializeUsageFile(aFullState()) as unknown as Record<string, unknown>;
    const parsed = parseUsageFile({ ...file, pendingErase: [ID_C, "not-a-uuid", ID_B, ID_C, 7] }, TODAY);

    expect(parsed.kind === "ok" && parsed.state.pendingErase).toEqual([ID_C, ID_B]);
    // Each dropped entry is counted by its place, never its value.
    expect(parsed.kind === "ok" && parsed.droppedFields).toEqual(["pendingErase[1]", "pendingErase[4]"]);
  });

  it("a pending erase that is no array is dropped whole", () => {
    const file = serializeUsageFile(aFullState()) as unknown as Record<string, unknown>;
    const parsed = parseUsageFile({ ...file, pendingErase: ID_C }, TODAY);

    expect(parsed.kind === "ok" && parsed.state.pendingErase).toEqual([]);
    expect(parsed.kind === "ok" && parsed.droppedFields).toEqual(["pendingErase"]);
  });

  it("a bad retired id entry costs only that entry, so Delete my data still erases the others", () => {
    const file = serializeUsageFile(aFullState()) as unknown as Record<string, unknown>;
    const parsed = parseUsageFile(
      {
        ...file,
        retiredIds: [
          { id: "nope", retiredOn: "2026-10-01" },
          { id: ID_B, retiredOn: "2026-10-01" },
        ],
      },
      TODAY,
    );

    expect(parsed.kind === "ok" && parsed.state.retiredIds).toEqual([{ id: ID_B, retiredOn: "2026-10-01" }]);
    expect(parsed.kind === "ok" && parsed.droppedFields).toEqual(["retiredIds[0]"]);
  });

  it("drops trait tallies holding two records of one date, which would inflate the traits", () => {
    const record = {
      date: "2026-11-29",
      sessions: 3,
      raceLength: { sprint: 3, mid: 0, endurance: 0 },
      eventMix: { official: 3, league: 0, hosted: 0, ai: 0 },
      team: { solo: 3, team: 0 },
    };
    const file = serializeUsageFile(aFullState()) as unknown as Record<string, unknown>;
    const parsed = parseUsageFile({ ...file, traits: { days: [record, { ...record }] } }, TODAY);

    expect(parsed.kind === "ok" && parsed.droppedFields).toEqual(["traits"]);
    expect(parsed.kind === "ok" && parsed.state.traits).toEqual({ days: [] });
    // Positive control: one record of that date is kept, and the rest of the file either way.
    const single = parseUsageFile({ ...file, traits: { days: [record] } }, TODAY);

    expect(single.kind === "ok" && single.state.traits).toEqual({ days: [record] });
    expect(parsed.kind === "ok" && parsed.state.installId).toBe(ID_A);
  });

  it("drops a queued report that does not validate and keeps the rest", () => {
    const file = serializeUsageFile(aFullState()) as unknown as Record<string, unknown>;
    const queue = file.queue as { installReports: unknown[]; sessionReports: unknown[] };
    const parsed = parseUsageFile(
      {
        ...file,
        queue: {
          installReports: [...queue.installReports, { ...aSealedReport("2026-11-28", ID_A), installId: "nope" }],
          sessionReports: [
            ...queue.sessionReports,
            { queuedOn: "2026-11-29", report: { ...aSessionReport(), presses: [] } },
          ],
        },
      },
      TODAY,
    );

    expect(parsed.kind === "ok" && parsed.droppedReports).toBe(2);
    expect(parsed.kind === "ok" && parsed.state.queue.installReports).toHaveLength(1);
    expect(parsed.kind === "ok" && parsed.state.queue.sessionReports).toHaveLength(1);
  });

  describe("what 3.11 saved: schema 1 session reports (#1883)", () => {
    /** A race's report as 3.11 wrote it. */
    function schema1Report(): Record<string, unknown> {
      const { raceEvents: _, ...report } = aSessionReport();

      return report;
    }

    const file = (): Record<string, unknown> => serializeUsageFile(aFullState()) as unknown as Record<string, unknown>;

    it("brings the day and the queued summaries to the rules of now: no withheld callout, an error with a sub key once", () => {
      const callouts = [
        { callout: "pit-crew.pit-status-complete", length: "20-45m", count: 2 },
        { callout: "spotter.clear", length: "20-45m", count: 3 },
      ];
      const errors = [
        { kind: "event-bus:incident.occurred", count: 4 },
        { kind: "settings", count: 2 },
        { kind: "warning:other", count: 3 },
      ];
      const counted = { callouts: [callouts[1]], errors: [{ ...errors[0], count: 1 }, errors[1], errors[2]] };
      const saved = file() as { today: object; queue: { installReports: object[]; sessionReports: unknown[] } };
      const parsed = parseUsageFile(
        {
          ...saved,
          today: { ...saved.today, callouts, errors },
          queue: {
            ...saved.queue,
            installReports: saved.queue.installReports.map((r) => ({ ...r, callouts, errors })),
          },
        },
        TODAY,
      );

      expect(parsed.kind === "ok" && [parsed.droppedReports, parsed.droppedFields]).toEqual([0, []]);
      expect(parsed.kind === "ok" && parsed.state.today).toMatchObject(counted);
      expect(parsed.kind === "ok" && parsed.state.queue.installReports).toMatchObject([counted]);
    });

    it("lifts a queued one to schema 2 with null race events, as it is read", () => {
      const parsed = parseUsageFile(
        { ...file(), queue: { installReports: [], sessionReports: [{ queuedOn: TODAY, report: schema1Report() }] } },
        TODAY,
      );

      expect(parsed.kind === "ok" && parsed.droppedReports).toBe(0);
      expect(parsed.kind === "ok" && parsed.state.queue.sessionReports).toEqual([
        { queuedOn: TODAY, report: { ...schema1Report(), raceEvents: null } },
      ]);
    });

    it("keeps a last sent envelope of schema 1 as it was sent", () => {
      const lastSent = {
        date: "2026-11-28",
        envelope: { schema: 1, installReports: [], sessionReports: [schema1Report()] },
      };
      const parsed = parseUsageFile({ ...file(), lastSent }, TODAY);

      expect(parsed.kind === "ok" && parsed.droppedFields).toEqual([]);
      expect(parsed.kind === "ok" && parsed.state.lastSent).toEqual(lastSent);
    });

    it("keeps an open session without race counts, and one with them", () => {
      const openSession = {
        descriptor: {
          sim: "iracing",
          kind: "race",
          eventType: "official",
          team: false,
          scheduledSeconds: 1800,
          scheduledLaps: null,
          track: { sim: "iracing", trackId: 341, trackName: "adelaide", trackConfigName: "" },
          trackDisplayName: "Adelaide Street Circuit",
          car: null,
          carClass: "",
        },
        openedAt: 1,
        lastSampleAt: 2,
        drivenMs: 1,
        everOnTrack: true,
      };
      const raceCounts = { refuelStops: null, tireStops: 1, incidents1x: 2, incidents2x: 0, incidents4x: 0 };

      for (const session of [openSession, { ...openSession, raceCounts }]) {
        const parsed = parseUsageFile({ ...file(), openSession: session }, TODAY);

        expect(parsed.kind === "ok" && parsed.state.openSession).toEqual(session);
      }
    });
  });

  it("drops trait tallies whose day could not come from tallying its sessions", () => {
    const record = {
      date: "2026-11-29",
      sessions: 1,
      raceLength: { sprint: 5, mid: 0, endurance: 0 },
      eventMix: { official: 1, league: 0, hosted: 0, ai: 0 },
      team: { solo: 1, team: 0 },
    };
    const file = serializeUsageFile(aFullState()) as unknown as Record<string, unknown>;
    const parsed = parseUsageFile({ ...file, traits: { days: [record] } }, TODAY);

    expect(parsed.kind === "ok" && parsed.droppedFields).toEqual(["traits"]);
    expect(parsed.kind === "ok" && parsed.state.traits).toEqual({ days: [] });
    expect(parsed.kind === "ok" && parsed.state.installId).toBe(ID_A);
  });

  describe("install ids a corrupt field would strand", () => {
    /** A file whose own id is corrupt while its last sent envelope and its queue still name `ID_A`. */
    function strandedFile(): Record<string, unknown> {
      const state: UsageState = {
        ...aFullState(),
        retiredIds: [],
        pendingErase: [],
        lastSent: {
          date: "2026-11-28",
          envelope: {
            schema: 2,
            installReports: [aSealedReport("2026-11-27", ID_A)],
            sessionReports: [aSessionReport()],
          },
        },
      };

      return { ...(serializeUsageFile(state) as unknown as Record<string, unknown>), installId: "not-a-uuid" };
    }

    it("keeps the id of the last sent envelope and of the queue as retired, for Delete my data, never as the current one", () => {
      const parsed = parseUsageFile(strandedFile(), TODAY);

      expect(parsed.kind).toBe("ok");

      if (parsed.kind !== "ok") return;

      expect(parsed.state.installId).toBeNull();
      expect(parsed.state.retiredIds).toEqual([{ id: ID_A, retiredOn: TODAY }]);
      expect(parsed.recoveredIds).toEqual([ID_A]);
    });

    it("drops the queued install reports of a retired id, which must never be sent beside a new one's", () => {
      const parsed = parseUsageFile(strandedFile(), TODAY);

      expect(parsed.kind === "ok" && parsed.state.queue.installReports).toEqual([]);
      expect(parsed.kind === "ok" && parsed.orphanedReports).toBe(1);
      // The session reports carry no id, and stay.
      expect(parsed.kind === "ok" && parsed.state.queue.sessionReports).toHaveLength(1);
      // The last sent envelope is still shown.
      expect(parsed.kind === "ok" && parsed.state.lastSent?.envelope.installReports).toHaveLength(1);
    });

    it("recovers an id from the queue alone, and every distinct id once", () => {
      const file = strandedFile();
      const queue = file.queue as { installReports: unknown[]; sessionReports: unknown[] };
      const parsed = parseUsageFile(
        {
          ...file,
          lastSent: null,
          queue: { ...queue, installReports: [aSealedReport("2026-11-28", ID_B), aSealedReport("2026-11-29", ID_B)] },
        },
        TODAY,
      );

      expect(parsed.kind === "ok" && parsed.state.retiredIds).toEqual([{ id: ID_B, retiredOn: TODAY }]);
    });

    it("never recovers an id from a session report, which carries none", () => {
      const file = strandedFile();
      const parsed = parseUsageFile(
        {
          ...file,
          lastSent: null,
          queue: { installReports: [], sessionReports: (file.queue as { sessionReports: unknown[] }).sessionReports },
        },
        TODAY,
      );

      expect(parsed.kind === "ok" && parsed.state.retiredIds).toEqual([]);
      expect(parsed.kind === "ok" && parsed.recoveredIds).toEqual([]);
    });

    it("leaves an id already retired or pending erase where it is", () => {
      const retired = parseUsageFile({ ...strandedFile(), retiredIds: [{ id: ID_A, retiredOn: "2026-10-01" }] }, TODAY);
      const pending = parseUsageFile({ ...strandedFile(), pendingErase: [ID_A] }, TODAY);

      expect(retired.kind === "ok" && retired.state.retiredIds).toEqual([{ id: ID_A, retiredOn: "2026-10-01" }]);
      expect(pending.kind === "ok" && pending.state.retiredIds).toEqual([]);
      expect(pending.kind === "ok" && pending.state.pendingErase).toEqual([ID_A]);
    });

    it("control: a file whose id is intact keeps its queue and retires nothing", () => {
      const file = strandedFile();
      const parsed = parseUsageFile({ ...file, installId: ID_A }, TODAY);

      expect(parsed.kind === "ok" && parsed.state.installId).toBe(ID_A);
      expect(parsed.kind === "ok" && parsed.state.retiredIds).toEqual([]);
      expect(parsed.kind === "ok" && parsed.state.queue.installReports).toHaveLength(1);
      expect(parsed.kind === "ok" && parsed.recoveredIds).toEqual([]);
    });
  });

  it("reads an empty version-1 file as a fresh state", () => {
    expect(parseUsageFile({ version: 1 }, TODAY)).toEqual({
      kind: "ok",
      state: createUsageState(),
      droppedFields: [],
      droppedReports: 0,
      recoveredIds: [],
      orphanedReports: 0,
    });
  });
});

describe("retired ids", () => {
  it("forgets an id 25 months after it was retired, not a day earlier", () => {
    const retired = [{ id: ID_A, retiredOn: "2024-11-01" }];

    expect(pruneRetiredIds(retired, "2026-11-30")).toEqual(retired);
    expect(pruneRetiredIds(retired, "2026-12-01")).toEqual([]);
  });

  it("are pruned when a file is read", () => {
    const file = { version: 1, retiredIds: [{ id: ID_A, retiredOn: "2024-01-01" }] };

    expect(parseUsageFile(file, TODAY)).toMatchObject({ kind: "ok", state: { retiredIds: [] } });
  });

  it("keeps every id the server may still hold summaries under, however many", () => {
    let retired = pruneRetiredIds([], TODAY);
    const ids = Array.from({ length: 12 }, (_, i) => `3b241101-e2bb-4255-8caf-4136c566a9${String(i).padStart(2, "0")}`);

    for (const id of ids) retired = retireId(retired, id, TODAY);

    expect(retired.map((entry) => entry.id)).toEqual(ids);
  });

  it("retires an id once", () => {
    const once = retireId([], ID_A, "2026-11-01");

    expect(retireId(once, ID_A, TODAY)).toEqual([{ id: ID_A, retiredOn: TODAY }]);
  });
});

describe("addMonths", () => {
  it.each([
    ["2024-11-01", 25, "2026-12-01"],
    ["2026-01-31", 1, "2026-02-28"],
    ["2024-01-31", 1, "2024-02-29"],
    ["2026-12-15", 1, "2027-01-15"],
  ])("%s + %d months is %s", (date, months, expected) => {
    expect(addMonths(date, months)).toBe(expected);
  });
});
