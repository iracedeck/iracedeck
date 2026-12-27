import { SETTINGS_WINDOW_HTML } from "@iracedeck/app-constants";
import ejs from "ejs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";
import { describe, expect, it } from "vitest";

import { buildLicenseDataFromSources } from "../../../../scripts/lib/license-data.mjs";
import { discoverPlugins } from "../../../../scripts/lib/plugin-config-shape.mjs";
import { readSupportPartialConstants } from "./support-partial-constants.js";
import { SETTINGS_WINDOW_REMOTE_IMAGES as ALLOWED_REMOTE_IMAGES } from "./testing.js";
import { findThirdPartyReferences, type ThirdPartyReference } from "./third-party-references.js";

/**
 * The Settings window runs no code from another site (#1303).
 *
 * The page holds a write connection to the user's settings. Until the Support
 * iRaceDeck tab nothing in it came from a third party, by habit; that tab
 * hotlinks one image, so the line is written down here: no `<script>`,
 * stylesheet, font, frame or media element names another origin, no inline
 * script holds another origin's address, an image may name one only when it is
 * on the allow-list below, and an anchor is the only other element that may
 * carry an absolute URL.
 *
 * Held in two places. The SOURCES (every partial, since any partial can be
 * included by the page) always run; the page's own source is `iracing-actions`'
 * and is scanned beside it, in `src/pi-templates/settings-window-page.test.ts`
 * (#1375), with the same scanner and the allow-list in `./testing.ts`. The BUILT pages are what actually
 * ships, and also cover whatever a build step injects: they run wherever a
 * build is present, and must be present in CI.
 *
 * A scan that finds nothing proves something only if the scanner would have
 * found it. `third-party-references.test.ts` is that positive control, and the
 * scanner's header says what it does not read.
 */
const partialsDir = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../../partials");
const repoRoot = path.resolve(partialsDir, "../../..");

/** The one partial that names an allowed image, and the constant it names it by. */
const SUPPORT_PARTIAL = "settings-window-support.ejs";
const IMAGE_CONSTANT = "SUPPORT_BUTTON_IMAGE_URL";

const partials = readdirSync(partialsDir)
  .filter((name) => name.endsWith(".ejs"))
  .sort();

/** One line per finding, so a failure names the element and the value. */
function lines(found: ThirdPartyReference[]): string[] {
  return found.map(({ where, value, why }) => `${where} ${value} (${why})`);
}

describe("the Settings window's sources", () => {
  const supportSource = readFileSync(path.join(partialsDir, SUPPORT_PARTIAL), "utf-8");

  it("finds the partials at all", () => {
    // Guards the scan below against an empty directory read passing it vacuously.
    expect(partials.length).toBeGreaterThanOrEqual(30);
    expect(partials).toContain(SUPPORT_PARTIAL);
    expect(partials).toContain("head-common.ejs");
  });

  it("names the support button's image by a constant that is on the allow-list", () => {
    // What licenses reading `<%= SUPPORT_BUTTON_IMAGE_URL %>` as an allowed
    // image in that partial's source: the expression is this one literal. The
    // reader throws unless the constant is declared exactly once.
    const declared = readSupportPartialConstants(supportSource, [IMAGE_CONSTANT]);

    expect(supportSource.split(IMAGE_CONSTANT)).toHaveLength(3);
    expect(ALLOWED_REMOTE_IMAGES).toContain(declared[IMAGE_CONSTANT]);
  });

  it("sees that image, so the exemption is doing something", () => {
    expect(lines(findThirdPartyReferences(supportSource, { allowedImages: ALLOWED_REMOTE_IMAGES }))).toEqual([
      `<img src> {{ejs:<%= ${IMAGE_CONSTANT} %>}} (unresolved)`,
    ]);
  });

  it.each(partials)("names no other origin in %s", (name) => {
    const found = findThirdPartyReferences(readFileSync(path.join(partialsDir, name), "utf-8"), {
      allowedImages: ALLOWED_REMOTE_IMAGES,
      // An EJS expression is exempt in the one file that declares it, where the
      // test above has read its value. Anywhere else it is an unknown.
      allowedImageExpressions: name === SUPPORT_PARTIAL ? [IMAGE_CONSTANT] : [],
    });

    expect(lines(found)).toEqual([]);
  });
});

/**
 * The License pane (#1815) is the one partial whose links come from data, not
 * from its source: the notices' table names every component's home page, and
 * the scan of the partial's source above cannot see them. Rendered from the
 * real `THIRD-PARTY-LICENSES.md` (the artifact is gitignored, so it is built
 * here), every one of those addresses must be an anchor, the only element
 * besides an allow-listed image that may carry an absolute URL.
 */
describe("the License pane's notices (#1815)", () => {
  // Whole-tree work runs once, at describe scope (testing.md, #1818).
  const html = ejs.render(
    "<%- include('settings-window-license') %>",
    { require: () => buildLicenseDataFromSources() },
    { views: [partialsDir], filename: path.join(partialsDir, "_test.ejs") },
  );
  const outsidePre = html.replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/g, "");
  const anchors = [...outsidePre.matchAll(/<a\s[^>]*href="(https?:\/\/[^"]+)"/g)].map((m) => m[1]!);

  it("links its components by anchors, at absolute addresses", () => {
    // Fewer than one per component means the table lost its links, and the
    // scan below would pass for want of anything to see.
    expect(anchors.length).toBeGreaterThanOrEqual(10);
  });

  it("carries no absolute URL in any element but an anchor", () => {
    expect(lines(findThirdPartyReferences(html, { allowedImages: ALLOWED_REMOTE_IMAGES }))).toEqual([]);
  });

  it("would be seen by the scan if those links were any other element", () => {
    // The positive control: the same markup with each anchor turned into a
    // `<link>` reports every address, so the empty scan above read them.
    const asLinks = html.replace(/<a\s/g, "<link ");

    expect(findThirdPartyReferences(asLinks).map(({ value }) => value)).toEqual(expect.arrayContaining(anchors));
  });
});

describe("the built Settings window pages", () => {
  const plugins = discoverPlugins(repoRoot);

  it("finds every plugin", () => {
    expect(plugins.length, "fewer plugins than deck ecosystems: discovery broke").toBeGreaterThanOrEqual(3);
  });

  describe.each(plugins)("$pkg", ({ pkg, folder }) => {
    const builtPage = path.join(repoRoot, "packages", pkg, folder, "ui", SETTINGS_WINDOW_HTML);

    it("loads nothing from another site but the allow-listed image", () => {
      if (!existsSync(builtPage)) {
        // The run that follows CI's full build (`ci-test.yml`, #2089) says so in
        // this variable: a page missing there is a moved path or a broken
        // discovery, and passing would hide it. Anywhere else the plugin has
        // not been built in this checkout; the source scan above still ran.
        expect(
          process.env.IRACEDECK_FULL_BUILD,
          `${builtPage} is missing after a full build: the page moved, or plugin discovery broke`,
        ).toBeUndefined();

        return;
      }

      const html = readFileSync(builtPage, "utf-8");

      expect(lines(findThirdPartyReferences(html, { allowedImages: ALLOWED_REMOTE_IMAGES }))).toEqual([]);
      // …and with nothing allowed the same scan reports exactly the allowed
      // images, which is what shows it read the page that carries them. The
      // page writes each URL's `&` as an entity.
      expect(
        lines(findThirdPartyReferences(html)).sort(),
        `the page at ${builtPage} does not carry the Support tab's button, so it was built before #1303 — ` +
          "rebuild with `pnpm build`",
      ).toEqual(ALLOWED_REMOTE_IMAGES.map((image) => `<img src> ${image.replaceAll("&", "&amp;")} (remote)`).sort());
    });
  });
});
