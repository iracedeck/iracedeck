#!/usr/bin/env node
/**
 * Generates packages/iracing-actions/src/actions/data/license.json from the
 * repo-root LICENSE and THIRD-PARTY-LICENSES.md — the two files every plugin
 * build ships at the plugin root — so the plugin's Settings window renders them
 * in its License pane, offline (issue #1815).
 *
 * The output is a gitignored build artifact, like changelog.json: turbo's
 * `//#generate:license-data` task runs this before every plugin build, and each
 * plugin's `watch` script runs it before Rollup starts. By hand:
 *   pnpm generate:license-data
 *
 * A construct the notices parser does not know, or a link the settings window
 * cannot open, fails here naming the file and line.
 *
 * `--out <file>` writes somewhere else instead, so a test never rewrites the
 * tree's artifact under a running build.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";
import { parseArgs } from "node:util";

import { buildLicenseDataFromSources, LICENSE_DATA_PATH, serializeLicenseData } from "./lib/license-data.mjs";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const { values } = parseArgs({ options: { out: { type: "string" } } });
const outputFile = values.out ? path.resolve(values.out) : path.join(repoRoot, LICENSE_DATA_PATH);

const data = buildLicenseDataFromSources();
writeFileSync(outputFile, serializeLicenseData(data), "utf-8");

const counts = data.notices.reduce((tally, block) => ({ ...tally, [block.type]: (tally[block.type] ?? 0) + 1 }), {});

console.log(
  `Generated ${outputFile} — license: ${data.license.text.split("\n").length} lines, notices: ` +
    ["heading", "paragraph", "table", "pre"].map((type) => `${counts[type] ?? 0} ${type}`).join(", "),
);
