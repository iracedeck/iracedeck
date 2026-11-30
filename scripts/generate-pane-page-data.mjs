#!/usr/bin/env node
/**
 * Generates the data of each settings-window pane page from the website page it
 * mirrors, so the plugin's Settings window renders the same page the website
 * does, offline and with no fetch (#1061). The pages, their sources and outputs
 * are listed in `scripts/lib/pane-page-data.mjs` (`PANE_PAGES`).
 *
 * Run after editing a page, naming it; with no argument every page is written:
 *   pnpm generate:getting-started-data     (node scripts/generate-pane-page-data.mjs getting-started)
 *   pnpm generate:privacy-data             (node scripts/generate-pane-page-data.mjs privacy)
 *   node scripts/generate-pane-page-data.mjs
 *
 * A freshness test (generate-pane-page-data.test.mjs) fails if a committed JSON
 * drifts from its source, and the parser throws on anything the pane could not
 * render.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";

import { buildPanePageData, PANE_PAGES, panePage, serializePanePageData } from "./lib/pane-page-data.mjs";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const ids = process.argv.slice(2);
const pages = ids.length === 0 ? PANE_PAGES : ids.map((id) => panePage(id));

for (const page of pages) {
  const sourceFile = path.join(repoRoot, page.sourcePath);
  const outputFile = path.join(repoRoot, page.dataPath);

  const data = buildPanePageData(page, readFileSync(sourceFile, "utf-8"));
  writeFileSync(outputFile, serializePanePageData(data), "utf-8");

  const blocks = data.sections.reduce((total, section) => total + section.blocks.length, 0);
  const actions = data.sections.reduce(
    (total, section) => total + section.blocks.filter((block) => block.type === "action").length,
    0,
  );

  console.log(`Generated ${outputFile}`);
  console.log(`Sections: ${data.sections.length}, blocks: ${blocks}, controls: ${actions}`);
}
