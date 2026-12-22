// Builds the artifact a settings-window pane page ships as: a website page the
// plugin's Settings window renders offline, with no fetch, so the two surfaces
// say the same thing. Getting Started (#1061) was the first; Privacy (#1814),
// the second.
//
// Pure composition of the two halves either side of it: `pane-page-parse.mjs`
// turns the Markdown into sections, `changelog-inline-html.mjs` turns each run of
// prose into safe HTML. That renderer is reused verbatim rather than reimplemented:
// the pages want exactly the same inline subset as the changelog, and its link
// discipline — site-absolute `/docs/…` rebased onto iracedeck.com, anything else
// but `http(s)` throwing — is what keeps a link the settings window could not
// open out of the artifact.
//
// This module owns the list of pages, the artifact's shape and its
// serialisation, so the generator script is left with nothing but file I/O.
import path from "node:path";

import { renderInlineMarkdown } from "./changelog-inline-html.mjs";
import { parsePanePage } from "./pane-page-parse.mjs";

/**
 * One pane page: where it is authored, where its artifact is written, and the
 * command that regenerates it. Paths are relative to the repository root.
 *
 * `generateCommand` is recorded in the artifact's `_meta.generatedBy` and named
 * in the freshness test's failure, so it must be a script `package.json` runs.
 *
 * @typedef {object} PanePage
 * @property {string} id - The argument `generate-pane-page-data.mjs` takes.
 * @property {string} label - The lower-case name an error leads with ("getting started / <section>: …").
 * @property {string} sourcePath - The website page it is generated from.
 * @property {string} dataPath - The committed JSON the settings window renders.
 * @property {string} generateCommand - The `pnpm` script that regenerates it.
 */

/** @type {Readonly<PanePage>} */
export const GETTING_STARTED_PAGE = Object.freeze({
  id: "getting-started",
  label: "getting started",
  sourcePath: "packages/website/src/content/docs/docs/getting-started/first-steps.md",
  dataPath: "packages/iracing-actions/src/actions/data/getting-started.json",
  generateCommand: "pnpm generate:getting-started-data",
});

/** @type {Readonly<PanePage>} */
export const PRIVACY_PAGE = Object.freeze({
  id: "privacy",
  label: "privacy",
  sourcePath: "packages/website/src/content/docs/privacy.md",
  dataPath: "packages/iracing-actions/src/actions/data/privacy.json",
  generateCommand: "pnpm generate:privacy-data",
});

/** Every pane page, in the order the generator writes them when given none. */
export const PANE_PAGES = Object.freeze([GETTING_STARTED_PAGE, PRIVACY_PAGE]);

/**
 * Look a page up by its id.
 *
 * @param {string} id
 * @returns {Readonly<PanePage>}
 */
export function panePage(id) {
  const page = PANE_PAGES.find((candidate) => candidate.id === id);

  if (!page) {
    throw new Error(`Unknown pane page "${id}". Known: ${PANE_PAGES.map((candidate) => candidate.id).join(", ")}.`);
  }

  return page;
}

/**
 * @typedef {{ type: "paragraph", html: string }} RenderedParagraph
 * @typedef {{ type: "subheading", text: string }} RenderedSubheading
 * @typedef {{ type: "list", items: string[] }} RenderedList
 * @typedef {{ type: "action", id: string }} RenderedAction
 * @typedef {RenderedSubheading | RenderedParagraph | RenderedList | RenderedAction} RenderedBlock
 * @typedef {{ title: string, blocks: RenderedBlock[] }} RenderedSection
 * @typedef {{ _meta: Record<string, string>, sections: RenderedSection[] }} PanePageData
 */

/**
 * Render one run of prose, naming where it came from when the renderer refuses it.
 *
 * The renderer sees one string at a time and has no idea where it sits, so a bare
 * "must start with /" against a page of prose is a search. Name the page and the
 * section, the way `PanePageParseError` names the line.
 *
 * @param {string} text
 * @param {Readonly<PanePage>} page
 * @param {string} section
 * @returns {string}
 */
function render(text, page, section) {
  try {
    return renderInlineMarkdown(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    throw new Error(`${page.label} / ${section}: ${message}\n  text: ${text}`, { cause: error });
  }
}

/**
 * Build a page's shippable data from its authoring source.
 *
 * Prose comes out as HTML, already escaped by `renderInlineMarkdown` — the
 * settings window emits it raw, so the escaping happens here, once, at build
 * time rather than in the browser.
 *
 * Action blocks carry only their id. What each one renders — and whether it
 * renders at all, since Getting Started's Profiles control exists only where the
 * `profiles` platform flag is on — is the pane's business, not the artifact's.
 * The website renders the same source with no controls at all, which is why no
 * sentence in the source may depend on one.
 *
 * @param {Readonly<PanePage>} page
 * @param {string} markdownSource - The page's full contents.
 * @returns {PanePageData}
 */
export function buildPanePageData(page, markdownSource) {
  const { sections } = parsePanePage(markdownSource, path.posix.basename(page.sourcePath));

  return {
    _meta: {
      generatedFrom: page.sourcePath,
      generatedBy: page.generateCommand,
      note: "Generated file — edit the source above, then regenerate. Prose is pre-escaped HTML.",
    },
    sections: sections.map((section) => ({
      title: section.title,
      blocks: section.blocks.map((block) => {
        if (block.type === "paragraph") return { type: "paragraph", html: render(block.text, page, section.title) };

        if (block.type === "list") {
          return { type: "list", items: block.items.map((item) => render(item, page, section.title)) };
        }

        // Plain text, as a section's title is: the partial escapes both.
        if (block.type === "subheading") return { type: "subheading", text: block.text };

        return { type: "action", id: block.id };
      }),
    })),
  };
}

/**
 * Serialise the artifact exactly as it is committed, so the freshness test can
 * compare file text rather than re-deriving the formatting.
 *
 * @param {PanePageData} data
 * @returns {string}
 */
export function serializePanePageData(data) {
  return `${JSON.stringify(data, null, 2)}\n`;
}
