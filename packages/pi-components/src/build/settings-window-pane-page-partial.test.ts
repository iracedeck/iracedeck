import { describe, expect, it } from "vitest";

import { renderPartial } from "./testing.js";

/**
 * The shared body of the Settings window's pane pages (#1061, #1814),
 * `partials/settings-window-pane-page.ejs`, rendered directly. Each page's own
 * partial is tested beside it with its artifact and its ACTIONS; what is pinned
 * here is the layout and the build failure they share.
 */
const page = (blocks: unknown[]) => ({ sections: [{ title: "Title", blocks }] });

const render = (data: unknown, actions: Record<string, string>) =>
  renderPartial("settings-window-pane-page", {
    page: data,
    actions,
    artifact: "demo.json",
    partial: "settings-window-demo.ejs",
    source: "demo.md",
  });

describe("settings-window-pane-page.ejs", () => {
  it("lays out a section's paragraphs, lists and controls in order", () => {
    const html = render(
      page([
        { type: "paragraph", html: "First." },
        { type: "list", items: ["One", "Two"] },
        { type: "action", id: "go" },
      ]),
      { go: '<button data-jump="general">Go</button>' },
    );

    expect(html).toContain('<h3 class="sw-gs-title">Title</h3>');
    expect(html.indexOf("First.")).toBeLessThan(html.indexOf("<li>One</li>"));
    expect(html.indexOf("<li>Two</li>")).toBeLessThan(html.indexOf('<div class="sw-gs-control">'));
    expect(html).toContain('<div class="sw-gs-control"><button data-jump="general">Go</button></div>');
  });

  it("escapes a section title, which is plain text", () => {
    expect(render({ sections: [{ title: "A <b> & c", blocks: [] }] }, {})).toContain("A &lt;b&gt; &amp; c");
  });

  it("renders nothing, not even an empty wrapper, for a control this platform lacks", () => {
    const html = render(page([{ type: "action", id: "elgato-only" }]), { "elgato-only": "" });

    expect(html).not.toContain("sw-gs-control");
  });

  it("names the calling page's files when an action id is unknown", () => {
    expect(() => render(page([{ type: "action", id: "nope" }]), {})).toThrow(
      'demo.json has an unknown action id "nope". Add it to ACTIONS in settings-window-demo.ejs, or remove the marker from demo.md and regenerate.',
    );
  });

  it("does not take an inherited property for an action", () => {
    // `id in ACTIONS` would accept these and render a function's source as text.
    for (const id of ["toString", "constructor", "hasOwnProperty"]) {
      expect(() => render(page([{ type: "action", id }]), {}), id).toThrow(/unknown action id/);
    }
  });

  it("renders an artifact with no sections as an empty page", () => {
    expect(render({}, {})).toContain('<div class="sw-gs">');
  });
});
