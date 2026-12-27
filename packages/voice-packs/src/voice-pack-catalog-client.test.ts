import { describe, expect, it, vi } from "vitest";

import { fetchVoicePackCatalog, VOICE_PACK_CATALOG_URL } from "./voice-pack-catalog-client.js";
import { VOICE_PACK_CATALOG_MAX_BYTES, VOICE_PACK_CATALOG_MAX_PACKS } from "./voice-pack-catalog.js";

const SHA = "a".repeat(64);

const ENTRY = {
  id: "luca",
  label: "Luca",
  version: "1.2.0",
  voices: [{ id: "luca", label: "Luca" }],
  bytes: 13_107_200,
  sha256: SHA,
  url: "https://github.com/iracedeck/iracedeck/releases/download/voices-luca-1.2.0/luca-1.2.0.zip",
};

const BODY = { schema: 1, packs: [ENTRY] };

/**
 * A fetch double answering with a real `Response`, so the body is read as a
 * stream. `text` is sent verbatim; otherwise `body` is serialized. A 304 is a
 * null-body status, so it carries none.
 */
function respondWith(body: unknown, opts: { status?: number; etag?: string; text?: string } = {}): typeof fetch {
  const { status = 200, etag, text } = opts;

  return vi.fn(
    async () =>
      new Response(status === 304 ? null : (text ?? JSON.stringify(body)), {
        status,
        headers: etag === undefined ? undefined : { ETag: etag },
      }),
  ) as unknown as typeof fetch;
}

describe("fetchVoicePackCatalog", () => {
  it("returns the parsed entries and etag on a good response", async () => {
    const result = await fetchVoicePackCatalog({ fetchImpl: respondWith(BODY, { etag: '"v1"' }) });

    expect(result.status).toBe("ok");
    expect(result.status === "ok" && result.entries).toHaveLength(1);
    expect(result.status === "ok" && result.entries[0].id).toBe("luca");
    expect(result.status === "ok" && result.etag).toBe('"v1"');
  });

  it("reports an undefined etag when the server sends none", async () => {
    const result = await fetchVoicePackCatalog({ fetchImpl: respondWith(BODY) });

    expect(result.status === "ok" && result.etag).toBeUndefined();
  });

  it("requests the published catalog url by default", async () => {
    const fetchImpl = respondWith(BODY);
    await fetchVoicePackCatalog({ fetchImpl });

    expect(fetchImpl).toHaveBeenCalledWith(VOICE_PACK_CATALOG_URL, expect.anything());
    // The URL is assembled from app-constants' base and file name; pin the
    // published address itself so a change to either part cannot pass unseen.
    expect(VOICE_PACK_CATALOG_URL).toBe("https://iracedeck.com/voice-catalog.json");
  });

  it("requests a caller-supplied url when given one", async () => {
    const fetchImpl = respondWith(BODY);
    await fetchVoicePackCatalog({ fetchImpl, url: "https://example.test/voice-catalog.json" });

    expect(fetchImpl).toHaveBeenCalledWith("https://example.test/voice-catalog.json", expect.anything());
  });

  it("sends the given etag as If-None-Match", async () => {
    const fetchImpl = respondWith(BODY);
    await fetchVoicePackCatalog({ fetchImpl, etag: '"abc123"' });

    const options = vi.mocked(fetchImpl).mock.calls[0][1] as RequestInit;
    expect(options.headers).toEqual({ "If-None-Match": '"abc123"' });
  });

  it("sends no conditional header when no etag is given", async () => {
    const fetchImpl = respondWith(BODY);
    await fetchVoicePackCatalog({ fetchImpl });

    const options = vi.mocked(fetchImpl).mock.calls[0][1] as RequestInit;
    expect(options.headers).toBeUndefined();
  });

  it("reports not-modified on a 304 without reading the body", async () => {
    // A real Response cannot carry a body on a 304, so this double does — one
    // that holds a valid catalog and fails the test if it is ever touched.
    const getReader = vi.fn(() => new Response(JSON.stringify(BODY)).body!.getReader());
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 304,
      body: { getReader, cancel: vi.fn(async () => undefined) },
      headers: new Headers(),
    })) as unknown as typeof fetch;

    await expect(fetchVoicePackCatalog({ fetchImpl })).resolves.toEqual({ status: "not-modified" });
    expect(getReader).not.toHaveBeenCalled();
  });

  it("returns unknown on a non-OK, non-304 status", async () => {
    expect(await fetchVoicePackCatalog({ fetchImpl: respondWith(BODY, { status: 500 }) })).toEqual({
      status: "unknown",
    });
  });

  describe("redirects (#2099)", () => {
    const CDN = "https://cdn.example.test/voice-catalog.json";

    /** A server per address: a string redirects there, anything else is not found. */
    const servers = (routes: Record<string, string | typeof BODY>) => {
      const asked: string[] = [];
      const bodies: Response[] = [];
      const fetchImpl = (async (url: string, init: RequestInit) => {
        asked.push(url);
        expect(init.redirect).toBe("manual");

        const route = routes[url];
        const response =
          typeof route === "string"
            ? new Response("moved", { status: 302, headers: { Location: route } })
            : new Response(JSON.stringify(route ?? ""), { status: route === undefined ? 404 : 200 });
        bodies.push(response);

        return response;
      }) as unknown as typeof fetch;

      return { asked, bodies, fetchImpl };
    };

    it("follows an https address to another, as GitHub's releases need", async () => {
      const { asked, bodies, fetchImpl } = servers({ [VOICE_PACK_CATALOG_URL]: CDN, [CDN]: BODY });

      expect((await fetchVoicePackCatalog({ fetchImpl })).status).toBe("ok");
      expect(asked).toEqual([VOICE_PACK_CATALOG_URL, CDN]);
      expect(bodies[0].bodyUsed).toBe(true);
    });

    it("resolves a relative redirect against the address that sent it", async () => {
      const { fetchImpl } = servers({
        [VOICE_PACK_CATALOG_URL]: CDN,
        [CDN]: "/moved.json",
        "https://cdn.example.test/moved.json": BODY,
      });

      expect((await fetchVoicePackCatalog({ fetchImpl })).status).toBe("ok");
    });

    it("never requests an http hop, even one that would lead back to https", async () => {
      const http = "http://hop.example.test/voice-catalog.json";
      const { asked, fetchImpl } = servers({ [VOICE_PACK_CATALOG_URL]: http, [http]: CDN, [CDN]: BODY });

      expect(await fetchVoicePackCatalog({ fetchImpl })).toEqual({ status: "unknown" });
      expect(asked).toEqual([VOICE_PACK_CATALOG_URL]);
    });

    it("lets the development override's http address redirect to http", async () => {
      const url = "http://127.0.0.1:8080/voice-catalog.json";
      const { fetchImpl } = servers({ [url]: "/other.json", "http://127.0.0.1:8080/other.json": BODY });

      expect((await fetchVoicePackCatalog({ url, fetchImpl })).status).toBe("ok");
    });

    it("gives up on a loop, and on a redirect to nowhere usable", async () => {
      const loop = servers({ [VOICE_PACK_CATALOG_URL]: VOICE_PACK_CATALOG_URL });

      expect(await fetchVoicePackCatalog({ fetchImpl: loop.fetchImpl })).toEqual({ status: "unknown" });
      expect(loop.asked).toHaveLength(6);

      for (const headers of [undefined, { Location: "https://" }]) {
        const fetchImpl = (async () => new Response(null, { status: 302, headers })) as unknown as typeof fetch;
        expect(await fetchVoicePackCatalog({ fetchImpl })).toEqual({ status: "unknown" });
      }
    });
  });

  it("tells a 404 apart, as an address with no catalog", async () => {
    expect(await fetchVoicePackCatalog({ fetchImpl: respondWith(BODY, { status: 404 }) })).toEqual({
      status: "not-found",
    });
  });

  it("releases the body of a non-OK response rather than leaving it unread", async () => {
    const response = new Response("<html>503</html>", { status: 503 });
    const fetchImpl = vi.fn(async () => response) as unknown as typeof fetch;

    await fetchVoicePackCatalog({ fetchImpl });

    // A cancelled stream is disturbed, so a later read is refused.
    expect(response.bodyUsed).toBe(true);
  });

  it("returns unknown when the request throws", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;

    expect(await fetchVoicePackCatalog({ fetchImpl })).toEqual({ status: "unknown" });
  });

  it("returns unknown when the body is not JSON", async () => {
    const fetchImpl = respondWith(undefined, { text: "<html>captive portal</html>" });

    expect(await fetchVoicePackCatalog({ fetchImpl })).toEqual({ status: "unknown" });
  });

  it("returns unknown when the body has the wrong shape", async () => {
    expect(await fetchVoicePackCatalog({ fetchImpl: respondWith({ nope: true }) })).toEqual({ status: "unknown" });
  });

  it("returns unknown when the body is over the byte cap", async () => {
    const text = JSON.stringify(BODY);

    // The same well-formed document, one byte too long for the cap.
    expect(
      await fetchVoicePackCatalog({ fetchImpl: respondWith(undefined, { text }), maxBytes: text.length - 1 }),
    ).toEqual({ status: "unknown" });
    expect(
      (await fetchVoicePackCatalog({ fetchImpl: respondWith(undefined, { text }), maxBytes: text.length })).status,
    ).toBe("ok");
  });

  it("returns unknown for a padded body over the default cap", async () => {
    // Valid JSON throughout, so only the cap can be what refuses it.
    const text = `{"schema":1,"packs":[]${" ".repeat(VOICE_PACK_CATALOG_MAX_BYTES)}}`;

    expect(await fetchVoicePackCatalog({ fetchImpl: respondWith(undefined, { text }) })).toEqual({ status: "unknown" });
  });

  it("returns unknown for a well-formed catalog listing more packs than the cap", async () => {
    // Small enough to pass the byte cap, so the length cap is what refuses it.
    const packs = (n: number) => ({ schema: 1, packs: Array.from({ length: n }, () => ({})) });

    expect(await fetchVoicePackCatalog({ fetchImpl: respondWith(packs(VOICE_PACK_CATALOG_MAX_PACKS + 1)) })).toEqual({
      status: "unknown",
    });
    expect((await fetchVoicePackCatalog({ fetchImpl: respondWith(packs(VOICE_PACK_CATALOG_MAX_PACKS)) })).status).toBe(
      "ok",
    );
  });
});
