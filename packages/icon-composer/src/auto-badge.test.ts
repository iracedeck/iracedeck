import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { AUTO_BADGE_ATTRIBUTE, AUTO_BADGE_MARKUP } from "./auto-badge.js";
import { DEPRECATION_BADGE, deprecationOverlay } from "./deprecation-badge.js";
import { DISCONNECTED_BADGE, disconnectedOverlay } from "./disconnected-look.js";
import { parseIconDefaults } from "./icon-template.js";
import { applyOverlays } from "./overlays.js";
import { dataUriToSvg } from "./svg-utils.js";
import { assembleIcon, resolveBorderSettings, resolveTitleSettings } from "./title-settings.js";

/** `packages/icons`, the key icon templates (#1813: every "A" badge there is marked). */
const ICONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../icons");

/** The icons that draw an "A" automatic-mode badge today. */
const AUTO_BADGE_ICONS = [
  "force-feedback/auto-compute-ffb-force.svg",
  "camera-editor-adjustments/auto-set-mic-gain-increase.svg",
  "camera-editor-adjustments/auto-set-mic-gain-decrease.svg",
];

/** Every icon template under `packages/icons`, relative and `/`-separated; previews and sources are not templates. */
function iconTemplates(dir: string = ICONS_DIR): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (!["preview", "node_modules", "src"].includes(entry.name)) files.push(...iconTemplates(full));
    } else if (entry.isFile() && entry.name.endsWith(".svg")) {
      files.push(path.relative(ICONS_DIR, full).split(path.sep).join("/"));
    }
  }

  return files;
}

/**
 * Every `<text>` whose content is "A" that is not inside an element carrying
 * {@link AUTO_BADGE_ATTRIBUTE} (the `<text>` itself counts), described by the
 * text element's opening tag. Walks the markup's tags with a stack, so a marked
 * sibling or a marked element that closed before the letter does not count.
 */
function unmarkedAutoBadges(svg: string): string[] {
  const found: string[] = [];
  const stack: Array<{ name: string; marked: boolean }> = [];
  let text: { tag: string; content: string; depth: number; marked: boolean } | undefined;

  for (const token of svg.matchAll(/<!--[\s\S]*?-->|<[?!][^>]*>|<(\/?)([A-Za-z][\w:.-]*)([^>]*?)(\/?)>|([^<]+)/g)) {
    const [whole, closing, name, attributes, selfClosing, chars] = token;

    if (chars !== undefined) {
      if (text) text.content += chars;

      continue;
    }

    if (name === undefined) continue; // a comment, declaration or processing instruction

    if (closing) {
      const index = stack.map((e) => e.name).lastIndexOf(name);

      if (index !== -1) stack.length = index;

      if (text && stack.length <= text.depth) {
        if (text.content.trim() === "A" && !text.marked && !stack.some((e) => e.marked)) {
          found.push(text.tag);
        }

        text = undefined;
      }

      continue;
    }

    const marked = new RegExp(`\\s${AUTO_BADGE_ATTRIBUTE}(?:\\s*=|\\s|$)`).test(attributes);

    if (selfClosing) continue;

    if (name === "text" && !text) text = { tag: whole, content: "", depth: stack.length, marked };

    stack.push({ name, marked });
  }

  return found;
}

describe("unmarkedAutoBadges (the checker's positive and negative controls)", () => {
  const plate = '<rect x="70" y="4" width="18" height="18" rx="6" fill="#f6d34c"/>';
  const letter = '<text x="79" y="17.3" font-weight="bold">A</text>';
  const wrap = (inner: string): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60">${inner}</svg>`;

  it("reports an unmarked A badge", () => {
    expect(unmarkedAutoBadges(wrap(`<g>${plate}${letter}</g>`))).toEqual([letter.replace(/A<\/text>$/, "").trim()]);
  });

  it("reports an A badge whose marked group closed before the letter", () => {
    expect(unmarkedAutoBadges(wrap(`<g ${AUTO_BADGE_MARKUP}>${plate}</g>${letter}`))).toHaveLength(1);
  });

  it("reports an A badge beside a marked sibling", () => {
    expect(unmarkedAutoBadges(wrap(`<g ${AUTO_BADGE_MARKUP}/>${letter}`))).toHaveLength(1);
  });

  it("reports an A drawn with whitespace around it, or inside a tspan", () => {
    expect(unmarkedAutoBadges(wrap('<text x="1"> A\n</text>'))).toHaveLength(1);
    expect(unmarkedAutoBadges(wrap('<text x="1"><tspan>A</tspan></text>'))).toHaveLength(1);
  });

  it("accepts a marked group around the plate and the letter, however deep", () => {
    expect(unmarkedAutoBadges(wrap(`<g ${AUTO_BADGE_MARKUP}>${plate}${letter}</g>`))).toEqual([]);
    expect(unmarkedAutoBadges(wrap(`<g ${AUTO_BADGE_MARKUP}><g transform="scale(1)">${letter}</g></g>`))).toEqual([]);
  });

  it("accepts a marked text element", () => {
    expect(unmarkedAutoBadges(wrap(`<text ${AUTO_BADGE_MARKUP}>A</text>`))).toEqual([]);
  });

  it("ignores other text", () => {
    expect(unmarkedAutoBadges(wrap('<text x="1">Nm</text><text x="2">AUTO</text><text x="3">N/A</text>'))).toEqual([]);
  });

  it("does not take a similarly named attribute for the marker", () => {
    expect(unmarkedAutoBadges(wrap(`<g data-ird-auto-badge-not="1">${letter}</g>`))).toHaveLength(1);
  });
});

describe("the A badges in packages/icons (#1813)", () => {
  const templates = iconTemplates();

  it("finds the icon templates", () => {
    expect(templates.length).toBeGreaterThan(100);

    for (const icon of AUTO_BADGE_ICONS) {
      expect(templates).toContain(icon);
    }
  });

  it("every icon drawing an A badge carries the marker on it", () => {
    const unmarked = templates.flatMap((icon) =>
      unmarkedAutoBadges(readFileSync(path.join(ICONS_DIR, icon), "utf-8")).map((tag) => `${icon}: ${tag}`),
    );

    expect(unmarked).toEqual([]);
  });

  it("the known A-badge icons are the ones that carry the marker", () => {
    const marked = templates.filter((icon) =>
      readFileSync(path.join(ICONS_DIR, icon), "utf-8").includes(AUTO_BADGE_ATTRIBUTE),
    );

    expect(marked.sort()).toEqual([...AUTO_BADGE_ICONS].sort());
  });

  for (const icon of AUTO_BADGE_ICONS) {
    describe(icon, () => {
      const template = readFileSync(path.join(ICONS_DIR, icon), "utf-8");
      const assembled = dataUriToSvg(
        assembleIcon({
          graphicSvg: template,
          colors: Object.fromEntries(
            Object.entries(parseIconDefaults(template)).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          ),
          title: resolveTitleSettings(template, {}),
          border: resolveBorderSettings(template, {}),
          graphic: { scale: 100 },
        }),
      );

      it("keeps the marker through icon assembly", () => {
        expect(assembled).toContain(AUTO_BADGE_MARKUP);
        expect(unmarkedAutoBadges(assembled)).toEqual([]);
      });

      it("makes the deprecation badge yield on the assembled key, while the disconnected look still draws", () => {
        const decorated = applyOverlays(assembled, [disconnectedOverlay(), deprecationOverlay()]);

        expect(decorated).toContain(DISCONNECTED_BADGE);
        expect(decorated).not.toContain(DEPRECATION_BADGE);
      });
    });
  }
});
