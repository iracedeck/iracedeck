import { type DeprecatedSetting, type Deprecation, DEPRECATIONS } from "@iracedeck/app-constants";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";

import { actionPropertyInspectors, wrapperRange } from "../pi-templates/action-templates.test-support.js";
import { REPLAY_NAVIGATION_UUID, ReplayNavigationSettings } from "./replay-navigation/replay-navigation.js";
import { REPLAY_SPEED_UUID, ReplaySpeedSettings } from "./replay-speed/replay-speed.js";
import { REPLAY_TRANSPORT_UUID, ReplayTransportSettings } from "./replay-transport/replay-transport.js";

/**
 * The deprecation registry (`@iracedeck/app-constants`, #1813) held to the
 * actions it names. The registry lists stored values by hand, because the key
 * funnel and the PI banner both match the RAW settings and the PI cannot run
 * the plugin's schemas; a stale entry would badge the wrong keys or name a
 * choice the dropdown does not offer, with nothing red. Only this package sees
 * both the registry and the actions, so the checks live here. The UUID and
 * manifest-name checks live in `plugin-runtime`'s `actions.test.ts`, which can
 * see the registration list.
 *
 * Every check is a function returning its problems, run over every entry and,
 * as a positive control, over a planted bad entry it must report.
 */

/** The slice of a zod schema this test calls. */
interface SettingsSchema {
  safeParse(input: unknown): { success: true; data: unknown } | { success: false; error: unknown };
}

type Surface = "key" | "dial";

/**
 * The schema that parses a context's whole stored settings, per action UUID
 * and surface. A setting rule on an action or surface missing here is
 * reported, so a new entry has to name its schema. #1806 adds Camera Controls'
 * key and dial schemas with its car-mode rules.
 */
const SCHEMAS: Readonly<Record<string, Partial<Record<Surface, SettingsSchema>>>> = {
  [REPLAY_NAVIGATION_UUID]: { key: ReplayNavigationSettings },
  [REPLAY_SPEED_UUID]: { key: ReplaySpeedSettings },
  [REPLAY_TRANSPORT_UUID]: { key: ReplayTransportSettings },
};

const PACKAGES_DIR = join(import.meta.dirname, "..", "..", "..");
const STREAM_DECK_MANIFEST = join(
  PACKAGES_DIR,
  "iracing-plugin-stream-deck",
  "com.iracedeck.sd.core.sdPlugin",
  "manifest.json",
);

const manifestActions = (
  JSON.parse(readFileSync(STREAM_DECK_MANIFEST, "utf-8")) as {
    Actions: { UUID: string; PropertyInspectorPath?: string }[];
  }
).Actions;

const templates = actionPropertyInspectors();

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** `{}` with `value` written at the dotted `path`. */
function settingsWith(path: string, value: unknown): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  const segments = path.split(".");
  let node = root;

  for (const segment of segments.slice(0, -1)) {
    const child: Record<string, unknown> = {};

    node[segment] = child;
    node = child;
  }

  node[segments[segments.length - 1]] = value;

  return root;
}

/** The value at a dotted path of a parsed object. */
function readPath(data: unknown, path: string): unknown {
  let node = data;

  for (const segment of path.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;

    node = (node as Record<string, unknown>)[segment];
  }

  return node;
}

/** The schema of each owning action on the rule's surface, or a problem naming the missing one. */
function schemasFor(rule: Deprecation): { schemas: [string, SettingsSchema][]; problems: string[] } {
  const schemas: [string, SettingsSchema][] = [];
  const problems: string[] = [];

  if (rule.setting === undefined) return { schemas, problems };

  for (const uuid of rule.actionUuids) {
    const schema = SCHEMAS[uuid]?.[rule.setting.surface];

    if (schema === undefined) {
      problems.push(`${rule.id}: no ${rule.setting.surface} schema for ${uuid} in SCHEMAS`);
    } else {
      schemas.push([uuid, schema]);
    }
  }

  return { schemas, problems };
}

/**
 * Every `values` member, written at each path into `{}`, parses through the
 * owning action's schema to the canonical value (`values[0]`): a value the
 * schema rejects, or `.catch`es to its default, is reported.
 */
function valueProblems(rule: Deprecation): string[] {
  const setting = rule.setting;

  if (setting === undefined) return [];

  const { schemas, problems } = schemasFor(rule);

  if (setting.paths.length === 0) problems.push(`${rule.id}: no paths`);

  if (setting.values.length === 0) problems.push(`${rule.id}: no values`);

  const canonical = setting.values[0];

  for (const [uuid, schema] of schemas) {
    for (const path of setting.paths) {
      for (const value of setting.values) {
        const parsed = schema.safeParse(settingsWith(path, value));

        if (!parsed.success) {
          problems.push(`${rule.id}: ${uuid} rejects ${path}=${JSON.stringify(value)}`);
          continue;
        }

        const read = readPath(parsed.data, path);

        if (read !== canonical) {
          problems.push(
            `${rule.id}: ${uuid} reads ${path}=${JSON.stringify(value)} as ${JSON.stringify(read)}, not ${JSON.stringify(canonical)}`,
          );
        }
      }
    }
  }

  return problems;
}

/** `unsetValue` is what the owning schema reads at each path for `{}`. */
function unsetProblems(rule: Deprecation): string[] {
  const setting = rule.setting;

  if (setting === undefined) return [];

  const { schemas, problems } = schemasFor(rule);

  for (const [uuid, schema] of schemas) {
    const parsed = schema.safeParse({});

    if (!parsed.success) {
      problems.push(`${rule.id}: ${uuid} rejects {}`);
      continue;
    }

    for (const path of setting.paths) {
      const read = readPath(parsed.data, path);

      if (read !== setting.unsetValue) {
        problems.push(
          `${rule.id}: ${uuid} reads an unset ${path} as ${JSON.stringify(read)}, not ${JSON.stringify(setting.unsetValue)}`,
        );
      }
    }
  }

  return problems;
}

/** The text of an option as the dropdown shows it: entities decoded, whitespace collapsed. */
function optionText(html: string): string {
  return html
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** Every `<option value>` and its text in a block of template source. */
function options(block: string): { value: string; label: string }[] {
  return [...block.matchAll(/<option\b[^>]*\bvalue="([^"]*)"[^>]*>([\s\S]*?)<\/option>/g)].map((m) => ({
    value: m[1],
    label: optionText(m[2]),
  }));
}

/** The PI template of an action UUID, through the Stream Deck manifest's `PropertyInspectorPath`. */
function templateFor(uuid: string): { name: string; source: string } | string {
  const action = manifestActions.find((a) => a.UUID === uuid);

  if (action === undefined) return `${uuid} is not in the Stream Deck manifest`;

  if (action.PropertyInspectorPath === undefined) return `${uuid} has no PropertyInspectorPath`;

  const name = `${basename(action.PropertyInspectorPath, ".html")}.ejs`;
  const template = templates.find((t) => t.name === name);

  return template ?? `${uuid}'s PropertyInspectorPath ${action.PropertyInspectorPath} has no ${name}`;
}

/** The part of a template one surface shows: its wrapper, or the whole page when it has none. */
function surfaceScope(source: string, surface: Surface): string {
  const range = wrapperRange(source, surface === "key" ? "keypad-settings" : "dial-settings");

  return range === null ? source : source.slice(range.start, range.end);
}

/**
 * The options a choice is made from: for `Mode`, the select under the
 * `<sdpi-item label="Mode">` of that surface; for `Gesture`, every dial
 * gesture select (`setting="dial.<name>Action"`, as `dial-gesture-order.test.ts`
 * reads them).
 */
function choiceOptions(
  source: string,
  surface: Surface,
  field: "Mode" | "Gesture",
): { value: string; label: string }[] {
  const scope = surfaceScope(source, surface);

  if (field === "Mode") {
    const blocks = [
      ...scope.matchAll(/<sdpi-item\s+label="Mode"[^>]*>\s*<sdpi-select\b[^>]*>([\s\S]*?)<\/sdpi-select>/g),
    ];

    return blocks.length === 1 ? options(blocks[0][1]) : [];
  }

  return [...scope.matchAll(/<sdpi-select\b[^>]*\bsetting="dial\.\w+Action"[^>]*>([\s\S]*?)<\/sdpi-select>/g)].flatMap(
    (m) => options(m[1]),
  );
}

/**
 * `choice.value` is an option of the replacement's PI, on the surface the
 * deprecated setting lives on (a whole-action rule's choice on the key), and
 * `choice.label` is that option's exact text everywhere it appears.
 */
function choiceProblems(rule: Deprecation): string[] {
  const choice = rule.replacement.choice;

  if (choice === undefined) return [];

  const template = templateFor(rule.replacement.actionUuid);

  if (typeof template === "string") return [`${rule.id}: ${template}`];

  const surface = rule.setting?.surface ?? "key";
  const offered = choiceOptions(template.source, surface, choice.field).filter((o) => o.value === choice.value);

  if (offered.length === 0) {
    return [`${rule.id}: ${template.name} offers no ${surface} ${choice.field} option "${choice.value}"`];
  }

  return offered
    .filter((o) => o.label !== choice.label)
    .map((o) => `${rule.id}: ${template.name} labels "${choice.value}" "${o.label}", not "${choice.label}"`);
}

/** The id is kebab-case and `deprecatedIn` a semver release. */
function shapeProblems(rule: Deprecation): string[] {
  const problems: string[] = [];

  if (!KEBAB.test(rule.id)) problems.push(`${rule.id}: id is not kebab-case`);

  if (!SEMVER.test(rule.deprecatedIn)) problems.push(`${rule.id}: deprecatedIn "${rule.deprecatedIn}" is not semver`);

  if (rule.actionUuids.length === 0) problems.push(`${rule.id}: no actionUuids`);

  return problems;
}

/** Ids that more than one rule uses. */
function duplicateIds(rules: readonly Deprecation[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();

  for (const rule of rules) {
    if (seen.has(rule.id)) duplicates.add(rule.id);

    seen.add(rule.id);
  }

  return [...duplicates];
}

const named = DEPRECATIONS.map((rule) => [rule.id, rule] as const);

/** A known-good Replay Speed setting and rule the planted entries are varied from. */
const GOOD_SETTING: DeprecatedSetting = {
  surface: "key",
  paths: ["direction"],
  unsetValue: "increase",
  values: ["decrease"],
};

const GOOD: Deprecation = {
  id: "planted",
  actionUuids: [REPLAY_SPEED_UUID],
  deprecatedIn: "3.10.0",
  setting: GOOD_SETTING,
  replacement: {
    actionUuid: "com.iracedeck.sd.core.replay-control",
    actionName: "Replay Control",
    choice: { field: "Mode", value: "speed-decrease", label: "Decrease Speed (Slow-Mo)" },
  },
};

function planted(change: (rule: Deprecation) => Deprecation): Deprecation {
  return change(GOOD);
}

describe("the deprecation registry against the actions (#1813)", () => {
  it("has entries, and the template list the choice check reads", () => {
    expect(DEPRECATIONS.length).toBeGreaterThan(0);
    expect(templates.map((t) => t.name)).toContain("replay-control.ejs");
  });

  it("the known-good planted base passes every check, so each planted failure is its own change", () => {
    expect([...valueProblems(GOOD), ...unsetProblems(GOOD), ...choiceProblems(GOOD), ...shapeProblems(GOOD)]).toEqual(
      [],
    );
  });

  describe("every value parses through the owning schema to the canonical value", () => {
    it.each(named)("%s", (_id, rule) => {
      expect(valueProblems(rule)).toEqual([]);
    });

    it("reports a value the schema rejects", () => {
      const rule = planted((r) => ({ ...r, setting: { ...GOOD_SETTING, values: ["sideways"] } }));

      expect(valueProblems(rule)).toEqual([`planted: ${REPLAY_SPEED_UUID} rejects direction="sideways"`]);
    });

    it("reports an alias the schema reads as another value", () => {
      const rule = planted((r) => ({ ...r, setting: { ...GOOD_SETTING, values: ["decrease", "increase"] } }));

      expect(valueProblems(rule)).toEqual([
        `planted: ${REPLAY_SPEED_UUID} reads direction="increase" as "increase", not "decrease"`,
      ]);
    });

    it("reports a path the schema does not keep", () => {
      const rule = planted((r) => ({ ...r, setting: { ...GOOD_SETTING, paths: ["dial.direction"] } }));

      expect(valueProblems(rule).length).toBeGreaterThan(0);
    });

    it("reports a setting rule on an action with no schema", () => {
      const rule = planted((r) => ({ ...r, actionUuids: ["com.iracedeck.sd.core.camera-cycle"] }));

      expect(valueProblems(rule)).toEqual([
        "planted: no key schema for com.iracedeck.sd.core.camera-cycle in SCHEMAS",
      ]);
    });
  });

  describe("unsetValue is what the schema reads for {}", () => {
    it.each(named)("%s", (_id, rule) => {
      expect(unsetProblems(rule)).toEqual([]);
    });

    it("reports an unsetValue that is not the schema default", () => {
      const rule = planted((r) => ({ ...r, setting: { ...GOOD_SETTING, unsetValue: "decrease" } }));

      expect(unsetProblems(rule)).toEqual([
        `planted: ${REPLAY_SPEED_UUID} reads an unset direction as "increase", not "decrease"`,
      ]);
    });
  });

  describe("every choice is an option of the replacement's PI, with its exact label", () => {
    it.each(named)("%s", (_id, rule) => {
      expect(choiceProblems(rule)).toEqual([]);
    });

    it("reports a value the dropdown does not offer", () => {
      const rule = planted((r) => ({
        ...r,
        replacement: { ...r.replacement, choice: { field: "Mode", value: "no-such-mode", label: "No Such Mode" } },
      }));

      expect(choiceProblems(rule)).toEqual([`planted: replay-control.ejs offers no key Mode option "no-such-mode"`]);
    });

    it("reports a label that is not the option's text", () => {
      const rule = planted((r) => ({
        ...r,
        replacement: {
          ...r.replacement,
          choice: { field: "Mode", value: "speed-decrease", label: "Decrease speed (slow-mo)" },
        },
      }));

      expect(choiceProblems(rule)).toEqual([
        `planted: replay-control.ejs labels "speed-decrease" "Decrease Speed (Slow-Mo)", not "Decrease speed (slow-mo)"`,
      ]);
    });

    it("reports a key Mode looked up on the dial surface", () => {
      // `speed-decrease` is a key Mode only; the dial's Mode select has no such option.
      const rule = planted((r) => ({ ...r, setting: { ...GOOD_SETTING, surface: "dial" } }));

      expect(choiceProblems(rule)).toEqual([`planted: replay-control.ejs offers no dial Mode option "speed-decrease"`]);
    });

    it("reports a gesture the dial's gesture dropdowns do not offer, and accepts one they do", () => {
      const gesture = (value: string, label: string): Deprecation =>
        planted((r) => ({
          ...r,
          setting: { ...GOOD_SETTING, surface: "dial" },
          replacement: { ...r.replacement, choice: { field: "Gesture", value, label } },
        }));

      expect(choiceProblems(gesture("jump-to-live", "Jump to Live"))).toEqual([]);
      expect(choiceProblems(gesture("speed-decrease", "Decrease Speed (Slow-Mo)"))).toEqual([
        `planted: replay-control.ejs offers no dial Gesture option "speed-decrease"`,
      ]);
    });

    it("reports a replacement UUID with no PI template", () => {
      const rule = planted((r) => ({ ...r, replacement: { ...r.replacement, actionUuid: "com.example.missing" } }));

      expect(choiceProblems(rule)).toEqual(["planted: com.example.missing is not in the Stream Deck manifest"]);
    });
  });

  describe("ids and releases", () => {
    it("every id is unique", () => {
      expect(duplicateIds(DEPRECATIONS)).toEqual([]);
    });

    it.each(named)("%s has a kebab-case id, a semver deprecatedIn and an action", (_id, rule) => {
      expect(shapeProblems(rule)).toEqual([]);
    });

    it("reports a duplicate id", () => {
      expect(duplicateIds([...DEPRECATIONS, { ...DEPRECATIONS[0] }])).toEqual([DEPRECATIONS[0].id]);
    });

    it("reports a deprecatedIn that is not semver, and an id that is not kebab-case", () => {
      expect(shapeProblems(planted((r) => ({ ...r, deprecatedIn: "3.10" })))).toEqual([
        'planted: deprecatedIn "3.10" is not semver',
      ]);
      expect(shapeProblems(planted((r) => ({ ...r, id: "Planted_Rule" })))).toEqual([
        "Planted_Rule: id is not kebab-case",
      ]);
    });
  });
});
