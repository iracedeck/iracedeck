import { describe, expect, it } from "vitest";

import {
  buildPanePageData,
  GETTING_STARTED_PAGE,
  PANE_PAGES,
  panePage,
  PRIVACY_PAGE,
  serializePanePageData,
} from "./pane-page-data.mjs";

const page = (body) => `---\ntitle: First Steps\ndescription: x\n---\n\n${body}`;

describe("buildPanePageData", () => {
  it("renders prose to escaped HTML", () => {
    const data = buildPanePageData(GETTING_STARTED_PAGE, page("## S\n\nIt is **off** by default & quiet.\n"));

    expect(data.sections[0].blocks[0]).toEqual({
      type: "paragraph",
      html: "It is <strong>off</strong> by default &amp; quiet.",
    });
  });

  it("renders list items the same way", () => {
    const data = buildPanePageData(GETTING_STARTED_PAGE, page("## S\n\n- **Fuel Service** — sets `fuel`\n"));

    expect(data.sections[0].blocks[0].items[0]).toContain("<strong>Fuel Service</strong>");
    expect(data.sections[0].blocks[0].items[0]).toContain("<code>fuel</code>");
  });

  it("rebases a site-absolute link onto the website, so the window can open it", () => {
    const data = buildPanePageData(GETTING_STARTED_PAGE, page("## S\n\nSee [docs](/docs/).\n"));

    expect(data.sections[0].blocks[0].html).toContain('href="https://iracedeck.com/docs/"');
  });

  it("passes a subheading through as plain text, which the partial escapes", () => {
    const data = buildPanePageData(PRIVACY_PAGE, "## S\n\n### This & that\n\nText.\n");

    expect(data.sections[0].blocks[0]).toEqual({ type: "subheading", text: "This & that" });
  });

  it("passes an action block through as its id alone", () => {
    const data = buildPanePageData(
      GETTING_STARTED_PAGE,
      page("## S\n\nProse.\n\n<!-- ird:action open-profiles-tab -->\n"),
    );

    // What the id renders as — and whether it renders at all, since the
    // Profiles control exists only where the `profiles` flag is on — is the
    // pane's business. The artifact carries the id and nothing else.
    expect(data.sections[0].blocks[1]).toEqual({ type: "action", id: "open-profiles-tab" });
  });

  it("names the page and the section when a link target is refused", () => {
    expect(() =>
      buildPanePageData(GETTING_STARTED_PAGE, page("## Where to go next\n\nSee [x](mailto:a@b.c).\n")),
    ).toThrow(/getting started \/ Where to go next/);
  });

  it("names the page's file when a line is refused", () => {
    expect(() => buildPanePageData(GETTING_STARTED_PAGE, page("## S\n\n> quoted\n"))).toThrow(/^first-steps\.md line/);
  });

  it("records where it came from and how to regenerate it", () => {
    const data = buildPanePageData(GETTING_STARTED_PAGE, page("## S\n\nText.\n"));

    expect(data._meta.generatedFrom).toBe(GETTING_STARTED_PAGE.sourcePath);
    expect(data._meta.generatedBy).toBe("pnpm generate:getting-started-data");
  });

  it("names the Privacy page and its own command for the Privacy artifact", () => {
    const data = buildPanePageData(
      PRIVACY_PAGE,
      page("## Your choices\n\nIt is off.\n\n<!-- ird:action open-usage-data-settings -->\n"),
    );

    expect(data._meta).toMatchObject({
      generatedFrom: "packages/website/src/content/docs/privacy.md",
      generatedBy: "pnpm generate:privacy-data",
    });
    expect(data.sections[0].blocks[1]).toEqual({ type: "action", id: "open-usage-data-settings" });
    expect(() => buildPanePageData(PRIVACY_PAGE, page("## S\n\n> quoted\n"))).toThrow(/^privacy\.md line/);
    expect(() => buildPanePageData(PRIVACY_PAGE, page("## Who\n\nMail [me](mailto:a@b.c).\n"))).toThrow(
      /^privacy \/ Who: /,
    );
  });
});

describe("serializePanePageData", () => {
  it("ends with a newline, so the committed file compares byte-for-byte", () => {
    expect(serializePanePageData({ _meta: {}, sections: [] })).toBe('{\n  "_meta": {},\n  "sections": []\n}\n');
  });
});

describe("PANE_PAGES", () => {
  it("gives every page a distinct id, source and output", () => {
    for (const key of ["id", "sourcePath", "dataPath", "generateCommand"]) {
      const values = PANE_PAGES.map((candidate) => candidate[key]);

      expect(new Set(values).size, `two pages share a ${key}`).toBe(values.length);
    }
  });

  it("writes every artifact beside the others, where the partials read them", () => {
    for (const candidate of PANE_PAGES) {
      expect(candidate.dataPath).toMatch(/^packages\/iracing-actions\/src\/actions\/data\/[a-z][a-z0-9-]*\.json$/);
      expect(candidate.sourcePath).toMatch(/^packages\/website\/src\/content\/docs\/.+\.md$/);
    }
  });
});

describe("panePage", () => {
  it("finds a page by its id", () => {
    expect(panePage("getting-started")).toBe(GETTING_STARTED_PAGE);
  });

  it("names the known pages when the id is unknown", () => {
    expect(panePage("privacy")).toBe(PRIVACY_PAGE);
    expect(() => panePage("nope")).toThrow(/Unknown pane page "nope"\. Known: getting-started, privacy\./);
  });
});
