import { MAX_ENVELOPE_BYTES } from "@iracedeck/usage-report";
import { afterEach, describe, expect, it } from "vitest";

import { createPrintingWriter, DEV_SERVER_HOST, type DevServer, startDevServer } from "./dev-server.js";
import type { RequestLog } from "./handler.js";
import { envelope, FakeClock, INSTALL_ID } from "./test-fixtures.js";

describe("the dev server", () => {
  let dev: DevServer | undefined;

  afterEach(async () => {
    await dev?.close();
    dev = undefined;
  });

  async function start(intake: "open" | "stop" = "open") {
    const printed: Array<[string, object]> = [];
    const logs: RequestLog[] = [];
    dev = await startDevServer({
      port: 0,
      clock: new FakeClock(),
      config: { intake },
      writer: createPrintingWriter((table, row) => printed.push([table, row])),
      logger: (entry) => logs.push(entry),
    });

    return { printed, logs, url: dev.url };
  }

  it("listens on 127.0.0.1 only", async () => {
    const { url } = await start();

    expect(url).toMatch(new RegExp(`^http://${DEV_SERVER_HOST.replaceAll(".", "\\.")}:\\d+$`));
  });

  it("runs the real handler and prints the install row, then the session row", async () => {
    const { printed, logs, url } = await start();

    const response = await fetch(`${url}/api/usage/report`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(envelope()),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ accepted: true });
    expect(printed.map(([table]) => table)).toEqual(["install_reports", "session_reports"]);
    expect(printed[0][1]).toMatchObject({ install_id: INSTALL_ID });
    expect(logs).toEqual([expect.objectContaining({ outcome: "accepted", installRows: 1, sessionRows: 1 })]);
  });

  it("answers the off switch when started with intake stop", async () => {
    const { printed, url } = await start("stop");

    const response = await fetch(`${url}/api/usage/report`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(envelope()),
    });

    expect(await response.json()).toEqual({ accepted: false, stop: true });
    expect(printed).toEqual([]);
  });

  it("prints an erase's tombstones", async () => {
    const { printed, url } = await start();

    await fetch(`${url}/api/usage/erase`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ schema: 1, installIds: [INSTALL_ID] }),
    });

    expect(printed).toEqual([["erasures", { install_id: INSTALL_ID, requested_date: "2026-12-02" }]]);
  });

  it("answers 413 to a body over the cap, and 404 to a GET", async () => {
    const { url } = await start();

    const big = await fetch(`${url}/api/usage/report`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(MAX_ENVELOPE_BYTES + 10),
    });
    const get = await fetch(`${url}/api/usage/report`);

    expect(big.status).toBe(413);
    expect(get.status).toBe(404);
  });
});
