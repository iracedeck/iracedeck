import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Every action reads its stored settings through `parseKeepingValidFields`
 * (`shared/keep-valid-settings.ts`), so one invalid field falls back alone and
 * the Mode and every other field stay as stored (#1850, #1863). This guard
 * refuses the shapes that throw the whole object away instead:
 *
 * - `X.safeParse(…)` in an action source: its failure branch is the
 *   whole-object fallback the helper replaces.
 * - `X.parse({})` used as a value: the full defaults. Allowed only as a
 *   per-field fallback, `.catch(() => X.parse({}))`, or as a defaults read,
 *   `X.parse({}).mode`.
 * - `X.parse(<anything but an object literal>)`: a parse of stored settings,
 *   which throws on one bad field.
 *
 * It reads the raw text and over-approximates on purpose: a new legitimate
 * shape is a reason to reword it, never to parse TypeScript here.
 */
function findSettingsFallbacks(source: string): string[] {
  const found: string[] = [];

  for (const match of source.matchAll(/\.safeParse\(/g)) found.push(lineOf(source, match.index, "safeParse"));

  for (const match of source.matchAll(/([\w.]+)\.parse\(/g)) {
    if (match[1] === "JSON" || match[1].endsWith(".JSON")) continue;

    const at = match.index + match[0].length;
    const rest = source.slice(at);

    if (!rest.startsWith("{")) {
      found.push(lineOf(source, match.index, "parse of a non-literal"));
      continue;
    }

    if (!rest.startsWith("{})")) continue;

    const before = source.slice(0, match.index + match[0].length);
    const after = source.slice(at + "{})".length);
    const perFieldCatch = /\.catch\(\(\)\s*=>\s*[\w.]+\.parse\($/.test(before) && after.startsWith(")");
    const defaultsRead = /^\.\w/.test(after);

    if (!perFieldCatch && !defaultsRead) found.push(lineOf(source, match.index, "parse({}) fallback"));
  }

  return found;
}

function lineOf(source: string, index: number, kind: string): string {
  return `line ${source.slice(0, index).split("\n").length}: ${kind}`;
}

const ACTIONS_DIR = import.meta.dirname;

function actionSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);

    if (entry.isDirectory()) return actionSources(path);

    const isSource = entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts");

    return isSource && !entry.name.includes("test-support") ? [path] : [];
  });
}

describe("findSettingsFallbacks", () => {
  it.each([
    ["the whole-object fallback", "const p = S.safeParse(raw);\nreturn p.success ? p.data : S.parse({});", 2],
    ["a bare parse({}) value", "const data = Settings.parse({});", 1],
    ["a throwing parse of stored settings", "const settings = Settings.parse(ev.payload.settings);", 1],
  ])("finds %s", (_label, source, count) => {
    expect(findSettingsFallbacks(source)).toHaveLength(count);
  });

  it.each([
    ["a per-field catch", "dial: DialSettings.catch(() => DialSettings.parse({})),"],
    ["a defaults read", "return stored ?? DialSettings.parse({}).mode;"],
    ["an object-literal parse", 'const s = Settings.parse({ mode: "a" });'],
    ["JSON.parse", "const v = JSON.parse(raw);"],
    ["the helper", "return parseKeepingValidFields(S, raw, debugDroppedFields(this.logger));"],
  ])("allows %s", (_label, source) => {
    expect(findSettingsFallbacks(source)).toEqual([]);
  });
});

describe("action settings parses (#1863)", () => {
  let offenders: string[] = [];
  let scanned = 0;

  // One walk of the actions tree, outside any test's timeout (#1818).
  beforeAll(() => {
    const files = actionSources(ACTIONS_DIR);

    scanned = files.length;
    offenders = files.flatMap((file) =>
      findSettingsFallbacks(readFileSync(file, "utf8")).map(
        (hit) => `${relative(ACTIONS_DIR, file).split(sep).join("/")} ${hit}`,
      ),
    );
  }, 60_000);

  it("scans the action sources", () => {
    expect(scanned).toBeGreaterThan(40);
  });

  it("go through parseKeepingValidFields, never a whole-object fallback or a throwing parse", () => {
    expect(offenders).toEqual([]);
  });
});
