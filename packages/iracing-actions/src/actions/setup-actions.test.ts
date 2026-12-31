import { type ILogger, silentLogger } from "@iracedeck/logger";
import { simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NeutralDeck } from "../shared/neutral-deck.test-support.js";
import type { SetupAction, SetupActionDefinition, SetupActionSettings } from "../shared/setup-action.js";
import { buildTriggerDescription, setupDialView } from "../shared/setup-dial-surface.js";
import { setupKeyView } from "../shared/setup-key-view.js";
import { VIEW_DEFS, type ViewSettingId } from "../shared/setup-view.js";
import { SETUP_AERO, SetupAero } from "./setup-aero/setup-aero.js";
import { SETUP_BRAKES, SetupBrakes } from "./setup-brakes/setup-brakes.js";
import { SETUP_CHASSIS, SetupChassis } from "./setup-chassis/setup-chassis.js";
import { SETUP_ENGINE, SetupEngine } from "./setup-engine/setup-engine.js";
import { SETUP_FUEL, SetupFuel } from "./setup-fuel/setup-fuel.js";
import { SETUP_HYBRID, SetupHybrid } from "./setup-hybrid/setup-hybrid.js";
import { SETUP_TRACTION, SetupTraction } from "./setup-traction/setup-traction.js";

/**
 * What each setup action's own tables say (#2144): the key binding each mode and
 * each turn of its dial presses, the value of the car it shows, and its names in
 * the dial's hints. What all of them do with those tables is in
 * `shared/setup-action.test.ts` and `shared/setup-dial-surface.test.ts`, and how
 * they are drawn, their titles included, in `setup-actions.replay.test.ts` and
 * `setup-traction.replay.test.ts`.
 *
 * Users' settings are stored under the names of the modes and bindings, so they
 * are written out here rather than read from the tables under test.
 */

type State = NonNullable<Parameters<typeof simState>[0]>;

/** One thing on the car that is stepped up and down. */
interface Stepped {
  /** The key binding it presses, without its direction. */
  readonly binding: string;
  /** The mode that shows it, a state that has a value for it, and that value on a key. */
  readonly view?: readonly [mode: string, state: State, shown: string];
  /** Its name in the hint for turning the dial; none for one the dial can't turn. */
  readonly hint?: string;
  /** Only its View key steps it. */
  readonly viewOnly?: true;
}

interface Expected {
  readonly its: SetupActionDefinition<any>;
  readonly create: (logger: ILogger) => SetupAction<any>;
  /** The mode of a new key, and the setting and the press gesture of a new dial. */
  readonly fresh: readonly [key: string, dial: string, press: string];
  readonly stepped: Readonly<Record<string, Stepped>>;
  /** The binding of each mode that steps nothing. */
  readonly others?: Readonly<Record<string, string>>;
  /** The binding and the hint of each gesture that presses one. */
  readonly gestures?: Readonly<Record<string, readonly [binding: string, hint: string]>>;
}

const ACTIONS: Readonly<Record<string, Expected>> = {
  "Setup Aero": {
    its: SETUP_AERO,
    create: (logger) => new SetupAero(logger),
    fresh: ["front-wing", "front-wing", "none"],
    stepped: {
      "front-wing": {
        binding: "setupAeroFrontWing",
        view: ["view-front-wing", { car: { frontWing: 4 } }, "4"],
        hint: "Front Wing",
      },
      "rear-wing": {
        binding: "setupAeroRearWing",
        view: ["view-rear-wing", { car: { rearWing: 7 } }, "7"],
        hint: "Rear Wing",
      },
      "qualifying-tape": { binding: "setupAeroQualifyingTape", hint: "Qualifying Tape" },
    },
    others: { "rf-brake-attached": "setupAeroRfBrakeAttached" },
    gestures: { "toggle-rf-brake": ["setupAeroRfBrakeAttached", "Toggle RF Brake"] },
  },
  "Setup Brakes": {
    its: SETUP_BRAKES,
    create: (logger) => new SetupBrakes(logger),
    fresh: ["brake-bias", "brake-bias", "toggle-abs"],
    stepped: {
      "brake-bias": {
        binding: "setupBrakesBrakeBias",
        view: ["view-brake-bias", { car: { brakeBias: 54.25 } }, "54.3%"],
        hint: "Brake Bias",
      },
      "brake-bias-fine": {
        binding: "setupBrakesBrakeBiasFine",
        view: ["view-brake-bias-fine", { car: { brakeBiasFine: 0.4 } }, "0.4%"],
        hint: "Brake Bias Fine",
      },
      "peak-brake-bias": {
        binding: "setupBrakesPeakBrakeBias",
        view: ["view-peak-brake-bias", { car: { peakBrakeBias: 52 } }, "52.0%"],
        hint: "Peak Brake Bias",
      },
      "brake-misc": {
        binding: "setupBrakesBrakeMisc",
        view: ["view-brake-misc", { car: { brakeMisc: 3 } }, "3"],
        hint: "Brake Misc",
      },
      "engine-braking": {
        binding: "setupBrakesEngineBraking",
        view: ["view-engine-braking", { car: { engineBraking: 6 } }, "6"],
        hint: "Engine Braking",
      },
      "abs-adjust": {
        binding: "setupBrakesAbsAdjust",
        view: ["view-abs-adjust", { car: { absLevel: 5 } }, "5"],
        hint: "ABS",
      },
    },
    others: { "abs-toggle": "setupBrakesAbsToggle" },
    gestures: { "toggle-abs": ["setupBrakesAbsToggle", "Toggle ABS"] },
  },
  "Setup Chassis": {
    its: SETUP_CHASSIS,
    create: (logger) => new SetupChassis(logger),
    fresh: ["differential-preload", "differential-preload", "none"],
    stepped: {
      "differential-preload": {
        binding: "setupChassisDifferentialPreload",
        view: ["view-diff-preload", { car: { differentialPreload: 2 } }, "2"],
        hint: "Diff Preload",
      },
      "differential-entry": {
        binding: "setupChassisDifferentialEntry",
        view: ["view-diff-entry", { car: { differentialEntry: 3 } }, "3"],
        hint: "Diff Entry",
      },
      "differential-middle": {
        binding: "setupChassisDifferentialMiddle",
        view: ["view-diff-middle", { car: { differentialMiddle: 4 } }, "4"],
        hint: "Diff Middle",
      },
      "differential-exit": {
        binding: "setupChassisDifferentialExit",
        view: ["view-diff-exit", { car: { differentialExit: 5 } }, "5"],
        hint: "Diff Exit",
      },
      "front-arb": {
        binding: "setupChassisFrontArb",
        view: ["view-anti-roll-front", { car: { frontAntiRollBar: 6 } }, "6"],
        hint: "Front ARB",
      },
      "rear-arb": {
        binding: "setupChassisRearArb",
        view: ["view-anti-roll-rear", { car: { rearAntiRollBar: 7 } }, "7"],
        hint: "Rear ARB",
      },
      "lr-spring": {
        binding: "setupChassisLrSpring",
        view: ["view-lr-spring-offset", { pit: { leftRearSpringChange: 0.00254 } }, "3 mm"],
        hint: "LR Spring",
      },
      "rr-spring": {
        binding: "setupChassisRrSpring",
        view: ["view-rr-spring-offset", { pit: { rightRearSpringChange: -0.005 } }, "-5 mm"],
        hint: "RR Spring",
      },
      "lf-shock": { binding: "setupChassisLfShock", hint: "LF Shock" },
      "rf-shock": { binding: "setupChassisRfShock", hint: "RF Shock" },
      "lr-shock": { binding: "setupChassisLrShock", hint: "LR Shock" },
      "rr-shock": { binding: "setupChassisRrShock", hint: "RR Shock" },
      "power-steering": {
        binding: "setupChassisPowerSteering",
        view: ["view-power-steering", { car: { powerSteering: 8 } }, "8"],
        hint: "Power Steering",
      },
      "weight-jacker-left": {
        binding: "setupChassisWeightJackerLeft",
        view: ["view-weight-jacker-left", { car: { leftWeightJacker: 0.05 } }, "+5%"],
        viewOnly: true,
      },
      "weight-jacker-right": {
        binding: "setupChassisWeightJackerRight",
        view: ["view-weight-jacker-right", { car: { rightWeightJacker: -0.03 } }, "-3%"],
        viewOnly: true,
      },
    },
  },
  "Setup Engine": {
    its: SETUP_ENGINE,
    create: (logger) => new SetupEngine(logger),
    fresh: ["engine-power", "engine-power", "none"],
    stepped: {
      "engine-power": {
        binding: "setupEngineEnginePower",
        view: ["view-engine-power", { car: { enginePower: 2 } }, "2"],
        hint: "Engine Power",
      },
      "throttle-shaping": {
        binding: "setupEngineThrottleShaping",
        view: ["view-throttle-shape", { car: { throttleShape: 3 } }, "3"],
        hint: "Throttle Shaping",
      },
      "boost-level": { binding: "setupEngineBoostLevel", hint: "Boost Level" },
      "launch-rpm": {
        binding: "setupEngineLaunchRpm",
        view: ["view-launch-rpm", { car: { launchRpm: 12_000 } }, "12000"],
        hint: "Launch RPM",
      },
    },
  },
  "Setup Fuel": {
    its: SETUP_FUEL,
    create: (logger) => new SetupFuel(logger),
    fresh: ["fuel-mixture", "fuel-mixture", "none"],
    stepped: {
      "fuel-mixture": {
        binding: "setupFuelFuelMixture",
        view: ["view-fuel-mixture", { car: { fuelMixture: 4 } }, "4"],
        hint: "Fuel Mixture",
      },
      "fuel-cut-position": {
        binding: "setupFuelFuelCutPosition",
        view: ["view-fuel-cut-position", { car: { fuelCutPosition: 1 } }, "1"],
        hint: "Fuel Cut",
      },
    },
    others: {
      "disable-fuel-cut": "setupFuelDisableFuelCut",
      "low-fuel-accept": "setupFuelLowFuelAccept",
      "fcy-mode-toggle": "setupFuelFcyModeToggle",
    },
    gestures: { "toggle-fcy": ["setupFuelFcyModeToggle", "Toggle FCY"] },
  },
  "Setup Hybrid": {
    its: SETUP_HYBRID,
    create: (logger) => new SetupHybrid(logger),
    fresh: ["mguk-regen-gain", "mguk-deploy-mode", "none"],
    stepped: {
      "mguk-regen-gain": {
        binding: "setupHybridMgukRegenGain",
        view: ["view-mguk-regen-gain", { car: { hybridRegenGain: 5 } }, "5"],
        hint: "Regen Gain",
      },
      "mguk-deploy-mode": {
        binding: "setupHybridMgukDeployMode",
        view: ["view-mguk-deploy-mode", { car: { hybridDeployMode: 2 } }, "2"],
        hint: "Deploy Mode",
      },
      "mguk-fixed-deploy": {
        binding: "setupHybridMgukFixedDeploy",
        view: ["view-mguk-deploy-fixed", { car: { hybridFixedDeploy: 9 } }, "9"],
        hint: "Fixed Deploy",
      },
    },
    // HYS Boost and HYS Regen are held, not tapped: `setup-hybrid.test.ts`.
    others: { "hys-no-boost": "setupHybridHysNoBoost" },
  },
  "Setup Traction": {
    its: SETUP_TRACTION,
    create: (logger) => new SetupTraction(logger),
    fresh: ["tc-toggle", "tc-slot-1", "toggle-tc"],
    stepped: {
      "tc-slot-1": {
        binding: "setupTractionTcSlot1",
        view: ["view-tc-slot-1", { car: { tractionControl1: 3 } }, "3"],
        hint: "TC 1",
      },
      "tc-slot-2": {
        binding: "setupTractionTcSlot2",
        view: ["view-tc-slot-2", { car: { tractionControl2: 4 } }, "4"],
        hint: "TC 2",
      },
      "tc-slot-3": {
        binding: "setupTractionTcSlot3",
        view: ["view-tc-slot-3", { car: { tractionControl3: 5 } }, "5"],
        hint: "TC 3",
      },
      "tc-slot-4": {
        binding: "setupTractionTcSlot4",
        view: ["view-tc-slot-4", { car: { tractionControl4: 6 } }, "6"],
        hint: "TC 4",
      },
    },
    others: { "tc-toggle": "setupTractionTcToggle" },
    gestures: { "toggle-tc": ["setupTractionTcToggle", "Toggle TC"] },
  },
};

/** The modes that last for as long as the key is held, which no tap presses. */
const heldModes = ({ its }: Expected): readonly string[] => its.holds ?? [];

function deckEvent(surface: "key" | "dial", settings: Record<string, unknown>, more: Record<string, unknown> = {}) {
  return {
    action: {
      id: "context-1",
      isKey: () => surface === "key",
      isDial: () => surface === "dial",
      dialCanvas: () => (surface === "dial" ? { id: "sd-plus-strip", width: 200, height: 100 } : null),
      setTitle: vi.fn(async () => {}),
      setImage: vi.fn(async () => {}),
      setSettings: vi.fn(async () => {}),
      setDialCanvas: vi.fn(async () => {}),
      setTriggerDescription: vi.fn(async () => {}),
    },
    payload: { settings, ...more },
    isSuperseded: () => false,
    hasAppearanceEnded: () => false,
  } as any;
}

describe.each(Object.entries(ACTIONS))("%s", (_name, expected) => {
  const { its, stepped, others = {}, gestures = {} } = expected;
  const { key: keyIts, dial: dialIts } = its as SetupActionDefinition<SetupActionSettings>;
  const steps = Object.entries(stepped);
  const turned = steps.filter(([, { hint }]) => hint !== undefined);
  let deck: NeutralDeck;
  let action: SetupAction<any>;

  beforeEach(async () => {
    vi.useFakeTimers();
    deck = await NeutralDeck.start();
    action = expected.create(silentLogger);
  });

  afterEach(() => {
    deck.stop();
    vi.useRealTimers();
  });

  /** The bindings pressed while `run` ran. */
  async function pressed(run: () => Promise<void>): Promise<string[]> {
    deck.tap.mockClear();
    await run();

    return deck.tap.mock.calls.map(([binding]) => binding);
  }

  async function press(settings: Record<string, unknown>, ms = 50): Promise<void> {
    await action.onKeyDown(deckEvent("key", settings));
    await vi.advanceTimersByTimeAsync(ms);
    await action.onKeyUp(deckEvent("key", settings));
  }

  it("covers every mode of the key and of the dial, and every gesture", () => {
    const modes = [
      ...steps.flatMap(([mode, { view, viewOnly }]) => [...(viewOnly ? [] : [mode]), ...(view ? [view[0]] : [])]),
      ...Object.keys(others),
      ...heldModes(expected),
    ];
    const asking = Object.entries(dialIts.gestures).filter(([, { intent }]) => intent !== undefined);

    expect(Object.keys(keyIts.commands).sort()).toEqual(modes.sort());
    expect(Object.keys(dialIts.modes).sort()).toEqual(turned.map(([mode]) => mode).sort());
    expect(asking.map(([gesture]) => gesture)).toEqual(Object.keys(gestures));
  });

  it("starts a new key and a new dial on their first mode", () => {
    const settings = its.parse({});

    expect([settings.setting, settings.dial.setting, settings.dial.pressAction]).toEqual(expected.fresh);
    expect(settings.dial).toMatchObject({ longPressAction: "none", tapAction: "none", longTouchAction: "none" });
  });

  it("keeps the key's settings when the dial's are garbage", () => {
    const [mode] = steps[0];

    expect(its.parse({ setting: mode, direction: "decrease", dial: "garbage" })).toMatchObject({
      setting: mode,
      direction: "decrease",
      dial: { setting: expected.fresh[1] },
    });
  });

  it.each(steps.filter(([, { viewOnly }]) => !viewOnly))("steps %s both ways from a key", async (mode, { binding }) => {
    expect(await pressed(() => press({ setting: mode, direction: "increase" }))).toEqual([`${binding}Increase`]);
    expect(await pressed(() => press({ setting: mode, direction: "decrease" }))).toEqual([`${binding}Decrease`]);
  });

  it.each(steps.flatMap(([, { binding, view }]) => (view ? [[...view, binding] as const] : [])))(
    "shows %s and steps it from its key, up on a short press and down on a long one",
    async (mode, state, shown, binding) => {
      const keys = setupKeyView(keyIts);
      const settings = its.parse({ setting: mode });

      expect(keys.view(simState(state), settings, undefined).value).toBe(shown);
      expect(keys.view(simState({}), settings, undefined).value).toBe("---");
      expect(await pressed(() => press({ setting: mode }))).toEqual([`${binding}Increase`]);
      expect(await pressed(() => press({ setting: mode }, 600))).toEqual([`${binding}Decrease`]);
    },
  );

  if (Object.keys(others).length > 0) {
    it.each(Object.entries(others))("%s presses %s", async (mode, binding) => {
      expect(await pressed(() => press({ setting: mode }))).toEqual([binding]);
    });
  }

  it.each(turned)("turns %s both ways, and shows it on the dial", async (setting, { binding, view, hint }) => {
    const settings = { dial: { setting } };
    const { dial } = its.parse(settings);
    const shown = (state: State) => setupDialView(dialIts).view(simState(state), dial, null).value;

    await action.onWillAppear(deckEvent("dial", settings));

    expect(await pressed(() => action.onDialRotate(deckEvent("dial", settings, { ticks: 1 })))).toEqual([
      `${binding}Increase`,
    ]);
    expect(await pressed(() => action.onDialRotate(deckEvent("dial", settings, { ticks: -1 })))).toEqual([
      `${binding}Decrease`,
    ]);
    expect(buildTriggerDescription(dialIts, dial).rotate).toBe(`Adjust ${hint}`);
    // The box has no room for a percent sign; a value no sim reports has no place in it at all.
    expect(shown(view?.[1] ?? {})).toBe(view ? view[2].replace("%", "") : "");
    expect(shown({})).toBe(view ? "---" : "");
  });

  if (Object.keys(gestures).length > 0) {
    it.each(Object.entries(gestures))("%s is a gesture of the dial", async (gesture, [binding, hint]) => {
      const settings = { dial: { pressAction: gesture } };

      await action.onWillAppear(deckEvent("dial", settings));
      await action.onDialDown(deckEvent("dial", settings));

      expect(await pressed(() => action.onDialUp(deckEvent("dial", settings)))).toEqual([binding]);
      expect(buildTriggerDescription(dialIts, its.parse(settings).dial).push).toBe(hint);
    });
  }

  it("agrees with the View keys' own table on which mode steps what each shows", () => {
    for (const [mode, { view }] of steps) {
      if (view) expect(VIEW_DEFS[view[0] as ViewSettingId].adjustmentMode, view[0]).toBe(mode);
    }
  });
});
