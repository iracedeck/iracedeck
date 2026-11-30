import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SOURCES } from "../../packages/plugin-build/src/plugin-rollup.mjs";
import {
  buildLicenseData,
  buildLicenseDataFromSources,
  LICENSE_DATA_PATH,
  LICENSE_GENERATE_COMMAND,
  LICENSE_SOURCE_PATHS,
  serializeLicenseData,
} from "./license-data.mjs";

const FENCE = "```";

/** A source from its lines, LF-joined with a trailing newline. */
const md = (...lines) => `${lines.join("\n")}\n`;

/** Undo the four escapes `renderInlineMarkdown` applies, `&amp;` last. */
const decode = (html) =>
  html
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

/** Every `html` string in the artifact, with where it came from. */
function htmlFields(data) {
  return data.notices.flatMap((block, i) => {
    if (block.type === "heading" || block.type === "paragraph") return [[`notices[${i}]`, block.html]];
    if (block.type === "table") {
      return [
        ...block.head.map((cell, c) => [`notices[${i}].head[${c}]`, cell]),
        ...block.rows.flatMap((row, r) => row.map((cell, c) => [`notices[${i}].rows[${r}][${c}]`, cell])),
      ];
    }

    return [];
  });
}

describe("buildLicenseData — shape", () => {
  const data = buildLicenseData(
    "Line one\r\n  - item two\r\n\r\n",
    md(
      "# Title",
      "",
      "Intro with `code`, **bold** & a [link](https://example.com).",
      "",
      "| Component | License |",
      "| --- | --- |",
      "| [zod](https://github.com/colinhacks/zod) | MIT |",
      "",
      "## Part",
      "",
      `${FENCE}text`,
      "Copyright <me> & <script>alert(1)</script>",
      FENCE,
    ),
  );

  it("carries its provenance", () => {
    expect(data._meta).toEqual({
      generatedFrom: "LICENSE, THIRD-PARTY-LICENSES.md",
      generatedBy: LICENSE_GENERATE_COMMAND,
      note: expect.any(String),
    });
  });

  it("keeps the license verbatim, CRLF normalised and the trailing newlines trimmed, unescaped", () => {
    expect(data.license).toEqual({ text: "Line one\n  - item two" });
  });

  it("drops a leading byte-order mark from either file, as an editor and GitHub do", () => {
    const bom = buildLicenseData("\uFEFFLine one\n", `\uFEFF${md("# Title")}`);

    expect(bom.license).toEqual({ text: "Line one" });
    expect(bom.notices).toEqual([{ type: "heading", level: 3, html: "Title" }]);
  });

  it("shifts headings down two levels, renders inline markdown, and keeps fences verbatim and unescaped", () => {
    expect(data.notices).toEqual([
      { type: "heading", level: 3, html: "Title" },
      {
        type: "paragraph",
        html:
          "Intro with <code>code</code>, <strong>bold</strong> &amp; a " +
          '<a href="https://example.com" target="_blank" rel="noopener noreferrer">link</a>.',
      },
      {
        type: "table",
        head: ["Component", "License"],
        rows: [
          [
            '<a href="https://github.com/colinhacks/zod" target="_blank" rel="noopener noreferrer">zod</a>',
            "MIT",
          ],
        ],
      },
      { type: "heading", level: 4, html: "Part" },
      { type: "pre", text: "Copyright <me> & <script>alert(1)</script>" },
    ]);
  });

  it("serialises as two-space JSON with a trailing newline", () => {
    expect(serializeLicenseData(data)).toBe(`${JSON.stringify(data, null, 2)}\n`);
  });
});

describe("buildLicenseData — refusals name the file and line", () => {
  it("throws on a relative link in a paragraph", () => {
    expect(() => buildLicenseData("L", md("# T", "", "See the [LICENSE](LICENSE) file."))).toThrow(
      /^THIRD-PARTY-LICENSES\.md line 3: .*plain `http\(s\):\/\/` URL/,
    );
  });

  it("throws on strikethrough and on emphasis in a link label, which the pane would show as written", () => {
    expect(() => buildLicenseData("L", md("# T", "", "Uses ~~MIT~~ terms."))).toThrow(
      /^THIRD-PARTY-LICENSES\.md line 3: .*pair of tildes/,
    );
    expect(() => buildLicenseData("L", md("# T", "", "See [**zod**](https://zod.dev)."))).toThrow(
      /^THIRD-PARTY-LICENSES\.md line 3: .*inside a link label/,
    );
  });

  it("throws on a link label or a tilde pair split across a paragraph's lines, naming its first line", () => {
    expect(() => buildLicenseData("L", md("# T", "", "See [**zod", "license**](https://zod.dev)."))).toThrow(
      /^THIRD-PARTY-LICENSES\.md line 3: .*inside a link label/,
    );
    expect(() => buildLicenseData("L", md("# T", "", "Uses ~MIT", "terms~ here."))).toThrow(
      /^THIRD-PARTY-LICENSES\.md line 3: .*pair of tildes/,
    );
  });

  it("keeps ordinary prose, emphasis beside a link and a plain http link", () => {
    const { notices } = buildLicenseData("L", md("# T", "", "About ~2 MB; **see** [zod](https://zod.dev)."));

    expect(notices[1]).toEqual({
      type: "paragraph",
      html: 'About ~2 MB; <strong>see</strong> <a href="https://zod.dev" target="_blank" rel="noopener noreferrer">zod</a>.',
    });
  });

  it("throws on a site-absolute link rather than rebasing it onto the website, as the changelog does", () => {
    expect(() => buildLicenseData("L", md("# T", "", "See the [docs](/docs/)."))).toThrow(
      /^THIRD-PARTY-LICENSES\.md line 3: .*plain `http\(s\):\/\/` URL/,
    );
  });

  it("throws on a relative link in a table body row, naming that row's line", () => {
    expect(() => buildLicenseData("L", md("# T", "", "| A |", "| --- |", "| ok |", "| [x](x.md) |"))).toThrow(
      /^THIRD-PARTY-LICENSES\.md line 6: /,
    );
  });

  it("throws on a relative link in a heading", () => {
    expect(() => buildLicenseData("L", md("## [x](x.md)"))).toThrow(/^THIRD-PARTY-LICENSES\.md line 1: /);
  });

  it("passes a parse error through with its line", () => {
    expect(() => buildLicenseData("L", md("# T", "", "- item"))).toThrow(/^THIRD-PARTY-LICENSES\.md line 3: /);
  });

  it("throws on an empty LICENSE", () => {
    expect(() => buildLicenseData("\r\n\n", md("# T"))).toThrow(/^LICENSE is empty/);
  });
});

describe("the constants", () => {
  it("reads exactly the two files the plugin build ships", () => {
    expect(LICENSE_SOURCE_PATHS).toEqual({ license: SOURCES.licensePath, notices: SOURCES.thirdPartyLicensesPath });
  });

  it("writes the gitignored artifact beside the other settings-window data", () => {
    expect(LICENSE_DATA_PATH).toBe("packages/iracing-actions/src/actions/data/license.json");
    expect(LICENSE_GENERATE_COMMAND).toBe("pnpm generate:license-data");
  });
});

describe("the pane matches the files", () => {
  // Read and built once, at module scope (testing.md, #1818).
  const licenseFile = readFileSync(SOURCES.licensePath, "utf-8").replace(/\r\n?/g, "\n");
  const noticesFile = readFileSync(SOURCES.thirdPartyLicensesPath, "utf-8").replace(/\r\n?/g, "\n");
  const data = buildLicenseDataFromSources();

  // The file's own structure, read independently of the parser: fence bodies,
  // and the headings and table rows outside fences.
  const fenceBodies = [...noticesFile.matchAll(/^```text\n([\s\S]*?)\n```$/gm)].map((m) => m[1]);
  const outside = noticesFile
    .split(/^```text\n[\s\S]*?\n```$/m)
    .join("\n")
    .split("\n");
  const headings = outside.flatMap((line) => {
    const m = /^(#{1,2}) (.+)$/.exec(line);

    return m ? [{ level: m[1].length + 2, text: m[2] }] : [];
  });
  const componentCount = headings.filter((h) => h.level === 4).length;
  const tableBodyRows = outside.filter((line) => line.startsWith("|")).length - 2;

  it("builds the same data from the sources as from their contents", () => {
    expect(data).toEqual(buildLicenseData(licenseFile, noticesFile));
  });

  it("renders LICENSE exactly as the file", () => {
    expect(data.license.text).toBe(licenseFile.replace(/\n+$/, ""));
  });

  it("renders every fence verbatim, in order", () => {
    expect(fenceBodies.length).toBeGreaterThan(0);
    expect(data.notices.filter((b) => b.type === "pre").map((b) => b.text)).toEqual(fenceBodies);
  });

  it("renders every heading, in order", () => {
    expect(headings.length).toBeGreaterThan(1);
    expect(
      data.notices.filter((b) => b.type === "heading").map((b) => ({ level: b.level, text: decode(b.html) })),
    ).toEqual(headings);
  });

  it("has one table, with one row per component section", () => {
    const tables = data.notices.filter((b) => b.type === "table");

    expect(tables).toHaveLength(1);
    expect(componentCount).toBeGreaterThan(0);
    expect(tables[0].rows).toHaveLength(componentCount);
    expect(tables[0].rows).toHaveLength(tableBodyRows);
  });

  it("leaves no Markdown syntax in any html field", () => {
    const leftovers = htmlFields(data).filter(([, html]) => /\]\(|\*\*|`|^\s*\|/.test(html));

    expect(leftovers).toEqual([]);
  });
});
