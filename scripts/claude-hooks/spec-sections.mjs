/**
 * The spec-heading grammar the spec-commit rule in `rules-bash.mjs` reads a
 * committed spec with (#1193, #1391): the header block, and the Out of scope,
 * Testing/Verification and Sim boundary (#2077) sections as headings that ARE
 * the section. Pure;
 * the rule and its accepted spellings are documented in
 * `.claude/rules/spec-sections.md` (#1659).
 */

/**
 * What a spec must carry beyond its header block (#1193). Measured over all
 * 106 specs: since the #621 policy, "Out of scope" fell from 50 % to 17 % and
 * a Testing/Verification section from 88 % to 70 % — because no rule had ever
 * named either. The only surviving prescription was a pre-#621 template in a
 * planning agent's definition (retired in #1520) that had produced zero specs.
 *
 * The spellings are the ones ALREADY in the corpus, deliberately: the house
 * style has never been uniform, and forcing one would rewrite 45 compliant
 * specs' habits for nothing. Matched against section headings plus the bold
 * pseudo-headings the specs use, never against body prose — a passing mention
 * of a test is not a test plan.
 *
 * A heading counts only when it IS the section (#1391): an accepted name,
 * after an optional number (`5. Testing`), with at most a qualifier after it
 * (`Testing (TDD)`, `Verification — results`, `Unit tests, one per rule`) or a
 * second name joined to it (`Testing & verification`, `Code and tests`,
 * `Out of scope / non-goals`). Until then a section passed when ANY heading
 * merely contained the word, the spec's own title included, so `# The
 * Background Test plays a frame` satisfied the Testing check by itself.
 * Measured over the 183 specs carrying the header block (2026-11-04): the
 * anchoring drops no Out-of-scope pass, and five Testing passes, every one a
 * heading about something else (`Test position`, `Amended after hardware
 * testing: …`, `The verification is the hard part, …`) in a spec that has no
 * Out of scope section either. The check is forward-only, so none of them is
 * re-read.
 *
 * `Sim boundary` (#2077) has one spelling: no spec had the section when it was
 * asked for, so there was no habit to accept.
 */
const SECTION_NAMES = {
  scope: [
    String.raw`out\s+of\s+scope`,
    String.raw`non-goals?`,
    String.raw`not\s+in\s+scope`,
    // `What this deliberately does not do`, and `What this change does not
    // cover`, `What we deliberately do not do`.
    String.raw`what\s+(?:this(?:\s+[\w-]+)?|it|we)\s+(?:deliberately\s+)?(?:does|do)\s+not\s+(?:do|cover|include|ship|change)`,
  ],
  testing: [
    String.raw`(?:(?:manual|unit|integration|build|regression|acceptance|end-to-end|e2e|hardware|device|sim|in-sim)\s+)?(?:tests?|testing|verification)(?:\s+(?:plan|strategy|approach|steps|cases|matrix|checklist|results))?`,
    String.raw`verify`,
    // The PR template's own section name, and its past-tense forms.
    String.raw`how\s+to\s+(?:test|verify)`,
    String.raw`how\s+it\s+(?:is|was)\s+(?:tested|verified)`,
  ],
  boundary: [String.raw`sim\s+boundary`],
};

// `5. ` / `8.1 ` ahead of the name; a word or another section's name joined to
// it (`Code and tests`, `Out of scope and testing`), or a second name after
// it; then at most a parenthetical (one level of nesting), an issue reference
// and one tail — a dash, or a comma, colon, semicolon or full stop that ends
// the heading or is followed by a space. `Test position` and `test.ts is
// replaced` are not the section, so a bare word after the name is not either,
// beyond the closed list of nouns a test section is named with (`Test cases`,
// `Testing approach`). The punctuation tail is free on purpose: the corpus's
// real sections use it (`Unit tests, one per rule`, `Verification — results`),
// and a heading that OPENS with the section's name and a stop reads as that
// section to the spec's reader too.
const ANY_SECTION_NAME = `(?:${Object.values(SECTION_NAMES).flat().join("|")})`;
const SECTION_NUMBER = String.raw`(?:\d+(?:\.\d+)*\.?\s+)?`;
const SECTION_JOINER = String.raw`\s+(?:and|&|\/)\s+`;
const SECTION_TAIL = String.raw`(?:\s*\((?:[^()]|\([^()]*\))*\))?(?:\s+#\d+)?(?:\s*[—–]\s*\S.*|\s+-\s+\S.*|\s*[,:;.](?:\s+\S.*)?)?`;
const sectionHeading = (names) =>
  new RegExp(
    `^${SECTION_NUMBER}(?:(?:[\\w-]+|${ANY_SECTION_NAME})${SECTION_JOINER})?(?:${names.join("|")})(?:${SECTION_JOINER}${ANY_SECTION_NAME})?${SECTION_TAIL}$`,
    "i",
  );

const SPEC_SECTIONS = [
  { what: "an Out of scope section", re: sectionHeading(SECTION_NAMES.scope) },
  { what: "a Testing or Verification section", re: sectionHeading(SECTION_NAMES.testing) },
  { what: "a Sim boundary section", re: sectionHeading(SECTION_NAMES.boundary) },
];

/**
 * The `> **Issue:** … **Supersedes:** … **Superseded by:** …` block, read on
 * the spec without its fences and comments like the headings are (#1820): a
 * header shown only inside a fenced example is not the spec's own.
 */
const SPEC_HEADER = /^>\s*\*\*Issue:\*\*.*\*\*Supersedes:\*\*.*\*\*Superseded by:\*\*/m;

/** A line's leading spaces, its list markers (`- `, `1. `, `- 1. `) and what follows. */
const LINE_LEAD = /^( *)((?:(?:[-+*]|\d{1,9}[.)]) +)*)(.*)$/;
const LIST_MARKER = /(?:[-+*]|\d{1,9}[.)]) +/g;

/** An ATX heading's opening run, and a thematic break, read on a line past its indentation. */
const ATX_HEADING = /^#{1,6}(?:[ \t]|$)/;
const THEMATIC_BREAK = /^([-*_])(?: *\1){2,} *$/;
/** A setext heading's underline, read on a line past its indentation. */
const SETEXT_UNDERLINE = /^(?:=+|-+) *$/;

/**
 * The start of an HTML block that may interrupt a paragraph, CommonMark's
 * types 1 and 3 to 6 (type 2, a comment, is read as one where it opens): a
 * raw-text tag, `<?`, a declaration, CDATA, or a block-level tag. A tag of
 * any other name is type 7, which cannot interrupt one.
 */
const HTML_BLOCK_START =
  /^<(?:(?:pre|script|style|textarea)(?:[\s>]|$)|\?|![A-Za-z]|!\[CDATA\[|\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|\/?>|$))/i;

/**
 * Whether a line, past its indentation, interrupts a paragraph rather than
 * continuing it lazily: an ATX heading, a thematic break, a block quote or an
 * HTML block start (#1820 reviews: a list item kept open past `***`, `> …`
 * or `<details>` lent its column to a top-level fence, which then ended early
 * and let a heading inside it count). Fences, comments and list markers
 * interrupt too, and are handled where they are read.
 */
const interrupts = (rest) =>
  ATX_HEADING.test(rest) || THEMATIC_BREAK.test(rest) || rest.startsWith(">") || HTML_BLOCK_START.test(rest);

/** Whether `line` closes the open fence `block`: its character, at least its length, indented at most 3 past `container`. */
function closesFence(line, block, container) {
  const close = line.match(/^( *)(`{3,}|~{3,}) *$/);
  return !!close && close[2][0] === block.char && close[2].length >= block.length && close[1].length <= container + 3;
}

/**
 * A line's block quote markers, up to `limit` of them: `{ depth, inner }`,
 * how many it has and the text past them. Each marker is a `>` after up to
 * three spaces, with one optional space after it, as CommonMark reads one.
 */
function stripQuotes(text, limit = Infinity) {
  let depth = 0;
  let inner = text;
  for (let m; depth < limit && (m = inner.match(/^ {0,3}> ?/)); depth++) inner = inner.slice(m[0].length);
  return { depth, inner };
}

/**
 * The fence or comment a block quote line opens (`> ~~~`, `> > <!--`), as
 * `{ kind, char, length, depth }`, `depth` the quote it sits in, or null. A
 * comment closed on its own line opens nothing; the line is still dropped,
 * as an unquoted one is.
 */
function quotedBlock(rest) {
  const { depth, inner } = stripQuotes(rest);
  return withDepth(quotedOpener(inner), depth);
}

const withDepth = (block, depth) => (block ? { ...block, depth } : null);

function quotedOpener(inner) {
  const fence = inner.match(/^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/);
  if (fence) {
    const run = fence[1] ?? fence[2];
    return { kind: "fence", char: run[0], length: run.length };
  }
  if (/^ {0,3}<!--/.test(inner)) return /<!--(?:-?>|.*-->)/.test(inner) ? { kind: "closed" } : { kind: "comment" };
  return null;
}

/**
 * A line's indentation, list markers and the rest, as {@link LINE_LEAD}
 * splits it, except that a thematic break is never read as markers:
 * CommonMark tries a break first, so `* * *` and `- - -` are breaks, and
 * `- * * *` is one item holding a break (#1820 second read: read as markers,
 * a break opened phantom items whose column a top-level fence then took).
 */
function lineLead(line) {
  const [, indent, markers, rest] = line.match(LINE_LEAD);
  let at = 0;
  for (const marker of markers.match(LIST_MARKER) ?? []) {
    if (THEMATIC_BREAK.test(markers.slice(at) + rest)) break;
    at += marker.length;
  }
  return { indent, markers: markers.slice(0, at), rest: markers.slice(at) + rest };
}

/** Inline HTML: a closed comment, or an opening or closing tag. */
const INLINE_HTML = /<!--.*?-->|<\/?[A-Za-z][^<>]*>/g;

/**
 * A line with its tabs expanded as CommonMark reads indentation: each tab
 * advances to the next multiple of four columns, so `  \t` reaches column 4,
 * not 6 (#1820). Expanded on every tab, not only the leading ones, since a
 * tab past the indentation is whitespace to every pattern that reads it.
 */
function expandTabs(line) {
  let out = "";
  // Columns count characters, not UTF-16 units: an emoji is one column.
  let column = 0;
  for (const ch of line) {
    const width = ch === "\t" ? 4 - (column % 4) : 1;
    out += ch === "\t" ? " ".repeat(width) : ch;
    column += width;
  }
  return out;
}

/**
 * The spec's lines without the ones no heading can come from, as CommonMark
 * reads them: a fenced code block, from its opening run of backticks or tildes
 * to a closing run of the same character, at least as long, with nothing after
 * it — or to the end of the spec when it never closes — and an HTML comment
 * block, which hides what it holds the same way, through the whole line that
 * closes it (`-->`, or the empty `<!-->` and `<!--->`). A backtick opener
 * carries no backtick in its info string (```` ```js``` is inline ```` is
 * prose). One pass, so whichever opens first wins: a fence inside a comment,
 * or a comment opener inside a fence, is just text.
 *
 * Indentation is judged against the container, which a regex cannot track
 * (#1391, CodeRabbit on PR #1610): an opener or closer is indented at most
 * three spaces past the column its container's content starts at — 0 at the
 * top level, or the column after the list marker of the item it sits in, on
 * the marker's own line (`- ```markdown`) or on a line indented to the item.
 * So a top-level `    ```` is indented code, not a fence, and inside a fence
 * opened at the top level a `    ```` is content, not its close. A fence or
 * comment opened in a list item ends with the item, closed or not.
 *
 * The list tracking is the minimum that needs: a stack of the open items'
 * content columns, outermost first, since a nested item ending leaves the
 * outer one open (#1820: with only the last item's column, a fence indented to
 * the outer item after a nested one was read as a top-level fence and
 * swallowed every heading after it). A list marker closes the items it is
 * indented less than and opens one per marker (`- 1. ` opens two). A line
 * indented less than an item's content closes that item when it follows a
 * blank line or anything but paragraph text, is a heading, opens a fence or
 * comment, or ends a block the item held; after paragraph text it is the
 * paragraph's lazy continuation and closes nothing. A line is judged against
 * the innermost item its indentation reaches.
 * Until #1391's reviews an unclosed fence, a closing line with an info string
 * (` ```js `) or the other fence character, a commented-out `## Testing`, the
 * text after a `-->` and a fence opened in a list item all left a heading the
 * spec does not render.
 */
function withoutInertBlocks(text) {
  const kept = [];
  // The open fence or comment, with the content column of the list item it
  // sits in (0 at the top level).
  let block = null;
  // The open list items' content columns, outermost first (#1820).
  const items = [];
  const closeItemsPast = (column) => {
    while (items.length && items.at(-1) > column) items.pop();
  };
  // Whether the line before was paragraph text, which a line indented less
  // than its item continues lazily instead of ending the item.
  let paragraph = false;
  // The block quote depth that paragraph was written at (#1820).
  let paragraphDepth = 0;
  for (const line of text.split("\n")) {
    const blank = /^\s*$/.test(line);
    const indentWidth = line.match(/^ */)[0].length;
    // A block inside a list item ends with the item, closed or not: a line
    // indented less than the item's content is no part of it, since neither
    // fenced code nor an HTML block continues lazily (CodeRabbit on PR #1610).
    // Checked first, so a quoted block a list item holds ends with it too.
    if (block && block.container > 0 && !blank && indentWidth < block.container) {
      block = null;
      closeItemsPast(indentWidth);
    }
    // A fence or comment opened inside a block quote (CodeRabbit on #1820: a
    // header shown only in `> ~~~` once counted) runs while the lines stay in
    // that quote, at the depth it opened at: neither continues lazily, so a
    // line with fewer `>` ends the quote it sat in, and the block with it, and
    // is then read afresh (`> > ~~~` … `> **Issue:**` is the outer quote's).
    if (block?.quoted) {
      const { depth, inner } = stripQuotes(line.slice(block.container), block.depth);
      if (depth === block.depth) {
        if (block.kind === "comment" ? inner.includes("-->") : closesFence(inner, block, 0)) block = null;
        paragraph = false;
        continue;
      }
      block = null;
    }
    if (block?.kind === "comment") {
      if (line.includes("-->")) block = null;
      paragraph = false;
    } else if (block) {
      if (closesFence(line, block, block.container)) block = null;
      paragraph = false;
    } else {
      const { indent, markers, rest } = lineLead(line);
      if (markers) {
        closeItemsPast(indent.length);
        let column = indent.length;
        for (const marker of markers.match(LIST_MARKER)) items.push((column += marker.length));
      } else if (
        !blank &&
        indent.length < (items.at(-1) ?? 0) &&
        // Four columns past the item it reaches, a line is a paragraph's text, never a block start.
        (!paragraph || (indent.length - (items.findLast((c) => c <= indent.length) ?? 0) <= 3 && interrupts(rest)))
      )
        closeItemsPast(indent.length);
      const container = markers ? items.at(-1) : (items.findLast((c) => c <= indent.length) ?? 0);
      const relative = markers ? 0 : indent.length - container;
      const opener = relative <= 3 ? rest.match(/^(`{3,})[^`]*$|^(~{3,})/) : null;
      const comment = !opener && relative <= 3 && rest.startsWith("<!--");
      const quoted = !opener && !comment && relative <= 3 && rest.startsWith(">") ? quotedBlock(rest) : null;
      if (quoted) {
        // A fence or comment opening inside a block quote: dropped from here on, as above.
        closeItemsPast(container);
        if (quoted.kind !== "closed") block = { ...quoted, container, quoted: true };
      } else if (opener || comment) {
        // Neither continues a paragraph lazily, so the items it is not indented to are closed.
        closeItemsPast(container);
        if (opener) {
          const run = opener[1] ?? opener[2];
          block = { kind: "fence", char: run[0], length: run.length, container };
        } else if (!/^<!--(?:-?>|.*-->)/.test(rest)) block = { kind: "comment", container };
      } else kept.push(line);
      // Indented code, past four columns, is not a paragraph unless it continues
      // one, and nor is an empty list item. Past four columns a line continues
      // the paragraph whatever it holds, since nothing indented that far starts
      // a block (CodeRabbit on #1820: `      # text` was read as a heading).
      // A block quote line is judged by what follows its `>` markers (CodeRabbit
      // on #1820: `> # Title` holds a heading, not a paragraph to continue),
      // and an empty one (`>`, `> >`) holds none (#1820 second read).
      // A paragraph belongs to the quote depth it was written at (CodeRabbit on
      // #1820): a line in another quote starts its own, so `> ===` under an
      // item's text is a paragraph in a new quote, not an underline, and
      // `>     code` there is code, not a continuation of the item's text.
      const quote = relative <= 3 && rest.startsWith(">") ? stripQuotes(rest) : { depth: 0, inner: rest };
      const body = quote.inner.trimStart();
      const sameQuote = paragraph && quote.depth === paragraphDepth;
      const deep = quote.depth > 0 ? /^ {4}/.test(quote.inner) : relative > 3;
      const wasParagraph = paragraph;
      paragraph =
        /\S/.test(body) &&
        !opener &&
        !comment &&
        !quoted &&
        (deep
          ? // Indented code cannot interrupt a paragraph, so a deep line continues one
            // at its depth or deeper, its missing markers lazily omitted
            // (CodeRabbit on #1820: `- > > a` / `  >     code`), but starts none.
            quote.depth > 0
            ? paragraph && quote.depth <= paragraphDepth
            : paragraph
          : !ATX_HEADING.test(body) &&
            !THEMATIC_BREAK.test(body) &&
            !HTML_BLOCK_START.test(body) &&
            // A setext underline under paragraph text makes it a heading, which leaves no
            // paragraph either, but only where it is not lazy: indented to the innermost
            // item, since an underline cannot be a lazy line, and below that it is the
            // paragraph's text (#1820 second read, an overruled decline); and only in
            // the paragraph's own quote.
            !(sameQuote && !markers && indent.length >= (items.at(-1) ?? 0) && SETEXT_UNDERLINE.test(body)));
      // A line with fewer quote markers that continues a quoted paragraph is
      // that paragraph's lazy text, so the paragraph keeps its depth; a list
      // marker starts a paragraph of its own, at its own depth (CodeRabbit on
      // #1820: `- > a` / `- b` / `  ===` underlines `b`).
      if (!(paragraph && wasParagraph && !markers && quote.depth < paragraphDepth)) paragraphDepth = quote.depth;
    }
  }
  return kept.join("\n");
}

/**
 * A heading's name: its text without inline HTML (`## Testing <!-- TODO -->`,
 * an `<a id>` anchor) and without emphasis wrapping the whole of it
 * (`**Testing**`, `***Testing***`).
 */
function headingName(text) {
  let name = text.replace(INLINE_HTML, "").trim();
  for (let was; was !== name;) {
    was = name;
    name = name.replace(/^(\*\*|__|\*|_)(.+)\1$/, "$2").trim();
  }
  return name;
}

/**
 * Section headings — levels 2 to 6, indented up to three spaces — plus the
 * lines the specs make headings of by bolding the WHOLE line (`**Manual
 * verification**`, optionally with a trailing colon). The level-1 heading is
 * the spec's title, never one of its sections, so it is left out (#1391): no
 * spec in the corpus puts a section at level 1. Code fences and comments are
 * dropped first, since a `# verify the build` comment in a bash block is not a
 * heading. A paragraph that merely OPENS in bold is body prose, and does not
 * count: the one post-policy spec that passed on such a line (`**Tests assert
 * structure, not pixels.**`, inside #1145's Decisions) has no test section,
 * and is already in HEAD, so it is never re-checked. An ATX closing run
 * (`## Testing ##`) is markup, not the name. Setext headings (a line
 * underlined with `---`) are not read: no spec uses them. Inline HTML is
 * stripped from a bold line as from an ATX heading (#1820), so `**Testing**
 * <!-- TODO -->` is the section as `## Testing <!-- TODO -->` is; the line
 * must still open with the bold run, since one opening with a tag may be an
 * HTML block, which renders no markdown.
 */
function specHeadings(body) {
  return [
    ...[...body.matchAll(/^ {0,3}#{2,6}[ \t]+(.+)$/gm)].map((m) => m[1].replace(/\s+#+\s*$/, "")),
    ...[...body.matchAll(/^\*\*.*$/gm)]
      .map((m) => m[0].replace(INLINE_HTML, "").match(/^\*\*([^*\n]+?)\*\*[:.]?\s*$/)?.[1])
      .filter((name) => name !== undefined),
  ].map(headingName);
}

/**
 * The spec as the checks read it: line endings as CommonMark has them (CRLF
 * and a bare CR end a line, and U+2028 / U+2029 do not, though a JavaScript
 * `^` would start a line there), tabs expanded to their tab stops, and the
 * fences and comments dropped.
 */
function specBody(text) {
  const normalised = text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u2028\u2029]/g, " ")
    .split("\n")
    .map(expandTabs)
    .join("\n");
  return withoutInertBlocks(normalised);
}

/** What a committed spec is missing, in the order a reader would fix it. */
export function missingSpecParts(text) {
  const missing = [];
  const body = specBody(text);
  if (!SPEC_HEADER.test(body)) missing.push("the header block (Issue · Supersedes · Superseded by)");
  const heads = specHeadings(body);
  for (const s of SPEC_SECTIONS) if (!heads.some((h) => s.re.test(h))) missing.push(s.what);
  return missing;
}

/** A spec is named for its issue; the date and the topic around it are free. */
export const specExistsFor = (files, issue) => files.some((f) => new RegExp(`-issue-${issue}-`).test(f));
