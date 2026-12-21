import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import {
  ANALYTICS_CHOICE_HASH,
  GTAG_QUEUE_NAME,
  GTAG_SCRIPT_URL,
  GTAG_STUB_SCRIPT,
} from "../packages/website/src/analytics-consent.ts";

/**
 * The website's Google Analytics gate (#1884).
 *
 * iracedeck.com may load Google Analytics only after the visitor presses
 * Accept, and only `src/analytics-consent.ts` decides that. A second loader
 * anywhere in the site, a `<script src>` in `astro.config.mjs`'s head, a
 * preconnect, a copy in `public/`, would defeat the gate with nothing red, so
 * this reads the sources rather than a build: the website suite does not build,
 * and a `dist/` on disk may be stale. A host a dependency injects is beyond it;
 * the by-hand Network check covers that.
 */
const repoRoot = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const CONSENT_MODULE = "packages/website/src/analytics-consent.ts";
const ASTRO_CONFIG = "packages/website/astro.config.mjs";

/** A Google Analytics host or the library's path, however a copy might spell it. */
const GA_PATTERN = /googletagmanager\.com|google-analytics\.com|gtag\/js/gi;

/**
 * Google's font hosts. A web font from there sends the visitor's IP to Google
 * on every page as surely as the library would, so it is refused everywhere,
 * the consent module included: the site serves Exo itself
 * (`@fontsource-variable/exo`, in `astro.config.mjs`'s `customCss`).
 */
const GOOGLE_FONT_PATTERN = /fonts\.googleapis\.com|fonts\.gstatic\.com/gi;

/** Git's own rule for a binary file: a NUL byte in its first 8000 bytes. Images and fonts are skipped by it, not by a list. */
const isBinary = (buffer) => buffer.subarray(0, 8000).includes(0);

/**
 * `astro.config.mjs` and every file under the website's `src/` and `public/`
 * that git tracks or would add, with its text. Asking git keeps
 * `node_modules`, `dist` and the generated artifacts out without a list here.
 */
function gatedSources() {
  return (
    execFileSync(
      "git",
      [
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        ASTRO_CONFIG,
        "packages/website/src",
        "packages/website/public",
      ],
      { cwd: repoRoot, encoding: "utf8" },
    )
      // NUL-separated (`-z`): git prints every path raw, never quoted, so a name with a non-ASCII byte is read too.
      .split("\0")
      .filter((file) => file !== "" && existsSync(path.join(repoRoot, file)))
      .map((file) => ({ file, buffer: readFileSync(path.join(repoRoot, file)) }))
      .filter(({ buffer }) => !isBinary(buffer))
      .map(({ file, buffer }) => ({ file, text: buffer.toString("utf8") }))
  );
}

/** Every Google Analytics mention in `sources`, by file, outside the consent module, and every Google font host anywhere. */
function offenders(sources) {
  return sources.flatMap(({ file, text }) => [
    ...(file === CONSENT_MODULE ? [] : [...text.matchAll(GA_PATTERN)].map((match) => `${file}: ${match[0]}`)),
    ...[...text.matchAll(GOOGLE_FONT_PATTERN)].map((match) => `${file}: ${match[0]}`),
  ]);
}

const FRAGMENT_ID = ANALYTICS_CHOICE_HASH.slice(1);

/** A heading's slug the way Starlight's slugger makes it: lower case, punctuation dropped, spaces to hyphens. */
const headingSlug = (text) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");

/**
 * An `id` or `name` attribute (the whole attribute name, not `data-id`) whose
 * whole value is the fragment: quoted, unquoted or as a JSX expression.
 */
const FRAGMENT_ATTRIBUTE = new RegExp(
  `(?<![\\w:-])(?:id|name)\\s*=\\s*\\{?\\s*(?:(["'\`])${FRAGMENT_ID}\\1|${FRAGMENT_ID}(?=[\\s>/}]|$))`,
  "gi",
);

/** Every line in `sources` whose heading or element would take the Analytics choice fragment. */
function fragmentTakers(sources) {
  return sources.flatMap(({ file, text }) => {
    const headings = text.split(/\r?\n/).flatMap((line, index) => {
      const heading = /^#{1,6}\s+(.*)$/.exec(line);

      return heading && headingSlug(heading[1]) === FRAGMENT_ID ? [index + 1] : [];
    });
    // Over the whole text, since an attribute and its value may sit on different lines.
    const attributes = [...text.matchAll(FRAGMENT_ATTRIBUTE)].map(
      ({ index }) => text.slice(0, index).split("\n").length,
    );

    return [...new Set([...headings, ...attributes])].sort((a, b) => a - b).map((line) => `${file}:${line}`);
  });
}

// Whole-tree work, done once with its own timeout so it never runs inside a test under full-suite load (#1818).
const WHOLE_TREE_SCAN_TIMEOUT_MS = 60_000;

describe("website analytics gate", () => {
  let sources = [];

  beforeAll(() => {
    sources = gatedSources();
  }, WHOLE_TREE_SCAN_TIMEOUT_MS);

  it("reads the config, src/ and public/, the consent module and public's scripts included", () => {
    // The checks below pass on an empty list, so prove the list is the website's.
    const files = sources.map(({ file }) => file);

    expect(files.length).toBeGreaterThan(80);
    expect(files).toContain(ASTRO_CONFIG);
    expect(files).toContain(CONSENT_MODULE);
    expect(files).toContain("packages/website/src/components/Footer.astro");
    expect(files).toContain("packages/website/public/diagram-zoom.js");
    expect(files).toContain("packages/website/public/docs/template-variables.html");
  });

  it("finds the gtag.js URL in the consent module, so its exemption is not vacuous", () => {
    const module = sources.find(({ file }) => file === CONSENT_MODULE);

    expect(GTAG_SCRIPT_URL).toMatch(GA_PATTERN);
    expect(module?.text.match(GA_PATTERN)).toEqual(["googletagmanager.com", "gtag/js"]);
  });

  it("names a Google Analytics host nowhere but the consent module", () => {
    expect(offenders(sources)).toEqual([]);
  });

  it("catches a planted mention in any file but the module, however it is spelled", () => {
    const planted = [
      {
        file: "packages/website/src/components/Planted.astro",
        text: '<script src="https://www.googletagmanager.com/gtag/js?id=G-X">',
      },
      { file: "packages/website/public/planted.js", text: "s.src='//WWW.GOOGLE-ANALYTICS.COM/analytics.js'" },
      { file: ASTRO_CONFIG, text: 'attrs: { rel: "preconnect", href: "www.googletagmanager.com" }' },
      { file: "packages/website/src/analytics-consent.test.ts", text: "load('/gtag/js?id=1')" },
      { file: CONSENT_MODULE, text: GTAG_SCRIPT_URL },
      { file: "packages/website/src/content/docs/privacy.md", text: "Google Analytics, run by Google" },
      {
        file: "packages/website/src/styles/custom.css",
        text: '@import url("https://fonts.googleapis.com/css2?family=Exo");',
      },
      { file: CONSENT_MODULE, text: "src: url(//FONTS.GSTATIC.COM/s/exo/v1/x.woff2)" },
    ];

    expect(offenders(planted)).toEqual([
      "packages/website/src/components/Planted.astro: googletagmanager.com",
      "packages/website/src/components/Planted.astro: gtag/js",
      "packages/website/public/planted.js: GOOGLE-ANALYTICS.COM",
      `${ASTRO_CONFIG}: googletagmanager.com`,
      "packages/website/src/analytics-consent.test.ts: gtag/js",
      "packages/website/src/styles/custom.css: fonts.googleapis.com",
      `${CONSENT_MODULE}: FONTS.GSTATIC.COM`,
    ]);
  });

  it("serves Exo from the site's own build", () => {
    const config = sources.find(({ file }) => file === ASTRO_CONFIG)?.text ?? "";

    expect(config).toMatch(/customCss:\s*\[\s*"@fontsource-variable\/exo"/);
  });

  describe("the head stub", () => {
    it("is the module's stub, which only queues and names neither dataLayer nor a Google host", () => {
      const config = sources.find(({ file }) => file === ASTRO_CONFIG)?.text ?? "";

      expect(config).toContain('import { GTAG_STUB_SCRIPT } from "./src/analytics-consent.ts";');
      expect(config).toContain("content: GTAG_STUB_SCRIPT,");
      expect(config).not.toMatch(/dataLayer|gtag\(\s*['"]config/);
      expect(GTAG_STUB_SCRIPT).toContain(GTAG_QUEUE_NAME);
      expect(GTAG_STUB_SCRIPT).not.toMatch(/dataLayer|gtag\(\s*['"]config|google/i);
    });
  });

  it("has no heading or element that would take the Analytics choice fragment", () => {
    expect(fragmentTakers(sources)).toEqual([]);
  });

  it("catches a planted heading or anchor that would take the fragment, however it is written", () => {
    const planted = [
      "## Analytics choice",
      "### Analytics choice?",
      "## Analytics: choice",
      '<h2 id="analytics-choice">',
      "<a name='analytics-choice'>",
      "<div id=analytics-choice>",
      '<div id={"analytics-choice"}>',
      '<div id=\n  "analytics-choice">',
    ].map((text, index) => ({ file: `planted-${index}.md`, text }));
    const unrelated = [
      { file: "fine.md", text: '## Analytics choices\n[link](#analytics-choice)\nid="analytics-choice-x"' },
      { file: "data.astro", text: '<div data-id="analytics-choice">\n<div id="analytics-choice.extra">' },
      { file: "unquoted.astro", text: "<div id=analytics-choice.extra>" },
    ];

    expect(fragmentTakers(planted)).toEqual(planted.map(({ file }) => `${file}:1`));
    expect(fragmentTakers([{ file: "later.astro", text: '<p>\r\n</p>\r\n<div id=\r\n"analytics-choice">' }])).toEqual([
      "later.astro:3",
    ]);
    expect(fragmentTakers(unrelated)).toEqual([]);
  });
});
