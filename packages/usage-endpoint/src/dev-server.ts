/**
 * The local dev server (spec manual test 1): plain Node `http` on 127.0.0.1
 * running the real handler, with the real limiter and an in-memory writer
 * that prints every row it is handed. QA points a dev plugin build at it
 * with `IRACEDECK_USAGE_ENDPOINT`. Nothing here is bundled or deployed.
 */
import { MAX_ENVELOPE_BYTES } from "@iracedeck/usage-report";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { type Clock, systemClock } from "./clock.js";
import { type EndpointConfig, handleUsageRequest, type UsageLogger } from "./handler.js";
import { createClientKeyHasher, createRateLimiter, type RateLimits } from "./rate-limiter.js";
import { toResponse, toUsageRequest } from "./request.js";
import type { ErasureRow, InstallRow, SessionRow } from "./rows.js";
import type { UsageWriter } from "./writer.js";

/** The port the dev server listens on unless told otherwise (the scenario harness has 5750). */
export const DEV_SERVER_PORT = 5760;

/** The only address the dev server binds. */
export const DEV_SERVER_HOST = "127.0.0.1";

/** A writer that hands every row to `print` with its table and stores nothing. */
export function createPrintingWriter(print: (table: string, row: object) => void): UsageWriter {
  const each =
    (table: string) =>
    async (rows: readonly (InstallRow | SessionRow | ErasureRow)[]): Promise<void> => {
      for (const row of rows) print(table, row);
    };

  return {
    appendInstallRows: each("install_reports"),
    appendSessionRows: each("session_reports"),
    appendErasures: each("erasures"),
  };
}

/**
 * The request body: read to its end while it is at most `cap` bytes, and no
 * further once it passes `cap`, cut at `cap + 1`, which the handler answers
 * with `413` without reading it. Reading stops there rather than waiting for
 * the whole upload, so the answer goes out at once; the request is left
 * whole (not destroyed), since its socket carries that answer, and the caller
 * drains whatever is still arriving.
 */
export async function readCappedBody(request: IncomingMessage, cap: number = MAX_ENVELOPE_BYTES): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let length = 0;

  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);

    chunks.push(buffer);
    length += buffer.length;

    if (length > cap) break;
  }

  return new Uint8Array(Buffer.concat(chunks).subarray(0, cap + 1));
}

export type DevServerOptions = {
  port?: number;
  writer?: UsageWriter;
  config?: EndpointConfig;
  clock?: Clock;
  limits?: Partial<RateLimits>;
  logger?: UsageLogger;
};

export type DevServer = {
  server: Server;
  /** The base URL, `http://127.0.0.1:<port>`. */
  url: string;
  close(): Promise<void>;
};

/** Starts the dev server; resolves once it listens. */
export async function startDevServer(options: DevServerOptions = {}): Promise<DevServer> {
  const clock = options.clock ?? systemClock;
  const limiter = createRateLimiter({ clock, limits: options.limits });
  const clientKeyOf = createClientKeyHasher();
  const writer =
    options.writer ?? createPrintingWriter((table, row) => console.log(`[${table}] ${JSON.stringify(row)}`));
  const config = options.config ?? { intake: "open" };
  const logger = options.logger ?? ((entry) => console.log(`[request] ${JSON.stringify(entry)}`));

  const server = createServer((req, res) => {
    void (async () => {
      const rawBody = await readCappedBody(req);

      // An oversized upload is still arriving: discard the rest, so the
      // client can finish sending and read its 413.
      if (!req.readableEnded) req.resume();

      const request = toUsageRequest(
        {
          method: req.method,
          url: req.url ?? "/",
          headers: req.headers,
          rawBody,
          socketAddress: req.socket.remoteAddress,
        },
        clientKeyOf,
      );
      const response = toResponse(await handleUsageRequest(request, { writer, limiter, clock, config, logger }));

      res.writeHead(response.status, response.headers).end(response.body);
    })().catch(() => {
      res.writeHead(500).end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? DEV_SERVER_PORT, DEV_SERVER_HOST, () => resolve());
  });

  const { port } = server.address() as AddressInfo;

  return {
    server,
    url: `http://${DEV_SERVER_HOST}:${port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}
