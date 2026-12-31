import { isSimHubReachable, migrationUpdate } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import { simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { freshKeyStyleSeed } from "../../shared/adjust-styles.js";
import { resetBlackBoxDispatchQueue } from "../../shared/black-box.js";
import { legacyDialSettingSeed } from "../../shared/legacy-dial-seed.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { seedDialFromLegacySetting } from "../../shared/setup-dial-surface.js";
import { setupKeyView } from "../../shared/setup-key-view.js";
import { SETUP_CHASSIS_DIAL_MODES } from "./setup-chassis-modes.js";
import {
  blackBoxForSetting,
  migrateLegacySpringIds,
  migrateLegacySpringIdsUpdate,
  SETUP_CHASSIS,
  SetupChassis,
} from "./setup-chassis.js";

/**
 * What only Setup Chassis's keys do: show the black box a value is in, choose
 * the units of a spring, and rename the springs older versions stored. Its dial
 * is in `setup-chassis-dial.test.ts`, the rest in `../setup-actions.test.ts`.
 */

vi.mock("@iracedeck/deck-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-core")>()),
  isSimHubReachable: vi.fn(() => true),
}));

const STAMP = "3.10.0";

let deck: NeutralDeck;
let action: SetupChassis;

beforeEach(async () => {
  vi.mocked(isSimHubReachable).mockReturnValue(true);
  resetBlackBoxDispatchQueue();
  deck = await NeutralDeck.start();
  action = new SetupChassis(silentLogger);
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
});

function keyEvent(settings: Record<string, unknown>) {
  return { action: { id: "key-1", isKey: () => true, isDial: () => false }, payload: { settings } } as any;
}

describe("showing the black box the value is in (#953)", () => {
  const spring = { setting: "lr-spring", direction: "increase", showBlackBox: true };

  beforeEach(() => {
    deck.bind("blackBoxLapTiming", "blackBoxPitStop", "blackBoxInCar");
  });

  /** What was pressed, in the order it went out. */
  function pressed(): string[] {
    const sent = [
      ...deck.tapSequence.mock.calls.map(([keys], i) => [deck.tapSequence.mock.invocationCallOrder[i], keys] as const),
      ...deck.tap.mock.calls.map(([key], i) => [deck.tap.mock.invocationCallOrder[i], [key]] as const),
    ];

    return sent.sort(([a], [b]) => a - b).map(([, keys]) => keys.join(" + "));
  }

  it("opens the Pit Stop box before the spring moves", async () => {
    await action.onKeyDown(keyEvent(spring));

    expect(pressed()).toEqual(["blackBoxLapTiming + blackBoxPitStop", "setupChassisLrSpringIncrease"]);
  });

  it("opens the In-Car box for a value that changes at once", async () => {
    await action.onKeyDown(keyEvent({ setting: "front-arb", direction: "decrease", showBlackBox: "true" }));

    expect(pressed()).toEqual(["blackBoxLapTiming + blackBoxInCar", "setupChassisFrontArbDecrease"]);
  });

  it("opens none unless the key is set to", async () => {
    await action.onKeyDown(keyEvent({ ...spring, showBlackBox: undefined }));
    await action.onKeyDown(keyEvent({ ...spring, showBlackBox: "false" }));

    expect(pressed()).toEqual(["setupChassisLrSpringIncrease", "setupChassisLrSpringIncrease"]);
  });

  it("opens it for a View key's step too", async () => {
    const view = keyEvent({ setting: "view-rr-spring-offset", showBlackBox: true });

    await action.onKeyDown(view);
    expect(pressed()).toEqual([]);

    await action.onKeyUp(view);
    expect(pressed()).toEqual(["blackBoxLapTiming + blackBoxPitStop", "setupChassisRrSpringIncrease"]);
  });

  it("opens it once for a key that repeats while it is held", async () => {
    vi.useFakeTimers();
    const held = keyEvent({ ...spring, keyStyle: "split" });

    await action.onKeyDown(held);
    await vi.advanceTimersByTimeAsync(500 + 150 * 3 + 20);
    await action.onKeyUp(held);

    expect(deck.tap.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(deck.tapSequence).toHaveBeenCalledTimes(1);
  });

  it("presses the two boxes one after the other when one is a SimHub role (#962)", async () => {
    deck.bindToSimHub("blackBoxPitStop");
    await action.onKeyDown(keyEvent(spring));

    expect(pressed()).toEqual(["blackBoxLapTiming", "blackBoxPitStop", "setupChassisLrSpringIncrease"]);
  });

  it("moves the spring without the box when SimHub can't be reached (#962)", async () => {
    vi.mocked(isSimHubReachable).mockReturnValue(false);
    deck.bindToSimHub("blackBoxPitStop");
    await action.onKeyDown(keyEvent(spring));

    expect(pressed()).toEqual(["setupChassisLrSpringIncrease"]);
  });

  it("knows which box each value is in", () => {
    const inPitStopBox = SETUP_CHASSIS_DIAL_MODES.filter((mode) => blackBoxForSetting(mode) === "pit-stop");

    expect(inPitStopBox).toEqual(["lr-spring", "rr-spring", "lf-shock", "rf-shock", "lr-shock", "rr-shock"]);
    expect(blackBoxForSetting("view-lr-spring-offset")).toBe("pit-stop");
    expect(blackBoxForSetting("view-rr-spring-offset")).toBe("pit-stop");
    expect(blackBoxForSetting("view-diff-entry")).toBe("in-car");
    expect(blackBoxForSetting("view-weight-jacker-left")).toBe("in-car");
  });
});

describe("the units of a spring (#953)", () => {
  const keys = setupKeyView(SETUP_CHASSIS.key);
  const shown = (units: string | undefined, unitSystem: "metric" | "imperial", more: Record<string, unknown> = {}) =>
    keys.view(
      simState({ pit: { leftRearSpringChange: 0.003175 }, display: { unitSystem } }),
      SETUP_CHASSIS.parse({ setting: "view-lr-spring-offset", units, ...more }),
      undefined,
    ).value;

  it("are the sim's own unless the key says otherwise", () => {
    expect(shown(undefined, "metric")).toBe("3 mm");
    expect(shown(undefined, "imperial")).toBe('0.125"');
    expect(shown("imperial", "metric")).toBe('0.125"');
    expect(shown("metric", "imperial")).toBe("3 mm");
  });

  it("are the key's in a paired style too", () => {
    expect(shown("imperial", "metric", { setting: "lr-spring", keyStyle: "split" })).toBe('0.125"');
  });

  it("are the sim's for a value from a newer version, which loses nothing else", () => {
    expect(SETUP_CHASSIS.parse({ setting: "lr-spring", units: "furlongs" })).toMatchObject({
      setting: "lr-spring",
      units: "auto",
    });
  });

  it("don't matter to a spring this car doesn't have", () => {
    expect(shown("imperial", "metric", { setting: "view-rr-spring-offset" })).toBe("---");
  });
});

describe("the springs' old names (#953)", () => {
  it("are read as the new ones, on the key and on the dial", () => {
    expect(SETUP_CHASSIS.parse({ setting: "left-spring", direction: "decrease" })).toMatchObject({
      setting: "lr-spring",
      direction: "decrease",
    });
    expect(SETUP_CHASSIS.parse({ setting: "right-spring" }).setting).toBe("rr-spring");
    expect(SETUP_CHASSIS.parse({ dial: { setting: "right-spring" } }).dial.setting).toBe("rr-spring");
  });

  it("are renamed with everything else kept, and nothing else is touched", () => {
    expect(migrateLegacySpringIds({ setting: "left-spring", direction: "increase", keyStyle: "split" })).toEqual({
      setting: "lr-spring",
      direction: "increase",
      keyStyle: "split",
    });
    expect(migrateLegacySpringIds({ dial: { setting: "right-spring", pressAction: "none" } })).toEqual({
      dial: { setting: "rr-spring", pressAction: "none" },
    });

    for (const current of [{ setting: "lr-spring" }, { setting: "differential-preload" }, undefined]) {
      expect(migrateLegacySpringIds(current)).toBeNull();
    }
  });

  // Each case over a host whose sends settle at once and one whose sends settle
  // only when released, so that the user's change can arrive before the write
  // of the new name is reflected (#1794, #1928).
  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("stored over a host whose sends %s", (_case, holdSends) => {
    async function stamped(): Promise<SetupChassis> {
      deck.stop();
      deck = await NeutralDeck.start({ version: STAMP });

      return new SetupChassis(silentLogger);
    }

    it("writes nothing for a key that has the new ones", async () => {
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({ setting: "lr-spring", keyStyle: "legacy" });
      host.piWrite({ setting: "rr-spring", keyStyle: "legacy" });
      await host.drain();

      expect(host.sent).toEqual([]);
      host.expectNoHandlerErrors();
    });

    it("renames a key's again onto a change the user made as it appeared", async () => {
      const its = await stamped();
      const draw = vi.spyOn(its["keyView"], "draw");
      const host = new OrderedActionHost(its, { holdSends });
      const legacy = { setting: "left-spring", direction: "increase" };
      const titleOverrides = { titleText: "MINE" };

      // The Property Inspector writes its whole form from its own view: the old name, no stamp.
      host.appear(legacy);
      host.piWrite({ ...legacy, titleOverrides });
      await host.drain();

      expect(host.stored).toEqual({
        setting: "lr-spring",
        direction: "increase",
        titleOverrides,
        addedWithVersion: STAMP,
      });
      expect(draw.mock.lastCall?.[1]).toMatchObject({ setting: "lr-spring", titleOverrides });
      host.expectNoHandlerErrors();
    });

    it("gives a dial placed before dials had settings the new name", async () => {
      const its = await stamped();
      const settingsChanged = vi.spyOn(its["dialSurface"], "didReceiveSettings");
      const host = new OrderedActionHost(its, { surface: "dial", holdSends });

      vi.spyOn(its["dialSurface"], "willAppear").mockResolvedValue(undefined);
      settingsChanged.mockResolvedValue(undefined);
      host.appear({ setting: "left-spring" });
      host.piWrite({ setting: "left-spring", dial: { pressAction: "toggle-spring-side" } });
      await host.drain();

      expect(host.stored).toEqual({
        setting: "lr-spring",
        dial: { pressAction: "toggle-spring-side", setting: "lr-spring" },
        addedWithVersion: STAMP,
      });
      expect(settingsChanged).toHaveBeenLastCalledWith(
        host.context,
        expect.objectContaining({ setting: "lr-spring", pressAction: "toggle-spring-side" }),
      );
      host.expectNoHandlerErrors();
    });
  });

  it("are judged the same once the plugin's own writes are in the settings", () => {
    /** `delivered` with the stamp and the two seeds, where it lacks them. */
    function withPluginWrites(delivered: Record<string, unknown>): Record<string, unknown> {
      const migrated = migrateLegacySpringIds(delivered) ?? delivered;
      const seeds = [
        freshKeyStyleSeed(delivered),
        legacyDialSettingSeed(seedDialFromLegacySetting(migrated, SETUP_CHASSIS_DIAL_MODES)),
      ];

      return seeds.reduce<Record<string, unknown>>((written, seed) => seed?.(written) ?? written, {
        ...delivered,
        addedWithVersion: delivered.addedWithVersion || STAMP,
      });
    }

    for (const delivered of [
      {},
      { setting: "left-spring" },
      { setting: "right-spring", direction: "decrease", keyStyle: "split" },
      { dial: { setting: "right-spring", pressAction: "none" } },
      { setting: "left-spring", dial: { setting: "lf-shock" } },
      { setting: "lr-spring" },
      { setting: "front-arb", addedWithVersion: "1.20.0" },
      { setting: "left-spring", addedWithVersion: "" },
    ]) {
      expect(migrateLegacySpringIdsUpdate(withPluginWrites(delivered)).changed, JSON.stringify(delivered)).toBe(
        migrateLegacySpringIdsUpdate(delivered).changed,
      );
    }
  });

  it("are renamed without dropping what a seed wrote", () => {
    const record = {
      setting: "left-spring",
      keyStyle: "split",
      dial: { setting: "lr-spring", pressAction: "toggle-spring-side" },
      addedWithVersion: STAMP,
    };

    expect(migrationUpdate(record, migrateLegacySpringIdsUpdate)?.(record)).toEqual({
      ...record,
      setting: "lr-spring",
    });
  });
});
