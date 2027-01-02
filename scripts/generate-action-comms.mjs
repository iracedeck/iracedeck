#!/usr/bin/env node
/**
 * Generates packages/iracing-actions/src/actions/data/action-comms.json from
 * what each action declares (action-commands.ts) and iRacing's routes, for the
 * PI templates and docs to consume (issue #612, #714).
 *
 * Run with tsx so the TypeScript imports resolve:
 *   pnpm generate:action-comms
 * A freshness test (action-commands.test.ts) fails if the committed JSON drifts
 * from them.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";

import { IRACING_ROUTES } from "../packages/deck-iracing/src/intent-routes.ts";
import { ACTION_COMMANDS } from "../packages/iracing-actions/src/actions/action-commands.ts";
import { describeActions } from "../packages/iracing-actions/src/actions/describe-commands.ts";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const OUTPUT_FILE = path.resolve(__dirname, "../packages/iracing-actions/src/actions/data/action-comms.json");

const comms = describeActions(ACTION_COMMANDS, IRACING_ROUTES);

writeFileSync(OUTPUT_FILE, JSON.stringify(comms, null, 2) + "\n", "utf-8");

console.log(`Generated ${OUTPUT_FILE}`);
console.log(`Actions: ${Object.keys(comms).length}`);
