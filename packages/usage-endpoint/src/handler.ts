/**
 * The endpoint's request handler (spec §8): a pure function of the request
 * and its injected writer, limiter, clock, config and logger. The Firebase
 * adapter (`function.ts`), the dev server and every test call it directly.
 *
 * The steps, in order:
 *
 * 1. `POST`, `application/json`, to `/api/usage/report` or `/api/usage/erase`; anything else `404`.
 * 2. A body over `MAX_ENVELOPE_BYTES`: `413`, unparsed.
 * 3. The global and per-client rate limits: `429`.
 * 4. The `usage-report` schema (a failure is `400` with no detail beyond
 *    "invalid"), then (reports) the per-install limit (`429`) and the
 *    server-side date checks, which skip a report outside `usage-report`'s
 *    date windows rather than refuse the envelope (see {@link inDateWindows}).
 * 5. Intake stopped: `200 { accepted: false, stop: true }`, nothing written.
 * 6. The install rows, then the session rows shuffled in a separate write; either failing: `503`.
 * 7. `200 { accepted: true }`.
 *
 * An erase request takes steps 1–4 and then writes its tombstones whatever
 * the intake: the off switch stops collection, never erasure.
 *
 * **What it never keeps.** The request reaches the handler without its
 * address or headers: the adapter hands over only a salted hash of the
 * address (`clientKey`), which only the limiter sees. A session row is built
 * from its session report alone (`rows.ts`), the session rows are shuffled
 * and written apart from the install rows, and no row gets a request id or a
 * timestamp. The log line holds the outcome and counts, never a body, header,
 * key or address.
 */
import {
  installDateWindow,
  isInDateWindow,
  MAX_ENVELOPE_BYTES,
  REPORT_DATE_WINDOW,
  sessionWeekWindow,
  type UsageEnvelope,
  UsageEnvelopeSchema,
  UsageEraseRequestSchema,
  type UsageResponse,
} from "@iracedeck/usage-report";
import { randomInt } from "node:crypto";

import { type Clock, utcDate } from "./clock.js";
import type { RateLimiter } from "./rate-limiter.js";
import { toErasureRow, toInstallRow, toSessionRow } from "./rows.js";
import type { UsageWriter } from "./writer.js";

/** The two routes, as the Hosting rewrite forwards them. */
export const USAGE_ROUTES = Object.freeze({
  report: "/api/usage/report",
  erase: "/api/usage/erase",
});

/** The values of the `USAGE_INTAKE` parameter: `stop` is the server-side off switch. */
export const INTAKE_VALUES = ["open", "stop"] as const;
export type Intake = (typeof INTAKE_VALUES)[number];

export type EndpointConfig = {
  intake: Intake;
};

export type UsageRequest = {
  method: string;
  /** The request path, without a query. */
  path: string;
  /** The `Content-Type` header as sent; `undefined` when absent. */
  contentType: string | undefined;
  rawBody: Uint8Array;
  /** A salted hash of the forwarded address (`createClientKeyHasher`); never the address. */
  clientKey: string;
};

export type ErrorBody = { error: "not-found" | "too-large" | "rate-limited" | "invalid" | "unavailable" };

export type UsageResult = {
  status: 200 | 400 | 404 | 413 | 429 | 503;
  body: UsageResponse | ErrorBody;
};

export type Outcome = "accepted" | "stopped" | "not-found" | "too-large" | "rate-limited" | "invalid" | "write-failed";

/** The one line a request logs: outcome and counts, nothing a client sent. */
export type RequestLog = {
  route: "report" | "erase" | "none";
  outcome: Outcome;
  status: UsageResult["status"];
  installRows: number;
  sessionRows: number;
  /** Reports outside the date windows, skipped rather than written (step 4). */
  skippedInstallRows: number;
  skippedSessionRows: number;
  erasures: number;
  /** Which write failed, on `write-failed`. */
  failedWrite?: "install" | "session" | "erasures";
  /** The failure's class name and numeric code, on `write-failed`; never its message. */
  error?: string;
};

export type UsageLogger = (entry: RequestLog) => void;

export type HandlerDeps = {
  writer: UsageWriter;
  limiter: RateLimiter;
  clock: Clock;
  config: EndpointConfig;
  logger: UsageLogger;
  /** A uniform integer in `[0, bound)`, for the shuffle. Defaults to `crypto.randomInt`. */
  randomIndex?: (bound: number) => number;
};

const ERRORS: Record<ErrorBody["error"], UsageResult["status"]> = {
  "not-found": 404,
  "too-large": 413,
  "rate-limited": 429,
  invalid: 400,
  unavailable: 503,
};

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Handles one request; never throws. */
export async function handleUsageRequest(request: UsageRequest, deps: HandlerDeps): Promise<UsageResult> {
  const route = routeOf(request);
  const counts = { installRows: 0, sessionRows: 0, skippedInstallRows: 0, skippedSessionRows: 0, erasures: 0 };

  const finish = (
    outcome: Outcome,
    result: UsageResult,
    extra: Pick<RequestLog, "failedWrite" | "error"> = {},
  ): UsageResult => {
    deps.logger({ route: route ?? "none", outcome, status: result.status, ...counts, ...extra });

    return result;
  };
  const refuse = (outcome: Outcome, error: ErrorBody["error"]): UsageResult =>
    finish(outcome, { status: ERRORS[error], body: { error } });

  // 1. Method, path and content type.
  if (route === undefined) return refuse("not-found", "not-found");

  // 2. The body cap, before anything reads the body.
  if (request.rawBody.byteLength > MAX_ENVELOPE_BYTES) return refuse("too-large", "too-large");

  // 3. The global and per-client limits.
  if (!deps.limiter.admitRequest(request.clientKey)) return refuse("rate-limited", "rate-limited");

  // 4. The schema.
  const json = parseJson(request.rawBody);

  if (json === undefined) return refuse("invalid", "invalid");

  if (route === "erase") {
    const erase = UsageEraseRequestSchema.safeParse(json);

    if (!erase.success) return refuse("invalid", "invalid");

    const today = utcDate(deps.clock.now());
    const rows = erase.data.installIds.map((id) => toErasureRow(id, today));

    try {
      await deps.writer.appendErasures(rows);
    } catch (error) {
      return finish("write-failed", { status: 503, body: { error: "unavailable" } }, failure("erasures", error));
    }

    counts.erasures = rows.length;

    return finish("accepted", { status: 200, body: { accepted: true } });
  }

  const parsed = UsageEnvelopeSchema.safeParse(json);

  if (!parsed.success) return refuse("invalid", "invalid");

  const envelope = parsed.data;
  // The envelope's install reports share one install id (usage-report refuses two).
  const installId = envelope.installReports[0]?.installId;

  if (installId !== undefined && !deps.limiter.admitInstallReport(installId)) {
    return refuse("rate-limited", "rate-limited");
  }

  const { installReports, sessionReports } = inDateWindows(envelope, deps.clock.now());

  counts.skippedInstallRows = envelope.installReports.length - installReports.length;
  counts.skippedSessionRows = envelope.sessionReports.length - sessionReports.length;

  // 5. The off switch.
  if (deps.config.intake === "stop") return finish("stopped", { status: 200, body: { accepted: false, stop: true } });

  // 6. Install rows first: only they can be de-duplicated (by install id and
  // date) if a client retries after a half-failed write.
  const installRows = installReports.map((report) => toInstallRow(envelope.schema, report));
  const sessionRows = shuffle(
    sessionReports.map((report) => toSessionRow(envelope.schema, report)),
    deps.randomIndex ?? randomInt,
  );

  if (installRows.length > 0) {
    try {
      await deps.writer.appendInstallRows(installRows);
    } catch (error) {
      return finish("write-failed", { status: 503, body: { error: "unavailable" } }, failure("install", error));
    }

    counts.installRows = installRows.length;
  }

  if (sessionRows.length > 0) {
    try {
      await deps.writer.appendSessionRows(sessionRows);
    } catch (error) {
      return finish("write-failed", { status: 503, body: { error: "unavailable" } }, failure("session", error));
    }

    counts.sessionRows = sessionRows.length;
  }

  // 7.
  return finish("accepted", { status: 200, body: { accepted: true } });
}

function routeOf(request: UsageRequest): "report" | "erase" | undefined {
  if (request.method !== "POST" || !isJson(request.contentType)) return undefined;

  if (request.path === USAGE_ROUTES.report) return "report";

  if (request.path === USAGE_ROUTES.erase) return "erase";

  return undefined;
}

/** `application/json`, with or without parameters (`; charset=utf-8`), in any case. */
function isJson(contentType: string | undefined): boolean {
  return contentType?.split(";", 1)[0].trim().toLowerCase() === "application/json";
}

/** The body as JSON; `undefined` when it is not UTF-8 or not JSON. */
function parseJson(rawBody: Uint8Array): unknown {
  try {
    return JSON.parse(utf8.decode(rawBody)) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Step 4's date checks: the envelope's reports whose date or week is in
 * `usage-report`'s windows for today (UTC), with
 * {@link REPORT_DATE_WINDOW.clockSkewDays} of a client clock ahead of this
 * one allowed: an install date at most 14 days old and not after tomorrow, a
 * session week (a Monday, which the schema already holds) at most three weeks
 * before this week's and not after the Monday of tomorrow's week.
 *
 * A report outside them is skipped, not refused: the client validated it, so
 * a stale date means a report that waited too long (a session a crash left
 * open weeks ago is reported with the week it ended in) or a skewed clock,
 * and refusing the envelope would make the client drop every other report in
 * it. The client drops such a report itself from the same windows, so a
 * skip is rare. Only the counts are logged.
 */
function inDateWindows(envelope: UsageEnvelope, now: number): Pick<UsageEnvelope, "installReports" | "sessionReports"> {
  const today = utcDate(now);
  const dates = installDateWindow(today, REPORT_DATE_WINDOW.clockSkewDays);
  const weeks = sessionWeekWindow(today, REPORT_DATE_WINDOW.clockSkewDays);

  return {
    installReports: envelope.installReports.filter((report) => isInDateWindow(report.date, dates)),
    sessionReports: envelope.sessionReports.filter((report) => isInDateWindow(report.week, weeks)),
  };
}

/** A Fisher–Yates shuffle into a new array, so the rows leave in no order the request gave them. */
export function shuffle<T>(items: readonly T[], randomIndex: (bound: number) => number): T[] {
  const out = [...items];

  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }

  return out;
}

/** What a failed write logs: which write, and the error's class and numeric code, never its message. */
function failure(
  write: NonNullable<RequestLog["failedWrite"]>,
  error: unknown,
): Pick<RequestLog, "failedWrite" | "error"> {
  const name = error instanceof Error ? error.name : typeof error;
  const code = (error as { code?: unknown } | null)?.code;

  return { failedWrite: write, error: typeof code === "number" ? `${name}:${code}` : name };
}
