/**
 * Valid report bodies for this package's tests: each test starts from one and
 * breaks exactly the thing it is about, so a refusal can only come from that.
 * Also lists every key a schema can produce, for the tests that assert a
 * report has no field of some kind. Not exported from the package index.
 */
import type { z } from "zod";

/** A Monday (2026-11-30). */
export const A_MONDAY = "2026-11-30";

export const AN_INSTALL_ID = "3b241101-e2bb-4255-8caf-4136c566a962";

export function validSessionReport(): Record<string, unknown> {
  return {
    week: A_MONDAY,
    sim: "iracing",
    eventType: "official",
    kind: "race",
    team: false,
    scheduled: 30,
    scheduledLaps: null,
    driven: 25,
    track: { id: "341", name: "Adelaide Street Circuit", config: "" },
    car: { id: "67" },
    carClass: "GT3",
  };
}

/** A race's schema 2 session report. */
export function validSessionReportV2(): Record<string, unknown> {
  return {
    ...validSessionReport(),
    raceEvents: { refuelStops: "1", tireStops: "none", incidents1x: "3+", incidents2x: "1-2", incidents4x: null },
  };
}

export function validInstallReport(): Record<string, unknown> {
  return {
    installId: AN_INSTALL_ID,
    date: "2026-11-29",
    build: {
      pluginVersion: "3.11.0",
      channel: "stable",
      platform: "stream-deck",
      host: { name: "Stream Deck", version: "7.1.0" },
      windows: "10.0.26300",
      arch: "x64",
    },
    sim: "iracing",
    devices: [{ model: "elgato:stream-deck-plus", decks: 1 }],
    layout: [
      { action: "fuel-service", mode: "add-fuel", surface: "key", contexts: 2 },
      { action: "black-box", mode: "-", surface: "dial", contexts: 1 },
    ],
    presses: [
      { action: "fuel-service", mode: "add-fuel", surface: "key", length: "3-6h", count: 40 },
      { action: "fuel-service", mode: "add-fuel", surface: "key", length: "no-session", count: 2 },
      { action: "black-box", mode: "-", surface: "touch", length: "lt20m", count: 1 },
    ],
    dialTicks: [{ action: "black-box", mode: "-", length: "lt20m", ticks: 12 }],
    callouts: [
      { callout: "pit-crew.flag-blue", length: "20-45m", count: 3 },
      { callout: "other", length: "no-session", count: 1 },
    ],
    minutes: { plugin: 240, sim: 120 },
    sessions: {
      byKind: [
        { kind: "practice", count: 1 },
        { kind: "race", count: 1 },
      ],
      byScheduled: [
        { scheduled: "20-45m", count: 1 },
        { scheduled: "unlimited", count: 1 },
      ],
    },
    traits: { raceLength: "sprint", eventMix: "official", team: "solo" },
    settings: {
      usageDataEnabled: true,
      pressSoundVolume: 50,
      focusIRacingWindow: "always",
      "dial.pressAction": "mute",
    },
    actionSettings: [
      { action: "fuel-service", path: "mode", value: "add-fuel", contexts: 2 },
      { action: "fuel-service", path: "amount", value: 5, contexts: 1 },
      { action: "fuel-service", path: "amount", value: "other", contexts: 1 },
    ],
    bindings: { blackBoxLapTiming: "keyboard", blackBoxStandings: "unbound", pitBoxFuel: "simhub" },
    voicePack: "default::shawn",
    displayUnits: "metric",
    nativeAddons: [
      { addon: "iracing", kind: "native" },
      { addon: "audio", kind: "load-failed" },
      { addon: "rasterizer", kind: "blocked" },
    ],
    errors: [
      { kind: "event-bus:pitLane.entered", count: 2 },
      { kind: "sdk-controller", count: 1 },
    ],
  };
}

export function validEnvelope(): Record<string, unknown> {
  return { schema: 1, installReports: [validInstallReport()], sessionReports: [validSessionReport()] };
}

export function validEnvelopeV2(): Record<string, unknown> {
  return { schema: 2, installReports: [validInstallReport()], sessionReports: [validSessionReportV2()] };
}

/** Every plain object reachable from `value` (array entries included), with its path, the root first. */
export function plainObjectsIn(value: unknown, path: string = "$"): Array<[string, Record<string, unknown>]> {
  if (Array.isArray(value)) return value.flatMap((entry, index) => plainObjectsIn(entry, `${path}[${index}]`));

  if (typeof value !== "object" || value === null) return [];

  const object = value as Record<string, unknown>;

  return [
    [path, object],
    ...Object.entries(object).flatMap(([key, child]) => plainObjectsIn(child, `${path}.${key}`)),
  ];
}

type Def = {
  type: string;
  shape?: Record<string, z.core.$ZodType>;
  element?: z.core.$ZodType;
  catchall?: z.core.$ZodType;
  keyType?: z.core.$ZodType;
  valueType?: z.core.$ZodType;
  options?: readonly z.core.$ZodType[];
  innerType?: z.core.$ZodType;
  in?: z.core.$ZodType;
  out?: z.core.$ZodType;
};

/** Schema kinds that hold no other schema; anything else unknown to {@link schemaKeyPaths} is refused. */
const LEAF_TYPES = new Set(["string", "number", "int", "boolean", "enum", "literal", "null"]);

/**
 * Every key of every object schema reachable from `schema`, as dotted paths.
 * A record with a closed key set counts as an object with those keys. Throws
 * at a kind of schema it cannot walk, an object that admits other keys included, so a key inside one is never
 * silently left out of what the tests compare.
 */
export function schemaKeyPaths(schema: z.core.$ZodType, prefix = ""): string[] {
  const def = schema._zod.def as unknown as Def;
  const children: z.core.$ZodType[] = [];

  switch (def.type) {
    case "object":
      if (def.catchall && def.catchall._zod.def.type !== "never") {
        throw new Error("schemaKeyPaths cannot walk an object that admits keys it does not name");
      }

      return Object.entries(def.shape ?? {}).flatMap(([key, child]) => {
        const path = prefix === "" ? key : `${prefix}.${key}`;

        return [path, ...schemaKeyPaths(child, path)];
      });
    case "array":
      if (def.element) children.push(def.element);

      break;
    case "record": {
      // Empty for a grammar-shaped key, the values for an enum or a literal.
      const keys = [...(def.keyType?._zod.values ?? [])].map(String);

      if (keys.length > 0) {
        return keys.flatMap((key) => {
          const path = prefix === "" ? key : `${prefix}.${key}`;

          return [path, ...(def.valueType ? schemaKeyPaths(def.valueType, path) : [])];
        });
      }

      if (def.valueType) children.push(def.valueType);

      break;
    }
    case "union":
      children.push(...(def.options ?? []));
      break;
    case "pipe":
      if (def.in) children.push(def.in);

      if (def.out) children.push(def.out);

      break;
    default:
      if (def.innerType) children.push(def.innerType);
      else if (!LEAF_TYPES.has(def.type)) throw new Error(`schemaKeyPaths cannot walk a "${def.type}" schema`);
  }

  return children.flatMap((child) => schemaKeyPaths(child, prefix));
}

/** The last segment of each path. */
export function leafKeys(paths: readonly string[]): string[] {
  return paths.map((path) => path.split(".").at(-1) ?? path);
}
