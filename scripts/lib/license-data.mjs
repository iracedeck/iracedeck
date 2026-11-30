// Builds the License artifact the plugin's Settings window renders in its
// License pane (issue #1815): the repo-root `LICENSE` as one preformatted block,
// and `THIRD-PARTY-LICENSES.md` as blocks of escaped HTML and verbatim text.
//
// Pure composition of the halves either side of it: `license-notices-parse.mjs`
// turns the notices into blocks, `changelog-inline-html.mjs` turns each run of
// prose into safe HTML, reused verbatim as Getting Started does (#1061). The
// parser admits only `http(s)` links, since GitHub resolves a site-absolute path
// in the repository while the renderer rebases it onto the website; the
// renderer's own link refusal stays behind it as a backstop.
//
// The two source paths are the plugin build's own (`SOURCES` in
// `@iracedeck/plugin-build`), imported from `sources.mjs` rather than the factory
// so this loads before any workspace package is built. The pane therefore reads
// exactly the files the build copies into the plugin folder.
import { readFileSync } from "node:fs";
import path from "node:path";

import { SOURCES } from "../../packages/plugin-build/src/sources.mjs";
import { renderInlineMarkdown } from "./changelog-inline-html.mjs";
import { parseLicenseNotices } from "./license-notices-parse.mjs";

/** Where the artifact is written, relative to the repository root. Gitignored: a build artifact. */
export const LICENSE_DATA_PATH = "packages/iracing-actions/src/actions/data/license.json";

/** The command that regenerates the artifact. */
export const LICENSE_GENERATE_COMMAND = "pnpm generate:license-data";

/** The two files the pane renders: the plugin build's own, so the pane and the shipped files are one definition. */
export const LICENSE_SOURCE_PATHS = Object.freeze({
  license: SOURCES.licensePath,
  notices: SOURCES.thirdPartyLicensesPath,
});

const LICENSE_FILE = path.basename(LICENSE_SOURCE_PATHS.license);
const NOTICES_FILE = path.basename(LICENSE_SOURCE_PATHS.notices);

/**
 * @typedef {{ type: "heading", level: 3 | 4, html: string }} RenderedHeading
 * @typedef {{ type: "paragraph", html: string }} RenderedParagraph
 * @typedef {{ type: "table", head: string[], rows: string[][] }} RenderedTable
 * @typedef {{ type: "pre", text: string }} RenderedPre
 * @typedef {RenderedHeading | RenderedParagraph | RenderedTable | RenderedPre} RenderedNotice
 * @typedef {{ _meta: Record<string, string>, license: { text: string }, notices: RenderedNotice[] }} LicenseData
 */

/**
 * Render one run of inline markdown, naming the file and line when the renderer
 * refuses it — the renderer sees one string and has no idea where it sits.
 *
 * @param {string} text
 * @param {number} line - 1-based line in the notices file.
 * @returns {string}
 */
function render(text, line) {
  try {
    return renderInlineMarkdown(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    throw new Error(`${NOTICES_FILE} line ${line}: ${message}\n  text: ${text}`, { cause: error });
  }
}

/**
 * Drop a leading byte-order mark, normalise line endings and drop the trailing
 * newline(s), leaving the text otherwise exactly as an editor shows it.
 *
 * @param {string} text
 * @returns {string}
 */
function normaliseLicenseText(text) {
  return String(text)
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n+$/, "");
}

/**
 * Build the License pane's data from the two files' contents.
 *
 * `license.text` and every `pre` block's `text` are verbatim and NOT escaped:
 * the partial emits them with EJS's escaping `<%=`, and keeping them raw here is
 * what lets a test compare them with the files byte for byte. Every `html` field
 * is already escaped by `renderInlineMarkdown` and is emitted raw with `<%-`.
 * Headings shift down two levels (H1 to 3, H2 to 4) under the pane's own `h2`.
 *
 * @param {string} licenseText - The full contents of `LICENSE`.
 * @param {string} noticesText - The full contents of `THIRD-PARTY-LICENSES.md`.
 * @returns {LicenseData}
 */
export function buildLicenseData(licenseText, noticesText) {
  const text = normaliseLicenseText(licenseText);

  if (text.trim() === "") throw new Error(`${LICENSE_FILE} is empty`);

  const blocks = parseLicenseNotices(noticesText, { file: NOTICES_FILE });

  return {
    _meta: {
      generatedFrom: `${LICENSE_FILE}, ${NOTICES_FILE}`,
      generatedBy: LICENSE_GENERATE_COMMAND,
      note: "Generated build artifact (gitignored) — edit the sources above. `html` fields are pre-escaped HTML; `text` fields are verbatim and escaped when rendered.",
    },
    license: { text },
    notices: blocks.map((block) => {
      switch (block.type) {
        case "heading":
          return {
            type: "heading",
            level: /** @type {3 | 4} */ (block.level + 2),
            html: render(block.text, block.line),
          };
        case "paragraph":
          return { type: "paragraph", html: render(block.text, block.line) };
        case "table":
          // The header is the block's first line, the delimiter its second, so
          // body row `i` sits on line `line + 2 + i`.
          return {
            type: "table",
            head: block.head.map((cell) => render(cell, block.line)),
            rows: block.rows.map((row, i) => row.map((cell) => render(cell, block.line + 2 + i))),
          };
        case "fence":
          return { type: "pre", text: block.text };
        default:
          throw new Error(`${NOTICES_FILE} line ${/** @type {{ line: number }} */ (block).line}: unknown block`);
      }
    }),
  };
}

/**
 * Build the License pane's data from the two files the plugin build ships.
 *
 * @returns {LicenseData}
 */
export function buildLicenseDataFromSources() {
  return buildLicenseData(
    readFileSync(LICENSE_SOURCE_PATHS.license, "utf-8"),
    readFileSync(LICENSE_SOURCE_PATHS.notices, "utf-8"),
  );
}

/**
 * Serialise the artifact the way the generator writes it.
 *
 * @param {LicenseData} data
 * @returns {string}
 */
export function serializeLicenseData(data) {
  return `${JSON.stringify(data, null, 2)}\n`;
}
