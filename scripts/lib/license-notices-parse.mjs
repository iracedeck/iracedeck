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
// ends at a blank line. Inline text is what `changelog-inline-html.mjs` renders
// the way GitHub does: single-backtick code spans, bold, emphasis and links to an
// `http(s)` URL. Escapes, entities, images, titled links and site-absolute links
// are refused, since the two readers would show them differently.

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
/** Any line GitHub reads as a closing fence for a ```` ``` ```` opener: up to three spaces, then three or more backticks. */
const GFM_FENCE_CLOSE = /^ {0,3}`{3,}[ \t]*$/;
const TABLE_ROW = /^\|/;
const DELIMITER_CELL = /^-{3,}$/;
/** Anything tag-shaped outside a code span: raw HTML, or an `<https://…>` autolink. */
const LOOKS_LIKE_HTML = /<[!/?a-zA-Z]/;
/** A backslash before ASCII punctuation, which GitHub reads as an escape and hides. */
const BACKSLASH_ESCAPE = /\\[!-/:-@[-`{-~]/;
/** A named, decimal or hexadecimal character reference, which GitHub decodes. */
const CHARACTER_REFERENCE = /&(?:[A-Za-z][A-Za-z0-9]*|#[0-9]{1,7}|#[xX][0-9A-Fa-f]{1,6});/;
/**
 * The one link target both readers agree on: an `http(s)` URL with no whitespace
 * or parenthesis, then the `)` that closes it. The changelog renderer stops a
 * target at the first `)` or whitespace and rebases a `/…` path onto the website,
 * while GitHub balances parentheses, reads a title after whitespace and resolves
 * a `/…` path inside the repository.
 */
const LINK_TARGET = /^https?:\/\/[^\s()]+\)/i;

/**
 * Block-level constructs the pane cannot render, matched so the failure names the
 * construct rather than reading the line as a paragraph. Each renders on GitHub,
 * which is exactly why it needs catching here: the two would otherwise disagree.
 *
 * @type {ReadonlyArray<{ pattern: RegExp, what: string }>}
 */
const UNSUPPORTED = Object.freeze([
  { pattern: /^>/, what: "a block quote" },
  // Under a paragraph a line of `=` is a setext H1 and a line of `-` a setext H2;
  // anywhere else three or more `-` is a thematic break. A single `-` is a list item.
  { pattern: /^=+[ \t]*$/, what: "a setext heading underline — headings are `#` or `##`" },
  { pattern: /^-{2,}[ \t]*$/, what: "a setext heading underline or a thematic break — headings are `#` or `##`" },
  // Three or more of one of `-`, `*`, `_`, spaces and tabs allowed between them.
  { pattern: /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/, what: "a thematic break" },
  { pattern: /^[-*+](?:[ \t]|$)/, what: "a list item" },
  { pattern: /^\d{1,9}[.)](?:[ \t]|$)/, what: "a numbered list item" },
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
 * Remove code spans, so a check for HTML or an escape sees only the prose around
 * them. Read left to right as GitHub does: a backslash outside a span is kept
 * together with the character after it, so an escaped backtick never opens a
 * span and the escape stays visible to the backslash check.
 *
 * @param {string} text
 * @returns {string}
 */
function withoutCodeSpans(text) {
  let prose = "";

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (ch === "\\" && i + 1 < text.length) {
      prose += text.slice(i, i + 2);
      i++;
      continue;
    }

    if (ch === "`") {
      const close = text.indexOf("`", i + 1);

      // A span needs content; an unmatched backtick stays literal text.
      if (close > i + 1) {
        i = close;
        continue;
      }
    }

    prose += ch;
  }

  return prose;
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
 * Check one run of inline text (a paragraph, heading or cell) for anything the
 * inline renderer would show differently from GitHub: markup it escapes into
 * visible text, or syntax the two read differently.
 *
 * @param {string} text
 * @param {number} lineNo
 * @param {string} file
 */
function assertInline(text, lineNo, file) {
  const fail = (/** @type {string} */ message) => {
    throw new LicenseNoticesParseError(message, lineNo, file);
  };

  // Checked on the raw text, since it is what decides where the code spans are:
  // the renderer and `withoutCodeSpans` read only single-backtick spans.
  if (text.includes("``")) {
    fail(
      "a code span of two or more backticks — the pane reads only single-backtick spans; write `code` with no backtick inside",
    );
  }

  const prose = withoutCodeSpans(text);

  if (LOOKS_LIKE_HTML.test(prose)) {
    fail("raw HTML or an `<…>` autolink — the pane escapes it into visible text; wrap a literal in backticks");
  }

  if (BACKSLASH_ESCAPE.test(prose)) {
    fail("a backslash escape — GitHub hides the backslash and the pane shows it; wrap the literal in backticks");
  }

  if (CHARACTER_REFERENCE.test(prose)) {
    fail(
      "an HTML entity or character reference — GitHub decodes it and the pane shows it as written; type the character itself",
    );
  }

  if (prose.includes("![")) {
    fail("an image — the pane serves no assets; link to it as `[text](https://…)` instead");
  }

  // GFM strikes through `~x~` and `~~x~~`; the pane shows the tildes. Two
  // tildes on one line can pair, so any second tilde is refused.
  if ((prose.match(/~/g) ?? []).length >= 2) {
    fail(
      "a pair of tildes — GitHub may strike the text between them through and the pane shows them; reword, or wrap the literal in backticks",
    );
  }

  // The pane escapes a link's label as plain text, while GitHub reads emphasis
  // inside it. A code span in a label is fine: both readers render it.
  for (const [, label] of prose.matchAll(/\[([^\]\n]+)\]\(/g)) {
    if (/[*_~]/.test(label)) {
      fail(
        "emphasis or strikethrough inside a link label — the pane shows the label as plain text; put the markup outside the link, or drop it",
      );
    }
  }

  for (const match of prose.matchAll(/\]\(/g)) {
    const target = prose.slice(/** @type {number} */ (match.index) + 2);

    if (!LINK_TARGET.test(target)) {
      fail(
        "a link whose target is not a plain `http(s)://` URL — write the full URL with no title, percent-encoding any space or parenthesis (`%20`, `%28`, `%29`); a `/…` path is the website's in the pane but the repository's on GitHub",
      );
    }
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
  // GitHub drops a leading byte-order mark; left in, it would turn the H1 into a paragraph.
  const lines = String(source)
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");

  /** @type {NoticeBlock[]} */
  const blocks = [];
  /** @type {{ lines: string[], line: number } | null} */
  let paragraph = null;

  const flushParagraph = (/** @type {number} */ endLine) => {
    if (!paragraph) return;

    const text = paragraph.lines.join(" ");

    // Each line was checked as it was read, which names the exact line. The
    // joined paragraph is checked again because a construct can span its lines
    // (a link label or a tilde pair split by a soft break), and GitHub reads the
    // paragraph whole; such a refusal names the paragraph's first line.
    if (paragraph.lines.length > 1) assertInline(text, paragraph.line, file);

    blocks.push({ type: "paragraph", text, line: paragraph.line, endLine });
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

        // An indented or longer run of backticks closes the fence on GitHub, so the
        // pane would show the rest of the fence as text GitHub renders as Markdown.
        if (GFM_FENCE_CLOSE.test(lines[j])) {
          throw new LicenseNoticesParseError(
            "GitHub would close the fence here — close it with a bare ``` at the start of the line, and keep backtick-only lines out of a fence body",
            j + 1,
            file,
          );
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
