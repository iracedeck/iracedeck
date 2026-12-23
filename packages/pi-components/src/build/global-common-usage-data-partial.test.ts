import { PRIVACY_PANE, USAGE_DATA_ENABLED_KEY } from "@iracedeck/app-constants";
import { describe, expect, it } from "vitest";

import { renderPartial } from "./testing.js";

/**
 * The General tab's Usage data card (#1814, spec §6.2). Its checkbox writes
 * `usageDataEnabled`, a persisted global setting and the consent itself, so the
 * key is a contract with `GlobalSettingsSchema` that an `.ejs` file outside
 * every linter can only be held to here.
 */
const html = renderPartial("global-common-usage-data");
const text = html.replace(/\s+/g, " ");

describe("global-common-usage-data.ejs", () => {
  it("binds one global checkbox to the usage-data toggle", () => {
    expect(USAGE_DATA_ENABLED_KEY).toBe("usageDataEnabled");
    expect(html.split(`setting="${USAGE_DATA_ENABLED_KEY}"`).length - 1).toBe(1);
    expect(html).toContain(
      `<sdpi-checkbox setting="${USAGE_DATA_ENABLED_KEY}" label="Share usage data" global></sdpi-checkbox>`,
    );
  });

  it("carries no default, which would render the box ticked (the truthy-attribute trap)", () => {
    const checkbox = /<sdpi-checkbox[^>]*>/.exec(html)?.[0] ?? "";

    expect(checkbox).not.toContain("default");
  });

  it("never binds the plugin's own markers, which only the plugin stamps", () => {
    expect(html).not.toContain("_usageDataAskedVersion");
    expect(html).not.toContain("_usageDataConsentScope");
  });

  it("says what is shared and what never is", () => {
    expect(text).toContain(
      "Help shape iRaceDeck: a small daily summary of how you use it, and a short anonymous note about each session, sent with the daily summary. New versions may add to what's shared, within the limits on the Privacy page. No names, no iRacing account or session IDs, nothing you typed.",
    );
  });

  it("shows the plugin's view of it below the toggle", () => {
    expect(html.indexOf("<sdpi-checkbox")).toBeLessThan(html.indexOf("<ird-usage-data></ird-usage-data>"));
  });

  it("links to the Privacy pane through the page's own jump", () => {
    expect(html).toContain(
      `<button class="ird-usage-link" type="button" data-jump="${PRIVACY_PANE}">Read what is collected and why →</button>`,
    );
  });

  it("is the target of the Privacy pane's jump back", () => {
    expect(html).toContain('id="usage-data"');
  });

  it("emits items only, never an accordion of its own", () => {
    expect(html).not.toContain("<details");
    expect(html).not.toContain("ird-sw-card");
  });
});
