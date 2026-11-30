import { renderPartial } from "@iracedeck/pi-components/testing";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { buildLicenseDataFromSources, LICENSE_SOURCE_PATHS } from "../../../../scripts/lib/license-data.mjs";
import { readActionsData } from "./action-templates.test-support.js";

/**
 * This package's `actions/data/` JSON through the `@iracedeck/pi-components`
 * partials that render it (#1375). The plugin build hands a partial's
 * `require('./data/…')` this folder, so the committed data is part of what each
 * partial ships. The partials' own behaviour is tested beside them in
 * `pi-components` against fixtures; what is held here is that the real data
 * renders, and renders all of itself.
 */

type ProfileRow = { name: string; deviceType?: number; displayName?: string };

/** A `require` that answers only `./data/<file>`, as the compile plugin does for these partials. */
function dataRequire(file: string, data: unknown): (spec: string) => unknown {
  return (spec: string) => {
    if (spec !== `./data/${file}`) throw new Error(`unexpected require: ${spec}`);

    return data;
  };
}

describe("data/profiles.json", () => {
  const profiles = readActionsData<ProfileRow[]>("profiles.json");
  const templates = [...new Set(profiles.map((p) => p.displayName ?? p.name))];
  const require = dataRequire("profiles.json", profiles);

  /** The `data-device-types` each row carries, keyed by its label. */
  function rowTypes(html: string): Record<string, string> {
    return Object.fromEntries(
      [...html.matchAll(/<sdpi-item label="([^"]+)" data-device-types="([^"]*)">/g)].map((m) => [m[1], m[2]]),
    );
  }

  it("global-stream-deck-profiles.ejs puts every template's row inside ird-profile-variants, bound to the deck picker (#1457)", () => {
    const html = renderPartial("global-stream-deck-profiles", { require, settingsWindow: true });
    const wrapper = /<ird-profile-variants device-from="sw-deck-device">([\s\S]*?)<\/ird-profile-variants>/.exec(html);

    expect(html).toContain('<ird-deck-device-select select-id="sw-deck-device">');
    expect(wrapper).not.toBeNull();
    const label = (name: string): string => name.replace(/^iRaceDeck /, "");

    expect(Object.keys(rowTypes(wrapper![1]))).toEqual(templates.map(label));

    for (const name of templates) {
      const types = profiles.filter((p) => (p.displayName ?? p.name) === name).map((p) => p.deviceType);

      expect(rowTypes(html)[label(name)]!.split(",").map(Number).sort(), name).toEqual([...new Set(types)].sort());
    }
  });

  it("global-profile-auto-switch.ejs offers Do not change the profile first, then every template once, in every row (#1111)", () => {
    const html = renderPartial("global-profile-auto-switch", { require });
    const rows = [
      ...html.matchAll(/<sdpi-item label="([^"]+)">\s*<sdpi-select[^>]*>([\s\S]*?)<\/sdpi-select>\s*<\/sdpi-item>/g),
    ].map((m) => ({
      label: m[1]!,
      options: [...m[2]!.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)].map((o) => [o[1]!, o[2]!]),
    }));

    expect(templates.length).toBeGreaterThan(0);
    expect(rows.length).toBeGreaterThan(0);

    for (const row of rows) {
      expect(row.options, row.label).toEqual([
        ["", "Do not change the profile"],
        ...templates.map((name): [string, string] => [name, name.replace(/^iRaceDeck /, "")]),
      ]);
    }
  });
});

describe("data/getting-started.json through settings-window-getting-started.ejs", () => {
  const render = (): string =>
    renderPartial("settings-window-getting-started", {
      require: dataRequire("getting-started.json", readActionsData("getting-started.json")),
      platform: undefined,
    });

  it("uses only action ids the partial can render", () => {
    expect(() => render()).not.toThrow();
  });

  it("carries the controls the page's copy promises", () => {
    const html = render();

    for (const feature of ["race-engineer", "changelog-updates", "focus-iracing-window"]) {
      expect(html, `missing the ${feature} control`).toContain(`<ird-enable-feature feature="${feature}">`);
    }

    expect(html).toContain('data-jump="engineer"');
    expect(html).toContain('data-jump="profiles"');
  });
});

/**
 * The License pane (#1815) must say exactly what the shipped `LICENSE` and
 * `THIRD-PARTY-LICENSES.md` say. `license.json` is gitignored (generated before
 * every plugin build), so the data is built here in-process from the two files
 * the plugin build copies, and rendered through the real partial; the
 * expectations are read from the files themselves, not from the data.
 */
describe("LICENSE and THIRD-PARTY-LICENSES.md through settings-window-license.ejs", () => {
  // Whole-tree work runs once, at describe scope (testing.md, #1818).
  const html = renderPartial("settings-window-license", {
    require: dataRequire("license.json", buildLicenseDataFromSources()),
  });
  const licenseFile = readFileSync(LICENSE_SOURCE_PATHS.license, "utf-8").replace(/\r\n?/g, "\n");
  const noticeLines = readFileSync(LICENSE_SOURCE_PATHS.notices, "utf-8").replace(/\r\n?/g, "\n").split("\n");

  /** The file's own structure: its `text` fences and, outside them, its headings and table rows. */
  const fences: string[] = [];
  const headings: { level: number; text: string }[] = [];
  let tableRows = 0;
  let fence: string[] | null = null;

  for (const line of noticeLines) {
    if (fence) {
      if (line === "```") {
        fences.push(fence.join("\n"));
        fence = null;
      } else {
        fence.push(line);
      }
    } else if (line === "```text") {
      fence = [];
    } else if (/^#{1,2} /.test(line)) {
      // H1 renders as h3 and H2 as h4, under the pane's own h2.
      headings.push({ level: line.indexOf(" ") + 2, text: line.replace(/^#+ /, "") });
    } else if (line.startsWith("|")) {
      tableRows++;
    }
  }

  /** What a browser shows for the text EJS escaped. */
  function decode(text: string): string {
    return text
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#34;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");
  }

  /** Every `<pre>`'s text as a browser shows it: the newline right after the start tag is dropped. */
  const pres = [...html.matchAll(/<pre\b[^>]*>([\s\S]*?)<\/pre>/g)].map((m) => decode(m[1]!.replace(/^\n/, "")));
  const outsidePre = html.replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/g, "");

  it("reads files with the structure the checks below assume, so none of them is vacuous", () => {
    expect(fence, "an unclosed fence in the notices").toBeNull();
    expect(fences.length).toBeGreaterThanOrEqual(10);
    expect(headings.filter((h) => h.level === 4).length).toBeGreaterThanOrEqual(10);
    expect(tableRows).toBeGreaterThan(2);
    expect(pres).toHaveLength(fences.length + 1);
  });

  it("renders LICENSE as one block, exactly the file", () => {
    expect(pres[0]).toBe(licenseFile.replace(/\n+$/, ""));
  });

  it("renders every text fence verbatim, in order", () => {
    expect(pres.slice(1)).toEqual(fences);
  });

  it("renders every heading at its shifted level, in order", () => {
    const rendered = [...html.matchAll(/<h([34]) class="sw-lic-h\1">([\s\S]*?)<\/h\1>/g)].map((m) => ({
      level: Number(m[1]),
      text: decode(m[2]!.replace(/<[^>]*>/g, "")),
    }));

    expect(rendered).toEqual(headings);
  });

  it("renders the table with every body row the file's table has", () => {
    const tables = [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/g)];
    const body = /<tbody>([\s\S]*?)<\/tbody>/.exec(tables[0]?.[1] ?? "")?.[1] ?? "";

    expect(tables).toHaveLength(1);
    // The file's table lines less its header and delimiter rows; held to the
    // table itself, not to the headings, so a section that is not a component
    // does not make this fail.
    expect(body.match(/<tr>/g)).toHaveLength(tableRows - 2);
  });

  it("leaves no Markdown syntax in what it renders outside the preformatted blocks", () => {
    expect(outsidePre).not.toContain("](");
    expect(outsidePre).not.toContain("**");
    expect(outsidePre).not.toContain("`");
    expect(outsidePre).not.toMatch(/^\s*\|/m);
  });
});

describe("data/privacy.json through settings-window-privacy.ejs (#1814)", () => {
  const render = (): string =>
    renderPartial("settings-window-privacy", {
      require: dataRequire("privacy.json", readActionsData("privacy.json")),
    });

  it("uses only action ids the partial can render", () => {
    expect(() => render()).not.toThrow();
  });

  it("renders every section of the page", () => {
    const sections = readActionsData<{ sections: unknown[] }>("privacy.json").sections;

    expect(sections.length).toBeGreaterThan(0);
    expect(render().match(/<section class="sw-gs-section">/g)).toHaveLength(sections.length);
  });

  it("carries the jump to the Usage data card the page's copy promises", () => {
    expect(render()).toContain('data-jump="general" data-jump-to="usage-data"');
  });
});
