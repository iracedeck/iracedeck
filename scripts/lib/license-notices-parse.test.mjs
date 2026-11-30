import { readFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";
import { describe, expect, it } from "vitest";

import { LicenseNoticesParseError, parseLicenseNotices } from "./license-notices-parse.mjs";

const repoRoot = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../..");

const FENCE = "```";

/** A source from its lines, LF-joined with a trailing newline, as the file is written. */
const md = (...lines) => `${lines.join("\n")}\n`;

/**
 * Parse `source` and return the error it throws, failing if it throws none or
 * throws something other than a parse error.
 */
function parseError(source) {
  try {
    parseLicenseNotices(source);
  } catch (error) {
    expect(error).toBeInstanceOf(LicenseNoticesParseError);

    return /** @type {LicenseNoticesParseError} */ (error);
  }

  throw new Error("expected parseLicenseNotices to throw");
}

describe("parseLicenseNotices — the five constructs", () => {
  it("parses a level-1 and a level-2 heading", () => {
    expect(parseLicenseNotices(md("# Title", "", "## Part"))).toEqual([
      { type: "heading", level: 1, text: "Title", line: 1, endLine: 1 },
      { type: "heading", level: 2, text: "Part", line: 3, endLine: 3 },
    ]);
  });

  it("joins a paragraph's consecutive lines with a space and splits paragraphs at a blank line", () => {
    expect(parseLicenseNotices(md("One line", "and its continuation.", "", "A second `paragraph`."))).toEqual([
      { type: "paragraph", text: "One line and its continuation.", line: 1, endLine: 2 },
      { type: "paragraph", text: "A second `paragraph`.", line: 4, endLine: 4 },
    ]);
  });

  it("ends a paragraph at a heading", () => {
    expect(parseLicenseNotices(md("Prose.", "## Next")).map((b) => b.type)).toEqual(["paragraph", "heading"]);
  });

  it("parses a pipe table into its header and body rows, keeping inline markdown in the cells", () => {
    const blocks = parseLicenseNotices(
      md(
        "| Component | License |",
        "| --- | --- |",
        "| [zod](https://github.com/colinhacks/zod) | MIT |",
        "| `a \\| b` | ISC |",
      ),
    );

    expect(blocks).toEqual([
      {
        type: "table",
        head: ["Component", "License"],
        rows: [
          ["[zod](https://github.com/colinhacks/zod)", "MIT"],
          ["`a | b`", "ISC"],
        ],
        line: 1,
        endLine: 4,
      },
    ]);
  });

  it("parses more than one table", () => {
    const table = ["| A |", "| --- |", "| 1 |"];
    const blocks = parseLicenseNotices(md(...table, "", ...table));

    expect(blocks.map((b) => b.type)).toEqual(["table", "table"]);
    expect(blocks[1].line).toBe(5);
  });

  it("keeps a `text` fence's lines verbatim: indentation, blank lines and Markdown-looking text", () => {
    const body = ["  Copyright <me>", "", "- not a list", "# not a heading", "| not | a table |"];
    const blocks = parseLicenseNotices(md("## Part", "", `${FENCE}text`, ...body, FENCE));

    expect(blocks[1]).toEqual({ type: "fence", text: body.join("\n"), line: 3, endLine: 9 });
  });

  it("normalises CRLF to LF before parsing", () => {
    const blocks = parseLicenseNotices(["# T", "", `${FENCE}text`, "a", "b", FENCE, ""].join("\r\n"));

    expect(blocks[1]).toEqual({ type: "fence", text: "a\nb", line: 3, endLine: 6 });
  });

  it("drops a leading byte-order mark, as GitHub does, so the H1 stays a heading", () => {
    expect(parseLicenseNotices(`\uFEFF${md("# Title", "", "Prose.")}`)).toEqual([
      { type: "heading", level: 1, text: "Title", line: 1, endLine: 1 },
      { type: "paragraph", text: "Prose.", line: 3, endLine: 3 },
    ]);
  });

  it("keeps a backtick line with an info string as fence body, since GitHub does not close on it", () => {
    const blocks = parseLicenseNotices(md("# T", "", `${FENCE}text`, `${FENCE}js`, "x", FENCE));

    expect(blocks[1]).toEqual({ type: "fence", text: "```js\nx", line: 3, endLine: 6 });
  });

  it("closes a fence on a bare ``` with trailing whitespace", () => {
    const blocks = parseLicenseNotices(md("# T", "", `${FENCE}text`, "x", `${FENCE} \t`, "", "After."));

    expect(blocks.map((b) => b.type)).toEqual(["heading", "fence", "paragraph"]);
  });
});

describe("parseLicenseNotices — anything else throws, naming the line", () => {
  it.each([
    ["a list item", md("# T", "", "- item"), 3, /list item/],
    ["a numbered list item", md("# T", "", "1. item"), 3, /numbered list/],
    ["a block quote", md("# T", "", "> quoted"), 3, /block quote/],
    ["an H3", md("# T", "", "### Deeper"), 3, /level-3 heading/],
    ["an H4", md("# T", "", "#### Deeper"), 3, /level-4 heading/],
    ["a fence of another language", md("# T", "", `${FENCE}js`, "x", FENCE), 3, /info string/],
    ["a fence with no language", md("# T", "", FENCE, "x", FENCE), 3, /info string/],
    ["a tilde fence", md("# T", "", "~~~text", "x", "~~~"), 3, /info string/],
    ["an unclosed fence", md("# T", "", `${FENCE}text`, "x", ""), 3, /never closed/],
    ["an empty fence", md("# T", "", `${FENCE}text`, FENCE), 3, /empty code fence/],
    ["a ragged table row", md("| A | B |", "| --- | --- |", "| 1 | 2 |", "| 1 |"), 4, /1 cells, its header 2/],
    ["a ragged delimiter row", md("| A | B |", "| --- |", "| 1 | 2 |"), 2, /delimiter row has 1 cells/],
    ["a table with no delimiter row", md("| A |", "| 1 |"), 2, /delimiter row must be `---`/],
    ["a header row alone", md("| A |"), 1, /followed by a `\| --- \|` delimiter row/],
    ["an aligned column", md("| A |", "| :-- |", "| 1 |"), 2, /no column alignment/],
    ["a row without its outer pipes", md("| A |", "| --- |", "| 1"), 3, /start and end with `\|`/],
    ["a table a paragraph runs into", md("| A |", "| --- |", "| 1 |", "prose"), 4, /end with a blank line/],
    ["a table that continues a paragraph", md("prose", "| A |", "| --- |", "| 1 |"), 2, /follow a blank line/],
    ["a fence that continues a paragraph", md("prose", `${FENCE}text`, "x", FENCE), 2, /follow a blank line/],
    ["a raw HTML block", md("# T", "", "<details>"), 3, /raw HTML/],
    ["inline raw HTML", md("Some <b>bold</b> text."), 1, /raw HTML/],
    ["an autolink", md("See <https://example.com>."), 1, /autolink/],
    ["a thematic break", md("# T", "", "---"), 3, /thematic break/],
    ["a spaced `-` thematic break", md("# T", "", "- - -"), 3, /thematic break/],
    ["a spaced `_` thematic break", md("# T", "", "_ _ _"), 3, /thematic break/],
    ["a spaced `*` thematic break", md("# T", "", "** *"), 3, /thematic break/],
    ["a tab-spaced `*` thematic break", md("# T", "", "*\t*\t*  "), 3, /thematic break/],
    ["a setext underline", md("Title", "==="), 2, /setext/],
    ["a one-character setext H1 underline", md("Title", "="), 2, /setext/],
    ["a two-dash setext H2 underline", md("Title", "-- "), 2, /setext/],
    [
      "an indented ``` in a fence body",
      md("# T", "", `${FENCE}text`, "a", `   ${FENCE}`, "b", FENCE),
      5,
      /GitHub would close the fence here/,
    ],
    [
      "a longer backtick run in a fence body",
      md("# T", "", `${FENCE}text`, "a", "````", "b", FENCE),
      5,
      /GitHub would close the fence here/,
    ],
    ["a backslash escape", md("Use \\* for a star."), 1, /backslash escape/],
    ["a backslash escape in a table cell", md("| A |", "| --- |", "| a\\_b |"), 3, /backslash escape/],
    // GitHub shows the escaped backtick literally, so `MIT` is no code span there.
    ["an escaped backtick that would open a code span", md("Use \\`MIT` here."), 1, /backslash escape/],
    ["an escaped backslash in a heading", md("## C:\\\\path"), 1, /backslash escape/],
    ["a named entity", md("Tom &amp; Jerry."), 1, /entity or character reference/],
    ["a decimal character reference", md("&#169; 2025 Someone."), 1, /entity or character reference/],
    ["a hexadecimal character reference", md("&#xA9; 2025 Someone."), 1, /entity or character reference/],
    ["an image mid-line", md("A logo ![x](https://example.com/a.png) here."), 1, /image/],
    ["an image in a table cell", md("| A |", "| --- |", "| ![x](https://example.com/a.png) |"), 3, /image/],
    ["a link with a title", md('[x](https://example.com "Title")'), 1, /link whose target/],
    ["a link whose URL holds parentheses", md("[x](https://example.com/foo_(bar))"), 1, /link whose target/],
    ["a site-absolute link", md("See the [docs](/docs/actions/)."), 1, /link whose target.*repository's on GitHub/],
    ["a relative link", md("# T", "", "See [LICENSE](LICENSE)."), 3, /link whose target/],
    ["an empty link target", md("[x]()"), 1, /link whose target/],
    ["a double-backtick code span", md("Write ``a ` b`` here."), 1, /two or more backticks/],
    ["a double-tilde strikethrough", md("Uses ~~MIT~~ terms."), 1, /pair of tildes/],
    ["a single-tilde strikethrough", md("Uses ~MIT~ terms."), 1, /pair of tildes/],
    ["bold inside a link label", md("See [**zod**](https://zod.dev)."), 1, /inside a link label/],
    [
      "emphasis inside a link label in a table cell",
      md("| A |", "| --- |", "| [_x_](https://example.com) |"),
      3,
      /inside a link label/,
    ],
    ["an indented line", md("# T", "", "    code"), 3, /indented line/],
    ["a link reference definition", md("# T", "", "[x]: https://example.com"), 3, /link reference/],
    ["an image", md("# T", "", "![logo](https://example.com/a.png)"), 3, /image/],
    ["a hard line break", md("Line one  ", "line two"), 1, /hard line break/],
    ["an empty heading", md("##"), 1, /empty heading/],
    ["a closing heading sequence", md("## Part ##"), 1, /closing `#` sequence/],
    ["an empty file", "\n\n", 1, /no content/],
  ])("%s", (_what, source, line, message) => {
    const error = parseError(source);

    expect(error.line).toBe(line);
    expect(error.message).toMatch(new RegExp(`^THIRD-PARTY-LICENSES\\.md line ${line}: `));
    expect(error.message).toMatch(message);
  });

  it("names the file it was given", () => {
    expect(() => parseLicenseNotices("- item\n", { file: "fixture.md" })).toThrow(/^fixture\.md line 1: /);
  });

  it("allows HTML-looking text inside a code span", () => {
    expect(parseLicenseNotices(md("Wrap `<name>` in backticks."))[0].type).toBe("paragraph");
  });

  it("allows escapes, entities, images and site paths inside a code span, where both readers show them as written", () => {
    expect(parseLicenseNotices(md("Write `\\*`, `&amp;`, `![x](a.png)` and `[x](/docs/)` literally."))[0].type).toBe(
      "paragraph",
    );
  });

  it("allows one tilde, emphasis beside a link, and a code span inside a link label", () => {
    expect(
      parseLicenseNotices(md("About ~2 MB; **see** [`zod`](https://zod.dev) and `~~kept~~` as written."))[0].type,
    ).toBe("paragraph");
  });

  it("allows a backslash just before a code span's closing backtick, where escapes do not apply", () => {
    expect(parseLicenseNotices(md("Use `MIT` or `C:\\` here."))[0].type).toBe("paragraph");
  });

  it("allows a backslash before a non-punctuation character and a bare ampersand, which GitHub shows as written", () => {
    expect(parseLicenseNotices(md("AT&T keeps C:\\path as written."))[0].type).toBe("paragraph");
  });

  it("allows an http(s) link followed by more parenthesised prose", () => {
    expect(parseLicenseNotices(md("[x](https://example.com) (with a note)."))[0].type).toBe("paragraph");
  });
});

describe("the real THIRD-PARTY-LICENSES.md", () => {
  // Read and parsed once, at module scope (testing.md, #1818).
  const source = readFileSync(path.join(repoRoot, "THIRD-PARTY-LICENSES.md"), "utf-8").replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  const blocks = parseLicenseNotices(source);

  it("accounts for every non-blank line exactly once, each block reproducing its own lines", () => {
    /** @type {Map<number, number>} */
    const owner = new Map();

    blocks.forEach((block, index) => {
      for (let n = block.line; n <= block.endLine; n++) {
        expect(owner.has(n), `line ${n} belongs to two blocks`).toBe(false);
        owner.set(n, index);
      }

      const own = lines.slice(block.line - 1, block.endLine);

      if (block.type === "fence") expect(block.text).toBe(own.slice(1, -1).join("\n"));
      if (block.type === "paragraph") expect(block.text).toBe(own.join(" "));
      if (block.type === "heading") expect(own[0]).toBe(`${"#".repeat(block.level)} ${block.text}`);
      if (block.type === "table") expect(own).toHaveLength(block.rows.length + 2);
    });

    const unowned = lines.flatMap((line, i) => (line.trim() !== "" && !owner.has(i + 1) ? [i + 1] : []));

    expect(unowned).toEqual([]);
  });

  it("has exactly one table", () => {
    expect(blocks.filter((b) => b.type === "table")).toHaveLength(1);
  });

  it("has one fence block per ```text fence in the file", () => {
    const fences = lines.filter((line) => line === `${FENCE}text`).length;

    expect(fences).toBeGreaterThan(0);
    expect(blocks.filter((b) => b.type === "fence")).toHaveLength(fences);
  });

  it("opens with its one level-1 heading", () => {
    expect(blocks[0]).toMatchObject({ type: "heading", level: 1 });
    expect(blocks.filter((b) => b.type === "heading" && b.level === 1)).toHaveLength(1);
  });
});
