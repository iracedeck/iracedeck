import { describe, expect, it } from "vitest";

import { renderPartial } from "./testing.js";

/**
 * The settings window's Deprecated Keys card (#1813),
 * `partials/global-deprecation-badges.ejs`: one global checkbox for
 * `showDeprecationBadges` and the line that says what the badge means. Where
 * the page places it is held beside the page, in `iracing-actions`'
 * `settings-window-page.test.ts` (#1375).
 */
describe("global-deprecation-badges.ejs (#1813)", () => {
  it("renders one global checkbox for showDeprecationBadges, checked by default", () => {
    const html = renderPartial("global-deprecation-badges");

    // The setting defaults to on, so an absent value must render checked:
    // `default="true"`, the attribute the other default-on checkboxes carry.
    expect(html).toContain(
      '<sdpi-checkbox setting="showDeprecationBadges" label="Show deprecation badges" default="true" global></sdpi-checkbox>',
    );
    expect((html.match(/setting="/g) ?? []).length).toBe(1);
  });

  it("says what the badge means, in the approved words", () => {
    const text = renderPartial("global-deprecation-badges").replace(/\s+/g, " ");

    expect(text).toContain(
      "Keys and dials that are being replaced show a small badge in the top-right corner. They still work as before. Their Property Inspector says what replaces them.",
    );
  });

  it("is a collapsible accordion in the PI mode and a flat Deprecated Keys card in the settings window", () => {
    const pi = renderPartial("global-deprecation-badges");
    const win = renderPartial("global-deprecation-badges", { settingsWindow: true });

    expect(pi).toContain('<details class="ird-collapsible" data-accordion-id="Global Deprecated Keys"');
    expect(win).not.toContain("<details");
    expect(win).toContain('class="ird-sw-card"');
    expect(win).toContain("Deprecated Keys");
    expect(win).toContain('setting="showDeprecationBadges"');
  });
});
