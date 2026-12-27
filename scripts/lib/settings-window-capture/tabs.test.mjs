import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { parseNavPanes, SETTINGS_WINDOW_TABS } from "./tabs.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const builtPage = join(
  repoRoot,
  "packages",
  "iracing-plugin-stream-deck",
  "com.iracedeck.sd.core.sdPlugin",
  "ui",
  "settings-window.html",
);

describe("SETTINGS_WINDOW_TABS", () => {
  it("names a distinct screenshot file per tab", () => {
    const files = SETTINGS_WINDOW_TABS.map((tab) => tab.file);

    expect(new Set(files).size).toBe(files.length);
    expect(files.every((file) => file.endsWith(".png"))).toBe(true);
  });

  // Whether each tab has its screenshot is `capture-manifest.test.mjs`'s to say
  // (#1536): a tab added in a branch is pending until the next stable release
  // captures it, since no branch commits a screenshot.
});

describe("parseNavPanes", () => {
  it("reads the pane ids out of nav markup", () => {
    const html = `
      <button class="sw-nav-item active" data-pane="general" type="button">General</button>
      <button class="sw-nav-item" data-pane="bindings" type="button">Key Bindings</button>
    `;

    expect(parseNavPanes(html)).toEqual(["general", "bindings"]);
  });

  it("ignores buttons that are not nav items", () => {
    const html = `<button class="sw-other" data-pane="nope">x</button>`;

    expect(parseNavPanes(html)).toEqual([]);
  });
});

// The freshness guard (#1010): screenshots cannot be diffed reliably across
// machines, so what CI can enforce is that the documented tab list still
// matches the page. Add or rename a tab and this fails, which is the prompt to
// list it here and write its section; the next stable release captures it.

describe("the first-run deep link's target", () => {
  it("still exists in the tab list", () => {
    // `@iracedeck/settings`' GETTING_STARTED_PANE is this literal, and the page's own
    // handler is a fail-soft (`if (document.getElementById("pane-" + wanted))`),
    // so a rename would silently land the first-run window on General instead.
    // This list is already pinned against the built page, so failing here or
    // there catches a rename wherever it is made.
    expect(SETTINGS_WINDOW_TABS.map((tab) => tab.pane)).toContain("getting-started");
  });
});

describe("the Privacy pane's place (#1814)", () => {
  it("is listed once, right before Support iRaceDeck, which stays last", () => {
    // `@iracedeck/app-constants`' PRIVACY_PANE is this literal and the page's
    // jumps to it are fail-soft, like the first-run link above.
    const panes = SETTINGS_WINDOW_TABS.map((tab) => tab.pane);

    expect(panes.filter((pane) => pane === "privacy")).toHaveLength(1);
    expect(panes.indexOf("support")).toBe(panes.indexOf("privacy") + 1);
    expect(panes.at(-1)).toBe("support");
    expect(SETTINGS_WINDOW_TABS.find((tab) => tab.pane === "privacy")).toEqual({
      pane: "privacy",
      label: "Privacy",
      file: "privacy.png",
      elgatoOnly: false,
    });
  });
});

describe("the built Settings window page", () => {
  it("has exactly the tabs the docs document, in the same order", () => {
    if (!existsSync(builtPage)) {
      // The plugin has not been built in this checkout; nothing to compare
      // against. The capture harness itself refuses to run in that state, and
      // so does the run that follows CI's full build (`ci-test.yml`, #2089).
      expect(process.env.IRACEDECK_FULL_BUILD, `${builtPage} is missing after a full build`).toBeUndefined();

      return;
    }

    expect(parseNavPanes(readFileSync(builtPage, "utf-8"))).toEqual(SETTINGS_WINDOW_TABS.map((tab) => tab.pane));
  });
});
