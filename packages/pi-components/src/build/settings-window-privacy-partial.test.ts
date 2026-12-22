import ejs from "ejs";
import path from "node:path";
import url from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Renders the REAL `partials/settings-window-privacy.ejs` (#1814), a pane page
 * like Getting Started: the website's Privacy page, rendered offline from the
 * committed `privacy.json`. The committed artifact itself is rendered through
 * it in `iracing-actions`' `src/pi-templates/template-data.test.ts`.
 */
const partialsDir = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../../partials");

const FIXTURE = {
  _meta: { generatedFrom: "…", generatedBy: "…", note: "…" },
  sections: [
    {
      title: "Who is responsible",
      blocks: [{ type: "paragraph", html: "Email <strong>the maintainer</strong> &amp; ask." }],
    },
    {
      title: "Your choices",
      blocks: [
        { type: "list", items: ["<strong>Opt out</strong> any time."] },
        { type: "action", id: "open-usage-data-settings" },
      ],
    },
  ],
};

/** Stands in for the compile plugin's `require`, which only resolves `data/*.json`. */
function render(data: unknown = FIXTURE): string {
  return ejs.render(
    "<%- include('settings-window-privacy') %>",
    {
      require: (spec: string) => {
        if (spec !== "./data/privacy.json") throw new Error(`unexpected require: ${spec}`);

        return data;
      },
    },
    { views: [partialsDir], filename: path.join(partialsDir, "_test.ejs") },
  );
}

describe("settings-window-privacy.ejs", () => {
  it("renders every section, in the order the page authors them", () => {
    const html = render();

    expect(html.match(/<section class="sw-gs-section">/g)).toHaveLength(2);
    expect(html.indexOf("Who is responsible")).toBeLessThan(html.indexOf("Your choices"));
  });

  it("emits the generator's escaped prose raw, so it is not escaped twice", () => {
    const html = render();

    expect(html).toContain('<p class="sw-gs-p">Email <strong>the maintainer</strong> &amp; ask.</p>');
    expect(html).toContain("<li><strong>Opt out</strong> any time.</li>");
  });

  it("renders a subheading inside its section, escaped", () => {
    const html = render({ sections: [{ title: "S", blocks: [{ type: "subheading", text: "This & that" }] }] });

    expect(html).toContain('<h4 class="sw-gs-subtitle">This &amp; that</h4>');
  });

  it("jumps to the General tab's Usage data card rather than binding the toggle a second time", () => {
    const html = render();

    expect(html).toContain(
      '<button class="sw-gs-jump" type="button" data-jump="general" data-jump-to="usage-data">Open the Usage data settings</button>',
    );
    expect(html).not.toContain('setting="usageDataEnabled"');
  });

  it("never reaches the website for its content", () => {
    const html = render();

    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("fetch(");
  });

  it("fails the build on an action id nothing renders, naming this page's files", () => {
    const rogue = { sections: [{ title: "S", blocks: [{ type: "action", id: "not-a-real-control" }] }] };

    expect(() => render(rogue)).toThrow(
      /privacy\.json has an unknown action id "not-a-real-control"\. Add it to ACTIONS in settings-window-privacy\.ejs, or remove the marker from privacy\.md/,
    );
  });
});
