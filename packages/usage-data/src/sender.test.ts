import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";

import {
  createUsageSender,
  DEFAULT_USAGE_ORIGIN,
  endpointAt,
  MAX_RESPONSE_BYTES,
  parseEndpointOrigin,
  resolveUsageEndpoint,
  SEND_TIMEOUT_MS,
  USAGE_ENDPOINT_ENV,
} from "./sender.js";
import { accepted, aSessionReport, createFakeFetch, ID_A, json } from "./usage-service-fakes.test-support.js";

const ENVELOPE = { schema: 1 as const, installReports: [], sessionReports: [aSessionReport()] };

describe("the endpoint URLs", () => {
  it("a release build posts to iracedeck.com", () => {
    expect(resolveUsageEndpoint("3.11.0", {})).toEqual({
      kind: "endpoint",
      endpoint: {
        report: "https://iracedeck.com/api/usage/report",
        erase: "https://iracedeck.com/api/usage/erase",
      },
    });
    expect(DEFAULT_USAGE_ORIGIN).toBe("https://iracedeck.com");
  });

  it("a development build posts nowhere without the override", () => {
    expect(resolveUsageEndpoint("3.11.0-dev.0", {})).toMatchObject({ kind: "none" });
    expect(resolveUsageEndpoint("3.11.0-dev.0", { [USAGE_ENDPOINT_ENV]: "  " })).toMatchObject({ kind: "none" });
  });

  it.each(["http://127.0.0.1:5760", "http://127.0.0.1:5760/", " http://127.0.0.1:5760/ "])(
    "a development build reads the override %j as an origin with the two paths appended",
    (override) => {
      expect(resolveUsageEndpoint("3.11.0-dev.0", { [USAGE_ENDPOINT_ENV]: override })).toEqual({
        kind: "endpoint",
        endpoint: {
          report: "http://127.0.0.1:5760/api/usage/report",
          erase: "http://127.0.0.1:5760/api/usage/erase",
        },
      });
    },
  );

  it.each(["3.11.0", "3.11.0-rc.1"])(
    "a %s build ignores the override and posts to iracedeck.com, saying why",
    (version) => {
      for (const override of ["http://127.0.0.1:5760", "https://usage.example.test", "not a url"]) {
        expect(resolveUsageEndpoint(version, { [USAGE_ENDPOINT_ENV]: override })).toEqual({
          kind: "endpoint",
          endpoint: endpointAt(DEFAULT_USAGE_ORIGIN),
          ignored: `${USAGE_ENDPOINT_ENV} is read only by a development build`,
        });
      }

      // Control: with no override (or a blank one) there is nothing to say.
      expect(resolveUsageEndpoint(version, {})).toEqual({
        kind: "endpoint",
        endpoint: endpointAt(DEFAULT_USAGE_ORIGIN),
      });
      expect(resolveUsageEndpoint(version, { [USAGE_ENDPOINT_ENV]: " " })).toEqual({
        kind: "endpoint",
        endpoint: endpointAt(DEFAULT_USAGE_ORIGIN),
      });
    },
  );

  it.each([
    "127.0.0.1:5760",
    "ftp://127.0.0.1",
    "http://127.0.0.1:5760/api/usage",
    "http://127.0.0.1:5760/?x=1",
    "http://127.0.0.1:5760/?",
    "http://127.0.0.1:5760/#a",
    "http://user:pw@127.0.0.1:5760",
    "file:///C:/x",
    "not a url",
  ])("refuses the override %j, and then a development build posts nowhere", (override) => {
    expect(parseEndpointOrigin(override)).toBeNull();
    expect(resolveUsageEndpoint("3.11.0-dev.0", { [USAGE_ENDPOINT_ENV]: override })).toMatchObject({ kind: "none" });
  });

  it("an https origin with a port is kept as given", () => {
    expect(endpointAt(parseEndpointOrigin("https://usage.example.test:8443")!).report).toBe(
      "https://usage.example.test:8443/api/usage/report",
    );
  });
});

describe("the request", () => {
  it("is a JSON POST with no cookies and the 5-second deadline", async () => {
    const fake = createFakeFetch();
    const signal = new AbortController().signal;
    const signalAfter = vi.fn(() => signal);
    const sender = createUsageSender({ fetch: fake.fetch, signalAfter });

    await expect(sender.sendReport("https://x.test/api/usage/report", ENVELOPE)).resolves.toEqual({ kind: "accepted" });

    const [request] = fake.requests;

    expect(signalAfter).toHaveBeenCalledWith(SEND_TIMEOUT_MS);
    expect(SEND_TIMEOUT_MS).toBe(20_000);
    expect(request.init).toMatchObject({
      method: "POST",
      credentials: "omit",
      headers: { "content-type": "application/json" },
      signal,
      redirect: "error",
    });
    expect(request.body).toEqual(ENVELOPE);
  });

  it("never follows a redirect: a 307 to another origin fails and the body never reaches it", async () => {
    let elsewhere = 0;
    const target = createServer((_req, res) => {
      elsewhere += 1;
      res.writeHead(200, { "content-type": "application/json" }).end('{"accepted":true}');
    });
    const redirecting = createServer((_req, res) => {
      const { port } = target.address() as AddressInfo;

      res.writeHead(307, { location: `http://127.0.0.1:${port}/api/usage/report` }).end();
    });

    await Promise.all([target, redirecting].map((s) => new Promise<void>((r) => s.listen(0, "127.0.0.1", r))));

    try {
      const { port } = redirecting.address() as AddressInfo;
      const outcome = await createUsageSender({ fetch: globalThis.fetch }).sendReport(
        `http://127.0.0.1:${port}/api/usage/report`,
        ENVELOPE,
      );

      expect(outcome.kind).toBe("failed");
      expect(elsewhere).toBe(0);
    } finally {
      await Promise.all([target, redirecting].map((s) => new Promise((r) => s.close(r))));
    }
  });

  it("an erase request carries the ids", async () => {
    const fake = createFakeFetch();
    const sender = createUsageSender({ fetch: fake.fetch });

    await sender.sendErase("https://x.test/api/usage/erase", { schema: 1, installIds: [ID_A] });

    expect(fake.erases()).toEqual([[ID_A]]);
  });
});

describe("the outcomes", () => {
  const send = async (answer: () => Response | Promise<Response>) =>
    createUsageSender({ fetch: createFakeFetch([answer]).fetch }).sendReport(
      "https://x.test/api/usage/report",
      ENVELOPE,
    );

  it.each([
    ["200 accepted", accepted, { kind: "accepted" }],
    ["200 stop", json({ accepted: false, stop: true }), { kind: "stop", status: 200 }],
    ["200 accepted with stop", json({ accepted: true, stop: true }), { kind: "stop", status: 200 }],
    ["200 with an extra key", json({ accepted: true, later: 1 }), { kind: "accepted" }],
    ["410", json({}, 410), { kind: "stop", status: 410 }],
    ["400", json({ error: "invalid" }, 400), { kind: "refused", status: 400 }],
    ["413", json({}, 413), { kind: "refused", status: 413 }],
    ["404", json({}, 404), { kind: "failed", reason: "HTTP 404" }],
    ["429", json({}, 429), { kind: "failed", reason: "HTTP 429" }],
    ["500", json({}, 500), { kind: "failed", reason: "HTTP 500" }],
    ["503", json({}, 503), { kind: "failed", reason: "HTTP 503" }],
    ["200 not accepted", json({ accepted: false }), { kind: "failed", reason: "a 200 response that did not accept" }],
    ["200 garbage", json({ nope: 1 }), { kind: "failed", reason: "an unreadable 200 response" }],
  ])("%s", async (_name, answer, expected) => {
    await expect(send(answer)).resolves.toEqual(expected);
  });

  it("a 200 body over the 4 KiB cap fails", async () => {
    const outcome = await send(
      () => new Response(JSON.stringify({ accepted: true, pad: "x".repeat(MAX_RESPONSE_BYTES) })),
    );

    expect(outcome.kind).toBe("failed");
  });

  it("a network error fails", async () => {
    await expect(
      send(() => {
        throw new TypeError("fetch failed");
      }),
    ).resolves.toEqual({ kind: "failed", reason: "TypeError: fetch failed" });
  });

  it("the deadline aborting the request fails", async () => {
    const controller = new AbortController();
    const fetchUntilAborted = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
    const sender = createUsageSender({ fetch: fetchUntilAborted, signalAfter: () => controller.signal });
    const pending = sender.sendReport("https://x.test/api/usage/report", ENVELOPE);

    controller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));

    await expect(pending).resolves.toEqual({
      kind: "failed",
      reason: "TimeoutError: The operation was aborted due to timeout",
    });
  });
});
