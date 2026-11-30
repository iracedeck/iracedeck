import {
  ENVELOPE_PACKING_BYTES,
  installDateWindow,
  MAX_INSTALL_REPORTS,
  MAX_SESSION_REPORTS,
  sessionWeekWindow,
  UsageEnvelopeV1Schema,
} from "@iracedeck/usage-report";
import { describe, expect, it } from "vitest";

import {
  applyQueueCaps,
  dropInstallReports,
  emptyQueue,
  packEnvelope,
  QUEUE_MAX_AGE_DAYS,
  type QueuedSession,
  queueInstallReport,
  queueSessionReport,
  removeSent,
  type UsageQueue,
} from "./queue.js";
import { addDays } from "./time.js";
import { aSealedReport, aSessionReport, ID_A, ID_B } from "./usage-service-fakes.test-support.js";

const TODAY = "2026-11-30";

const encoded = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), "utf8");

function sessions(count: number, queuedOn = TODAY): QueuedSession[] {
  return Array.from({ length: count }, (_, i) => ({
    queuedOn,
    report: aSessionReport({ carClass: `class-${i}` }),
  }));
}

describe("the caps", () => {
  it(`drops an item queued more than ${QUEUE_MAX_AGE_DAYS} days ago, and keeps one of exactly that age`, () => {
    const edge = addDays(TODAY, -QUEUE_MAX_AGE_DAYS);
    const past = addDays(TODAY, -QUEUE_MAX_AGE_DAYS - 1);
    const queue: UsageQueue = {
      installReports: [aSealedReport(past, ID_A), aSealedReport(edge, ID_A)],
      sessionReports: [...sessions(1, past), ...sessions(1, edge)],
    };

    const capped = applyQueueCaps(queue, TODAY);

    expect(capped.installReports.map((r) => r.date)).toEqual([edge]);
    expect(capped.sessionReports.map((s) => s.queuedOn)).toEqual([edge]);
  });

  it(`keeps the newest ${MAX_SESSION_REPORTS} session reports`, () => {
    const all = sessions(MAX_SESSION_REPORTS + 5);
    const capped = queueSessionReport(
      { installReports: [], sessionReports: all.slice(0, -1) },
      all.at(-1)!.report,
      TODAY,
    );

    expect(capped.sessionReports).toHaveLength(MAX_SESSION_REPORTS);
    expect(capped.sessionReports[0]).toBe(all[5]);
    expect(capped.sessionReports.at(-1)?.report).toBe(all.at(-1)!.report);
  });

  it("a day queued twice keeps the later report, in date order", () => {
    const first = aSealedReport("2026-11-29", ID_A);
    const second = aSealedReport("2026-11-29", ID_A, 2);
    const older = aSealedReport("2026-11-27", ID_A);
    const queue = queueInstallReport(
      queueInstallReport(queueInstallReport(emptyQueue(), first, TODAY), older, TODAY),
      second,
      TODAY,
    );

    expect(queue.installReports).toEqual([older, second]);
  });

  describe("the endpoint's date window (shared with it through usage-report)", () => {
    const weeks = sessionWeekWindow(TODAY);

    it("never queues a session report whose week the endpoint would skip, and keeps the oldest week it takes", () => {
      const stale = aSessionReport({ week: addDays(weeks.oldest, -7) });
      const edge = aSessionReport({ week: weeks.oldest });

      const queue = queueSessionReport(queueSessionReport(emptyQueue(), stale, TODAY), edge, TODAY);

      expect(queue.sessionReports.map((entry) => entry.report)).toEqual([edge]);
    });

    it("drops at each cap pass a session report queued in time whose week has since left the window", () => {
      const queue: UsageQueue = {
        installReports: [],
        sessionReports: [{ queuedOn: TODAY, report: aSessionReport({ week: weeks.oldest }) }],
      };

      expect(applyQueueCaps(queue, TODAY).sessionReports).toHaveLength(1);
      expect(applyQueueCaps(queue, addDays(TODAY, 7)).sessionReports).toEqual([]);
    });

    it("drops a session week or an install date after today (a clock that went back)", () => {
      const queue: UsageQueue = {
        installReports: [aSealedReport(TODAY, ID_A), aSealedReport(addDays(TODAY, 1), ID_A)],
        sessionReports: [
          { queuedOn: TODAY, report: aSessionReport({ week: weeks.newest }) },
          { queuedOn: TODAY, report: aSessionReport({ week: addDays(weeks.newest, 7) }) },
        ],
      };

      const capped = applyQueueCaps(queue, TODAY);

      expect(capped.installReports.map((r) => r.date)).toEqual([installDateWindow(TODAY).newest]);
      expect(capped.sessionReports.map((s) => s.report.week)).toEqual([weeks.newest]);
    });
  });

  it("Reset drops the install reports and keeps the session reports", () => {
    const queue: UsageQueue = { installReports: [aSealedReport("2026-11-29", ID_A)], sessionReports: sessions(2) };

    expect(dropInstallReports(queue)).toEqual({ installReports: [], sessionReports: queue.sessionReports });
  });
});

describe("packEnvelope", () => {
  it("is null for an empty queue", () => {
    expect(packEnvelope(emptyQueue())).toBeNull();
  });

  it("takes install reports oldest first, then session reports, and the result validates", () => {
    const queue: UsageQueue = {
      installReports: [aSealedReport("2026-11-29", ID_A), aSealedReport("2026-11-27", ID_A)],
      sessionReports: sessions(3),
    };
    const packed = packEnvelope(queue)!;

    expect(packed.envelope.installReports.map((r) => r.date)).toEqual(["2026-11-27", "2026-11-29"]);
    expect(packed.envelope.sessionReports).toHaveLength(3);
    expect(UsageEnvelopeV1Schema.safeParse(packed.envelope).success).toBe(true);
    expect(packed.bytes).toBe(encoded(packed.envelope));
  });

  it("packs one install id: the oldest report's", () => {
    const queue: UsageQueue = {
      installReports: [
        aSealedReport("2026-11-28", ID_B),
        aSealedReport("2026-11-27", ID_A),
        aSealedReport("2026-11-29", ID_A),
      ],
      sessionReports: [],
    };
    const packed = packEnvelope(queue)!;

    expect(new Set(packed.envelope.installReports.map((r) => r.installId))).toEqual(new Set([ID_A]));
    expect(packed.envelope.installReports).toHaveLength(2);
    // Positive control: the envelope schema itself refuses the mix the packer avoided.
    expect(UsageEnvelopeV1Schema.safeParse({ ...packed.envelope, installReports: queue.installReports }).success).toBe(
      false,
    );
  });

  it(`takes at most ${MAX_INSTALL_REPORTS} install reports`, () => {
    const queue: UsageQueue = {
      installReports: Array.from({ length: MAX_INSTALL_REPORTS + 2 }, (_, i) =>
        aSealedReport(addDays(TODAY, -1 - i), ID_A),
      ),
      sessionReports: [],
    };

    expect(packEnvelope(queue)!.envelope.installReports).toHaveLength(MAX_INSTALL_REPORTS);
  });

  it("stops exactly at the byte limit, and the rest waits", () => {
    const queue: UsageQueue = { installReports: [], sessionReports: sessions(4) };
    const twoFit = encoded({
      schema: 1,
      installReports: [],
      sessionReports: queue.sessionReports.slice(0, 2).map((s) => s.report),
    });

    expect(packEnvelope(queue, twoFit)!.envelope.sessionReports).toHaveLength(2);
    expect(packEnvelope(queue, twoFit - 1)!.envelope.sessionReports).toHaveLength(1);
  });

  it(`packs under ${ENVELOPE_PACKING_BYTES} bytes by default, leaving the rest`, () => {
    const big = [1, 2, 3, 4].map((i) => aSealedReport(addDays(TODAY, -i), ID_A, 1000));
    const queue: UsageQueue = { installReports: big, sessionReports: sessions(5) };
    const total = encoded({
      schema: 1,
      installReports: big,
      sessionReports: queue.sessionReports.map((s) => s.report),
    });

    // The precondition the test rests on: the whole queue would not fit.
    expect(total).toBeGreaterThan(ENVELOPE_PACKING_BYTES);

    const packed = packEnvelope(queue)!;

    expect(packed.bytes).toBe(encoded(packed.envelope));
    expect(packed.bytes).toBeLessThanOrEqual(ENVELOPE_PACKING_BYTES);
    expect(packed.envelope.installReports.length).toBeGreaterThan(0);
    expect(packed.envelope.installReports.length).toBeLessThan(big.length);

    const rest = removeSent(queue, packed);

    expect(rest.installReports.length + packed.installReports.length).toBe(big.length);
  });

  it("removeSent removes exactly what was packed", () => {
    const queue: UsageQueue = { installReports: [aSealedReport("2026-11-29", ID_A)], sessionReports: sessions(3) };
    const packed = packEnvelope(
      queue,
      encoded({ schema: 1, installReports: queue.installReports, sessionReports: [queue.sessionReports[0].report] }),
    )!;

    expect(removeSent(queue, packed)).toEqual({ installReports: [], sessionReports: queue.sessionReports.slice(1) });
  });
});
