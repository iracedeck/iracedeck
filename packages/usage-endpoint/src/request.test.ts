import { describe, expect, it } from "vitest";

import { forwardedAddress, pathOf, toResponse, toUsageRequest } from "./request.js";
import { REMOTE_ADDRESS } from "./test-fixtures.js";

describe("forwardedAddress", () => {
  it("takes the first entry of X-Forwarded-For", () => {
    expect(forwardedAddress({ "x-forwarded-for": ` ${REMOTE_ADDRESS} , 10.0.0.1` }, "10.9.9.9")).toBe(REMOTE_ADDRESS);
    expect(forwardedAddress({ "x-forwarded-for": [REMOTE_ADDRESS, "10.0.0.1"] }, "10.9.9.9")).toBe(REMOTE_ADDRESS);
  });

  it("falls back to the socket, then to a fixed word", () => {
    expect(forwardedAddress({}, REMOTE_ADDRESS)).toBe(REMOTE_ADDRESS);
    expect(forwardedAddress({ "x-forwarded-for": "" }, REMOTE_ADDRESS)).toBe(REMOTE_ADDRESS);
    expect(forwardedAddress({})).toBe("unknown");
  });
});

describe("pathOf", () => {
  it("drops the query and fragment", () => {
    expect(pathOf("/api/usage/report?x=1#y")).toBe("/api/usage/report");
    expect(pathOf("/api/usage/erase")).toBe("/api/usage/erase");
  });
});

describe("toUsageRequest", () => {
  it("hands the handler the hashed forwarded address and nothing else of the request's origin", () => {
    const seen: string[] = [];
    const rawBody = new Uint8Array([1, 2]);

    const request = toUsageRequest(
      {
        method: "POST",
        url: "/api/usage/report?q=1",
        headers: { "content-type": ["application/json"], "x-forwarded-for": REMOTE_ADDRESS, cookie: "c=1" },
        rawBody,
        socketAddress: "10.0.0.1",
      },
      (address) => {
        seen.push(address);

        return "hashed";
      },
    );

    expect(seen).toEqual([REMOTE_ADDRESS]);
    expect(request).toEqual({
      method: "POST",
      path: "/api/usage/report",
      contentType: "application/json",
      rawBody,
      clientKey: "hashed",
    });
  });

  it("maps a missing method to the empty string", () => {
    expect(
      toUsageRequest(
        { method: undefined, url: "/", headers: {}, rawBody: new Uint8Array(), socketAddress: undefined },
        () => "k",
      ).method,
    ).toBe("");
  });
});

describe("toResponse", () => {
  it("answers JSON that nothing caches", () => {
    expect(toResponse({ status: 200, body: { accepted: true } })).toEqual({
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      body: '{"accepted":true}',
    });
  });
});
