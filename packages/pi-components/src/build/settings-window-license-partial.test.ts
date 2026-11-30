import ejs from "ejs";
import path from "node:path";
import url from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Renders the REAL `partials/settings-window-license.ejs` against a fixture.
 *
 * The License pane (#1815) shows the `LICENSE` and `THIRD-PARTY-LICENSES.md`
 * the plugin ships. Its artifact carries two kinds of field that must be
 * emitted two ways: verbatim `text` (escaped by the partial) and pre-escaped
 * `html` (emitted raw). Swapping them either breaks markup or lets a license
 * text inject it, so both directions are pinned here. That the real files
 * render whole and exact is held in `iracing-actions`'
 * `src/pi-templates/template-data.test.ts`, which builds the data from them.
 */
const partialsDir = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../../partials");

const FIXTURE = {
  _meta: { generatedFrom: "…", generatedBy: "…", note: "…" },
  license: { text: 'Example License\n\n1. Use it "as is" & <script>alert(1)</script>\n- not a list' },
  notices: [
    { type: "heading", level: 3, html: "Third-Party Licenses" },
    { type: "paragraph", html: "See the <code>LICENSE</code> file and <strong>this</strong>." },
    {
      type: "table",
      head: ["Component", "License"],
      rows: [
        ['<a href="https://example.test/a">Alpha</a>', "MIT"],
        ["Beta", "ISC"],
      ],
    },
    { type: "heading", level: 4, html: "Alpha" },
    { type: "pre", text: "Copyright Alpha <alpha@example.test>\n<script>alert(2)</script>" },
  ],
};

/** Stands in for the compile plugin's `require`, which only resolves `data/*.json`. */
function render(data: unknown = FIXTURE): string {
  return ejs.render(
    "<%- include('settings-window-license') %>",
    { require: () => data },
    { views: [partialsDir], filename: path.join(partialsDir, "_test.ejs") },
  );
}

/** Every `<pre>` element's raw inner HTML, in document order. */
function preBlocks(html: string): string[] {
  return [...html.matchAll(/<pre\b[^>]*>([\s\S]*?)<\/pre>/g)].map((m) => m[1]!);
}

describe("settings-window-license.ejs", () => {
  it("heads the pane with its h2 and a one-line sub", () => {
    const html = render();

    expect(html).toMatch(/^\s*<h2>License<\/h2>\s*<p class="sw-sub">[^<]+<\/p>/);
  });

  describe("the LICENSE block", () => {
    it("is the first pre block, escaped, with a leading newline the HTML parser drops", () => {
      const [license] = preBlocks(render());

      expect(license).toBe(
        "\nExample License\n\n1. Use it &#34;as is&#34; &amp; &lt;script&gt;alert(1)&lt;/script&gt;\n- not a list",
      );
    });

    it("never reaches the page as markup", () => {
      expect(render()).not.toContain("<script>alert(1)");
    });
  });

  describe("the notices", () => {
    it("renders headings at the level the data gives", () => {
      const html = render();

      expect(html).toContain('<h3 class="sw-lic-h3">Third-Party Licenses</h3>');
      expect(html).toContain('<h4 class="sw-lic-h4">Alpha</h4>');
      expect(html.indexOf("<h3")).toBeLessThan(html.indexOf("<h4"));
    });

    it("emits paragraph html raw, so the generator's escaping is not applied twice", () => {
      expect(render()).toContain(
        '<p class="sw-lic-p">See the <code>LICENSE</code> file and <strong>this</strong>.</p>',
      );
    });

    it("renders the table with a head row and one body row per data row, cells raw", () => {
      const html = render();
      const table = /<table class="sw-lic-table">([\s\S]*?)<\/table>/.exec(html)?.[1] ?? "";
      const head = /<thead>([\s\S]*?)<\/thead>/.exec(table)?.[1] ?? "";
      const body = /<tbody>([\s\S]*?)<\/tbody>/.exec(table)?.[1] ?? "";

      expect([...head.matchAll(/<th>([\s\S]*?)<\/th>/g)].map((m) => m[1])).toEqual(["Component", "License"]);
      expect(body.match(/<tr>/g)).toHaveLength(2);
      expect(body).toContain('<td><a href="https://example.test/a">Alpha</a></td>');
      expect(body).toContain("<td>ISC</td>");
    });

    it("escapes a pre block's text, so a license text can never inject markup", () => {
      const [, notice] = preBlocks(render());

      expect(notice).toBe("\nCopyright Alpha &lt;alpha@example.test&gt;\n&lt;script&gt;alert(2)&lt;/script&gt;");
      expect(render()).not.toContain("<script>alert(2)");
    });

    it("keeps the blocks in the order the data gives them", () => {
      const html = render();
      const order = ["Third-Party Licenses", "See the", "sw-lic-table", "sw-lic-h4", "Copyright Alpha"].map((s) =>
        html.indexOf(s),
      );

      expect(order.every((at) => at >= 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    });
  });

  it("wraps every pre block and the table in a horizontal-scroll wrapper", () => {
    const html = render();
    // Focusable, so a keyboard can scroll the block sideways too.
    const wrapped = /<div class="sw-lic-scroll" tabindex="0">\s*<(pre|table)\b/g;

    expect(html.match(/<pre\b/g)).toHaveLength(2);
    expect(html.match(/<table\b/g)).toHaveLength(1);
    expect([...html.matchAll(wrapped)].map((m) => m[1])).toEqual(["pre", "table", "pre"]);
  });

  it("never reaches the network for its content", () => {
    const html = render();

    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("fetch(");
  });

  describe("data the generator could not have written fails the build", () => {
    // The generator always writes the license and the notices; anything else
    // means the pipeline broke, and a pane quietly missing a notice would be the
    // pane disagreeing with the shipped files.
    it.each([
      ["no LICENSE text", { ...FIXTURE, license: { text: "  \n" } }, /carries no LICENSE text/],
      ["no license at all", { notices: FIXTURE.notices }, /carries no LICENSE text/],
      ["no notices", { ...FIXTURE, notices: [] }, /carries no third-party notices/],
      ["notices that are not a list", { ...FIXTURE, notices: "x" }, /carries no third-party notices/],
      [
        "an unknown block type",
        { ...FIXTURE, notices: [{ type: "list", items: [] }] },
        /unknown block type "list" \(notice block 0\)/,
      ],
      [
        "a heading level it does not render",
        { ...FIXTURE, notices: [{ type: "heading", level: 2, html: "X" }] },
        /heading at level 2/,
      ],
      [
        "a table row that is not a list of cells",
        { ...FIXTURE, notices: [{ type: "table", head: ["A"], rows: [["a"], "b"] }] },
        /table whose head or rows/,
      ],
      ["a pre block without text", { ...FIXTURE, notices: [{ type: "pre" }] }, /pre block with no text/],
    ])("on %s", (_name, data, message) => {
      expect(() => render(data)).toThrow(message);
    });

    it("names the command that regenerates the data", () => {
      expect(() => render({ ...FIXTURE, notices: [] })).toThrow(/pnpm generate:license-data/);
    });
  });
});
