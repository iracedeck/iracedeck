/**
 * The two requests the client makes (spec §5.6, §5.7, §8): the day's report
 * envelope and an erase request, each one `POST` of JSON to the endpoint.
 *
 * - **Where.** `https://iracedeck.com/api/usage/report` and `/erase`. A
 *   development build (a `-dev` version, `isDevVersion`) has no endpoint
 *   unless `IRACEDECK_USAGE_ENDPOINT` names another origin
 *   (`http://127.0.0.1:5760`, the endpoint's dev server), whose
 *   `/api/usage/…` paths are then used; an override that is not a bare
 *   `http(s)` origin is refused with one debug line and nothing is sent. Only
 *   a development build reads the override: a release or release-candidate
 *   build always posts to iracedeck.com, whatever its environment, so the
 *   Privacy page's account of where reports go holds on every user's
 *   computer (one debug line names an override it ignored).
 * - **How.** `fetch` (injected) with a 20-second deadline
 *   ({@link SEND_TIMEOUT_MS}, `abortAfter`), no cookies
 *   (`credentials: "omit"`), no redirect followed (`redirect: "error"`: a
 *   307 or 308 would re-post the body to another origin, so it fails), the
 *   response read with `readCappedJson` under
 *   {@link MAX_RESPONSE_BYTES} and parsed with `UsageResponseSchema`.
 * - **Outcomes.** Each request ends in one {@link SendOutcome}; nothing here
 *   throws. What an outcome does to the queue is the service's.
 */
import { abortAfter, readCappedJson } from "@iracedeck/fetch-utils";
import { type UsageEnvelopeV1, type UsageEraseRequestV1, UsageResponseSchema } from "@iracedeck/usage-report";

import { isDevVersion } from "./version.js";

/** The endpoint's origin in a release build. */
export const DEFAULT_USAGE_ORIGIN = "https://iracedeck.com";

/** The environment variable that points a build at another endpoint origin. */
export const USAGE_ENDPOINT_ENV = "IRACEDECK_USAGE_ENDPOINT";

/** The report path under the origin. */
export const USAGE_REPORT_PATH = "/api/usage/report";

/** The erase path under the origin. */
export const USAGE_ERASE_PATH = "/api/usage/erase";

/** A request is abandoned after this long. */
export const SEND_TIMEOUT_MS = 20_000;

/** The most of a response body read; a larger one is a failure. */
export const MAX_RESPONSE_BYTES = 4 * 1024;

/** The two URLs a build posts to. */
export interface UsageEndpoint {
  readonly report: string;
  readonly erase: string;
}

/**
 * Where a build sends, or why it sends nowhere. `ignored` says why an
 * override the environment set was not used (a release build's).
 */
export type EndpointResolution =
  | { readonly kind: "endpoint"; readonly endpoint: UsageEndpoint; readonly ignored?: string }
  | { readonly kind: "none"; readonly reason: string };

/**
 * The origin of `value` when it is a bare `http(s)` origin (a trailing slash
 * allowed), otherwise `null`: no path, query, fragment or credentials.
 */
export function parseEndpointOrigin(value: string): string | null {
  let url: URL;

  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") {
    return null;
  }

  // `new URL` keeps a bare "?" or "#" out of search and hash; refuse them by the raw text.
  if (/[?#]/.test(value)) return null;

  return url.origin;
}

/** The URLs under an origin. */
export function endpointAt(origin: string): UsageEndpoint {
  return { report: `${origin}${USAGE_REPORT_PATH}`, erase: `${origin}${USAGE_ERASE_PATH}` };
}

/**
 * Where a build of `version` sends, given the environment. A release or
 * release-candidate build: the default, always, the override ignored. A
 * development build: the override's origin when set and valid, nowhere when
 * set and invalid or not set.
 */
export function resolveUsageEndpoint(
  version: string,
  env: Readonly<Record<string, string | undefined>>,
): EndpointResolution {
  const override = env[USAGE_ENDPOINT_ENV];
  const overridden = override !== undefined && override.trim() !== "";

  if (!isDevVersion(version)) {
    const endpoint = endpointAt(DEFAULT_USAGE_ORIGIN);

    return overridden
      ? { kind: "endpoint", endpoint, ignored: `${USAGE_ENDPOINT_ENV} is read only by a development build` }
      : { kind: "endpoint", endpoint };
  }

  if (!overridden) {
    return { kind: "none", reason: `a development build sends only when ${USAGE_ENDPOINT_ENV} names an endpoint` };
  }

  const origin = parseEndpointOrigin(override);

  if (origin === null) {
    return { kind: "none", reason: `${USAGE_ENDPOINT_ENV} is not an http(s) origin` };
  }

  return { kind: "endpoint", endpoint: endpointAt(origin) };
}

/** How a request ended. */
export type SendOutcome =
  /** `200` with `accepted: true`. */
  | { readonly kind: "accepted" }
  /** `200` with `stop: true`, or `410`: the server's off switch. */
  | { readonly kind: "stop"; readonly status: number }
  /** `400` or `413`: the body was refused; resending it cannot help. */
  | { readonly kind: "refused"; readonly status: number }
  /** Anything else: kept, tried again at the next opportunity. */
  | { readonly kind: "failed"; readonly reason: string };

/** What the requests need. */
export interface UsageSenderOptions {
  readonly fetch: typeof fetch;
  /** The deadline signal; `abortAfter` by default (test hook). */
  readonly signalAfter?: (ms: number) => AbortSignal | undefined;
}

/** Posts the two bodies. */
export interface UsageSender {
  sendReport(url: string, envelope: UsageEnvelopeV1): Promise<SendOutcome>;
  sendErase(url: string, request: UsageEraseRequestV1): Promise<SendOutcome>;
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.name === "Error" ? error.message : `${error.name}: ${error.message}`;

  return String(error);
}

/** Read a `200`'s body into an outcome. */
async function outcomeOf200(response: Response): Promise<SendOutcome> {
  const body = await readCappedJson(response, MAX_RESPONSE_BYTES);
  const parsed = UsageResponseSchema.safeParse(body);

  if (!parsed.success) return { kind: "failed", reason: "an unreadable 200 response" };

  if (parsed.data.stop === true) return { kind: "stop", status: 200 };

  if (parsed.data.accepted) return { kind: "accepted" };

  return { kind: "failed", reason: "a 200 response that did not accept" };
}

export function createUsageSender(options: UsageSenderOptions): UsageSender {
  const signalAfter = options.signalAfter ?? abortAfter;

  async function post(url: string, body: unknown): Promise<SendOutcome> {
    let response: Response;

    try {
      response = await options.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        credentials: "omit",
        // A redirect would carry the same body to wherever it points; it fails instead.
        redirect: "error",
        signal: signalAfter(SEND_TIMEOUT_MS),
      });
    } catch (error: unknown) {
      return { kind: "failed", reason: describe(error) };
    }

    try {
      if (response.status === 200) return await outcomeOf200(response);

      // Free the connection; the body of a refusal is never read.
      void response.body?.cancel().catch(() => {});

      if (response.status === 410) return { kind: "stop", status: 410 };

      if (response.status === 400 || response.status === 413) return { kind: "refused", status: response.status };

      return { kind: "failed", reason: `HTTP ${response.status}` };
    } catch (error: unknown) {
      return { kind: "failed", reason: describe(error) };
    }
  }

  return {
    sendReport: (url, envelope) => post(url, envelope),
    sendErase: (url, request) => post(url, request),
  };
}
