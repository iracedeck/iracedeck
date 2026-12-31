/**
 * The keys and dials of the six setup actions that moved after Setup Traction
 * (#2144), over a recorded race, held to the images they drew before they read
 * the neutral state. `setup-traction.replay.test.ts` holds Setup Traction's.
 *
 * Every mode of a key, in every style and both directions, and every rotation
 * of a dial. The recording has no such car, so {@link carAt} lays every value
 * over it: some that change every few seconds, some that aren't whole, one the
 * car lacks. Halfway iRacing is switched to imperial units.
 *
 * A golden holds, for each key and dial, the image on it at each whole second
 * as a hash, a run of equal ones once. A difference FAILS. After a deliberate
 * change in how one looks, regenerate it with
 * `DECK_GOLDEN_UPDATE=1 pnpm test <this file>` and say in the pull request
 * what changed.
 */
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADJUST_KEY_STYLES } from "../shared/adjust-style-settings.js";
import { type DeckSlot, LiveDeck } from "../shared/live-deck.test-support.js";
import actionComms from "./data/action-comms.json" with { type: "json" };
import { SetupAero, SetupAeroSettings } from "./setup-aero/setup-aero.js";
import { SetupBrakesSettings } from "./setup-brakes/setup-brakes-settings.js";
import { SetupBrakes } from "./setup-brakes/setup-brakes.js";
import { SetupChassis, SetupChassisSettings } from "./setup-chassis/setup-chassis.js";
import { SetupEngine, SetupEngineSettings } from "./setup-engine/setup-engine.js";
import { SetupFuel, SetupFuelSettings } from "./setup-fuel/setup-fuel.js";
import { SetupHybrid, SetupHybridSettings } from "./setup-hybrid/setup-hybrid.js";

const UPDATE_GOLDEN = process.env.DECK_GOLDEN_UPDATE === "1";
const RACE_FROM = 300;
const RACE_LENGTH = 16;
const METRIC = 1;
const IMPERIAL = 0;

type Settings = Record<string, unknown>;

/** Every value a setup action shows, by the name iRacing gives it. */
const CAR_VALUES = [
  "dcBrakeBias",
  "dcBrakeBiasFine",
  "dcPeakBrakeBias",
  "dcBrakeMisc",
  "dcEngineBraking",
  "dcABS",
  "dcFuelMixture",
  "dcFuelCutPosition",
  "dcEnginePower",
  "dcThrottleShape",
  "dcLaunchRPM",
  "dcFrontWing",
  "dcRearWing",
  "dcDiffPreload",
  "dcDiffEntry",
  "dcDiffMiddle",
  "dcDiffExit",
  "dcAntiRollFront",
  "dcAntiRollRear",
  "dcPowerSteering",
  "dcWeightJackerLeft",
  "dcWeightJackerRight",
  "dpWeightJackerLeft",
  "dpWeightJackerRight",
  "dcMGUKDeployMode",
  "dcMGUKRegenGain",
  "dcMGUKDeployFixed",
] as const satisfies readonly (keyof TelemetryData)[];

function carAt(seconds: number): Partial<TelemetryData> {
  const values = CAR_VALUES.map((name, index) => {
    const step = Math.floor(seconds / (2 + (index % 4)));

    // The one the car lacks.
    if (name === "dcDiffMiddle") return [name, undefined];

    if (name.includes("BrakeBias")) return [name, 50 + ((step * 0.37 + index) % 9)];

    // A share either way.
    if (name.startsWith("dcWeightJacker")) return [name, ((step % 5) - 2) / 10];

    // Millimetres.
    if (name.startsWith("dpWeightJacker")) return [name, (step % 5) * 1.27];

    if (name === "dcLaunchRPM") return [name, 4000 + (step % 6) * 250];

    return [name, (step + index) % 6];
  });

  return {
    ...Object.fromEntries(values),
    DisplayUnits: seconds < RACE_FROM + RACE_LENGTH / 2 ? METRIC : IMPERIAL,
  };
}

interface SetupAction {
  readonly name: keyof typeof actionComms;
  readonly create: () => unknown;
  readonly modes: readonly string[];
  readonly rotations: readonly string[];
  /** Settings of the action's own, each drawn beside the rest. */
  readonly extraKeys?: readonly Settings[];
  readonly extraDials?: readonly Settings[];
}

const SETUP_ACTIONS: readonly SetupAction[] = [
  { name: "setup-aero", create: () => new SetupAero(), ...choicesOf(SetupAeroSettings) },
  { name: "setup-brakes", create: () => new SetupBrakes(), ...choicesOf(SetupBrakesSettings) },
  {
    name: "setup-chassis",
    create: () => new SetupChassis(),
    ...choicesOf(SetupChassisSettings),
    extraKeys: ["metric", "imperial"].flatMap((units) => [
      { setting: "view-lr-spring-offset", units },
      { setting: "rr-spring", keyStyle: "split", units },
    ]),
    extraDials: ["metric", "imperial"].map((units) => ({ setting: "rr-spring", units })),
  },
  { name: "setup-engine", create: () => new SetupEngine(), ...choicesOf(SetupEngineSettings) },
  { name: "setup-fuel", create: () => new SetupFuel(), ...choicesOf(SetupFuelSettings) },
  { name: "setup-hybrid", create: () => new SetupHybrid(), ...choicesOf(SetupHybridSettings) },
];

/** What the settings offer, read from the schema so that a new mode is drawn too. */
function choicesOf(schema: { shape: Record<string, unknown> }): Pick<SetupAction, "modes" | "rotations"> {
  const optionsOf = (field: unknown): string[] => [...(unwrapped(field).options as readonly string[])];
  const dial = unwrapped(schema.shape.dial).shape as Record<string, unknown>;

  return {
    modes: optionsOf(schema.shape.setting),
    rotations: optionsOf(dial.setting),
  };
}

/** The schema under its defaults and fallbacks. */
function unwrapped(field: unknown): Record<string, unknown> {
  let schema = field as { unwrap?: () => unknown };

  while (typeof schema.unwrap === "function") schema = schema.unwrap() as typeof schema;

  return schema as Record<string, unknown>;
}

const TEMPLATED_TITLE = { titleOverrides: { titleText: "{{telemetry.Speed}} LAP {{telemetry.Lap}}", showTitle: true } };

function slotsOf({ modes, rotations, create, extraKeys = [], extraDials = [] }: SetupAction): DeckSlot[] {
  const action = create();
  const adjusted = modes.filter((mode) => !mode.startsWith("view-"));
  const keys: Settings[] = [
    ...modes.map((setting) => ({ setting })),
    ...modes.map((setting) => ({ setting, dualPressEnabled: false, ...TEMPLATED_TITLE })),
    ...adjusted.flatMap((setting) =>
      ADJUST_KEY_STYLES.flatMap((keyStyle) =>
        ["increase", "decrease"].map((direction) => ({ setting, direction, keyStyle })),
      ),
    ),
    { setting: modes[0], keyStyle: "pill-middle-horizontal" },
    { setting: modes[1], colorOverrides: { backgroundColor: "#123456" }, borderOverrides: { enabled: true } },
    ...extraKeys,
  ];
  const dials: Settings[] = [
    ...rotations.map((setting) => ({ setting })),
    { setting: rotations[0], colors: { background: "#123456" } },
    ...extraDials,
  ].map((dial) => ({ dial }));
  const named = (settings: Settings, surface: "key" | "dial"): DeckSlot => ({
    id: `${surface} ${JSON.stringify(settings)}`,
    action: action as never,
    settings,
    surface,
  });

  return [...keys.map((settings) => named(settings, "key")), ...dials.map((settings) => named(settings, "dial"))];
}

/** Every binding the action uses but each fifth, left without a key for the warning. */
function boundFor(name: SetupAction["name"]): string[] {
  const bindings = new Set(
    JSON.stringify(actionComms[name])
      .match(/"setup[A-Za-z]+"/g)
      ?.map((key) => key.slice(1, -1)),
  );

  return [...bindings].filter((_, index) => index % 5 !== 4);
}

const hash = (image: string): string => createHash("sha256").update(image).digest("hex").slice(0, 12);

let deck: LiveDeck | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 31, 12));
});

afterEach(async () => {
  await deck?.stop();
  deck = null;
  vi.useRealTimers();
});

async function startDeck(action: SetupAction): Promise<LiveDeck> {
  deck = new LiveDeck({
    slots: slotsOf(action),
    advance: (ms) => vi.advanceTimersByTimeAsync(ms),
    overlay: (_tick, seconds) => carAt(seconds),
    bound: boundFor(action.name),
  });
  await deck.start();

  return deck;
}

describe.each(SETUP_ACTIONS.map((action) => [action.name, action] as const))(
  "%s over a recorded race",
  (name, action) => {
    const goldenFolder = new URL(`./${name}/__golden__/`, import.meta.url);
    const goldenUrl = new URL(`${name}-images.json`, goldenFolder);

    it("draws the images it drew before it read the neutral state", { timeout: 240_000 }, async () => {
      const live = await startDeck(action);
      const seen: Record<string, string[]> = {};
      const note = (at: string): void => {
        for (const [id, { image }] of live.outputs) {
          const runs = (seen[id] ??= []);
          const image12 = hash(image);

          if (runs.at(-1)?.split(" ")[1] !== image12) runs.push(`${at} ${image12}`);
        }
      };

      note("appeared");
      await live.play(RACE_FROM, RACE_FROM + RACE_LENGTH, (second) => note(`${second}`));
      await live.setConnected(false);
      note("gone");
      await live.setConnected(true);
      await live.play(RACE_FROM + 60, RACE_FROM + 63, (second) => note(`${second}`));

      if (UPDATE_GOLDEN) {
        mkdirSync(goldenFolder, { recursive: true });
        writeFileSync(goldenUrl, `${JSON.stringify(seen, null, 2)}\n`);
      }

      expect(seen).toEqual(JSON.parse(readFileSync(goldenUrl, "utf-8")));
    });
  },
);
