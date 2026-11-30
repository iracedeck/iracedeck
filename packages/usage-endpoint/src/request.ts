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
 * The client's address as forwarded: the first entry of `X-Forwarded-For`
 * (Firebase Hosting and Cloud Run's front end put the client first), else the
 * socket's peer. A client can put its own entry first; that only moves it to
 * another rate-limit window, which the global limit and `maxInstances` bound.
 */
export function forwardedAddress(headers: Readonly<Record<string, HeaderValue>>, socketAddress?: string): string {
  const forwarded = firstHeader(headers["x-forwarded-for"])?.split(",", 1)[0].trim();

  if (forwarded) return forwarded;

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
