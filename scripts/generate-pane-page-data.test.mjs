import { readFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";
import { describe, expect, it } from "vitest";

import { buildPanePageData, PANE_PAGES, serializePanePageData } from "./lib/pane-page-data.mjs";

const repoRoot = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");

describe.each(PANE_PAGES.map((page) => [path.posix.basename(page.dataPath), page]))("%s", (_name, page) => {
  it("matches the page it is generated from", () => {
    const source = readFileSync(path.join(repoRoot, page.sourcePath), "utf-8");
    const committed = readFileSync(path.join(repoRoot, page.dataPath), "utf-8");
    const expected = serializePanePageData(buildPanePageData(page, source));

    expect(
      committed,
      `${page.dataPath} is out of date with ${page.sourcePath}. Run \`${page.generateCommand}\` and commit the result.`,
    ).toBe(expected);
  });

  it("ships every section the page documents", () => {
    const committed = JSON.parse(readFileSync(path.join(repoRoot, page.dataPath), "utf-8"));
    const source = readFileSync(path.join(repoRoot, page.sourcePath), "utf-8");

    expect(committed.sections).toHaveLength((source.match(/^## /gm) ?? []).length);
  });
});

describe("package.json", () => {
  it("runs each page's generate command", () => {
    // The command is recorded in the artifact and named in the freshness
    // failure above, so a page whose script is missing sends whoever reads that
    // failure to a command that does not exist.
    const { scripts } = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf-8"));

    for (const page of PANE_PAGES) {
      const name = page.generateCommand.replace(/^pnpm /, "");

      expect(scripts[name], `package.json has no "${name}" script`).toBe(
        `node scripts/generate-pane-page-data.mjs ${page.id}`,
      );
    }
  });
});
