// Parses a settings-window pane page — a website page the plugin's Settings
// window also renders offline, with no fetch: Getting Started (#1061) and
// Privacy (#1814) — into sections of blocks. Which pages exist, and where each
// one's artifact goes, is `pane-page-data.mjs`'s business; this module knows
// only the grammar.
//
// Pure and dependency-free: it takes the Markdown text and returns data. File
// I/O, inline-markdown rendering and JSON writing live either side of it, in
// `pane-page-data.mjs` and `scripts/generate-pane-page-data.mjs`.
//
// It is a SIBLING of `changelog-parse.mjs`, not a reuse of it: that parser knows
// a release/category grammar these pages do not have. What the two do share is
// the discipline — a deliberately tiny grammar, and an error naming the line for
// anything it cannot place. A pane page is read offline, often by somebody who
// has just installed iRaceDeck, so a block the pane silently drops is a block
// nobody ever finds out is missing.
//
// The grammar, in full:
//
//   ## Heading            starts a section
//   ### Heading           a subheading inside a section (#1980)
//   any other text        a paragraph (consecutive lines fold into one)
//   - item                a list item (consecutive lines form one list)
//   <!-- ird:action id -->  an interactive control, rendered by the pane only

/** The file name an error names when the caller gives none. */
const DEFAULT_FILE_NAME = "pane page";

/** Thrown for any line the pane could not render. Carries the 1-based line number. */
export class PanePageParseError extends Error {
  /**
   * @param {string} message
   * @param {number} line - 1-based line number in the source.
   * @param {string} [fileName] - The source's file name, which the message leads with.
   */
  constructor(message, line, fileName = DEFAULT_FILE_NAME) {
    super(`${fileName} line ${line}: ${message}`);
    this.name = "PanePageParseError";
    this.line = line;
    this.fileName = fileName;
  }
}

const FRONTMATTER_FENCE = /^---[ \t]*$/;
const SECTION_HEADING = /^##[ \t]+(.*\S)[ \t]*$/;
const SUBHEADING = /^###[ \t]+(.*\S)[ \t]*$/;
/** Markdown's closing hashes: the website drops them, leaving `### ###` empty; the pane would show them. */
const CLOSING_HASHES = /(?:^|[ \t])#+$/;
const BULLET_LINE = /^-[ \t]+(.*\S)[ \t]*$/;
const ACTION_MARKER = /^<!--[ \t]*ird:action[ \t]+([a-z][a-z0-9-]*)[ \t]*-->[ \t]*$/;
/** A marker ANYWHERE in a line, so one that is not alone on its line is caught rather than escaped into view. */
const ACTION_ANYWHERE = /<!--[ \t]*ird:action\b/;
/** Anything tag-shaped. Markdown renders it; this pane escapes it into visible text. */
const LOOKS_LIKE_HTML = /<[!/a-zA-Z]/;

/**
 * Constructs the pane cannot render, matched so the failure names the construct
 * rather than the generic "could not place this line". Each of these renders
 * perfectly well on the website, which is exactly why they need catching here:
 * the two surfaces would otherwise disagree silently.
 *
 * @type {ReadonlyArray<{ pattern: RegExp, what: string }>}
 */
const UNSUPPORTED = Object.freeze([
  { pattern: /^#(?!##?[ \t])#*[ \t]/, what: "a heading of another level — the page has `##` and `###`" },
  { pattern: /^>[ \t]?/, what: "a blockquote" },
  { pattern: /^\|/, what: "a table" },
  { pattern: /^(?:```|~~~)/, what: "a code fence" },
  { pattern: /^\d+\.[ \t]/, what: "a numbered list — use `-` bullets" },
  { pattern: /^!\[/, what: "an image — the pane serves no assets" },
  { pattern: /^[*+][ \t]/, what: "a `*` or `+` bullet — use `-`" },
  { pattern: /^(?:-{3,}|\*{3,}|_{3,})[ \t]*$/, what: "a thematic break" },
  { pattern: /^(?:={2,}|-{2,})[ \t]*$/, what: "a setext heading underline — headings are `##`" },
]);

/**
 * Skip the Starlight frontmatter and return where the body starts.
 *
 * The frontmatter is deliberately NOT parsed: nothing downstream needs `title`
 * or `description` (the tab carries its own label), and a hand-rolled YAML
 * reader would break the first time the page grows a `sidebar:` key it does not
 * care about.
 *
 * @param {string[]} lines
 * @param {string} fileName
 * @returns {number} index of the first body line.
 */
function skipFrontmatter(lines, fileName) {
  if (!FRONTMATTER_FENCE.test(lines[0] ?? "")) return 0;

  for (let i = 1; i < lines.length; i++) {
    if (FRONTMATTER_FENCE.test(lines[i])) return i + 1;
  }

  throw new PanePageParseError("frontmatter is never closed", 1, fileName);
}

/**
 * @typedef {{ type: "paragraph", text: string }} ParagraphBlock
 * @typedef {{ type: "subheading", text: string }} SubheadingBlock
 * @typedef {{ type: "list", items: string[] }} ListBlock
 * @typedef {{ type: "action", id: string }} ActionBlock
 * @typedef {SubheadingBlock | ParagraphBlock | ListBlock | ActionBlock} PanePageBlock
 * @typedef {{ title: string, blocks: PanePageBlock[] }} PanePageSection
 */

/**
 * Parse a pane page into sections of blocks.
 *
 * @param {string} source - The page's full contents, frontmatter included.
 * @param {string} [fileName] - The page's file name, which every error leads with.
 * @returns {{ sections: PanePageSection[] }}
 */
export function parsePanePage(source, fileName = DEFAULT_FILE_NAME) {
  const lines = String(source).split(/\r?\n/);
  const start = skipFrontmatter(lines, fileName);
  /** @type {(message: string, line: number) => PanePageParseError} */
  const fail = (message, line) => new PanePageParseError(message, line, fileName);

  /** @type {PanePageSection[]} */
  const sections = [];
  /** @type {string[] | null} */
  let paragraph = null;
  /** @type {string[] | null} */
  let list = null;

  const current = () => sections[sections.length - 1];

  const flush = () => {
    if (paragraph) {
      current().blocks.push({ type: "paragraph", text: paragraph.join(" ") });
      paragraph = null;
    }

    if (list) {
      current().blocks.push({ type: "list", items: list });
      list = null;
    }
  };

  /**
   * What a heading closes must hold something: a section, or the subheading
   * it ends with. An empty one reads as a hole on both surfaces.
   *
   * @param {number} line
   */
  const closeHeading = (line) => {
    flush();

    const { title, blocks } = current();
    const last = blocks[blocks.length - 1];

    if (!last) throw fail(`section "${title}" has no content`, line);

    if (last.type === "subheading") throw fail(`subheading "${last.text}" has no content`, line);
  };

  for (let i = start; i < lines.length; i++) {
    const raw = lines[i];
    const lineNo = i + 1;
    const text = raw.trim();

    if (text === "") {
      flush();
      continue;
    }

    // Indentation is where the two surfaces quietly disagree: a nested bullet is
    // a nested list on the website and would flatten into one flat list here; a
    // wrapped continuation folds into the bullet above it there and would split
    // into its own paragraph here; four spaces is a code block there and prose
    // here. None can be rendered faithfully, so none is accepted.
    if (/^[ \t]/.test(raw)) {
      throw fail(
        "an indented line — nested lists, wrapped continuations and indented code all render differently on the website",
        lineNo,
      );
    }

    const heading = SECTION_HEADING.exec(text);

    if (heading) {
      if (sections.length > 0) closeHeading(lineNo);

      sections.push({ title: heading[1], blocks: [] });
      continue;
    }

    for (const { pattern, what } of UNSUPPORTED) {
      if (pattern.test(text)) {
        throw fail(`the settings window cannot render ${what}`, lineNo);
      }
    }

    if (sections.length === 0) {
      throw fail("content before the first `## ` heading would not appear in the pane", lineNo);
    }

    const action = ACTION_MARKER.exec(text);

    if (action) {
      flush();
      current().blocks.push({ type: "action", id: action[1] });
      continue;
    }

    // A marker that is not ALONE on its line: invisible on the website (it is a
    // comment) and escaped into visible text here, so the control never renders
    // and nobody finds out. Caught wherever it appears, not only at column 0.
    if (ACTION_ANYWHERE.test(text)) {
      throw fail("an `<!-- ird:action <id> -->` marker that is not alone on its line", lineNo);
    }

    if (LOOKS_LIKE_HTML.test(text)) {
      // Covers any other HTML comment too. Markdown renders raw HTML; this pane
      // escapes it, so one source would read as markup on one surface and as
      // literal angle brackets on the other.
      throw fail("raw HTML — the pane escapes it into visible text; wrap a literal in backticks", lineNo);
    }

    const subheading = SUBHEADING.exec(text);

    if (subheading) {
      if (CLOSING_HASHES.test(subheading[1])) {
        throw fail("a subheading with closing hashes — the website drops them and the pane would show them", lineNo);
      }

      flush();

      const last = current().blocks.at(-1);

      if (last?.type === "subheading") throw fail(`subheading "${last.text}" has no content`, lineNo);

      current().blocks.push({ type: "subheading", text: subheading[1] });
      continue;
    }

    const bullet = BULLET_LINE.exec(text);

    if (bullet) {
      if (paragraph) flush();

      list ??= [];
      list.push(bullet[1]);
      continue;
    }

    if (list) flush();

    paragraph ??= [];
    paragraph.push(text);
  }

  if (sections.length === 0) throw fail("the page has no `## ` sections", lines.length);

  closeHeading(lines.length);

  return { sections };
}
