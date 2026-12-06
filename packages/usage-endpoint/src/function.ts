/**
 * The Firebase function: `firebase-functions` v2 `onRequest` behind the
 * Hosting rewrite of `iracedeck.com/api/usage/**` (spec §8). A thin adapter:
 * it maps the request ({@link toUsageRequest}, which hashes the forwarded
 * address with this instance's salt), calls {@link handleUsageRequest} and
 * sends the result. Everything that decides lives in the handler.
 *
 * Per instance, created once: the rate limiter, the address hasher and, on
 * the first write, the BigQuery writer, so loading the module (which the
 * Firebase CLI does to discover the function) opens no connection.
 */
import * as logger from "firebase-functions/logger";
import { defineString } from "firebase-functions/params";
import { onRequest } from "firebase-functions/v2/https";

import { createBigQueryWriter } from "./bigquery-writer.js";
import { systemClock } from "./clock.js";
import { FUNCTION_OPTIONS, INTAKE_PARAM, intakeOf } from "./function-options.js";
import { handleUsageRequest, INTAKE_VALUES, type RequestLog } from "./handler.js";
import { createClientKeyHasher, createRateLimiter } from "./rate-limiter.js";
import { toResponse, toUsageRequest } from "./request.js";
import { createStorageWriteOpener } from "./storage-write.js";
import type { UsageWriter } from "./writer.js";

const intake = defineString(INTAKE_PARAM.name, {
  default: INTAKE_PARAM.default,
  description: "open: accept usage reports. stop: answer every report with the off switch and store nothing.",
  input: { select: { options: INTAKE_VALUES.map((value) => ({ value })) } },
});

const limiter = createRateLimiter({ clock: systemClock });
const clientKeyOf = createClientKeyHasher();
let writer: UsageWriter | undefined;

/** The BigQuery writer, opened on first use against the project the function runs in. */
function bigQueryWriter(): UsageWriter {
  if (writer === undefined) {
    const projectId = process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT;

    if (!projectId) throw new Error("no project id in the environment");

    writer = createBigQueryWriter(createStorageWriteOpener(projectId).open);
  }

  return writer;
}

/** A writer that opens the real one only when a write happens, and reports a missing project as a failed write. */
const lazyWriter: UsageWriter = {
  appendInstallRows: async (rows) => bigQueryWriter().appendInstallRows(rows),
  appendSessionRows: async (rows) => bigQueryWriter().appendSessionRows(rows),
  appendErasures: async (rows) => bigQueryWriter().appendErasures(rows),
};

function logRequest(entry: RequestLog): void {
  if (entry.outcome === "write-failed") logger.warn("usage request", entry);
  else logger.info("usage request", entry);
}

export const usage = onRequest({ ...FUNCTION_OPTIONS }, async (req, res) => {
  const request = toUsageRequest(
    {
      method: req.method,
      url: req.originalUrl ?? req.url,
      headers: req.headers,
      rawBody: req.rawBody ?? new Uint8Array(0),
      socketAddress: req.socket?.remoteAddress,
    },
    clientKeyOf,
  );

  const result = await handleUsageRequest(request, {
    writer: lazyWriter,
    limiter,
    clock: systemClock,
    config: { intake: intakeOf(intake.value()) },
    logger: logRequest,
  });
  const response = toResponse(result);

  res.status(response.status).set(response.headers).send(response.body);
});
