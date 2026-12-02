import { describe, expect, it } from "vitest";

import { resolveDevSendNow, USAGE_DEV_SEND_NOW_ENV } from "./dev-send-now.js";
import { USAGE_ENDPOINT_ENV } from "./sender.js";

const ON = { [USAGE_DEV_SEND_NOW_ENV]: "1" };
const DEV = "3.11.0-dev.0";
const DEV_SERVER = "http://127.0.0.1:5760";
/** The deployed function's own hosts, which answer as the real endpoint does (manual-test step 10). */
const DEPLOYED = ["https://iracedeck.web.app", "https://iracedeck.firebaseapp.com", "https://usage-abc.a.run.app"];

describe("resolveDevSendNow", () => {
  it("is off when not asked for, whatever the endpoint", () => {
    expect(resolveDevSendNow(DEV, {})).toEqual({ kind: "off" });
    expect(resolveDevSendNow(DEV, { [USAGE_ENDPOINT_ENV]: DEV_SERVER })).toEqual({ kind: "off" });
  });

  it.each(["0", "true", "yes", ""])("is off for %j: only `1` turns it on", (value) => {
    expect(resolveDevSendNow(DEV, { [USAGE_DEV_SEND_NOW_ENV]: value, [USAGE_ENDPOINT_ENV]: DEV_SERVER })).toEqual({
      kind: "off",
    });
  });

  it.each([DEV_SERVER, "http://127.0.0.1:5760/", " http://localhost:5760 ", ...DEPLOYED])(
    "is active in a development build beside another endpoint's origin (%s)",
    (endpoint) => {
      expect(resolveDevSendNow(DEV, { ...ON, [USAGE_ENDPOINT_ENV]: endpoint })).toEqual({ kind: "active" });
    },
  );

  it.each(["3.11.0", "3.11.0-rc.1", "3.11.0-beta.2", "3.11.0+build.7", "4.0.0"])(
    "is ignored in a release or release-candidate build (%s), whatever the environment",
    (version) => {
      for (const endpoint of [DEV_SERVER, ...DEPLOYED]) {
        expect(resolveDevSendNow(version, { ...ON, [USAGE_ENDPOINT_ENV]: endpoint })).toMatchObject({
          kind: "ignored",
          reason: expect.stringContaining("not a development build"),
        });
      }
    },
  );

  it("control: the same environment in a development build is active", () => {
    expect(resolveDevSendNow(DEV, { ...ON, [USAGE_ENDPOINT_ENV]: DEPLOYED[0] })).toEqual({ kind: "active" });
  });

  it("is ignored without an endpoint override", () => {
    expect(resolveDevSendNow(DEV, ON)).toMatchObject({
      kind: "ignored",
      reason: expect.stringContaining("names no endpoint"),
    });
    expect(resolveDevSendNow(DEV, { ...ON, [USAGE_ENDPOINT_ENV]: "  " })).toMatchObject({ kind: "ignored" });
  });

  it.each(["http://127.0.0.1:5760/api/usage", "ftp://127.0.0.1", "not a url"])(
    "is ignored beside an override that is no origin (%s)",
    (endpoint) => {
      expect(resolveDevSendNow(DEV, { ...ON, [USAGE_ENDPOINT_ENV]: endpoint })).toMatchObject({
        kind: "ignored",
        reason: expect.stringContaining("not an http(s) origin"),
      });
    },
  );

  it.each([
    "https://iracedeck.com",
    "https://iracedeck.com/",
    "https://IRACEDECK.com:443",
    "http://iracedeck.com",
    "https://www.iracedeck.com",
    "https://api.iracedeck.com",
    "https://iracedeck.com.",
    "https://www.iracedeck.com.",
  ])("is ignored beside the real endpoint's host (%s)", (endpoint) => {
    expect(resolveDevSendNow(DEV, { ...ON, [USAGE_ENDPOINT_ENV]: endpoint })).toMatchObject({
      kind: "ignored",
      reason: expect.stringContaining("the real endpoint"),
    });
  });

  it("control: a host that merely ends in the name is not the real endpoint's", () => {
    expect(resolveDevSendNow(DEV, { ...ON, [USAGE_ENDPOINT_ENV]: "https://notiracedeck.com" })).toEqual({
      kind: "active",
    });
  });
});
