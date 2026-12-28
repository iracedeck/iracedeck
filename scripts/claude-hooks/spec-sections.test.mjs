import { describe, expect, it } from "vitest";

import { missingSpecParts } from "./spec-sections.mjs";

describe("the required sections", () => {
  const HEADER = "> **Issue:** [#9](u) · **Supersedes:** _none_ · **Superseded by:** _none_";
  // The header, the title and the one section most cases here are not about (#2077).
  const START = [HEADER, "# T", "## Sim boundary", "none"].join("\n\n");

  // #1391: a heading counts when it IS the section, not when it mentions the word.
  describe("a heading counts only when it is the section", () => {
    it("accepts every Testing spelling, with a number, a qualifier or a second name", () => {
      for (const h of [
        "## Testing",
        "## Tests",
        "## Test",
        "## Verification",
        "## Verify",
        "## Manual verification",
        "## Manual testing",
        "## Manual test plan",
        "## Testing strategy",
        "### Unit tests",
        "### Integration tests",
        "### Build verification",
        "## 5. Testing",
        "## 7 Testing",
        "## 8.1. Tests",
        "## Testing (TDD)",
        "## Tests (`car-control.test.ts`)",
        "## Verification — results (2026-07-09)",
        "## Verification – results",
        "## Testing - by hand",
        "## Testing & verification",
        "## Testing and Verification",
        "## Unit and integration tests",
        "## Code and tests",
        "## Testing:",
        "## Testing ##",
        "## **Testing**",
        "## _Verification_",
        "**Manual verification**",
        "**Testing:**",
        "**Unit tests, one per rule:**",
        "**Manual test, per slice, by the maintainer:**",
        "## TESTING",
      ])
        expect(missingSpecParts([START, "## Out of scope", "x", h, "y"].join("\n\n")), h).toEqual([]);
    });
    it("accepts every Out of scope spelling, with a number, a qualifier or a second name", () => {
      for (const h of [
        "## Out of scope",
        "## Out of Scope",
        "## Non-goals",
        "## Non-goal",
        "## Not in scope",
        "## What this deliberately does not do",
        "### What this deliberately does not cover",
        "### 8. Out of scope",
        "## Out of scope / non-goals",
        "## Notes / non-goals",
        "## Out of scope (for now)",
        "## Out of scope — tracked separately",
        "**Out of scope:**",
      ])
        expect(missingSpecParts([START, h, "x", "## Testing", "y"].join("\n\n")), h).toEqual([]);
    });
    it("accepts the other names a test section goes by", () => {
      for (const h of [
        "## How to test",
        "## How to verify",
        "## How it was verified",
        "## Regression tests",
        "## Hardware testing",
        "## Sim testing",
        "## In-sim verification",
        "## End-to-end tests",
        "## Acceptance tests",
        "## Testing #1391",
        "## Tests (`f(x)` and `g(y)`)",
        "## ***Testing***",
        "   ## Testing",
      ])
        expect(missingSpecParts([START, "## Out of scope", "x", h, "y"].join("\n\n")), h).toEqual([]);
    });
    it("accepts the variants of What this deliberately does not do", () => {
      for (const h of [
        "## What this change deliberately does not do",
        "## What this spec does not cover",
        "## What we deliberately do not do",
        "## What it does not change",
      ])
        expect(missingSpecParts([START, h, "x", "## Testing", "y"].join("\n\n")), h).toEqual([]);
    });
    // #2077: one spelling, and the shared number, qualifier and joined-name forms.
    it("asks for a Sim boundary section by its one name", () => {
      const boundary = (h) =>
        missingSpecParts([HEADER, "# T", h, "x", "## Out of scope", "x", "## Testing"].join("\n\n"));
      for (const h of [
        "## Sim boundary",
        "### sim boundary",
        "## 4. Sim boundary",
        "## Sim boundary (none)",
        "## Sim boundary — nothing here touches a sim",
        "## Architecture and sim boundary",
        "**Sim boundary:**",
      ])
        expect(boundary(h), h).toEqual([]);
      for (const h of [
        "# Sim boundary",
        "## Simulator boundary",
        "## Sim-neutral parts",
        "## The sim boundary",
        "## Sim boundary tests",
        "The sim boundary is not crossed.",
      ])
        expect(boundary(h), h).toEqual(["a Sim boundary section"]);
    });
    it("counts a heading that names both sections as both", () => {
      for (const h of ["## Out of scope and testing", "## Testing / non-goals"])
        expect(missingSpecParts([START, h, "x"].join("\n\n")), h).toEqual([]);
    });
    it("does not read a heading inside an HTML comment, closed or not", () => {
      for (const tail of ["<!--\n## Testing\n-->", "<!-- placeholder\n\n## Testing", "  <!--\n## Testing\n-->"])
        expect(missingSpecParts([START, "## Out of scope", "x", tail].join("\n\n")), tail).toEqual([
          "a Testing or Verification section",
        ]);
      expect(missingSpecParts([START, "## Out of scope", "<!-- note -->", "## Testing", "y"].join("\n\n"))).toEqual([]);
    });
    it("does not read a heading inside a fence that never closes, or one closed only by an info-string line", () => {
      for (const tail of [
        "```bash\npnpm build\n\n## Testing",
        "```\ncode\n```js\n## Testing\n```",
        "   ~~~\n## Testing",
      ])
        expect(missingSpecParts([START, "## Out of scope", "x", tail].join("\n\n")), tail).toEqual([
          "a Testing or Verification section",
        ]);
    });
    // The second read of #1391: each is text CommonMark does not render as a heading.
    it("does not read the rest of a comment's closing line, or a fence or comment opened in a list item", () => {
      for (const tail of [
        "<!-- TODO --> ## Testing",
        "<!--\ndraft\n--> ## Testing",
        "<!-- x -->**Testing**",
        "- ```markdown\n  ## Testing\n  ```",
        "1. <!--\n   ## Testing\n   -->",
        "```bash\n```~\n## Testing\n```",
      ])
        expect(missingSpecParts([START, "## Out of scope", "x", tail].join("\n\n")), tail).toEqual([
          "a Testing or Verification section",
        ]);
    });
    // CodeRabbit on PR #1610: indentation is judged against the container.
    it("takes a top-level fence indented four spaces for indented code, in either direction", () => {
      expect(missingSpecParts([START, "## Out of scope", "    ```", "## Testing", "y"].join("\n\n"))).toEqual([]);
      expect(missingSpecParts([START, "## Out of scope", "```\n    ```\n## Testing\n```"].join("\n\n"))).toEqual([
        "a Testing or Verification section",
      ]);
    });
    it("opens and closes a fence indented to its list item", () => {
      expect(
        missingSpecParts([START, "## Out of scope", "1. Build:", "    ```bash\n    ## Testing\n    ```"].join("\n\n")),
      ).toEqual(["a Testing or Verification section"]);
      expect(
        missingSpecParts(
          [START, "## Out of scope", "1. Build:", "    ```bash\n    pnpm build\n    ```", "## Testing"].join("\n\n"),
        ),
      ).toEqual([]);
      expect(missingSpecParts([START, "## Out of scope", "- item", "x", "    ```", "## Testing"].join("\n\n"))).toEqual(
        [],
      );
    });
    // CodeRabbit on PR #1610 (and the second read, upheld as a decline before the scanner made it cheap).
    it("ends a fence or comment opened in a list item when the item ends, closed or not", () => {
      for (const block of ["- ```\n  example", "1. Build:\n\n   ```bash\n   pnpm build", "- <!--\n  note"])
        expect(
          missingSpecParts([START, "## Out of scope", "x", `${block}\n## Testing`, "y"].join("\n\n")),
          block,
        ).toEqual([]);
      // Still inside the item: a blank line and a line indented to it are the block's.
      expect(missingSpecParts([START, "## Out of scope", "x", "- ```\n\n  ## Testing\n"].join("\n\n"))).toEqual([
        "a Testing or Verification section",
      ]);
      // A top-level fence never ends early.
      expect(missingSpecParts([START, "## Out of scope", "x", "```\nexample\n## Testing"].join("\n\n"))).toEqual([
        "a Testing or Verification section",
      ]);
    });
    it("ends a comment at an empty <!--> and takes a backtick line with a backtick in it for prose", () => {
      for (const before of ["<!-->", "<!--->", "```js``` is inline"])
        expect(missingSpecParts([START, "## Out of scope", before, "## Testing", "y"].join("\n\n")), before).toEqual(
          [],
        );
    });
    it("accepts a test section named with a closing noun or carrying inline HTML", () => {
      for (const h of [
        "## Testing approach",
        "## Verification steps",
        "## Test cases",
        "## Testing <!-- TODO -->",
        '## Testing <a id="testing"></a>',
      ])
        expect(missingSpecParts([START, "## Out of scope", "x", h, "y"].join("\n\n")), h).toEqual([]);
    });
    it("reads line endings as CommonMark does: a bare CR ends a line, a line separator does not", () => {
      expect(missingSpecParts([START, "## Out of scope", "x", "## Testing", "y"].join("\r\r"))).toEqual([]);
      expect(missingSpecParts([START, "## Out of scope", "x", "```\r## Testing\r```"].join("\r\r"))).toEqual([
        "a Testing or Verification section",
      ]);
      for (const sep of [String.fromCharCode(0x2028), String.fromCharCode(0x2029)])
        expect(missingSpecParts([START, "## Out of scope", `x${sep}## Testing`].join("\n\n"))).toEqual([
          "a Testing or Verification section",
        ]);
    });
    it("reads a heading with CRLF line endings", () =>
      expect(missingSpecParts([START, "## Out of scope ", "x", "## Testing", "y"].join("\r\n\r\n"))).toEqual([]));
    it("does not read a heading across a line break", () =>
      expect(missingSpecParts([START, "## Out of scope", "x", "##\nTesting"].join("\n\n"))).toEqual([
        "a Testing or Verification section",
      ]));
  });

  // #1820: four places the scanner read a spec otherwise than CommonMark renders it.
  describe("reads a spec as CommonMark renders it", () => {
    const TESTING = "a Testing or Verification section";

    it("reads inline HTML after a bold heading as the ## form does", () => {
      for (const h of [
        "**Testing** <!-- TODO -->",
        "**Testing:** <!-- TODO -->",
        '**Testing** <a id="testing"></a>',
        "**Testing <!-- TODO -->**",
      ])
        expect(missingSpecParts([START, "## Out of scope", "x", h, "y"].join("\n\n")), h).toEqual([]);
      // Still prose: words after the bold run, an unclosed comment, a line that opens with the comment.
      for (const h of ["**Testing** is next <!-- TODO -->", "**Testing** <!-- TODO", "<!-- TODO --> **Testing**"])
        expect(missingSpecParts([START, "## Out of scope", "x", h, "y"].join("\n\n")), h).toEqual([TESTING]);
    });

    it("reads the header block only outside a fence or comment", () => {
      const BODY = ["# T", "## Sim boundary", "none", "## Out of scope", "x", "## Testing", "y"];
      for (const shown of ["```markdown\n" + HEADER + "\n```", "~~~\n" + HEADER, "<!--\n" + HEADER + "\n-->"])
        expect(missingSpecParts([...BODY, shown].join("\n\n")), shown).toEqual([
          "the header block (Issue · Supersedes · Superseded by)",
        ]);
      expect(missingSpecParts([HEADER, ...BODY, "```markdown\n" + HEADER + "\n```"].join("\n\n"))).toEqual([]);
      expect(missingSpecParts([HEADER, ...BODY].join("\r\n"))).toEqual([]);
    });

    it("reads a fence or comment inside a block quote as one (CodeRabbit CLI on #1820)", () => {
      const BODY = ["# T", "## Sim boundary", "none", "## Out of scope", "x", "## Testing", "y"];
      const MISSING = ["the header block (Issue · Supersedes · Superseded by)"];
      const quote = (...lines) => lines.map((l) => `> ${l}`).join("\n");
      for (const shown of [
        quote("~~~text", HEADER.slice(2), "~~~"),
        quote("```markdown", HEADER.slice(2), "```"),
        quote("```", HEADER.slice(2)),
        "> > ~~~\n> > " + HEADER.slice(2) + "\n> > ~~~",
        quote("<!--", HEADER.slice(2), "-->"),
      ])
        expect(missingSpecParts([...BODY, shown].join("\n\n")), shown).toEqual(MISSING);
      // The quote ends at a line without its `>`, and the fence with it: a header after that is read.
      // (The header is a quote line itself, so straight after the fence it would still be inside it.)
      expect(missingSpecParts([...BODY, quote("~~~", "code"), HEADER].join("\n\n"))).toEqual([]);
      expect(missingSpecParts([...BODY, quote("~~~", "code") + "\n" + HEADER].join("\n\n"))).toEqual(MISSING);
      // A closed fence or a one-line comment leaves the quote's later lines readable.
      expect(missingSpecParts([...BODY, quote("~~~", "code", "~~~", "x") + "\n" + HEADER].join("\n\n"))).toEqual([]);
      expect(missingSpecParts([...BODY, quote("<!-- note -->") + "\n" + HEADER].join("\n\n"))).toEqual([]);
      // The header itself is a block quote, and still counts beside a quoted example.
      expect(missingSpecParts([HEADER, ...BODY, quote("~~~", HEADER.slice(2), "~~~")].join("\n\n"))).toEqual([]);
      // A quoted fence runs at the depth it opened at (CodeRabbit on #1820): one `>` fewer is the outer
      // quote, which ends the inner one and its fence, so the header there is read; at that depth it is not.
      expect(missingSpecParts([...BODY, "> > ~~~text\n> > example\n" + HEADER].join("\n\n"))).toEqual([]);
      expect(missingSpecParts([...BODY, "> > ~~~text\n> > example\n> " + HEADER].join("\n\n"))).toEqual(MISSING);
      // A quoted fence a list item holds ends with the item, at a line indented less than it.
      expect(missingSpecParts([...BODY, "- > ~~~text\n  > example\n" + HEADER].join("\n\n"))).toEqual([]);
      expect(missingSpecParts([...BODY, "- > ~~~text\n  > example\n  " + HEADER].join("\n\n"))).toEqual(MISSING);
    });

    it("advances an indentation tab to the next tab stop, not by four columns", () => {
      // `  \t` reaches column 4: two past the item's content, so a fence, not indented code.
      expect(
        missingSpecParts([START, "## Out of scope", "- item", "  \t```\n  ## Testing\n  ```"].join("\n\n")),
      ).toEqual([TESTING]);
      // And the fence it opened closes at a `  \t` closer, so a heading in the item after it counts.
      expect(
        missingSpecParts([START, "## Out of scope", "- item", "  ```\n  code\n  \t```", "  ## Testing"].join("\n\n")),
      ).toEqual([]);
      // A tab at column 0 still reaches column 4: indented code at the top level.
      expect(missingSpecParts([START, "## Out of scope", "\t```", "## Testing"].join("\n\n"))).toEqual([]);
    });

    it("keeps the outer list item's column after a nested item ends", () => {
      // The fence is the outer item's, so it ends with that item at `## Testing`.
      expect(
        missingSpecParts(
          [START, "## Out of scope", "- outer\n  - inner", "  ```\n  example\n## Testing", "y"].join("\n\n"),
        ),
      ).toEqual([]);
      expect(
        missingSpecParts([START, "## Out of scope", "- outer\n  - inner", "  ```\n  ## Testing\n  ```"].join("\n\n")),
      ).toEqual([TESTING]);
      // Two markers on one line open two items: `   ` is inside the first only.
      expect(
        missingSpecParts([START, "## Out of scope", "- 1. both", "   ```\n   example\n## Testing"].join("\n\n")),
      ).toEqual([]);
      // Without a blank line, text indented less than the inner item is its lazy continuation: the
      // fence is the inner item's, and ends with it at a line indented to the outer one.
      expect(
        missingSpecParts([START, "## Out of scope", "- outer\n  - inner\n  lazy\n    ```\n  ## Testing"].join("\n\n")),
      ).toEqual([]);
    });

    it("reads a spaced thematic break as a break, never as list markers", () => {
      // CommonMark takes `* * *` as a thematic break before a list item (#1820 second read): read as two
      // markers, it opened phantom items whose column a top-level fence then took, ending it early.
      for (const brk of ["* * *", "- - -", "* * * *", "  - - -"])
        for (const gap of ["\n\n", "\n"])
          for (const fence of ["  ", "   "])
            expect(
              missingSpecParts(
                [START, "## Out of scope", `${brk}${gap}${fence}\`\`\`\n## Testing\n${fence}\`\`\``].join("\n\n"),
              ),
              JSON.stringify([brk, gap, fence]),
            ).toEqual([TESTING]);
      // A real item with a break inside it is still an item: `- * * *` is an item holding a break.
      expect(
        missingSpecParts([START, "## Out of scope", "- * * *\n  ```\n  ## Testing\n  ```\n## Testing"].join("\n\n")),
      ).toEqual([]);
    });

    it("ends a list item at a less-indented line that cannot continue a paragraph", () => {
      // `y` follows a closed fence, not a paragraph, so it ends the item: the next fence is a top-level one.
      expect(
        missingSpecParts(
          [START, "## Out of scope", "- item\n  ```\n  code\n  ```\ny", "  ```\n## Testing\n  ```"].join("\n\n"),
        ),
      ).toEqual([TESTING]);
      // So does a line after an empty item, which holds no paragraph.
      expect(missingSpecParts([START, "## Out of scope", "- \ny", "  ```\n## Testing\n  ```"].join("\n\n"))).toEqual([
        TESTING,
      ]);
      // A thematic break or a block quote interrupts the paragraph rather than continuing it, as a
      // heading does (#1820 review), so it ends the item too, and the fence after it is a top-level one.
      for (const interrupt of ["***", "> quoted", "#"])
        expect(
          missingSpecParts(
            [START, "## Out of scope", `- item text\n${interrupt}\n  \`\`\`\n## Testing\n  \`\`\``].join("\n\n"),
          ),
          interrupt,
        ).toEqual([TESTING]);
      // An HTML block that may interrupt a paragraph (types 1 to 6) ends the item as well (#1820 second read).
      for (const interrupt of ["<details>", "<div class=x>", "</table>", "<pre>", "<?php"])
        expect(
          missingSpecParts(
            [START, "## Out of scope", `- item text\n${interrupt}`, "  ```\n## Testing\n  ```"].join("\n\n"),
          ),
          interrupt,
        ).toEqual([TESTING]);
      // A tag of any other name is type 7, which cannot interrupt one: the item stays open.
      expect(
        missingSpecParts(
          [START, "## Out of scope", "- item text\n<custom-tag>", "  ```\n## Testing\n  ```"].join("\n\n"),
        ),
      ).toEqual([]);
      // An empty block quote line holds no paragraph, so the line after it ends the item (#1820 second read).
      for (const item of ["- item\n  >\nx", "- >\nx", "- item\n  > a\n  >\nx", "- item\n  > >\nx"])
        expect(
          missingSpecParts([START, "## Out of scope", item, "  ```\n## Testing\n  ```"].join("\n\n")),
          item,
        ).toEqual([TESTING]);
      // A setext underline indented into the item makes its text a heading, so no paragraph is left
      // to continue and the next unindented line ends the item (#1820 second read, overruled decline).
      for (const underline of ["  ===", "  =", "  --", "     ==="])
        expect(
          missingSpecParts(
            [START, "## Out of scope", `- item text\n${underline}\ntext\n  \`\`\`\n## Testing\n  \`\`\``].join("\n\n"),
          ),
          underline,
        ).toEqual([TESTING]);
      // At column 0 it is lazy: a setext underline cannot be a lazy line, so `===` is paragraph text
      // and the item, with its fence, stays open until `## Testing` ends it.
      for (const gap of ["\n\n", "\n"])
        expect(
          missingSpecParts(
            [START, "## Out of scope", `- item text\n===${gap}  \`\`\`\n## Testing\n  \`\`\``].join("\n\n"),
          ),
          JSON.stringify(gap),
        ).toEqual([]);
      // `#word` is no heading, so it continues the paragraph, and the fence is the item's.
      expect(
        missingSpecParts([START, "## Out of scope", "- item text\n#word\n  ```\n## Testing\n  ```"].join("\n\n")),
      ).toEqual([]);
      // A quote line is judged by what follows its `>` (CodeRabbit on #1820): a quoted heading, break or
      // HTML block leaves no paragraph, so the unindented line after it ends the item...
      for (const quoted of ["- > # Nested title", "- > ***", "- > <details>", "- item\n  > ## Sub", "- > > # Deep"])
        expect(
          missingSpecParts([START, "## Out of scope", `${quoted}\nx\n\n  ~~~text\n## Testing\n  ~~~`].join("\n\n")),
          quoted,
        ).toEqual([TESTING]);
      // A paragraph belongs to its quote depth (CodeRabbit on #1820): `> ===` under the item's text opens a
      // paragraph in a new quote, which `x` continues, so the item stays open; and `>     code` there is
      // code, which leaves no paragraph, so `x` ends the item.
      for (const quoted of ["- item\n  > ===", "- item\n  > > ===", "- item\n  > a\n  > > ===", "- > a\n  ==="])
        expect(
          missingSpecParts([START, "## Out of scope", `${quoted}\nx\n  ~~~text\n## Testing\n  ~~~`].join("\n\n")),
          quoted,
        ).toEqual([]);
      expect(
        missingSpecParts(
          [START, "## Out of scope", "- item\n  >     code\nx\n  ~~~text\n## Testing\n  ~~~"].join("\n\n"),
        ),
      ).toEqual([TESTING]);
      // A deep line with fewer markers continues the nested quote's paragraph lazily, so `x` does too and
      // the item stays open; a new list item's text is a paragraph of its own, which `  ===` underlines,
      // so `x` ends the list (CodeRabbit on #1820).
      expect(
        missingSpecParts(
          [START, "## Out of scope", "- > > a\n  >     code\nx\n  ~~~text\n## Testing\n  ~~~"].join("\n\n"),
        ),
      ).toEqual([]);
      expect(
        missingSpecParts([START, "## Out of scope", "- > a\n- b\n  ===\nx\n  ~~~text\n## Testing\n  ~~~"].join("\n\n")),
      ).toEqual([TESTING]);
      // ...while quoted paragraph text is continued lazily, and the item and its fence stay open.
      expect(
        missingSpecParts([START, "## Out of scope", "- > quoted text\nx\n  ~~~text\n## Testing\n  ~~~"].join("\n\n")),
      ).toEqual([]);
      // Four columns past its container a line is the paragraph's text, never a block start
      // (CodeRabbit on #1820): `# text` there is no heading, so `x` continues it and the fence is the item's.
      for (const deep of ["      # literal paragraph text", "      ***", "      <details>", "      >"])
        expect(
          missingSpecParts([START, "## Out of scope", `- item\n${deep}\nx\n  ~~~text\n## Testing\n  ~~~`].join("\n\n")),
          deep,
        ).toEqual([]);
      // After paragraph text it is a lazy continuation, and the item, with its fence, ends at `## Testing`.
      expect(
        missingSpecParts([START, "## Out of scope", "- item\n  text\ny", "  ```\n## Testing\n  ```"].join("\n\n")),
      ).toEqual([]);
    });
  });
});
