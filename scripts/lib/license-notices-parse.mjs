// Parses `THIRD-PARTY-LICENSES.md` into the blocks the settings window's License
// pane renders (issue #1815).
//
// Pure and dependency-free: it takes the Markdown text and returns data. Inline
// rendering, the `LICENSE` half and JSON writing live in `license-data.mjs` and
// `scripts/generate-license-data.mjs`.
//
// A SIBLING of `getting-started-parse.mjs`, with the same discipline: a grammar
// of exactly the constructs the file uses, and an error naming the line for
// anything else. The pane and the file that ships beside it in the plugin folder
// must say the same thing, so a construct this parser does not know fails the
// plugin build rather than rendering as something the file does not say.
//
// The grammar, in full:
//
//   # Heading             a level-1 heading
//   ## Heading            a level-2 heading
//   | a | b |             a GFM pipe table: header row, `---` delimiter row,
//   | --- | --- |          body rows, every row the header's cell count
//   ```text               a fence, its lines kept verbatim; the info string is
//   ...                     exactly `text` and the closing fence is a bare ```
//   ```
//   any other text        a paragraph (consecutive lines join with a space)
//
// A table and a fence each start after a blank line or a heading, and a table
// ends at a blank line.

/** The file this parser reads, named in its errors. */
const DEFAULT_FILE = "THIRD-PARTY-LICENSES.md";

/** Thrown for any line the pane could not render. Carries the 1-based line number. */
export class LicenseNoticesParseError extends Error {
  /**
   * @param {string} message
   * @param {number} line - 1-based line number in the source.
   * @param {string} [file] - The source file named in the message.
   */
  constructor(message, line, file = DEFAULT_FILE) {
    super(`${file} line ${line}: ${message}`);
    this.name = "LicenseNoticesParseError";
    this.line = line;
  }
}

const HEADING = /^(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const FENCE_OPEN = /^(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^```[ \t]*$/;
const TABLE_ROW = /^\|/;
const DELIMITER_CELL = /^-{3,}$/;
/** Anything tag-shaped outside a code span: raw HTML, or an `<https://…>` autolink. */
const LOOKS_LIKE_HTML = /<[!/?a-zA-Z]/;

/**
 * Block-level constructs the pane cannot render, matched so the failure names the
 * construct rather than reading the line as a paragraph. Each renders on GitHub,
 * which is exactly why it needs catching here: the two would otherwise disagree.
 *
 * @type {ReadonlyArray<{ pattern: RegExp, what: string }>}
 */
const UNSUPPORTED = Object.freeze([
  { pattern: /^>/, what: "a block quote" },
  { pattern: /^(?:-{3,}|\*{3,}|_{3,})[ \t]*$/, what: "a thematic break" },
  { pattern: /^={2,}[ \t]*$/, what: "a setext heading underline — headings are `#` or `##`" },
  { pattern: /^[-*+](?:[ \t]|$)/, what: "a list item" },
  { pattern: /^\d{1,9}[.)](?:[ \t]|$)/, what: "a numbered list item" },
  { pattern: /^!\[/, what: "an image — the pane serves no assets" },
  { pattern: /^\[\^[^\]]*\]:/, what: "a footnote definition" },
  { pattern: /^\[[^\]]+\]:/, what: "a link reference definition — write the link inline as `[text](https://…)`" },
  { pattern: /^</, what: "raw HTML" },
]);

/**
 * @typedef {{ type: "heading", level: 1 | 2, text: string, line: number, endLine: number }} HeadingBlock
 * @typedef {{ type: "paragraph", text: string, line: number, endLine: number }} ParagraphBlock
 * @typedef {{ type: "table", head: string[], rows: string[][], line: number, endLine: number }} TableBlock
 * @typedef {{ type: "fence", text: string, line: number, endLine: number }} FenceBlock
 * @typedef {HeadingBlock | ParagraphBlock | TableBlock | FenceBlock} NoticeBlock
 */

/**
 * Remove code spans, so a check for HTML or a pipe sees only the prose around them.
 *
 * @param {string} text
 * @returns {string}
 */
function withoutCodeSpans(text) {
  return text.replace(/`[^`]+`/g, "");
}

/**
 * Split one table row into its trimmed cells.
 *
 * The row must start and end with a pipe, which every row of the file does; a
 * row without the outer pipes is valid GFM but is a second spelling to read. A
 * `\|` is a literal pipe inside a cell, as in GFM, and stays one.
 *
 * @param {string} row
 * @param {number} lineNo
 * @param {string} file
 * @returns {string[]}
 */
function splitRow(row, lineNo, file) {
  const trimmed = row.replace(/[ \t]+$/, "");

  if (!trimmed.endsWith("|") || trimmed.endsWith("\\|") || trimmed.length < 2) {
    throw new LicenseNoticesParseError("a table row must start and end with `|`", lineNo, file);
  }

  const inner = trimmed.slice(1, -1);
  /** @type {string[]} */
  const cells = [];
  let cell = "";

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];

    if (ch === "\\" && inner[i + 1] === "|") {
      cell += "|";
      i++;
      continue;
    }

    if (ch === "|") {
      cells.push(cell.trim());
      cell = "";
      continue;
    }

    cell += ch;
  }

  cells.push(cell.trim());

  return cells;
}

/**
 * Check one run of inline text (a paragraph, heading or cell) for what the inline
 * renderer would escape into visible markup rather than render.
 *
 * @param {string} text
 * @param {number} lineNo
 * @param {string} file
 */
function assertInline(text, lineNo, file) {
  if (LOOKS_LIKE_HTML.test(withoutCodeSpans(text))) {
    throw new LicenseNoticesParseError(
      "raw HTML or an `<…>` autolink — the pane escapes it into visible text; wrap a literal in backticks",
      lineNo,
      file,
    );
  }
}

/**
 * Parse `THIRD-PARTY-LICENSES.md` into blocks, in source order.
 *
 * Every block carries `line` and `endLine`, the 1-based lines it starts and ends
 * on, so a test can account for every non-blank line of the file.
 *
 * @param {string} source - The full contents of the file.
 * @param {{ file?: string }} [options] - `file` names the source in errors.
 * @returns {NoticeBlock[]}
 */
export function parseLicenseNotices(source, { file = DEFAULT_FILE } = {}) {
  const lines = String(source).replace(/\r\n?/g, "\n").split("\n");

  /** @type {NoticeBlock[]} */
  const blocks = [];
  /** @type {{ lines: string[], line: number } | null} */
  let paragraph = null;

  const flushParagraph = (/** @type {number} */ endLine) => {
    if (!paragraph) return;

    blocks.push({ type: "paragraph", text: paragraph.lines.join(" "), line: paragraph.line, endLine });
    paragraph = null;
  };

  /** A table or fence must not continue a paragraph: in GFM it would not start a block there. */
  const assertBlockStart = (/** @type {string} */ what, /** @type {number} */ lineNo) => {
    if (paragraph) {
      throw new LicenseNoticesParseError(`${what} must follow a blank line or a heading`, lineNo, file);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lineNo = i + 1;

    if (raw.trim() === "") {
      flushParagraph(lineNo - 1);
      continue;
    }

    // Indentation outside a fence is where GitHub and this parser would part:
    // four spaces is a code block there, a nested list or a lazy continuation
    // elsewhere. None is in the file, so none is accepted.
    if (/^[ \t]/.test(raw)) {
      throw new LicenseNoticesParseError(
        "an indented line — indented code, nested lists and continuations are not part of the grammar",
        lineNo,
        file,
      );
    }

    const fence = FENCE_OPEN.exec(raw);

    if (fence) {
      if (fence[1] !== "```" || fence[2].trim() !== "text") {
        throw new LicenseNoticesParseError(
          `a code fence must open with exactly three backticks and the info string \`text\` (found "${raw.trim()}")`,
          lineNo,
          file,
        );
      }

      assertBlockStart("a code fence", lineNo);

      /** @type {string[]} */
      const body = [];
      let close = -1;

      for (let j = i + 1; j < lines.length; j++) {
        if (FENCE_CLOSE.test(lines[j])) {
          close = j;
          break;
        }

        body.push(lines[j]);
      }

      if (close < 0) throw new LicenseNoticesParseError("a code fence is never closed", lineNo, file);
      if (body.every((line) => line.trim() === "")) {
        throw new LicenseNoticesParseError("an empty code fence", lineNo, file);
      }

      blocks.push({ type: "fence", text: body.join("\n"), line: lineNo, endLine: close + 1 });
      i = close;
      continue;
    }

    const heading = HEADING.exec(raw);

    if (heading) {
      const level = heading[1].length;
      const text = heading[2] ?? "";

      if (level > 2) {
        throw new LicenseNoticesParseError(
          `a level-${level} heading — the pane renders only \`#\` and \`##\``,
          lineNo,
          file,
        );
      }

      if (text === "" || /^#+$/.test(text)) {
        throw new LicenseNoticesParseError("an empty heading", lineNo, file);
      }

      if (/[ \t]#+$/.test(text)) {
        throw new LicenseNoticesParseError("a closing `#` sequence — end the heading at its text", lineNo, file);
      }

      assertInline(text, lineNo, file);
      flushParagraph(lineNo - 1);
      blocks.push({ type: "heading", level: /** @type {1 | 2} */ (level), text, line: lineNo, endLine: lineNo });
      continue;
    }

    if (TABLE_ROW.test(raw)) {
      assertBlockStart("a table", lineNo);

      const head = splitRow(raw, lineNo, file);
      const delimiterLine = lines[i + 1];

      if (delimiterLine === undefined || !TABLE_ROW.test(delimiterLine)) {
        throw new LicenseNoticesParseError(
          "a table header row must be followed by a `| --- |` delimiter row",
          lineNo,
          file,
        );
      }

      const delimiter = splitRow(delimiterLine, lineNo + 1, file);

      if (!delimiter.every((cell) => DELIMITER_CELL.test(cell))) {
        throw new LicenseNoticesParseError(
          "a table delimiter row must be `---` cells only — the pane renders no column alignment",
          lineNo + 1,
          file,
        );
      }

      if (delimiter.length !== head.length) {
        throw new LicenseNoticesParseError(
          `the delimiter row has ${delimiter.length} cells, the header ${head.length}`,
          lineNo + 1,
          file,
        );
      }

      for (const cell of head) assertInline(cell, lineNo, file);

      /** @type {string[][]} */
      const rows = [];
      let j = i + 2;

      for (; j < lines.length && lines[j].trim() !== ""; j++) {
        if (!TABLE_ROW.test(lines[j])) {
          throw new LicenseNoticesParseError("a table must end with a blank line", j + 1, file);
        }

        const cells = splitRow(lines[j], j + 1, file);

        if (cells.length !== head.length) {
          throw new LicenseNoticesParseError(
            `a table row has ${cells.length} cells, its header ${head.length}`,
            j + 1,
            file,
          );
        }

        for (const cell of cells) assertInline(cell, j + 1, file);
        rows.push(cells);
      }

      if (rows.length === 0) throw new LicenseNoticesParseError("a table with no rows", lineNo, file);

      blocks.push({ type: "table", head, rows, line: lineNo, endLine: j });
      i = j - 1;
      continue;
    }

    for (const { pattern, what } of UNSUPPORTED) {
      if (pattern.test(raw)) {
        throw new LicenseNoticesParseError(`the settings window cannot render ${what}`, lineNo, file);
      }
    }

    // A line ending in two spaces or a backslash is a hard line break on GitHub;
    // here it would join the next line with a space.
    if (/(?: {2,}|\\)$/.test(raw)) {
      throw new LicenseNoticesParseError(
        "a hard line break (two trailing spaces or a trailing `\\`) — the pane joins a paragraph's lines",
        lineNo,
        file,
      );
    }

    const text = raw.replace(/[ \t]+$/, "");

    assertInline(text, lineNo, file);
    paragraph ??= { lines: [], line: lineNo };
    paragraph.lines.push(text);
  }

  flushParagraph(lines.length);

  if (blocks.length === 0) throw new LicenseNoticesParseError("the file has no content", 1, file);

  return blocks;
}
