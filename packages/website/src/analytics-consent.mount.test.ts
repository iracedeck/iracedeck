// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { CONSENT_STORAGE_KEY, mountAnalyticsConsent } from "./analytics-consent.js";

/**
 * The page as Starlight lays it out around the footer: the banner sits inside
 * the isolated `.main-pane`, beside the right-hand table of contents.
 */
const STARLIGHT_PAGE = `
  <div class="page">
    <div class="main-frame">
      <div class="lg:sl-flex">
        <aside class="right-sidebar-container"><div class="right-sidebar"></div></aside>
        <div class="main-pane" style="isolation: isolate">
          <main>
            <div class="content-panel"><div class="sl-container">
              <section class="analytics-banner" data-analytics-banner hidden>
                <p><span data-analytics-message>Count visits?</span></p>
                <button type="button" data-analytics-accept>Accept</button>
                <button type="button" data-analytics-decline>Decline</button>
              </section>
              <p class="sr-only" aria-live="polite" data-analytics-announcer></p>
            </div></div>
          </main>
        </div>
      </div>
    </div>
  </div>`;

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

describe("mountAnalyticsConsent on a Starlight page", () => {
  it("moves the banner out of the isolated main pane to the body, so no pane can cover its buttons", () => {
    document.body.innerHTML = STARLIGHT_PAGE;

    const banner = document.querySelector<HTMLElement>("[data-analytics-banner]");

    expect(banner?.closest(".main-pane")).not.toBeNull();

    mountAnalyticsConsent(document, window);

    expect(banner?.parentElement).toBe(document.body);
    expect(banner?.closest(".main-pane")).toBeNull();
    // No answer yet, so the banner shows, in its new place.
    expect(banner?.hidden).toBe(false);
  });

  it("moves it for a returning visitor too, before any Analytics choice link can open it", () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({ choice: "declined", at: new Date().toISOString() }));
    document.body.innerHTML = STARLIGHT_PAGE;

    mountAnalyticsConsent(document, window);

    const banner = document.querySelector<HTMLElement>("[data-analytics-banner]");

    expect(banner?.parentElement).toBe(document.body);
    expect(banner?.hidden).toBe(true);
  });
});
