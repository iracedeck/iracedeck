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
 * 4. The `usage-report` schema, then (reports) the per-install limit (`429`)
 *    and the server-side date checks; a failure is `400` with no detail beyond "invalid".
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
  MAX_ENVELOPE_BYTES,
  type UsageEnvelope,
  UsageEnvelopeSchema,
  UsageEraseRequestSchema,
  type UsageResponse,
} from "@iracedeck/usage-report";
import { randomInt } from "node:crypto";

import { addDays, type Clock, isoWeekMonday, utcDate } from "./clock.js";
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

/** The server-side date checks of step 4. */
export const DATE_CHECKS = Object.freeze({
  /** An install report's date is at most this many days before today (UTC). */
  installMaxAgeDays: 14,
  /** A session report's week is a Monday at most this many weeks before this week's. */
  sessionMaxAgeWeeks: 3,
});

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
  const counts = { installRows: 0, sessionRows: 0, erasures: 0 };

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

  if (!datesAcceptable(envelope, deps.clock.now())) return refuse("invalid", "invalid");

  // 5. The off switch.
  if (deps.config.intake === "stop") return finish("stopped", { status: 200, body: { accepted: false, stop: true } });

  // 6. Install rows first: only they can be de-duplicated (by install id and
  // date) if a client retries after a half-failed write.
  const installRows = envelope.installReports.map((report) => toInstallRow(envelope.schema, report));
  const sessionRows = shuffle(
    envelope.sessionReports.map((report) => toSessionRow(envelope.schema, report)),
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
 * Step 4's date checks: an install date not after today (UTC) and at most
 * {@link DATE_CHECKS.installMaxAgeDays} days old; a session week (a Monday,
 * which the schema already holds) not after this week's Monday and at most
 * {@link DATE_CHECKS.sessionMaxAgeWeeks} weeks before it.
 */
function datesAcceptable(envelope: UsageEnvelope, now: number): boolean {
  const today = utcDate(now);
  const oldestDate = addDays(today, -DATE_CHECKS.installMaxAgeDays);
  const thisWeek = isoWeekMonday(now);
  const oldestWeek = addDays(thisWeek, -7 * DATE_CHECKS.sessionMaxAgeWeeks);

  // `YYYY-MM-DD` strings compare as dates.
  return (
    envelope.installReports.every((report) => report.date <= today && report.date >= oldestDate) &&
    envelope.sessionReports.every((report) => report.week <= thisWeek && report.week >= oldestWeek)
  );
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
