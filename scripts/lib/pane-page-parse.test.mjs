import { readFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";
import { describe, expect, it } from "vitest";

import { PANE_PAGES } from "./pane-page-data.mjs";
import { PanePageParseError, parsePanePage } from "./pane-page-parse.mjs";

const repoRoot = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../..");

/** The Starlight frontmatter every real page carries, which the parser must skip. */
const FRONTMATTER = `---
title: First Steps
description: What to do first.
---

`;

describe("parsePanePage", () => {
  it("skips the frontmatter and collects sections", () => {
    const { sections } = parsePanePage(`${FRONTMATTER}## One

First paragraph.

## Two

Second paragraph.
`);

    expect(sections.map((s) => s.title)).toEqual(["One", "Two"]);
    expect(sections[0].blocks).toEqual([{ type: "paragraph", text: "First paragraph." }]);
  });

  it("parses a page with no frontmatter at all", () => {
    const { sections } = parsePanePage("## Only\n\nText.\n");

    expect(sections).toHaveLength(1);
  });

  it("folds consecutive prose lines into one paragraph", () => {
    const { sections } = parsePanePage(`## S

One line
and its continuation.

A second paragraph.
`);

    expect(sections[0].blocks).toEqual([
      { type: "paragraph", text: "One line and its continuation." },
      { type: "paragraph", text: "A second paragraph." },
    ]);
  });

  it("collects consecutive bullets into one list", () => {
    const { sections } = parsePanePage(`## S

- first
- second

- third
`);

    expect(sections[0].blocks).toEqual([
      { type: "list", items: ["first", "second"] },
      { type: "list", items: ["third"] },
    ]);
  });

  it("separates a list from prose that touches it, with no blank line between", () => {
    const { sections } = parsePanePage(`## S

Intro:
- first
More prose.
`);

    expect(sections[0].blocks).toEqual([
      { type: "paragraph", text: "Intro:" },
      { type: "list", items: ["first"] },
      { type: "paragraph", text: "More prose." },
    ]);
  });

  it("reads an action marker as its own block", () => {
    const { sections } = parsePanePage(`## S

Prose.

<!-- ird:action open-profiles-tab -->

More prose.
`);

    expect(sections[0].blocks[1]).toEqual({ type: "action", id: "open-profiles-tab" });
  });

  it("reads an action marker that directly abuts prose", () => {
    const { sections } = parsePanePage("## S\n\nProse.\n<!-- ird:action enable-race-engineer -->\n");

    expect(sections[0].blocks).toEqual([
      { type: "paragraph", text: "Prose." },
      { type: "action", id: "enable-race-engineer" },
    ]);
  });

  it("reads a ### heading as a subheading inside its section", () => {
    const { sections } = parsePanePage("## S\n\nIntro.\n### Sub\nText.\n");

    expect(sections).toEqual([
      {
        title: "S",
        blocks: [
          { type: "paragraph", text: "Intro." },
          { type: "subheading", text: "Sub" },
          { type: "paragraph", text: "Text." },
        ],
      },
    ]);
  });

  it.each([
    ["before another subheading", "## S\n\n### Empty\n\n### Next\n\nText.\n"],
    ["before the next section", "## S\n\n### Empty\n\n## Next\n\nText.\n"],
    ["at the end of the page", "## S\n\n### Empty\n"],
  ])("rejects an empty subheading %s", (_where, source) => {
    expect(() => parsePanePage(source)).toThrow(/subheading "Empty" has no content/);
  });

  it.each([
    ["raw HTML", "### <b>Consent</b>", /raw HTML/],
    ["an action marker", "### Consent <!-- ird:action go -->", /not alone on its line/],
    ["nothing but closing hashes", "### ###", /closing hashes/],
    ["closing hashes", "### Consent ###", /closing hashes/],
  ])("rejects %s in a subheading", (_what, line, message) => {
    expect(() => parsePanePage(`## S\n\n${line}\n\nText.\n`)).toThrow(message);
  });

  it("keeps a hash that belongs to a subheading's text", () => {
    expect(parsePanePage("## S\n\n### Plugins in C#\n\nText.\n").sections[0].blocks[0]).toEqual({
      type: "subheading",
      text: "Plugins in C#",
    });
  });

  it("rejects a subheading before the first section", () => {
    expect(() => parsePanePage("### Sub\n\nText.\n")).toThrow(/content before the first/);
  });

  describe("rejects what the pane cannot render", () => {
    const cases = [
      ["a heading of another level", "#### Too deep"],
      ["a heading of another level", "# Too shallow"],
      ["a blockquote", "> quoted"],
      ["a table", "| a | b |"],
      ["a code fence", "```js"],
      ["a numbered list", "1. first"],
      ["an image", "![alt](/x.png)"],
      ["a * bullet", "* one"],
      ["a + bullet", "+ one"],
      ["a thematic break", "---"],
      ["a setext underline", "====="],
    ];

    it.each(cases)("%s", (_what, line) => {
      expect(() => parsePanePage(`## S\n\n${line}\n`)).toThrow(PanePageParseError);
    });

    it("names the line number", () => {
      expect(() => parsePanePage("## S\n\nfine\n\n> quoted\n")).toThrow(/line 5/);
    });

    it("leads with the file name it is given, and carries it and the line", () => {
      let thrown;

      try {
        parsePanePage("## S\n\n> quoted\n", "privacy.md");
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(PanePageParseError);
      expect(thrown.message).toMatch(/^privacy\.md line 3: /);
      expect(thrown.line).toBe(3);
      expect(thrown.fileName).toBe("privacy.md");
    });

    it("names a generic file when given none", () => {
      expect(() => parsePanePage("## S\n\n> quoted\n")).toThrow(/^pane page line 3: /);
    });
  });

  it("rejects a comment that is not an action marker", () => {
    // A typo'd marker is invisible on the website AND absent from the pane, so
    // it would never be noticed. It is caught by the raw-HTML guard, which
    // covers every comment that is not a well-formed marker.
    expect(() =>
      parsePanePage(`## S

<!-- ird:actoin oops -->
`),
    ).toThrow(/raw HTML/);
  });

  it("rejects a marker that is not alone on its line", () => {
    // Invisible on the website (it is a comment) and escaped into visible text
    // in the pane, so the control never renders and nobody finds out.
    expect(() =>
      parsePanePage(`## S

text <!-- ird:action foo --> more
`),
    ).toThrow(/not alone on its line/);
  });

  it("rejects raw HTML, which markdown renders and the pane escapes", () => {
    expect(() =>
      parsePanePage(`## S

<div>hi</div>
`),
    ).toThrow(/raw HTML/);
    expect(() =>
      parsePanePage(`## S

some <b>bold</b> text
`),
    ).toThrow(/raw HTML/);
  });

  describe("indented lines", () => {
    // Each of these renders one way on the website and another here, silently.
    it("rejects a nested bullet, which would flatten into one flat list", () => {
      expect(() =>
        parsePanePage(`## S

- outer
  - nested
`),
      ).toThrow(/indented line/);
    });

    it("rejects a wrapped continuation, which folds into the bullet on the website", () => {
      expect(() =>
        parsePanePage(`## S

- item one
  wrapped part
`),
      ).toThrow(/indented line/);
    });

    it("rejects indented code, which is a code block on the website", () => {
      expect(() =>
        parsePanePage(`## S

    const x = 1;
`),
      ).toThrow(/indented line/);
    });
  });

  it("rejects an action id that is not a plain slug", () => {
    expect(() => parsePanePage("## S\n\n<!-- ird:action Open_Profiles -->\n")).toThrow(PanePageParseError);
  });

  it("rejects content before the first heading", () => {
    expect(() => parsePanePage(`${FRONTMATTER}Stray prose.\n\n## S\n\nText.\n`)).toThrow(/content before the first/);
  });

  it("rejects a page with no sections", () => {
    expect(() => parsePanePage(FRONTMATTER)).toThrow(/no .*sections/);
  });

  it("rejects an empty section, wherever it sits", () => {
    expect(() => parsePanePage("## Empty\n\n## Next\n\nText.\n")).toThrow(/section "Empty" has no content/);
    expect(() => parsePanePage("## First\n\nText.\n\n## Empty\n")).toThrow(/section "Empty" has no content/);
  });

  it("rejects frontmatter that is never closed", () => {
    expect(() => parsePanePage("---\ntitle: x\n\n## S\n\nText.\n")).toThrow(/never closed/);
  });

  it("tolerates CRLF line endings", () => {
    const { sections } = parsePanePage("## S\r\n\r\n- item\r\n");

    expect(sections[0].blocks).toEqual([{ type: "list", items: ["item"] }]);
  });
});

describe.each(PANE_PAGES.map((page) => [page.sourcePath, page]))("the real page %s", (_name, page) => {
  const read = () => readFileSync(path.join(repoRoot, page.sourcePath), "utf-8");

  // The point of this test: it makes the grammar a build gate rather than a
  // convention, exactly as changelog-parse.test.mjs does for the changelog.
  it("parses, and every section has content", () => {
    const { sections } = parsePanePage(read());

    expect(sections.length).toBeGreaterThan(0);

    for (const section of sections) {
      expect(section.blocks.length, `section "${section.title}" is empty`).toBeGreaterThan(0);
    }
  });

  it("never lets a sentence depend on a control", () => {
    // Action markers render as NOTHING on the website — they are HTML comments.
    // So a paragraph that introduces one ("press the button below") is a
    // dangling promise to every website reader. The rule is that a marker is
    // garnish after a paragraph that stands alone; this pins it, because the
    // failure is invisible on the surface where it happens.
    const { sections } = parsePanePage(read());
    const forwardReference = /\b(below|following|button below|here)\s*[:.]?\s*$/i;

    for (const section of sections) {
      section.blocks.forEach((block, i) => {
        const next = section.blocks[i + 1];

        if (block.type !== "paragraph" || next?.type !== "action") return;

        expect(
          forwardReference.test(block.text),
          `"${section.title}" leans on the control after it: ${block.text}`,
        ).toBe(false);
      });
    }
  });
});
