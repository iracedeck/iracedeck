/**
 * The Cloud Run function's deployment options and its intake parameter
 * (spec §8), kept apart from `function.ts` so the tests read them without
 * loading `firebase-functions`.
 */
import type { Intake } from "./handler.js";

/** The name the function is exported and deployed as; the Hosting rewrite's `functionId`. */
export const FUNCTION_ID = "usage";

/**
 * `onRequest`'s options. `europe-west1`: a region Firebase Hosting rewrites to
 * and the BigQuery dataset's. `maxInstances: 2` bounds cost and, with the
 * in-memory limits, the whole request rate. The runtime identity is the
 * `usage-endpoint` service account of the deploying project (Firebase expands
 * the trailing `@`), which holds only BigQuery Data Editor on `usage`.
 */
export const FUNCTION_OPTIONS = Object.freeze({
  region: "europe-west1",
  maxInstances: 2,
  minInstances: 0,
  memory: "256MiB",
  timeoutSeconds: 10,
  invoker: "public",
  serviceAccount: "usage-endpoint@",
} as const);

/** The intake parameter: `stop` is the server-side off switch (spec §5.6, §8 step 5). */
export const INTAKE_PARAM = Object.freeze({
  name: "USAGE_INTAKE",
  default: "open" satisfies Intake,
});

/** A parameter value as an intake; anything but `open` reads as `stop`, so a misspelt value fails closed. */
export function intakeOf(value: string): Intake {
  return value.trim() === "open" ? "open" : "stop";
}
