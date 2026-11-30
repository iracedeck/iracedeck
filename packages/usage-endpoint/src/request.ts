/**
 * Turns an HTTP request (the Firebase adapter's or the dev server's) into the
 * handler's {@link UsageRequest}, and a {@link UsageResult} into a response.
 *
 * This is the one place the client's address is read, and it leaves here only
 * as a salted hash: the handler never sees the address, a header or the
 * socket, so nothing it writes or logs can hold one.
 */
import type { UsageRequest, UsageResult } from "./handler.js";

export type HeaderValue = string | readonly string[] | undefined;

/** What the adapter reads off an incoming request. */
export type IncomingRequest = {
  method: string | undefined;
  /** The request URL or path; a query is dropped. */
  url: string;
  headers: Readonly<Record<string, HeaderValue>>;
  rawBody: Uint8Array;
  /** The socket's peer address, used when no forwarded address is present. */
  socketAddress: string | undefined;
};

/** What the adapter sets on an outgoing response. */
export type OutgoingResponse = {
  status: number;
  headers: Readonly<Record<string, string>>;
  body: string;
};

function firstHeader(value: HeaderValue): string | undefined {
  return typeof value === "string" ? value : value?.[0];
}

/**
 * How many entries at the right of `X-Forwarded-For` the trusted front end
 * appended; the first of them is the client's address as it saw it.
 *
 * A Google front end keeps whatever the client sent and appends
 * `<client-ip>,<proxy-ip>`: the address that connected to it, then its own
 * (Google Cloud's Application Load Balancer documents the format as
 * `X-Forwarded-For: EXISTING_VALUE,CLIENT_IP,LOAD_BALANCER_IP` and verifies
 * nothing before the last two: https://cloud.google.com/load-balancing/docs/https#x-forwarded-for_header).
 * Behind the `iracedeck.com/api/usage/**` rewrite the request passes Firebase
 * Hosting's proxy and then Cloud Run's front end, so the last entry is the
 * Hosting proxy's address, shared by every client, and the one before it is
 * the client's. A request sent straight to the function's run.app address
 * passes Cloud Run's front end alone, which appends only the address it saw
 * (measured in https://discuss.google.dev/t/cloud-run-which-client-ip-can-i-safely-use-for-rate-limiting/409611);
 * such a caller can choose its key by sending an entry, which the limiter's
 * eviction and global limit make harmless. Firebase documents none of this,
 * so the first deploy confirms it (`CLAUDE.md`).
 */
export const TRUSTED_FORWARDED_HOPS = 2;

/**
 * The client's address as forwarded: the {@link TRUSTED_FORWARDED_HOPS}th
 * entry from the right of `X-Forwarded-For` (empty entries ignored, a lone
 * entry taken as it is), else the socket's peer. An entry a client puts in
 * front of the ones the front end appended never changes it.
 */
export function forwardedAddress(headers: Readonly<Record<string, HeaderValue>>, socketAddress?: string): string {
  const header = headers["x-forwarded-for"];
  const entries = (typeof header === "string" ? header : (header ?? []).join(","))
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");

  if (entries.length > 0) return entries[Math.max(0, entries.length - TRUSTED_FORWARDED_HOPS)];

  return socketAddress ?? "unknown";
}

/** The path of a request URL, without its query or fragment. */
export function pathOf(url: string): string {
  return url.split(/[?#]/, 1)[0];
}

/** The handler's request, with the address replaced by `clientKeyOf(address)`. */
export function toUsageRequest(incoming: IncomingRequest, clientKeyOf: (address: string) => string): UsageRequest {
  return {
    method: incoming.method ?? "",
    path: pathOf(incoming.url),
    contentType: firstHeader(incoming.headers["content-type"]),
    rawBody: incoming.rawBody,
    clientKey: clientKeyOf(forwardedAddress(incoming.headers, incoming.socketAddress)),
  };
}

/** The handler's result as a JSON response that nothing caches. */
export function toResponse(result: UsageResult): OutgoingResponse {
  return {
    status: result.status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    body: JSON.stringify(result.body),
  };
}
