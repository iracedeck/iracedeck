import { describe, expect, it } from "vitest";

import { resolveDevSendNow, USAGE_DEV_SEND_NOW_ENV } from "./dev-send-now.js";
import { USAGE_ENDPOINT_ENV } from "./sender.js";

const ON = { [USAGE_DEV_SEND_NOW_ENV]: "1" };

describe("resolveDevSendNow", () => {
  it("is off when not asked for, whatever the endpoint", () => {
    expect(resolveDevSendNow({})).toEqual({ kind: "off" });
    expect(resolveDevSendNow({ [USAGE_ENDPOINT_ENV]: "http://127.0.0.1:5760" })).toEqual({ kind: "off" });
  });

  it.each(["0", "true", "yes", ""])("is off for %j: only `1` turns it on", (value) => {
    expect(
      resolveDevSendNow({ [USAGE_DEV_SEND_NOW_ENV]: value, [USAGE_ENDPOINT_ENV]: "http://127.0.0.1:5760" }),
    ).toEqual({ kind: "off" });
  });

  it.each([
    "http://127.0.0.1:5760",
    "http://127.0.0.1:5760/",
    " http://localhost:5760 ",
    "https://usage-abc.a.run.app",
  ])("is active beside another endpoint's origin (%s)", (endpoint) => {
    expect(resolveDevSendNow({ ...ON, [USAGE_ENDPOINT_ENV]: endpoint })).toEqual({ kind: "active" });
  });

  it("is ignored without an endpoint override, so a release build never sends early", () => {
    expect(resolveDevSendNow(ON)).toMatchObject({
      kind: "ignored",
      reason: expect.stringContaining("names no endpoint"),
    });
    expect(resolveDevSendNow({ ...ON, [USAGE_ENDPOINT_ENV]: "  " })).toMatchObject({ kind: "ignored" });
  });

  it.each(["http://127.0.0.1:5760/api/usage", "ftp://127.0.0.1", "not a url"])(
    "is ignored beside an override that is no origin (%s)",
    (endpoint) => {
      expect(resolveDevSendNow({ ...ON, [USAGE_ENDPOINT_ENV]: endpoint })).toMatchObject({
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
  ])("is ignored beside the real endpoint's host (%s)", (endpoint) => {
    expect(resolveDevSendNow({ ...ON, [USAGE_ENDPOINT_ENV]: endpoint })).toMatchObject({
      kind: "ignored",
      reason: expect.stringContaining("the real endpoint"),
    });
  });

  it("control: a host that merely ends in the name is not the real endpoint's", () => {
    expect(resolveDevSendNow({ ...ON, [USAGE_ENDPOINT_ENV]: "https://notiracedeck.com" })).toEqual({ kind: "active" });
  });
});
