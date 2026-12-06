/**
 * The development "seal and send now" switch (spec §Testing, by hand, step 5):
 * `IRACEDECK_USAGE_DEV_SEND_NOW=1` makes the service seal today's aggregate so
 * far and send it every minute, so QA sees a report reach the endpoint's dev
 * server without waiting for midnight UTC and the day's one attempt.
 *
 * Honoured only in a development build (`isDevVersion`, a `-dev` version or
 * one that does not parse, as `resolveUsageEndpoint` reads it) and only beside
 * an `IRACEDECK_USAGE_ENDPOINT` that is a valid origin other than
 * iracedeck.com (or any host under it). So a release or release-candidate
 * build can never activate it, whatever its environment: the deployed
 * function also answers at its own hosts (`iracedeck.web.app`,
 * `iracedeck.firebaseapp.com`, its `run.app` URL), which a host check alone
 * would let through. A development build pointed at the deployed function is
 * the intended use (the spec's manual test, step 10), as is one pointed at
 * the endpoint's dev server. Refused, it is ignored with one debug line and
 * the build sends as it otherwise would. What the service does with it is in
 * `usage-data-service.ts`.
 */
import { DEFAULT_USAGE_ORIGIN, parseEndpointOrigin, USAGE_ENDPOINT_ENV } from "./sender.js";
import { isDevVersion } from "./version.js";

/** The environment variable that turns the switch on, with the value `1`. */
export const USAGE_DEV_SEND_NOW_ENV = "IRACEDECK_USAGE_DEV_SEND_NOW";

/** Whether the switch is on, and why not when it was asked for. */
export type DevSendNow =
  /** On: the override names another endpoint. */
  | { readonly kind: "active" }
  /** Asked for (`=1`) but refused; `reason` is the one debug line's text. */
  | { readonly kind: "ignored"; readonly reason: string }
  /** Not asked for. */
  | { readonly kind: "off" };

/** The default endpoint's host: it and every host under it are refused. */
const DEFAULT_HOST = new URL(DEFAULT_USAGE_ORIGIN).hostname;

/** Whether `origin` is the real endpoint's host or one under it. */
function isDefaultHost(origin: string): boolean {
  // A fully qualified name's trailing dot is kept by URL and names the same host.
  const hostname = new URL(origin).hostname.replace(/\.+$/, "");

  return hostname === DEFAULT_HOST || hostname.endsWith(`.${DEFAULT_HOST}`);
}

/** The switch as `env` sets it in a build of `version` (see the module doc). Pure. */
export function resolveDevSendNow(version: string, env: Readonly<Record<string, string | undefined>>): DevSendNow {
  if (env[USAGE_DEV_SEND_NOW_ENV]?.trim() !== "1") return { kind: "off" };

  if (!isDevVersion(version)) return { kind: "ignored", reason: `${version} is not a development build` };

  const override = env[USAGE_ENDPOINT_ENV];

  if (override === undefined || override.trim() === "") {
    return { kind: "ignored", reason: `${USAGE_ENDPOINT_ENV} names no endpoint` };
  }

  const origin = parseEndpointOrigin(override);

  if (origin === null) return { kind: "ignored", reason: `${USAGE_ENDPOINT_ENV} is not an http(s) origin` };

  if (isDefaultHost(origin)) {
    return { kind: "ignored", reason: `${USAGE_ENDPOINT_ENV} names ${DEFAULT_HOST}, the real endpoint` };
  }

  return { kind: "active" };
}
