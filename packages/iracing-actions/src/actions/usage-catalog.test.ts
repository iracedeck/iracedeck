/**
 * The usage catalog (#1814, spec §5.3 and §Testing "Descriptors and keys" and
 * "The type rule, with a positive control").
 *
 * The registrations are read from the three plugins' manifests, not from
 * `iracing-runtime`'s action list: `iracing-runtime` depends on this package, so
 * importing it here would be a cycle. That is the same set, since
 * `iracing-runtime`'s `actions.test.ts` holds every host's registrations to its
 * manifest UUID for UUID (#1349).
 *
 * The sentinel half walks each action schema with a walk written here, not by
 * the walker under test, so the two cannot share a blind spot (the
 * `global-settings-usage.test.ts` shape in `@iracedeck/settings`, which covers
 * `GlobalSettingsSchema`).
 */
import type { IDeckEvent } from "@iracedeck/deck-core";
import { type UsageActionDescriptor, usageKeyOf } from "@iracedeck/usage-data";
import { describeContext } from "@iracedeck/usage-data/testing";
import {
  closedValuesAt,
  MAX_REPORTABLE_NUMBER_RANGE,
  reportableValues,
  SETTING_PATH_PATTERN,
  SLUG_PATTERN,
} from "@iracedeck/usage-report";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { z } from "zod";

import { isUsageCatalogKey, USAGE_CATALOG, usageDescriptorFor } from "../testing.js";
import { ACTION_COMMANDS } from "./action-commands.js";
import { CAMERA_DIAL_DEFAULT_SINCE } from "./camera-controls/camera-dial-default.js";
import { type UsageCatalogKey, usageDescriptor } from "./usage-catalog.js";

const PACKAGES_DIR = join(import.meta.dirname, "..", "..", "..");

/** The manifest UUIDs of each `iracing-plugin-*` package. */
function hostRegistrations(): { pkg: string; uuids: string[]; encoders: string[] }[] {
  return readdirSync(PACKAGES_DIR)
    .filter((name) => name.startsWith("iracing-plugin-"))
    .map((pkg) => {
      const folder = readdirSync(join(PACKAGES_DIR, pkg)).find((entry) =>
        existsSync(join(PACKAGES_DIR, pkg, entry, "manifest.json")),
      );

      if (folder === undefined) throw new Error(`${pkg} has no plugin folder with a manifest.json`);

      const manifest = JSON.parse(readFileSync(join(PACKAGES_DIR, pkg, folder, "manifest.json"), "utf-8")) as {
        Actions: { UUID: string; Controllers?: string[] }[];
      };

      return {
        pkg,
        uuids: manifest.Actions.map((action) => action.UUID),
        encoders: manifest.Actions.filter((action) => action.Controllers?.includes("Encoder")).map((a) => a.UUID),
      };
    });
}

const HOSTS = hostRegistrations();
const ALL_UUIDS = [...new Set(HOSTS.flatMap((host) => host.uuids))];
const ENCODER_KEYS = new Set(HOSTS.flatMap((host) => host.encoders).map(usageKeyOf));
const DESCRIPTORS = Object.entries(USAGE_CATALOG) as [UsageCatalogKey, UsageActionDescriptor][];

/** The descriptor of a key read from a manifest or the action commands, which the compiler cannot narrow. */
function descriptorOf(key: string): UsageActionDescriptor {
  if (!isUsageCatalogKey(key)) throw new Error(`no descriptor for ${key}`);

  return USAGE_CATALOG[key];
}

/** A settings event of one context, the shape `describeContext` reads. */
function settingsEvent(settings: unknown, dial = false): IDeckEvent<unknown> {
  return {
    action: { id: "ctx", deviceId: "deck", deviceType: 7, isDial: () => dial, isKey: () => !dial },
    payload: { settings },
  } as unknown as IDeckEvent<unknown>;
}

/** A kebab-case action key. */
const KEBAB = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** The actions with no mode field at all; each reports `-`. */
const NO_MODE = ["switch-profile", "telemetry-display"];

/**
 * The dial-capable actions whose dial has no mode field: the action commands
 * names a control-less `dial.rotation` slot for each. Each carries
 * `dialMode: null`, so its dials report `-`.
 */
const NO_DIAL_MODE: readonly string[] = ["replay-markers", "splits-delta-cycle"];

/** The dial gesture slots whose values share an action's comms map with its modes (#759). */
const GESTURE_SLOTS = ["pressAction", "longPressAction", "tapAction", "longTouchAction", "pushTurnAction"];

describe("the registrations the coverage reads", () => {
  it("finds the three plugins, each with its whole action list", () => {
    expect(HOSTS.map((host) => host.pkg).sort()).toEqual([
      "iracing-plugin-mirabox",
      "iracing-plugin-stream-deck",
      "iracing-plugin-ulanzi",
    ]);

    for (const host of HOSTS) expect(host.uuids.length, host.pkg).toBeGreaterThanOrEqual(36);

    expect(ALL_UUIDS).toContain("com.iracedeck.sd.core.camera-cycle");
    expect(ALL_UUIDS).toContain("com.iracedeck.sd.core.switch-profile");
    expect(ENCODER_KEYS.size).toBeGreaterThanOrEqual(18);
  });
});

describe("usageKeyOf over every registration of the three hosts", () => {
  it.each(HOSTS)("gives $pkg unique kebab-case keys", ({ uuids }) => {
    const keys = uuids.map(usageKeyOf);

    expect(new Set(keys).size).toBe(keys.length);

    for (const key of keys) {
      expect(key, key).toMatch(KEBAB);
      expect(key, key).toMatch(SLUG_PATTERN);
    }
  });

  it("gives distinct UUIDs distinct keys across the hosts, camera-cycle among them", () => {
    const keys = ALL_UUIDS.map(usageKeyOf);

    expect(new Set(keys).size).toBe(ALL_UUIDS.length);
    expect(keys).toContain("camera-cycle");
  });
});

describe("the catalog's coverage", () => {
  it("has a descriptor for every registered UUID of every host", () => {
    const missing = ALL_UUIDS.filter((uuid) => usageDescriptorFor(uuid) === undefined);

    expect(missing).toEqual([]);
  });

  it("names no action key that is not registered", () => {
    const registered = new Set(ALL_UUIDS.map(usageKeyOf));

    expect(Object.keys(USAGE_CATALOG).filter((key) => !registered.has(key))).toEqual([]);
  });

  it("gives the legacy Camera Cycle UUID Camera Controls' descriptor", () => {
    expect(usageDescriptorFor("com.iracedeck.sd.core.camera-cycle")).toBe(
      usageDescriptorFor("com.iracedeck.sd.core.camera-focus"),
    );
  });

  it("answers undefined for an unknown UUID, and for an inherited property name", () => {
    expect(usageDescriptorFor("com.iracedeck.sd.core.not-an-action")).toBeUndefined();
    expect(usageDescriptorFor("com.iracedeck.sd.core.constructor")).toBeUndefined();
    expect(usageDescriptorFor("__proto__")).toBeUndefined();
  });

  it("usageDescriptor gives a literal key's descriptor, the one usageDescriptorFor finds for its UUID", () => {
    for (const [key, descriptor] of DESCRIPTORS) {
      expect(usageDescriptor(key), key).toBe(descriptor);
      expect(usageDescriptorFor(`com.iracedeck.sd.core.${key}`), key).toBe(descriptor);
    }

    expect(usageDescriptor("camera-cycle")).toBe(usageDescriptor("camera-focus"));
  });

  it("keeps the keys literal: a misspelt key does not compile", () => {
    // @ts-expect-error -- "fuel-servce" is no action key, so the registration fails to compile
    const misspelt = (): UsageActionDescriptor => usageDescriptor("fuel-servce");

    expect(typeof misspelt).toBe("function");
    expectTypeOf<"fuel-service">().toMatchTypeOf<UsageCatalogKey>();
    expectTypeOf<UsageCatalogKey>().not.toEqualTypeOf<string>();
  });

  it("isUsageCatalogKey accepts the catalog's own keys only", () => {
    expect(isUsageCatalogKey("fuel-service")).toBe(true);
    expect(isUsageCatalogKey("constructor")).toBe(false);
    expect(isUsageCatalogKey("toString")).toBe(false);
    expect(isUsageCatalogKey("not-an-action")).toBe(false);
  });

  it("is frozen, descriptors included", () => {
    expect(Object.isFrozen(USAGE_CATALOG)).toBe(true);

    for (const [key, descriptor] of DESCRIPTORS) expect(Object.isFrozen(descriptor), key).toBe(true);
  });
});

describe("the mode paths", () => {
  it.each(DESCRIPTORS)("%s: every mode path resolves to a closed enum in its schema", (_key, descriptor) => {
    for (const path of [descriptor.mode, descriptor.dialMode]) {
      if (path === undefined || path === null) continue;

      expect(closedValuesAt(descriptor.settings, path), path).not.toBeNull();
    }
  });

  it("leaves exactly the actions without a mode field without a mode path", () => {
    const modeless = DESCRIPTORS.filter(([, descriptor]) => descriptor.mode === undefined).map(([key]) => key);

    expect(modeless.sort()).toEqual(NO_MODE);
  });

  it("gives every dial action its dial path, `null` where the dial has no mode field, and no key-only action one", () => {
    const withoutDialPath = DESCRIPTORS.filter(([key, d]) => ENCODER_KEYS.has(key) && d.dialMode === undefined);
    const modelessDials = DESCRIPTORS.filter(([key, d]) => ENCODER_KEYS.has(key) && d.dialMode === null).map(
      ([key]) => key,
    );

    expect(withoutDialPath.map(([key]) => key)).toEqual([]);
    expect(modelessDials.sort()).toEqual(NO_DIAL_MODE);

    // The legacy Camera Cycle UUID is keypad-only but builds Camera Controls, so it shares its descriptor.
    for (const [key, descriptor] of DESCRIPTORS) {
      if (!ENCODER_KEYS.has(key) && key !== "camera-cycle") expect(descriptor.dialMode, key).toBeUndefined();
    }
  });

  it("finds no mode field on the dials that declare none, so a new one is noticed", () => {
    for (const key of NO_DIAL_MODE) {
      const { settings } = descriptorOf(key);
      const modeSetting = ACTION_COMMANDS[`${key}-dial`]?.modeSetting;

      expect(modeSetting, key).toBe("dial.rotation");
      expect(closedValuesAt(settings, "dial.rotation"), key).toBeNull();
      expect(closedValuesAt(settings, "dial.mode"), key).toBeNull();
      expect(closedValuesAt(settings, "dial.setting"), key).toBeNull();
    }
  });

  /** Each commands entry with the descriptor its action key names and the path it records. */
  const ENTRIES = Object.entries(ACTION_COMMANDS).map(([commandsKey, entry]) => {
    const dial = commandsKey.endsWith("-dial");
    const key = dial ? commandsKey.slice(0, -"-dial".length) : commandsKey;

    return { commandsKey, key, dial, path: entry.modeSetting, entry };
  });

  it("covers an action of the catalog with every commands entry", () => {
    expect(ENTRIES.length).toBeGreaterThan(40);

    for (const { commandsKey, key } of ENTRIES) expect(isUsageCatalogKey(key), commandsKey).toBe(true);
  });

  it.each(ENTRIES)(
    "$commandsKey: names the same mode field the descriptor does",
    ({ commandsKey, key, dial, path }) => {
      const descriptor = descriptorOf(key);

      // A dial with no mode field: its commands entry names the control-less rotation slot, the descriptor `null`.
      if (dial && NO_DIAL_MODE.includes(key)) {
        expect(descriptor.dialMode, commandsKey).toBeNull();

        return;
      }

      expect(dial ? descriptor.dialMode : descriptor.mode, commandsKey).toBe(path);
    },
  );

  it.each(NO_DIAL_MODE)("%s: a dial reports `-`, never the key's mode", (key) => {
    const descriptor = { key, ...descriptorOf(key) };
    const keyMode = describeContext(settingsEvent({}), descriptor).mode;

    expect(keyMode).not.toBe("-");
    expect(describeContext(settingsEvent({}, true), descriptor).mode).toBe("-");
  });

  it.each(ENTRIES)(
    "$commandsKey: every mode the action commands list is a member of the field's enum (or of a gesture slot's)",
    ({ commandsKey, key, path, entry }) => {
      const { settings } = descriptorOf(key);
      const members = new Set(closedValuesAt(settings, path) ?? []);

      for (const slot of GESTURE_SLOTS) {
        for (const value of closedValuesAt(settings, `dial.${slot}`) ?? []) members.add(value);
      }

      const modes = Object.keys(entry.modes).filter((mode) => mode !== "_meta");
      const strays = modes.filter((mode) => !members.has(mode));

      // A control-less rotation slot (`dial.rotation` with no field) lists the rotation's own name.
      const allowed = path === "dial.rotation" && closedValuesAt(settings, path) === null ? ["step", "cycle"] : [];

      expect(
        strays.filter((mode) => !allowed.includes(mode)),
        commandsKey,
      ).toEqual([]);
    },
  );
});

// ---------------------------------------------------------------------------
// Stored settings read as the action reads them (the descriptors' migrations)
// ---------------------------------------------------------------------------

describe("the actions that migrate stored settings", () => {
  it("only Camera Controls (under both its keys) and Race Admin carry a migration", () => {
    const migrating = DESCRIPTORS.filter(([, d]) => d.migrate !== undefined).map(([key]) => key);

    expect(migrating.sort()).toEqual(["camera-cycle", "camera-focus", "race-admin"]);
  });

  describe("Camera Controls", () => {
    const CAMERA = { key: "camera-focus", ...usageDescriptor("camera-focus") };
    /** A key from before #510, still storing the target's old spelling. */
    const LEGACY_KEY = { target: "focus-on-exiting", addedWithVersion: "1.4.0" };

    it("control: unmigrated, the legacy target reports no settings and `other`", () => {
      const { migrate: _migrate, ...unmigrated } = CAMERA;
      const appearance = describeContext(settingsEvent(LEGACY_KEY), unmigrated);

      expect(appearance.mode).toBe("other");
      expect(appearance.settings).toEqual({});
    });

    it("a legacy focus-on-exiting key reports the target it reads, Most Exciting", () => {
      const appearance = describeContext(settingsEvent(LEGACY_KEY), CAMERA);

      expect(appearance.mode).toBe("focus-on-most-exciting");
      expect(appearance.settings).toMatchObject({ target: "focus-on-most-exciting" });
    });

    it("a dial storing no Mode reports the Mode the action resolves: Cycle Camera new, Cycle by Car # old (#1806)", () => {
      expect(describeContext(settingsEvent({}, true), CAMERA).mode).toBe("camera");
      expect(describeContext(settingsEvent({ addedWithVersion: CAMERA_DIAL_DEFAULT_SINCE }, true), CAMERA).mode).toBe(
        "camera",
      );
      expect(describeContext(settingsEvent({ addedWithVersion: "3.9.0" }, true), CAMERA).mode).toBe("car-number");
    });

    it("a dial's stored Mode wins, and a key is not given a dial Mode", () => {
      const stored = { addedWithVersion: "3.9.0", dial: { mode: "driving" } };

      expect(describeContext(settingsEvent(stored, true), CAMERA).mode).toBe("driving");
      expect(describeContext(settingsEvent({}), CAMERA).settings).toMatchObject({ "dial.mode": "car-number" });
    });
  });

  describe("Race Admin", () => {
    const RACE_ADMIN = { key: "race-admin", ...usageDescriptor("race-admin") };
    /** A key from before #491: `useViewedCar` rather than `driverTarget`. */
    const LEGACY_KEY = { mode: "dq-driver", useViewedCar: true, addedWithVersion: "1.13.0" };

    it("control: unmigrated, the legacy key reports the default target, not the one it reads", () => {
      const { migrate: _migrate, ...unmigrated } = RACE_ADMIN;

      expect(describeContext(settingsEvent(LEGACY_KEY), unmigrated).settings).toMatchObject({
        driverTarget: "type-in-chat",
      });
    });

    it("a legacy useViewedCar key reports the target it reads, Viewed Car", () => {
      const appearance = describeContext(settingsEvent(LEGACY_KEY), RACE_ADMIN);

      expect(appearance.mode).toBe("dq-driver");
      expect(appearance.settings).toMatchObject({ mode: "dq-driver", driverTarget: "viewed-car" });
      expect(appearance.settings).not.toHaveProperty("useViewedCar");
    });
  });
});

// ---------------------------------------------------------------------------
// The type rule over every action schema, with a positive control
// ---------------------------------------------------------------------------

type Schema = z.core.$ZodType;

/** The parts of a zod 4 definition this walk reads. */
type Def = {
  readonly type: string;
  readonly innerType?: Schema;
  readonly in?: Schema;
  readonly out?: Schema;
  readonly shape?: Readonly<Record<string, Schema>>;
  readonly options?: readonly Schema[];
  readonly element?: Schema;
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

/** Whether a schema, through its wrappers and unions, takes a string (or anything at all) as input. */
function takesString(schema: Schema): boolean {
  const { leaf } = outputLeaf(schema);
  const def = defOf(leaf);

  if (def.type === "string" || def.type === "unknown" || def.type === "any") return true;

  if (def.type === "union") return (def.options ?? []).some(takesString);

  return false;
}

/**
 * Where a sentinel goes:
 * - `string` — the output is a string (or a union holding one): the sentinel must survive the parse.
 * - `wide-number` — a number unbounded on a side or wider than the rule admits: likewise.
 * - `string-array` — an array whose elements take a string: one sentinel element, which must survive.
 * - `string-input` — a transform that takes a string (or anything): planted, though the parse may fold it away.
 * - `safe` — a kind that can hold no free text: boolean, enum, a narrow bounded number, a
 *   transform or array from a non-string. Not planted; the rule may report it.
 * - `unknown` — any other kind; the suite fails on one.
 */
type LeafKind = "string" | "wide-number" | "string-array" | "string-input" | "safe" | "unknown";

type Leaf = {
  readonly path: readonly string[];
  readonly kind: LeafKind;
  readonly type: string;
  readonly min?: number;
  readonly max?: number;
};

type CheckDef = { readonly check?: string; readonly value?: unknown };

/** A number's bounds, from its `greater_than` / `less_than` checks; overlapping checks take the tightest. */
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

    case "array":
      return { kind: def.element !== undefined && takesString(def.element) ? "string-array" : "safe", type: def.type };

    case "transform": {
      // A transform reached as a pipe's output: the field's raw input is the
      // pipe's input side. A string (or anything) accepted there is planted.
      const input = pipeInputs.at(-1);

      return { kind: input !== undefined && takesString(input) ? "string-input" : "safe", type: def.type };
    }

    default:
      return { kind: "unknown", type: def.type };
  }
}

/** Every leaf of an object schema's shape, recursing into nested objects. */
function leavesOf(schema: Schema, prefix: readonly string[] = []): Leaf[] {
  const { leaf } = outputLeaf(schema);
  const shape = defOf(leaf).shape ?? {};
  const leaves: Leaf[] = [];

  for (const [key, field] of Object.entries(shape)) {
    const path = [...prefix, key];

    if (defOf(outputLeaf(field).leaf).type === "object") {
      leaves.push(...leavesOf(field, path));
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

  for (const segment of path.slice(0, -1)) {
    node[segment] ??= {};
    node = node[segment] as Record<string, unknown>;
  }

  node[path[path.length - 1]] = value;
}

/**
 * Values a field's own preprocessing keeps only in a given shape, so a
 * sentinel in that shape is what reaches the parsed settings. Switch by Car
 * Number keeps digits only (#1353): a car number is an identifier, so it is
 * planted as one.
 */
const SHAPED_SENTINELS: Readonly<Record<string, string>> = {
  carNumber: "0830172",
};

/** One action schema planted with a sentinel in every leaf that could carry something identifying. */
function plant(key: string, schema: Schema): { input: Record<string, unknown>; sentinels: Sentinel[] } {
  const input: Record<string, unknown> = {};
  const sentinels: Sentinel[] = [];
  let wide = 0;

  for (const leaf of leavesOf(schema)) {
    const name = leaf.path.join(".");
    const label = `${key}: ${name}`;
    const text = SHAPED_SENTINELS[name] ?? `zz-${key}-${name.replace(/\./g, "-")}-sentinel`;

    if (leaf.kind === "string" || leaf.kind === "string-input") {
      setAt(input, leaf.path, text);
      sentinels.push({ label, value: text, mustSurvive: leaf.kind === "string" });
    } else if (leaf.kind === "string-array") {
      setAt(input, leaf.path, [text]);
      sentinels.push({ label, value: text, mustSurvive: true });
    } else if (leaf.kind === "wide-number") {
      const lo = leaf.min ?? 0;
      const span = (leaf.max ?? lo + 1_000_000) - lo;
      const value = Math.floor(lo + span * 0.8317) + wide++;

      setAt(input, leaf.path, value);
      sentinels.push({ label, value, mustSurvive: true });
    }
  }

  return { input, sentinels };
}

/** Each distinct schema once, under its first key: Camera Controls serves two. */
const SCHEMAS = DESCRIPTORS.filter(
  ([key, descriptor]) => DESCRIPTORS.find(([, other]) => other.settings === descriptor.settings)?.[0] === key,
).map(([key, descriptor]) => ({ key, schema: descriptor.settings, migrate: descriptor.migrate }));

describe("the usage-data type rule over every action schema (spec §4)", () => {
  it("walks one schema per registered action, Camera Controls once", () => {
    expect(SCHEMAS.length).toBe(DESCRIPTORS.length - 1);
  });

  it("knows how to plant every leaf kind the schemas have", () => {
    const unknown = SCHEMAS.flatMap(({ key, schema }) =>
      leavesOf(schema)
        .filter((leaf) => leaf.kind === "unknown")
        .map((leaf) => `${key}: ${leaf.path.join(".")} (${leaf.type})`),
    );

    expect(unknown).toEqual([]);
  });

  it("plants into the free-text fields every action has (titles and colours) and the ones named in spec §4", () => {
    const planted = new Set(
      SCHEMAS.flatMap(({ key, schema }) =>
        plant(key, schema)
          .sentinels.filter((sentinel) => sentinel.mustSurvive)
          .map((sentinel) => sentinel.label),
      ),
    );

    for (const label of [
      "chat: message",
      "chat: keyText",
      "chat: iconColor",
      "telemetry-display: template",
      "telemetry-display: title",
      "telemetry-display: fontSize",
      "switch-profile: profile",
      "switch-profile: hostProfile",
      "race-admin: carNumber",
      "race-admin: message",
      "telemetry-control: outputDir",
      "camera-focus: carNumber",
      "camera-focus: cameraGroupName",
      "replay-navigation: frameNumber",
      "fuel-service: amount",
      "setup-brakes: titleOverrides.titleText",
      "setup-brakes: colorOverrides.backgroundColor",
      "setup-brakes: dial.colors.borderColor",
      "audio-controls: addedWithVersion",
    ]) {
      expect(planted, label).toContain(label);
    }
  });

  describe.each(SCHEMAS)("$key", ({ key, schema, migrate }) => {
    const { input, sentinels } = plant(key, schema);
    const parsed = (schema as z.ZodObject).safeParse(input);
    const raw = parsed.success ? parsed.data : undefined;
    const reported = reportableValues(schema, raw);

    it("parses the planted settings", () => {
      expect(parsed.error?.issues ?? []).toEqual([]);
    });

    it("control: the detector finds every surviving sentinel in the raw parsed settings", () => {
      const serialized = JSON.stringify(raw);
      const survivors = sentinels.filter((sentinel) => sentinel.mustSurvive);

      // Every action has at least the common title text, colours and version string.
      expect(survivors.length).toBeGreaterThanOrEqual(6);

      for (const sentinel of survivors) expect(appearsIn(serialized, sentinel), sentinel.label).toBe(true);
    });

    it("reports none of them", () => {
      const serialized = JSON.stringify(reported);

      for (const sentinel of sentinels) expect(appearsIn(serialized, sentinel), sentinel.label).toBe(false);
    });

    it("reports none of them through the action's migration either, on either surface", () => {
      for (const surface of ["key", "dial"] as const) {
        const migrated = migrate === undefined ? input : migrate(input, surface);
        const result = (schema as z.ZodObject).safeParse(migrated);
        const serialized = JSON.stringify(reportableValues(schema, result.success ? result.data : undefined));

        expect(result.success, surface).toBe(true);

        for (const sentinel of sentinels) expect(appearsIn(serialized, sentinel), sentinel.label).toBe(false);
      }
    });

    it("reports only setting paths of the schema, each with a boolean, number or slug-like value", () => {
      for (const [path, value] of Object.entries(reported)) {
        expect(path).toMatch(SETTING_PATH_PATTERN);
        expect(["boolean", "number", "string"]).toContain(typeof value);
      }
    });
  });

  it("still reports the plain choices: the rule is not silenced wholesale", () => {
    const chat = reportableValues(USAGE_CATALOG.chat.settings, USAGE_CATALOG.chat.settings.parse({}));

    expect(chat).toMatchObject({ mode: "send-message", macroNumber: 1, fontSize: 11, windowFocus: "global" });

    const fuel = USAGE_CATALOG["fuel-service"].settings;

    expect(reportableValues(fuel, fuel.parse({ dial: { mode: "fill-to" } }))).toMatchObject({
      mode: "toggle-fuel-fill",
      showBlackBox: false,
      "dial.mode": "fill-to",
      "dial.stepSize": 1,
    });
  });
});
