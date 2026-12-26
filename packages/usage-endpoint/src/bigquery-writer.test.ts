import { describe, expect, it, vi } from "vitest";

import { createBigQueryWriter, type EncodedRow, encodeRow, type TableAppender } from "./bigquery-writer.js";
import { type SessionRow, toErasureRow, type UsageTable } from "./rows.js";
import { INSTALL_ID, THIS_MONDAY } from "./test-fixtures.js";

const session: SessionRow = {
  schema: 1,
  week: THIS_MONDAY,
  sim: "iracing",
  event_type: "official",
  kind: "race",
  team: false,
  scheduled: "minutes",
  scheduled_minutes: 30,
  scheduled_laps: null,
  driven: "minutes",
  driven_minutes: 25,
  track_id: "341",
  track_name: "Adelaide",
  track_config: "",
  car_id: "67",
  car_class: "GT3",
  race_events_refuel_stops: "1",
  race_events_tire_stops: "none",
  race_events_incidents1x: "3+",
  race_events_incidents2x: "1-2",
  race_events_incidents4x: null,
};

class FakeAppender implements TableAppender {
  readonly appended: EncodedRow[][] = [];
  closed = false;
  fail = false;

  async append(rows: readonly EncodedRow[]): Promise<void> {
    if (this.fail) throw new Error("append failed");

    this.appended.push([...rows]);
  }

  close(): void {
    this.closed = true;
  }
}

function fakeTables() {
  const opened: Array<[UsageTable, FakeAppender]> = [];
  const open = vi.fn(async (table: UsageTable) => {
    const appender = new FakeAppender();
    opened.push([table, appender]);

    return appender;
  });

  return { opened, open };
}

describe("encodeRow", () => {
  it("turns the table's DATE columns into dates at UTC midnight and leaves the rest alone", () => {
    const encoded = encodeRow("session_reports", session);

    expect(encoded.week).toEqual(new Date("2026-11-30T00:00:00Z"));
    expect({ ...encoded, week: THIS_MONDAY }).toEqual(session);
  });

  it("refuses a row whose DATE column is not a date", () => {
    expect(() => encodeRow("erasures", { install_id: INSTALL_ID, requested_date: "today" })).toThrow(TypeError);
    expect(() => encodeRow("install_reports", { install_id: INSTALL_ID })).toThrow(TypeError);
  });
});

describe("createBigQueryWriter", () => {
  it("appends each kind of row to its own table, opening each table once", async () => {
    const { opened, open } = fakeTables();
    const writer = createBigQueryWriter(open);

    await writer.appendSessionRows([session]);
    await writer.appendSessionRows([session, session]);
    await writer.appendErasures([toErasureRow(INSTALL_ID, "2026-12-02")]);

    expect(opened.map(([table]) => table)).toEqual(["session_reports", "erasures"]);
    expect(opened[0][1].appended.map((rows) => rows.length)).toEqual([1, 2]);
    expect(opened[1][1].appended).toEqual([
      [{ install_id: INSTALL_ID, requested_date: new Date("2026-12-02T00:00:00Z") }],
    ]);
  });

  it("opens nothing for an empty write", async () => {
    const { open } = fakeTables();

    await createBigQueryWriter(open).appendInstallRows([]);

    expect(open).not.toHaveBeenCalled();
  });

  it("rejects a failed append, closes that appender and opens a fresh one next time", async () => {
    const { opened, open } = fakeTables();
    const writer = createBigQueryWriter(open);

    await writer.appendSessionRows([session]);
    opened[0][1].fail = true;

    await expect(writer.appendSessionRows([session])).rejects.toThrow("append failed");
    expect(opened[0][1].closed).toBe(true);

    await writer.appendSessionRows([session]);

    expect(opened).toHaveLength(2);
    expect(opened[1][1].appended).toHaveLength(1);
  });

  it("opens a table again after it failed to open", async () => {
    const appender = new FakeAppender();
    const open = vi
      .fn<(table: UsageTable) => Promise<TableAppender>>()
      .mockRejectedValueOnce(new Error("no table"))
      .mockResolvedValue(appender);
    const writer = createBigQueryWriter(open);

    await expect(writer.appendSessionRows([session])).rejects.toThrow("no table");
    await writer.appendSessionRows([session]);

    expect(open).toHaveBeenCalledTimes(2);
    expect(appender.appended).toHaveLength(1);
  });

  it("close() closes every open appender", async () => {
    const { opened, open } = fakeTables();
    const writer = createBigQueryWriter(open);
    await writer.appendSessionRows([session]);
    await writer.appendErasures([toErasureRow(INSTALL_ID, "2026-12-02")]);

    writer.close();
    await Promise.resolve();
    await Promise.resolve();

    expect(opened.every(([, appender]) => appender.closed)).toBe(true);
  });

  it("close() swallows an appender whose close throws, and still closes the others", async () => {
    const { opened, open } = fakeTables();
    const writer = createBigQueryWriter(open);
    await writer.appendSessionRows([session]);
    await writer.appendErasures([toErasureRow(INSTALL_ID, "2026-12-02")]);
    const [[, broken], [, healthy]] = opened;
    broken.close = () => {
      throw new Error("close failed");
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      writer.close();
      // Long enough for an unhandled rejection to be reported.
      await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }

    expect(unhandled).toEqual([]);
    expect(healthy.closed).toBe(true);
  });
});
