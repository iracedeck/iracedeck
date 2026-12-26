/**
 * The sealed queue (spec §5.5, §5.6): the install reports of sealed days and
 * the session reports of closed sessions, waiting for the day's one send.
 *
 * - **Caps, applied at each seal and before each send.** An item queued more
 *   than {@link QUEUE_MAX_AGE_DAYS} days ago is dropped (an install report by
 *   its own date, a session report by the day it was queued, since its week
 *   is coarser than the cap), and so is one whose date or week the endpoint
 *   would no longer take (`usage-report`'s `installDateWindow` /
 *   `sessionWeekWindow`, the endpoint's own windows): a session a crash
 *   left open weeks ago is reported at the next start with the week it
 *   ended in. At most {@link MAX_SESSION_REPORTS} session reports are kept,
 *   the newest. An install report of a date already queued replaces it: the
 *   envelope refuses a repeated date.
 * - **Packing.** {@link packEnvelope} takes install reports oldest first, all
 *   under one install id (the oldest's), then session reports oldest first,
 *   while the encoded body stays within `ENVELOPE_PACKING_BYTES`; the first
 *   item that does not fit ends its kind, and everything not taken waits for
 *   the next day.
 *
 * Pure functions over plain data: the service owns the queue and persists it
 * in the usage file.
 */
import {
  ENVELOPE_PACKING_BYTES,
  installDateWindow,
  type InstallReportV1,
  isInDateWindow,
  MAX_INSTALL_REPORTS,
  MAX_SESSION_REPORTS,
  type SessionReportV2,
  sessionWeekWindow,
  USAGE_REPORT_SCHEMA_VERSION,
  type UsageEnvelopeV2,
} from "@iracedeck/usage-report";

import { addDays } from "./time.js";

/** Items queued more than this many days ago are dropped at each seal. */
export const QUEUE_MAX_AGE_DAYS = 8;

/** A session report and the UTC day it was queued on. */
export interface QueuedSession {
  readonly queuedOn: string;
  readonly report: SessionReportV2;
}

/** What waits to be sent. */
export interface UsageQueue {
  readonly installReports: readonly InstallReportV1[];
  readonly sessionReports: readonly QueuedSession[];
}

/** An empty queue. */
export function emptyQueue(): UsageQueue {
  return { installReports: [], sessionReports: [] };
}

/** Whether nothing waits. */
export function isQueueEmpty(queue: UsageQueue): boolean {
  return queue.installReports.length === 0 && queue.sessionReports.length === 0;
}

const byDate = (a: InstallReportV1, b: InstallReportV1): number => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

/**
 * `queue` with the caps of `today` (a UTC date) applied: items older than
 * {@link QUEUE_MAX_AGE_DAYS} days dropped, and those whose date or week is
 * outside the window the endpoint accepts on `today` (with no clock skew:
 * the client dates its reports by its own clock), the newest
 * {@link MAX_SESSION_REPORTS} session reports kept, install reports in date
 * order. Pure.
 */
export function applyQueueCaps(queue: UsageQueue, today: string): UsageQueue {
  const oldest = addDays(today, -QUEUE_MAX_AGE_DAYS);
  const dates = installDateWindow(today);
  const weeks = sessionWeekWindow(today);
  const installReports = queue.installReports
    .filter((report) => report.date >= oldest && isInDateWindow(report.date, dates))
    .sort(byDate);
  const fresh = queue.sessionReports.filter(
    (entry) => entry.queuedOn >= oldest && isInDateWindow(entry.report.week, weeks),
  );

  return {
    installReports,
    sessionReports: fresh.slice(Math.max(0, fresh.length - MAX_SESSION_REPORTS)),
  };
}

/** `queue` with a sealed day's install report added (replacing one of the same date and id), capped for `today`. */
export function queueInstallReport(queue: UsageQueue, report: InstallReportV1, today: string): UsageQueue {
  return applyQueueCaps(
    {
      installReports: [
        ...queue.installReports.filter(
          (queued) => queued.date !== report.date || queued.installId !== report.installId,
        ),
        report,
      ],
      sessionReports: queue.sessionReports,
    },
    today,
  );
}

/** `queue` with a closed session's report added, capped for `today`: one whose week the endpoint would not take is never queued. */
export function queueSessionReport(queue: UsageQueue, report: SessionReportV2, today: string): UsageQueue {
  return applyQueueCaps(
    { installReports: queue.installReports, sessionReports: [...queue.sessionReports, { queuedOn: today, report }] },
    today,
  );
}

/** `queue` without its install reports (Reset my ID: the session reports carry no id and stay). */
export function dropInstallReports(queue: UsageQueue): UsageQueue {
  return { installReports: [], sessionReports: queue.sessionReports };
}

/** What one send takes from the queue. */
export interface PackedEnvelope {
  readonly envelope: UsageEnvelopeV2;
  /** The queued install reports in the envelope (the queue's own objects). */
  readonly installReports: readonly InstallReportV1[];
  /** The queued session entries in the envelope (the queue's own objects). */
  readonly sessionReports: readonly QueuedSession[];
  /** The envelope's encoded size in bytes, `JSON.stringify` as UTF-8. */
  readonly bytes: number;
}

const utf8Bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), "utf8");

/** The encoded size of an envelope with no reports. */
const EMPTY_ENVELOPE_BYTES = utf8Bytes({
  schema: USAGE_REPORT_SCHEMA_VERSION,
  installReports: [],
  sessionReports: [],
});

/**
 * The envelope one send carries, or `null` when nothing fits or nothing
 * waits: install reports of the oldest's install id, oldest first, then
 * session reports, oldest first, each kind ending at the first item that
 * would take the encoded body past `maxBytes` or past its count cap. Pure.
 */
export function packEnvelope(queue: UsageQueue, maxBytes: number = ENVELOPE_PACKING_BYTES): PackedEnvelope | null {
  let bytes = EMPTY_ENVELOPE_BYTES;
  let items = 0;

  // An array's entries are joined by commas: every item after the first in
  // either array costs one more byte than its own encoding.
  const fits = (itemBytes: number, isFirstOfItsArray: boolean): boolean =>
    bytes + itemBytes + (isFirstOfItsArray ? 0 : 1) <= maxBytes;

  const installReports: InstallReportV1[] = [];
  const sorted = [...queue.installReports].sort(byDate);
  const installId = sorted[0]?.installId;

  for (const report of sorted) {
    if (report.installId !== installId) continue;

    if (installReports.length >= MAX_INSTALL_REPORTS) break;

    if (installReports.some((taken) => taken.date === report.date)) continue;

    const size = utf8Bytes(report);

    if (!fits(size, installReports.length === 0)) break;

    bytes += size + (installReports.length === 0 ? 0 : 1);
    installReports.push(report);
    items++;
  }

  const sessionReports: QueuedSession[] = [];

  for (const entry of queue.sessionReports) {
    if (sessionReports.length >= MAX_SESSION_REPORTS) break;

    const size = utf8Bytes(entry.report);

    if (!fits(size, sessionReports.length === 0)) break;

    bytes += size + (sessionReports.length === 0 ? 0 : 1);
    sessionReports.push(entry);
    items++;
  }

  if (items === 0) return null;

  return {
    envelope: {
      schema: USAGE_REPORT_SCHEMA_VERSION,
      installReports: [...installReports],
      sessionReports: sessionReports.map((entry) => entry.report),
    },
    installReports,
    sessionReports,
    bytes,
  };
}

/** `queue` without the items of `sent` (by identity), as a send that was accepted or refused leaves it. */
export function removeSent(queue: UsageQueue, sent: PackedEnvelope): UsageQueue {
  const install = new Set<unknown>(sent.installReports);
  const session = new Set<unknown>(sent.sessionReports);

  return {
    installReports: queue.installReports.filter((report) => !install.has(report)),
    sessionReports: queue.sessionReports.filter((entry) => !session.has(entry)),
  };
}
