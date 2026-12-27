import { MAX_ENVELOPE_BYTES, REPORT_DATE_WINDOW, UsageResponseSchema } from "@iracedeck/usage-report";
import { describe, expect, it } from "vitest";

import { handleUsageRequest, shuffle, type UsageRequest } from "./handler.js";
import { createClientKeyHasher } from "./rate-limiter.js";
import { toResponse, toUsageRequest } from "./request.js";
import {
  body,
  envelope,
  envelopeV2,
  eraseRequest,
  FORWARDED_HEADER,
  harness,
  INSTALL_ID,
  installReport,
  OTHER_INSTALL_ID,
  REMOTE_ADDRESS,
  reportRequest,
  sessionReport,
  THIS_MONDAY,
  YESTERDAY,
} from "./test-fixtures.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("handleUsageRequest", () => {
  describe("step 1: method, path and content type", () => {
    it.each([
      ["GET", reportRequest({ method: "GET" })],
      ["PUT", reportRequest({ method: "PUT" })],
      ["a lowercase post", reportRequest({ method: "post" })],
      ["another path", reportRequest({ path: "/api/usage/other" })],
      ["a trailing slash", reportRequest({ path: "/api/usage/report/" })],
      ["the bare prefix", reportRequest({ path: "/api/usage" })],
      ["text/plain", reportRequest({ contentType: "text/plain" })],
      ["a form body", reportRequest({ contentType: "application/x-www-form-urlencoded" })],
      ["no content type", reportRequest({ contentType: undefined })],
    ])("answers 404 to %s and touches nothing", async (_, request) => {
      const { deps, writer, logs } = harness();

      const result = await handleUsageRequest(request, deps);

      expect(result).toEqual({ status: 404, body: { error: "not-found" } });
      expect(writer.writes).toEqual([]);
      expect(logs).toEqual([expect.objectContaining({ route: "none", outcome: "not-found", status: 404 })]);
    });

    it("accepts a content type with parameters, in any case", async () => {
      const { deps } = harness();

      const result = await handleUsageRequest(reportRequest({ contentType: "Application/JSON; charset=utf-8" }), deps);

      expect(result.status).toBe(200);
    });

    it("does not count a 404 against the client's limit", async () => {
      const { deps } = harness({ limits: { perClientPerHour: 1 } });

      await handleUsageRequest(reportRequest({ method: "GET" }), deps);

      expect((await handleUsageRequest(reportRequest(), deps)).status).toBe(200);
    });
  });

  describe("step 2: the body cap", () => {
    it("answers 413 to a body over the cap without parsing it", async () => {
      const { deps, writer } = harness();
      // Not JSON at all: a parse would answer 400, so 413 proves nothing read it.
      const oversized = new Uint8Array(MAX_ENVELOPE_BYTES + 1).fill(0x7b);

      const result = await handleUsageRequest(reportRequest({ rawBody: oversized }), deps);

      expect(result).toEqual({ status: 413, body: { error: "too-large" } });
      expect(writer.writes).toEqual([]);
    });

    it("parses a body of exactly the cap (positive control: the same garbage at the cap is a 400)", async () => {
      const { deps } = harness();
      const atCap = new Uint8Array(MAX_ENVELOPE_BYTES).fill(0x7b);

      expect((await handleUsageRequest(reportRequest({ rawBody: atCap }), deps)).status).toBe(400);
    });

    it("answers 413 before the rate limit counts the request", async () => {
      const { deps } = harness({ limits: { perClientPerHour: 1 } });

      await handleUsageRequest(reportRequest({ rawBody: new Uint8Array(MAX_ENVELOPE_BYTES + 1) }), deps);

      expect((await handleUsageRequest(reportRequest(), deps)).status).toBe(200);
    });
  });

  describe("step 4: the schema", () => {
    it.each([
      ["not JSON", new TextEncoder().encode("{not json")],
      ["not UTF-8", Uint8Array.from([0x7b, 0xff, 0xfe, 0x7d])],
      ["an empty body", new Uint8Array(0)],
      ["an unknown key", body(envelope({ extra: 1 }))],
      ["an unknown schema version", body(envelope({ schema: 2 }))],
      ["a session report with a count", body(envelope({ sessionReports: [sessionReport({ presses: [] })] }))],
      ["an install report with a track", body(envelope({ installReports: [installReport({ track: "x" })] }))],
      [
        "two install ids in one envelope",
        body(
          envelope({
            installReports: [installReport(), installReport({ installId: OTHER_INSTALL_ID, date: "2026-11-30" })],
          }),
        ),
      ],
    ])("answers 400 'invalid' to %s and writes nothing", async (_, rawBody) => {
      const { deps, writer, logs } = harness();

      const result = await handleUsageRequest(reportRequest({ rawBody }), deps);

      expect(result).toEqual({ status: 400, body: { error: "invalid" } });
      expect(writer.writes).toEqual([]);
      expect(logs).toEqual([expect.objectContaining({ route: "report", outcome: "invalid", status: 400 })]);
    });

    it("gives no detail beyond 'invalid'", async () => {
      const { deps } = harness();

      const result = await handleUsageRequest(reportRequest({ rawBody: body(envelope({ extra: 1 })) }), deps);

      expect(JSON.stringify(result.body)).toBe('{"error":"invalid"}');
    });
  });

  describe("step 4: the date checks skip a row, never the envelope", () => {
    const withDate = (date: string): UsageRequest =>
      reportRequest({ rawBody: body(envelope({ installReports: [installReport({ date })], sessionReports: [] })) });
    const withWeek = (week: string): UsageRequest =>
      reportRequest({ rawBody: body(envelope({ installReports: [], sessionReports: [sessionReport({ week })] })) });

    it("takes its windows from usage-report, with a day of clock skew", () => {
      expect(REPORT_DATE_WINDOW).toMatchObject({ installMaxAgeDays: 14, sessionMaxAgeWeeks: 3, clockSkewDays: 1 });
    });

    it.each([
      ["today", "2026-12-02", true],
      ["yesterday", YESTERDAY, true],
      [`${REPORT_DATE_WINDOW.installMaxAgeDays} days old`, "2026-11-18", true],
      [`${REPORT_DATE_WINDOW.installMaxAgeDays + 1} days old`, "2026-11-17", false],
      ["tomorrow (a client clock a day ahead)", "2026-12-03", true],
      ["the day after tomorrow", "2026-12-04", false],
      ["a year ahead", "2027-12-01", false],
    ])("an install date %s (%s) is accepted; written: %s", async (_, date, written) => {
      const { deps, writer, logs } = harness();

      expect(await handleUsageRequest(withDate(date), deps)).toEqual({ status: 200, body: { accepted: true } });
      expect(writer.writes.map((write) => write.kind)).toEqual(written ? ["install"] : []);
      expect(logs).toEqual([
        expect.objectContaining({
          outcome: "accepted",
          installRows: written ? 1 : 0,
          skippedInstallRows: written ? 0 : 1,
        }),
      ]);
    });

    it.each([
      ["this week", THIS_MONDAY, true],
      ["three weeks back", "2026-11-09", true],
      ["four weeks back", "2026-11-02", false],
      ["next week, on a Wednesday", "2026-12-07", false],
    ])("a session week %s (%s) is accepted; written: %s", async (_, week, written) => {
      const { deps, writer, logs } = harness();

      expect(await handleUsageRequest(withWeek(week), deps)).toEqual({ status: 200, body: { accepted: true } });
      expect(writer.writes.map((write) => write.kind)).toEqual(written ? ["session"] : []);
      expect(logs).toEqual([
        expect.objectContaining({ sessionRows: written ? 1 : 0, skippedSessionRows: written ? 0 : 1 }),
      ]);
    });

    it("takes next week's Monday on a Sunday, a client clock a day ahead being already in it", async () => {
      const { deps, writer, clock } = harness();

      clock.time = Date.parse("2026-12-06T23:30:00Z");

      expect((await handleUsageRequest(withWeek("2026-12-07"), deps)).status).toBe(200);
      expect(writer.writes.map((write) => write.kind)).toEqual(["session"]);
    });

    it("refuses a week that is not a Monday (the schema's check)", async () => {
      const { deps } = harness();

      expect((await handleUsageRequest(withWeek("2026-12-01"), deps)).status).toBe(400);
    });

    it("writes the rest when one report's date fails, and logs only the counts", async () => {
      const { deps, writer, logs } = harness();
      const rawBody = body(
        envelope({
          installReports: [installReport(), installReport({ date: "2026-10-01" })],
          sessionReports: [sessionReport(), sessionReport({ week: "2026-10-05" })],
        }),
      );

      expect(await handleUsageRequest(reportRequest({ rawBody }), deps)).toEqual({
        status: 200,
        body: { accepted: true },
      });
      expect(writer.writes.map((write) => [write.kind, write.rows.length])).toEqual([
        ["install", 1],
        ["session", 1],
      ]);
      expect(writer.writes[0].rows).toEqual([expect.objectContaining({ report_date: YESTERDAY })]);
      expect(writer.writes[1].rows).toEqual([expect.objectContaining({ week: THIS_MONDAY })]);
      expect(logs).toEqual([
        {
          route: "report",
          outcome: "accepted",
          status: 200,
          installRows: 1,
          sessionRows: 1,
          skippedInstallRows: 1,
          skippedSessionRows: 1,
          erasures: 0,
        },
      ]);
    });

    it("moves with the clock: yesterday's oldest date is skipped today", async () => {
      const { deps, clock, writer } = harness();

      await handleUsageRequest(withDate("2026-11-18"), deps);
      expect(writer.writes).toHaveLength(1);

      clock.advance(DAY);

      await handleUsageRequest(withDate("2026-11-18"), deps);
      expect(writer.writes).toHaveLength(1);
    });
  });

  describe("step 3 and 4: rate limits", () => {
    it("answers 429 to the 21st request in an hour from one client key, and admits it after the hour", async () => {
      const { deps, clock } = harness();
      const onlySessions = (): UsageRequest => reportRequest({ rawBody: body(envelope({ installReports: [] })) });

      for (let i = 0; i < 20; i += 1) {
        expect((await handleUsageRequest(onlySessions(), deps)).status).toBe(200);
        clock.advance(1000);
      }

      expect(await handleUsageRequest(onlySessions(), deps)).toEqual({
        status: 429,
        body: { error: "rate-limited" },
      });
      // Another key is unaffected.
      expect((await handleUsageRequest(reportRequest({ clientKey: "client-key-2" }), deps)).status).toBe(200);

      clock.advance(HOUR);

      expect((await handleUsageRequest(onlySessions(), deps)).status).toBe(200);
    });

    it("answers 429 to the fifth report request in a UTC day from one install id, from any client key", async () => {
      const { deps, clock, writer } = harness();
      const fromKey = (n: number): UsageRequest => reportRequest({ clientKey: `key-${n}` });

      for (let i = 0; i < 4; i += 1) expect((await handleUsageRequest(fromKey(i), deps)).status).toBe(200);

      const writesBefore = writer.writes.length;

      expect((await handleUsageRequest(fromKey(4), deps)).status).toBe(429);
      expect(writer.writes).toHaveLength(writesBefore);
      // Another install id is unaffected.
      const other = reportRequest({
        clientKey: "key-5",
        rawBody: body(envelope({ installReports: [installReport({ installId: OTHER_INSTALL_ID })] })),
      });
      expect((await handleUsageRequest(other, deps)).status).toBe(200);

      // The next UTC day opens a new window (NOW is 12:00, so 12 hours on is tomorrow).
      clock.advance(12 * HOUR);
      expect((await handleUsageRequest(fromKey(6), deps)).status).toBe(200);
    });

    it("does not count an erase request or a sessions-only envelope against the install's limit", async () => {
      const { deps } = harness();

      for (let i = 0; i < 6; i += 1) {
        expect((await handleUsageRequest({ ...eraseRequest(), clientKey: `e-${i}` }, deps)).status).toBe(200);
      }

      for (let i = 0; i < 4; i += 1) {
        expect((await handleUsageRequest(reportRequest({ clientKey: `r-${i}` }), deps)).status).toBe(200);
      }
    });

    it("answers 429 past 50 requests in one second across all keys, and admits again the next second", async () => {
      const { deps, clock } = harness();
      const sessionsOnly = (n: number): UsageRequest =>
        reportRequest({ clientKey: `key-${n}`, rawBody: body(envelope({ installReports: [] })) });

      for (let i = 0; i < 50; i += 1) expect((await handleUsageRequest(sessionsOnly(i), deps)).status).toBe(200);

      expect((await handleUsageRequest(sessionsOnly(50), deps)).status).toBe(429);

      clock.advance(1000);

      expect((await handleUsageRequest(sessionsOnly(51), deps)).status).toBe(200);
    });
  });

  describe("step 5: intake stopped", () => {
    it("answers accepted false with stop and writes nothing", async () => {
      const { deps, writer, logs } = harness({ config: { intake: "stop" } });

      const result = await handleUsageRequest(reportRequest(), deps);

      expect(result).toEqual({ status: 200, body: { accepted: false, stop: true } });
      expect(UsageResponseSchema.parse(result.body)).toEqual({ accepted: false, stop: true });
      expect(writer.writes).toEqual([]);
      expect(logs).toEqual([expect.objectContaining({ outcome: "stopped", installRows: 0, sessionRows: 0 })]);
    });

    it("still refuses an invalid body with 400", async () => {
      const { deps } = harness({ config: { intake: "stop" } });

      expect((await handleUsageRequest(reportRequest({ rawBody: body({}) }), deps)).status).toBe(400);
    });

    it("still writes an erase request's tombstones", async () => {
      const { deps, writer } = harness({ config: { intake: "stop" } });

      const result = await handleUsageRequest(eraseRequest(), deps);

      expect(result).toEqual({ status: 200, body: { accepted: true } });
      expect(writer.writes.map((write) => write.kind)).toEqual(["erasures"]);
    });
  });

  describe("step 6 and 7: the writes", () => {
    it("writes the install rows, then the session rows in a separate write, then answers accepted", async () => {
      const { deps, writer, logs } = harness();

      const result = await handleUsageRequest(reportRequest(), deps);

      expect(result).toEqual({ status: 200, body: { accepted: true } });
      expect(UsageResponseSchema.parse(result.body)).toEqual({ accepted: true });
      expect(writer.writes.map((write) => write.kind)).toEqual(["install", "session"]);
      expect(writer.writes[0].rows).toEqual([
        expect.objectContaining({ install_id: INSTALL_ID, report_date: YESTERDAY }),
      ]);
      expect(logs).toEqual([
        {
          route: "report",
          outcome: "accepted",
          status: 200,
          installRows: 1,
          sessionRows: 1,
          skippedInstallRows: 0,
          skippedSessionRows: 0,
          erasures: 0,
        },
      ]);
    });

    it.each([
      [1, envelope(), null],
      [2, envelopeV2(), "3+"],
    ])("accepts a schema %d envelope and writes its rows under that version (#1883)", async (schema, sent, once) => {
      const { deps, writer } = harness();

      const result = await handleUsageRequest(reportRequest({ rawBody: body(sent) }), deps);

      expect(result).toEqual({ status: 200, body: { accepted: true } });
      expect(writer.writes.map((write) => write.rows)).toEqual([
        [expect.objectContaining({ schema, install_id: INSTALL_ID })],
        [expect.objectContaining({ schema, race_events_incidents1x: once })],
      ]);
    });

    it.each(["blocked", "disabled"])(
      "accepts and writes an install report whose rasterizer is %s, beside the two addons",
      async (kind) => {
        const { deps, writer } = harness();
        const nativeAddons = [
          { addon: "iracing", kind: "native" },
          { addon: "audio", kind: "blocked" },
          { addon: "rasterizer", kind },
        ];

        const result = await handleUsageRequest(
          reportRequest({ rawBody: body(envelope({ installReports: [installReport({ nativeAddons })] })) }),
          deps,
        );

        expect(result).toEqual({ status: 200, body: { accepted: true } });
        expect(writer.writes[0].kind).toBe("install");
        expect(writer.writes[0].rows).toEqual([expect.objectContaining({ native_addons: nativeAddons })]);
      },
    );

    it("skips an empty write", async () => {
      const { deps, writer } = harness();

      await handleUsageRequest(reportRequest({ rawBody: body(envelope({ installReports: [] })) }), deps);
      await handleUsageRequest(reportRequest({ rawBody: body(envelope({ sessionReports: [] })) }), deps);
      await handleUsageRequest(
        reportRequest({ rawBody: body(envelope({ installReports: [], sessionReports: [] })) }),
        deps,
      );

      expect(writer.writes.map((write) => write.kind)).toEqual(["session", "install"]);
    });

    it("answers 503 and writes no session row when the install write fails", async () => {
      const { deps, writer, logs } = harness();
      writer.failing.add("install");

      const result = await handleUsageRequest(reportRequest(), deps);

      expect(result).toEqual({ status: 503, body: { error: "unavailable" } });
      expect(writer.writes).toEqual([]);
      expect(logs).toEqual([
        expect.objectContaining({ outcome: "write-failed", failedWrite: "install", error: "Error:14", installRows: 0 }),
      ]);
    });

    it("answers 503 when the session write fails after the install write landed", async () => {
      const { deps, writer, logs } = harness();
      writer.failing.add("session");

      const result = await handleUsageRequest(reportRequest(), deps);

      expect(result).toEqual({ status: 503, body: { error: "unavailable" } });
      expect(writer.writes.map((write) => write.kind)).toEqual(["install"]);
      expect(logs).toEqual([
        expect.objectContaining({ outcome: "write-failed", failedWrite: "session", installRows: 1, sessionRows: 0 }),
      ]);
    });

    it("answers 503 when the erase write fails", async () => {
      const { deps, writer } = harness();
      writer.failing.add("erasures");

      expect(await handleUsageRequest(eraseRequest(), deps)).toEqual({ status: 503, body: { error: "unavailable" } });
    });

    it("writes one tombstone per erased id, dated today (UTC)", async () => {
      const { deps, writer } = harness();

      await handleUsageRequest(eraseRequest([INSTALL_ID, OTHER_INSTALL_ID]), deps);

      expect(writer.writes).toEqual([
        {
          kind: "erasures",
          rows: [
            { install_id: INSTALL_ID, requested_date: "2026-12-02" },
            { install_id: OTHER_INSTALL_ID, requested_date: "2026-12-02" },
          ],
        },
      ]);
    });

    it("refuses an erase request outside its schema", async () => {
      const { deps, writer } = harness();

      expect((await handleUsageRequest(eraseRequest([]), deps)).status).toBe(400);
      expect((await handleUsageRequest(eraseRequest(["not-a-uuid"]), deps)).status).toBe(400);
      expect(writer.writes).toEqual([]);
    });
  });

  describe("the session rows", () => {
    const tracks = ["101", "102", "103", "104", "105", "106"];
    const manySessions = (): UsageRequest =>
      reportRequest({
        rawBody: body(
          envelope({
            sessionReports: tracks.map((id) => sessionReport({ track: { id, name: `T${id}`, config: "" } })),
          }),
        ),
      });

    it("carry only the session report's own fields: no install id, request id, timestamp or count", async () => {
      const { deps, writer } = harness();

      await handleUsageRequest(manySessions(), deps);

      const sessionWrite = writer.writes.find((write) => write.kind === "session");
      expect(sessionWrite?.rows).toHaveLength(tracks.length);

      for (const row of sessionWrite?.rows ?? []) {
        expect(Object.keys(row).sort()).toEqual(
          [
            "car_class",
            "car_id",
            "driven",
            "driven_minutes",
            "event_type",
            "kind",
            "race_events_incidents1x",
            "race_events_incidents2x",
            "race_events_incidents4x",
            "race_events_refuel_stops",
            "race_events_tire_stops",
            "schema",
            "scheduled",
            "scheduled_laps",
            "scheduled_minutes",
            "sim",
            "team",
            "track_config",
            "track_id",
            "track_name",
            "week",
          ].sort(),
        );
      }

      // The install id is nowhere in the session write, while the install write holds it (positive control).
      expect(JSON.stringify(sessionWrite)).not.toContain(INSTALL_ID);
      expect(JSON.stringify(writer.writes.find((write) => write.kind === "install"))).toContain(INSTALL_ID);
    });

    it("arrive shuffled by the injected random source", async () => {
      // Always pick index 0: Fisher–Yates then rotates the list left by one.
      const { deps, writer } = harness({ randomIndex: () => 0 });

      await handleUsageRequest(manySessions(), deps);

      const order = writer.writes.find((write) => write.kind === "session")?.rows.map((row) => row.track_id);
      expect(order).toEqual(["102", "103", "104", "105", "106", "101"]);
    });

    it("arrive shuffled by default, in no fixed order across requests", async () => {
      const orders = new Set<string>();

      for (let i = 0; i < 20; i += 1) {
        const { deps, writer } = harness();
        await handleUsageRequest(manySessions(), deps);
        orders.add(
          JSON.stringify(writer.writes.find((write) => write.kind === "session")?.rows.map((row) => row.track_id)),
        );
      }

      // 720 orders of six rows; twenty identical draws would be a broken shuffle.
      expect(orders.size).toBeGreaterThan(1);
    });
  });

  describe("the client's address", () => {
    // The request goes in through the adapter's mapping, as the Firebase function and the dev server do.
    const incoming = (rawBody: Uint8Array, path = "/api/usage/report") => ({
      method: "POST",
      url: `${path}?from=${REMOTE_ADDRESS}`,
      headers: { "content-type": "application/json", "x-forwarded-for": FORWARDED_HEADER, "user-agent": "agent/1" },
      rawBody,
      socketAddress: REMOTE_ADDRESS,
    });

    const found = (text: string): boolean => text.includes(REMOTE_ADDRESS) || text.includes(FORWARDED_HEADER);

    it("positive control: the detector finds the address in the incoming request", () => {
      expect(found(JSON.stringify(incoming(body(envelope()))))).toBe(true);
    });

    it.each([
      ["an accepted report", body(envelope()), "/api/usage/report", undefined],
      ["an erase", body({ schema: 1, installIds: [INSTALL_ID] }), "/api/usage/erase", undefined],
      ["an invalid body", body({ schema: 1 }), "/api/usage/report", undefined],
      ["a failed write", body(envelope()), "/api/usage/report", "install" as const],
    ])("reaches no row, log line or response on %s", async (_, rawBody, path, failing) => {
      const { deps, writer, logs } = harness();

      if (failing) writer.failing.add(failing);

      const hasher = createClientKeyHasher();

      const request = toUsageRequest(incoming(rawBody, path), hasher);
      const result = await handleUsageRequest(request, deps);
      const response = toResponse(result);

      expect(found(JSON.stringify(request))).toBe(false);
      expect(found(JSON.stringify(writer.writes))).toBe(false);
      expect(found(JSON.stringify(logs))).toBe(false);
      expect(found(JSON.stringify(response))).toBe(false);
    });
  });
});

describe("shuffle", () => {
  it("returns a permutation and leaves its input alone", () => {
    const input = [1, 2, 3, 4, 5];

    const out = shuffle(input, (bound) => bound - 1);

    expect(out).toEqual([1, 2, 3, 4, 5]);
    expect([...shuffle(input, () => 0)].sort()).toEqual(input);
    expect(input).toEqual([1, 2, 3, 4, 5]);
  });
});
