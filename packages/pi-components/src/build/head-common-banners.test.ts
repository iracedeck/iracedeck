// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SETTINGS_WINDOW_FLAG } from "../components/settings-window-context.js";

/**
 * The two banners `head-common.ejs` injects into every Property Inspector:
 * the `ird-warnings` strip (#610) at the top of the body and the
 * `ird-deprecation-notice` (#1813) directly after it. The partial's real
 * inline script runs here against a jsdom page, as a PI loads it (the page is
 * already parsed, so it injects at once rather than on DOMContentLoaded).
 */
const partialsDir = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../../partials");
const headCommon = readFileSync(path.join(partialsDir, "head-common.ejs"), "utf-8");

/** The partial's one inline script (the other two `<script>` tags load files). */
const inlineScript = /<script>([\s\S]*?)<\/script>/.exec(headCommon)?.[1] ?? "";

function runHeadCommon(): void {
  new Function(inlineScript)();
}

function bodyTags(): string[] {
  return [...document.body.children].map((el) => el.tagName.toLowerCase());
}

beforeEach(() => {
  document.body.replaceChildren();
  // The script's other hooks look these up; none is needed for the banners.
  (window as unknown as Record<string, unknown>).irdPoll = () => () => {};
});

afterEach(() => {
  const win = window as unknown as Record<string, unknown>;

  win[SETTINGS_WINDOW_FLAG] = undefined;
  win.irdPoll = undefined;
});

describe("head-common's banner injection", () => {
  it("finds the inline script", () => {
    expect(inlineScript).toContain("ird-deprecation-notice");
  });

  it("puts the deprecation notice directly after the warnings strip, at the top of the body", () => {
    document.body.innerHTML = "<div id='page'></div>";

    runHeadCommon();

    expect(bodyTags()).toEqual(["ird-warnings", "ird-deprecation-notice", "div"]);
    expect(document.querySelector("ird-deprecation-notice")?.hasAttribute("data-auto")).toBe(true);
  });

  it("injects each banner once when the script runs twice", () => {
    runHeadCommon();
    runHeadCommon();

    expect(document.querySelectorAll("ird-warnings[data-auto]")).toHaveLength(1);
    expect(document.querySelectorAll("ird-deprecation-notice")).toHaveLength(1);
  });

  it("follows a strip the page placed itself, as the settings window does (#1014)", () => {
    document.body.innerHTML = "<header></header><ird-warnings data-auto></ird-warnings><main></main>";

    runHeadCommon();

    expect(bodyTags()).toEqual(["header", "ird-warnings", "ird-deprecation-notice", "main"]);
  });

  it("injects no deprecation notice on the settings window", () => {
    (window as unknown as Record<string, unknown>)[SETTINGS_WINDOW_FLAG] = true;
    document.body.innerHTML = "<ird-warnings data-auto></ird-warnings>";

    runHeadCommon();

    expect(document.querySelector("ird-deprecation-notice")).toBeNull();
  });

  it("names the settings-window flag by the constant's value", () => {
    expect(inlineScript).toContain(`window.${SETTINGS_WINDOW_FLAG} === true`);
  });
});
