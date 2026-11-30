import { describe, expect, it } from "vitest";

import { forwardedAddress, pathOf, toResponse, toUsageRequest, TRUSTED_FORWARDED_HOPS } from "./request.js";
import { REMOTE_ADDRESS } from "./test-fixtures.js";

describe("forwardedAddress", () => {
  /** What Hosting's proxy appears as after the client's address, as Cloud Run's front end saw it. */
  const PROXY = "198.51.100.9";

  it("takes the entry the trusted front end appended: the second from the right", () => {
    expect(TRUSTED_FORWARDED_HOPS).toBe(2);
    expect(forwardedAddress({ "x-forwarded-for": ` ${REMOTE_ADDRESS} , ${PROXY}` }, "10.9.9.9")).toBe(REMOTE_ADDRESS);
    expect(forwardedAddress({ "x-forwarded-for": [REMOTE_ADDRESS, PROXY] }, "10.9.9.9")).toBe(REMOTE_ADDRESS);
  });

  it("a spoofed first entry, or several, does not change the address", () => {
    const honest = forwardedAddress({ "x-forwarded-for": `${REMOTE_ADDRESS}, ${PROXY}` });

    expect(honest).toBe(REMOTE_ADDRESS);
    expect(forwardedAddress({ "x-forwarded-for": `192.0.2.1, ${REMOTE_ADDRESS}, ${PROXY}` })).toBe(honest);
    expect(forwardedAddress({ "x-forwarded-for": `192.0.2.1, 192.0.2.2, ${REMOTE_ADDRESS}, ${PROXY}` })).toBe(honest);
    expect(forwardedAddress({ "x-forwarded-for": ["192.0.2.1", `${REMOTE_ADDRESS}, ${PROXY}`] })).toBe(honest);
  });

  it("takes a lone entry as it is (a request straight to Cloud Run, whose front end appends only the client)", () => {
    expect(forwardedAddress({ "x-forwarded-for": REMOTE_ADDRESS }, "10.9.9.9")).toBe(REMOTE_ADDRESS);
  });

  it("ignores empty entries", () => {
    expect(forwardedAddress({ "x-forwarded-for": `, ${REMOTE_ADDRESS},, ${PROXY}, ` })).toBe(REMOTE_ADDRESS);
  });

  it("falls back to the socket, then to a fixed word", () => {
    expect(forwardedAddress({}, REMOTE_ADDRESS)).toBe(REMOTE_ADDRESS);
    expect(forwardedAddress({ "x-forwarded-for": "" }, REMOTE_ADDRESS)).toBe(REMOTE_ADDRESS);
    expect(forwardedAddress({ "x-forwarded-for": " , " }, REMOTE_ADDRESS)).toBe(REMOTE_ADDRESS);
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
