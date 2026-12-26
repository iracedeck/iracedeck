/**
 * The usage-data type rule over the real `GlobalSettingsSchema` (issue #1814,
 * spec §4 and §Testing "The type rule, with a positive control").
 *
 * `reportableValues` decides which settings an install report may carry from
 * the schema alone. This suite plants a sentinel in every leaf that could hold
 * something identifying — every string leaf, every number too wide to be a
 * slider, every passthrough key — parses, and asserts that no sentinel reaches
 * the reported values. The detector is proven first: run over the raw parsed
 * settings it must find every sentinel the parse kept, so a detector (or a
 * planting) that finds nothing cannot pass.
 *
 * The leaves are found by a walk over the zod 4 definitions written here, not
 * by the walker under test, so the two cannot share a blind spot. A leaf kind
 * this walk does not know how to plant fails the suite, so a new kind of field
 * (a record, an array, a literal) has to be thought about before it ships.
 */
import {
  FOCUS_IRACING_MODES,
  USAGE_DATA_ASKED_VERSION_KEY,
  USAGE_DATA_CONSENT_SCOPE_KEY,
  USAGE_DATA_ENABLED_KEY,
  USAGE_DATA_OPT_OUT_PENDING_KEY,
} from "@iracedeck/app-constants";
import { closedValuesAt, MAX_REPORTABLE_NUMBER_RANGE, reportableValues } from "@iracedeck/usage-report";
import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { FIRST_RUN_VERSION_KEY } from "./first-run.js";
import { GlobalSettingsSchema, SETTINGS_CHANNEL_KEY } from "./global-settings.js";
import { RUN_SCOPED_SETTING_KEYS, stripRunScopedKeys } from "./run-scoped-settings.js";
import { readSettingsForSnapshot, SNAPSHOT_KEPT_INTERNAL_KEYS } from "./snapshot-settings.js";

type Schema = z.core.$ZodType;

/** The parts of a zod 4 definition this walk reads. */
type Def = {
  readonly type: string;
  readonly innerType?: Schema;
  readonly in?: Schema;
  readonly out?: Schema;
  readonly shape?: Readonly<Record<string, Schema>>;
  readonly element?: Schema;
  readonly options?: readonly Schema[];
};

const defOf = (schema: Schema): Def => schema._zod.def as unknown as Def;

/** Wrappers that change presence or fallback, never the output type. */
const WRAPPERS = new Set(["default", "prefault", "catch", "optional", "nullable", "nonoptional", "readonly"]);

/** Unwrap wrappers and follow pipes to the output side. */
function outputLeaf(schema: Schema): { leaf: Schema; pipeInputs: Schema[] } {
  const pipeInputs: Schema[] = [];
  let node = schema;

  for (;;) {
    const def = defOf(node);

    if (WRAPPERS.has(def.type) && def.innerType !== undefined) {
      node = def.innerType;
    } else if (def.type === "pipe" && def.in !== undefined && def.out !== undefined) {
      pipeInputs.push(def.in);
      node = def.out;
    } else {
      return { leaf: node, pipeInputs };
    }
  }
}

/** Whether a schema, through its wrappers and unions, takes a string as input. */
function takesString(schema: Schema): boolean {
  const { leaf } = outputLeaf(schema);
  const def = defOf(leaf);

  if (def.type === "string") return true;

  if (def.type === "union") return (def.options ?? []).some(takesString);

  return false;
}

/**
 * Where a sentinel goes:
 * - `string` — the output is a string (or a union holding one): the sentinel must survive the parse.
 * - `wide-number` — a number unbounded on a side or wider than the rule admits: likewise.
 * - `string-input` — a transform that takes a string: planted too, though the parse may fold it away.
 * - `safe` — a kind that can hold no free text: boolean, enum, a narrow bounded number, a
 *   transform from a non-string. Not planted; the rule may report it.
 * - `unknown` — any other kind; the suite fails on one.
 */
type LeafKind = "string" | "wide-number" | "string-input" | "safe" | "unknown";

type Leaf = {
  readonly path: readonly string[];
  readonly kind: LeafKind;
  readonly type: string;
  readonly min?: number;
  readonly max?: number;
};

type CheckDef = { readonly check?: string; readonly value?: unknown };

/**
 * A number's bounds, from its `greater_than` / `less_than` checks. Read from
 * the definition rather than `_zod.bag`, which zod fills only on a first parse.
 * Overlapping checks take the tightest.
 */
function numberBounds(schema: Schema): { min?: number; max?: number } {
  const checks = (schema._zod.def as unknown as { checks?: readonly { _zod: { def: CheckDef } }[] }).checks ?? [];
  let min: number | undefined;
  let max: number | undefined;

  for (const { _zod } of checks) {
    const { check, value } = _zod.def;

    if (typeof value !== "number" || !Number.isFinite(value)) continue;

    if (check === "greater_than") min = min === undefined ? value : Math.max(min, value);

    if (check === "less_than") max = max === undefined ? value : Math.min(max, value);
  }

  return { min, max };
}

function classify(field: Schema): Omit<Leaf, "path"> {
  const { leaf, pipeInputs } = outputLeaf(field);
  const def = defOf(leaf);

  switch (def.type) {
    case "string":
      return { kind: "string", type: def.type };

    case "union":
      return { kind: (def.options ?? []).some(takesString) ? "string" : "unknown", type: def.type };

    case "boolean":
    case "enum":
      return { kind: "safe", type: def.type };

    case "number": {
      const { min, max } = numberBounds(leaf);
      const narrow = min !== undefined && max !== undefined && max - min <= MAX_REPORTABLE_NUMBER_RANGE;

      return { kind: narrow ? "safe" : "wide-number", type: def.type, min, max };
    }

    case "transform": {
      // A transform reached as a pipe's output: the field's raw input is the
      // pipe's input side. A string accepted there is planted.
      const input = pipeInputs.at(-1);

      return { kind: input !== undefined && takesString(input) ? "string-input" : "safe", type: def.type };
    }

    default:
      return { kind: "unknown", type: def.type };
  }
}

/** The path segment of a list's planted entry. */
const FIRST_ENTRY = "0";

/** Every leaf of an object schema's shape, recursing into nested objects and lists of objects. */
function leavesOf(schema: Schema, prefix: readonly string[] = []): Leaf[] {
  const { leaf } = outputLeaf(schema);
  const shape = defOf(leaf).shape ?? {};
  const leaves: Leaf[] = [];

  for (const [key, field] of Object.entries(shape)) {
    const path = [...prefix, key];
    const inner = defOf(outputLeaf(field).leaf);

    if (inner.type === "object") {
      leaves.push(...leavesOf(field, path));
    } else if (inner.element !== undefined && defOf(outputLeaf(inner.element).leaf).type === "object") {
      leaves.push(...leavesOf(inner.element, [...path, FIRST_ENTRY]));
    } else {
      leaves.push({ path, ...classify(field) });
    }
  }

  return leaves;
}

/** A planted value and how to find it in serialized JSON. */
type Sentinel = { readonly label: string; readonly value: string | number; readonly mustSurvive: boolean };

/** Whether `sentinel` appears in `serialized` (a JSON text) as a value. */
function appearsIn(serialized: string, sentinel: Sentinel): boolean {
  if (typeof sentinel.value === "string") return serialized.includes(JSON.stringify(sentinel.value).slice(1, -1));

  return new RegExp(`(?<![\\d.])${sentinel.value}(?![\\d.])`).test(serialized);
}

function setAt(target: Record<string, unknown>, path: readonly string[], value: unknown): void {
  let node = target;

  path.slice(0, -1).forEach((segment, i) => {
    node[segment] ??= path[i + 1] === FIRST_ENTRY ? [] : {};
    node = node[segment] as Record<string, unknown>;
  });

  node[path[path.length - 1]] = value;
}

const LEAVES = leavesOf(GlobalSettingsSchema);
const leafNamed = (name: string): Leaf | undefined => LEAVES.find((leaf) => leaf.path.join(".") === name);

/** The schema fields spec §4 names as never reported. */
const NAMED_FREE_TEXT_FIELDS = [
  "driverName",
  "simHubHost",
  "setupWarningQualifyingPattern",
  "setupWarningRacePattern",
  "profileForSessionKindTest",
  "profileForSessionKindPractice",
  "profileForSessionKindQualifying",
  "profileForSessionKindRace",
  "profileForSessionKindReplay",
  "raceEngineerVoice",
  "profileAutoSwitchExcludedDecks.0.id",
  "profileAutoSwitchExcludedDecks.0.name",
] as const;

/**
 * Build a settings input with a sentinel in every leaf that could carry
 * something identifying, plus passthrough keys of every shape the plugin
 * writes. `known` overrides a field's sentinel with a realistic value, so the
 * rule is also tried on values that look harmless (a slug-shaped driver name).
 */
function plant(
  tag: string,
  known: Readonly<Record<string, string | number>> = {},
): { input: Record<string, unknown>; sentinels: Sentinel[] } {
  const input: Record<string, unknown> = {};
  const sentinels: Sentinel[] = [];
  let wide = 0;

  for (const leaf of LEAVES) {
    const name = leaf.path.join(".");

    if (leaf.kind === "string" || leaf.kind === "string-input") {
      const value = known[name] ?? `zz${tag}-${name.replace(/\./g, "-")}-sentinel`;

      setAt(input, leaf.path, value);
      sentinels.push({ label: name, value, mustSurvive: leaf.kind === "string" });
    } else if (leaf.kind === "wide-number") {
      const lo = leaf.min ?? 0;
      const span = (leaf.max ?? lo + 1_000_000) - lo;
      const value = known[name] ?? Math.floor(lo + span * 0.8317) + wide++;

      setAt(input, leaf.path, value);
      sentinels.push({ label: name, value, mustSurvive: true });
    }
  }

  const passthrough: Record<string, string | number> = {
    bindingKey: known.bindingKey ?? `zz${tag}-binding-key-sentinel`,
    bindingCode: known.bindingCode ?? `zz${tag}-binding-code-sentinel`,
    bindingModifier: known.bindingModifier ?? `zz${tag}-binding-modifier-sentinel`,
    simHubRole: known.simHubRole ?? `zz${tag}-simhub-role-sentinel`,
    channelToken: `zz${tag}-channel-token-sentinel`,
    channelPort: 48213,
    storePath: `zz${tag}-store-path-sentinel`,
    lastSeen: `zz${tag}-last-seen-sentinel`,
    firstRun: `zz${tag}-first-run-sentinel`,
    asked: known.asked ?? `zz${tag}-asked-version-sentinel`,
    scope: 73_919,
  };

  input.blackBoxLapTiming = {
    type: "keyboard",
    key: passthrough.bindingKey,
    modifiers: [passthrough.bindingModifier],
    code: passthrough.bindingCode,
  };
  input.lookDirectionLeft = { type: "simhub", role: passthrough.simHubRole };
  input[SETTINGS_CHANNEL_KEY] = { port: passthrough.channelPort, token: passthrough.channelToken };
  input._settingsStorePath = passthrough.storePath;
  input._lastSeenVersion = passthrough.lastSeen;
  input[FIRST_RUN_VERSION_KEY] = passthrough.firstRun;
  input[USAGE_DATA_ASKED_VERSION_KEY] = passthrough.asked;
  input[USAGE_DATA_CONSENT_SCOPE_KEY] = passthrough.scope;

  for (const [label, value] of Object.entries(passthrough)) sentinels.push({ label, value, mustSurvive: true });

  return { input, sentinels };
}

/** Realistic values for the fields spec §4 names, in the shapes a user would store. */
const KNOWN_VALUES: Readonly<Record<string, string | number>> = {
  driverName: "geoff",
  simHubHost: "192.168.1.77",
  simHubPort: 9123,
  setupWarningQualifyingPattern: "racex",
  setupWarningRacePattern: "qualx",
  profileForSessionKindTest: "My Test Layout",
  profileForSessionKindPractice: "iRaceDeck Practice",
  profileForSessionKindQualifying: "quali-board",
  profileForSessionKindRace: "Race Night",
  profileForSessionKindReplay: "replay-desk",
  raceEngineerVoice: "my-pack::alice",
  bindingKey: "F7",
  bindingCode: "F7code",
  bindingModifier: "ctrlx",
  simHubRole: "lookleft-role",
  asked: "3.10.0",
};

describe("the usage-data type rule over GlobalSettingsSchema (issue #1814)", () => {
  it("walks to every field spec §4 names, and classes each as free text", () => {
    for (const name of NAMED_FREE_TEXT_FIELDS) expect(leafNamed(name)?.kind, name).toBe("string");

    expect(leafNamed("simHubPort")?.kind).toBe("wide-number");
  });

  it("knows how to plant every leaf kind the schema has", () => {
    const unknown = LEAVES.filter((leaf) => leaf.kind === "unknown").map(
      (leaf) => `${leaf.path.join(".")}: ${leaf.type}`,
    );

    expect(unknown).toEqual([]);
  });

  describe.each([
    ["unique sentinels", plant("u")],
    ["realistic values", plant("k", KNOWN_VALUES)],
  ])("with %s", (_name, { input, sentinels }) => {
    const parsed = GlobalSettingsSchema.parse(input);
    const reported = reportableValues(GlobalSettingsSchema, parsed);

    it("control: the detector finds every surviving sentinel in the raw parsed settings", () => {
      const raw = JSON.stringify(parsed);
      const survivors = sentinels.filter((sentinel) => sentinel.mustSurvive);

      // Every named field and every passthrough shape is planted and kept.
      expect(survivors.length).toBeGreaterThanOrEqual(NAMED_FREE_TEXT_FIELDS.length + 1 + 11);

      for (const sentinel of survivors) expect(appearsIn(raw, sentinel), sentinel.label).toBe(true);
    });

    it("reports none of them", () => {
      const serialized = JSON.stringify(reported);

      for (const sentinel of sentinels) expect(appearsIn(serialized, sentinel), sentinel.label).toBe(false);
    });

    it("reports no path for a named free-text field, simHubPort or any passthrough key", () => {
      const paths = Object.keys(reported);

      for (const name of [...NAMED_FREE_TEXT_FIELDS, "simHubPort"]) expect(paths, name).not.toContain(name);

      for (const key of Object.keys(input)) {
        if (!Object.hasOwn(GlobalSettingsSchema.shape, key)) expect(paths, key).not.toContain(key);
      }
    });

    it("still reports the plain choices: the rule is not silenced wholesale", () => {
      expect(reported[USAGE_DATA_ENABLED_KEY]).toBe(false);
      expect(reported.radarVolume).toBe(50);
      expect(reported.pressSound).toBe("none");
      expect(reported.focusIRacingWindow).toBe("always");
      expect(Object.keys(reported).filter((path) => path.startsWith("calloutEnabled")).length).toBeGreaterThan(100);
    });
  });

  describe("focusIRacingWindow, a transform with a closed output", () => {
    it("is reported as its mode, through the closedOutput annotation", () => {
      for (const mode of FOCUS_IRACING_MODES) {
        const parsed = GlobalSettingsSchema.parse({ focusIRacingWindow: mode });

        expect(reportableValues(GlobalSettingsSchema, parsed).focusIRacingWindow).toBe(mode);
      }
    });

    it("folds the pre-#977 boolean into a mode that is reported", () => {
      const parsed = GlobalSettingsSchema.parse({ focusIRacingWindow: false });

      expect(reportableValues(GlobalSettingsSchema, parsed).focusIRacingWindow).toBe("never");
    });

    it("reports nothing for a value outside the list, however it got into the parsed settings", () => {
      const parsed = { ...GlobalSettingsSchema.parse({}), focusIRacingWindow: "zz-not-a-mode" };

      expect(reportableValues(GlobalSettingsSchema, parsed)).not.toHaveProperty("focusIRacingWindow");
    });

    it("names exactly the three modes as its closed values", () => {
      expect(closedValuesAt(GlobalSettingsSchema, "focusIRacingWindow")).toEqual([...FOCUS_IRACING_MODES]);
    });
  });
});

describe("the usage-data passthrough keys (issue #1814, spec §6.1)", () => {
  const settings = {
    [USAGE_DATA_ENABLED_KEY]: true,
    [USAGE_DATA_ASKED_VERSION_KEY]: "3.10.0",
    [USAGE_DATA_CONSENT_SCOPE_KEY]: 1,
    [USAGE_DATA_OPT_OUT_PENDING_KEY]: true,
  };

  it("are durable: none is run-scoped, so each reaches the settings file", () => {
    expect(RUN_SCOPED_SETTING_KEYS).not.toContain(USAGE_DATA_ASKED_VERSION_KEY);
    expect(RUN_SCOPED_SETTING_KEYS).not.toContain(USAGE_DATA_CONSENT_SCOPE_KEY);
    expect(RUN_SCOPED_SETTING_KEYS).not.toContain(USAGE_DATA_OPT_OUT_PENDING_KEY);
    expect(stripRunScopedKeys(settings)).toEqual(settings);
  });

  it("are not kept by the diagnostics snapshot", () => {
    expect(SNAPSHOT_KEPT_INTERNAL_KEYS).not.toContain(USAGE_DATA_ASKED_VERSION_KEY);
    expect(SNAPSHOT_KEPT_INTERNAL_KEYS).not.toContain(USAGE_DATA_CONSENT_SCOPE_KEY);
    expect(SNAPSHOT_KEPT_INTERNAL_KEYS).not.toContain(USAGE_DATA_OPT_OUT_PENDING_KEY);
    expect(readSettingsForSnapshot(settings)).toEqual({ [USAGE_DATA_ENABLED_KEY]: true });
  });

  it("are not schema fields, so a parse keeps them verbatim", () => {
    const shape = Object.keys(GlobalSettingsSchema.shape);

    expect(shape).not.toContain(USAGE_DATA_ASKED_VERSION_KEY);
    expect(shape).not.toContain(USAGE_DATA_CONSENT_SCOPE_KEY);
    expect(shape).not.toContain(USAGE_DATA_OPT_OUT_PENDING_KEY);

    const parsed = GlobalSettingsSchema.parse(settings) as Record<string, unknown>;

    expect(parsed[USAGE_DATA_ASKED_VERSION_KEY]).toBe("3.10.0");
    expect(parsed[USAGE_DATA_CONSENT_SCOPE_KEY]).toBe(1);
    expect(parsed[USAGE_DATA_OPT_OUT_PENDING_KEY]).toBe(true);
  });
});
