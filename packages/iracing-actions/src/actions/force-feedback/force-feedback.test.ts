import { silentLogger } from "@iracedeck/logger";
import { simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { eventOf, keyContext } from "../../shared/deck-events.test-support.js";
import { seedDialFromLegacySetting } from "../../shared/legacy-dial-seed.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { DialSettings, FORCE_FEEDBACK_BOX, TURNED } from "./force-feedback-dial.js";
import { ForceFeedback } from "./force-feedback.js";
import { migrateLfeIntensityModes } from "./migrate-lfe-intensity.js";

// What every mode draws and taps, on a key and on a dial, is in `moved-actions.replay.test.ts`.

let deck: NeutralDeck;

beforeEach(async () => {
  deck = await NeutralDeck.start();
});

afterEach(() => deck.stop());

describe("a key", () => {
  it.each([
    [{ mode: "wheel-lfe", direction: "increase" }, "forceFeedbackWheelLfeLouder"],
    // The two retired modes send what the ones they duplicated do (#848).
    [{ mode: "wheel-lfe-intensity", direction: "increase" }, "forceFeedbackWheelLfeLouder"],
    [{ mode: "haptic-lfe-intensity", direction: "decrease" }, "forceFeedbackBassShakerLfeQuieter"],
    [{}, "forceFeedbackAutoCompute"],
  ])("with %j taps %s", async (settings, binding) => {
    await new ForceFeedback(silentLogger).onKeyDown(eventOf(keyContext(), settings));

    expect(deck.tap.mock.calls).toEqual([[binding]]);
  });
});

describe("the dial", () => {
  const shown = (dial: Record<string, unknown>, steeringMaxForce: number | null) =>
    FORCE_FEEDBACK_BOX.value!(simState({ car: { steeringMaxForce } }), DialSettings.parse(dial));

  it.each([
    [{}, 42.37, "42.4 Nm"],
    [{ ffbReadout: "strength" }, 32.25806427001953, "10.5"],
    [{}, 0, "---"],
    [{}, null, "---"],
    // No sim reports the effects, so there is nothing to show.
    [{ setting: "wheel-lfe" }, 42.37, ""],
  ])("with %j shows %s as %s", (dial, force, text) => {
    expect(shown(dial, force)).toBe(text);
  });

  it("shows nothing without the sim", () => {
    expect(FORCE_FEEDBACK_BOX.value!(null, DialSettings.parse({}))).toBe("---");
  });

  it("keeps its other settings when a newer version stored a readout this one doesn't know (#1451)", () => {
    expect(DialSettings.parse({ setting: "wheel-lfe", ffbReadout: "bogus" })).toMatchObject({
      setting: "wheel-lfe",
      ffbReadout: "max-force",
    });
  });
});

// #1794 WI 2: the #848 intensity-mode migration is written through
// `migrationUpdate` onto the newest record, split from the #802 dial seed it
// used to share one write with, and the action reads the record after its
// writes. Each race case runs over a host whose sends settle at once and one
// whose sends settle only when released: a synthetic delayed settlement, which
// keeps the handler parked in its awaited write while newer events queue behind
// it, so a PI change can arrive before the plugin's write is reflected.
describe("ForceFeedback writes its migration onto the newest settings (#1928)", () => {
  const STAMP = "3.10.0";

  /** The action in a plugin that stamps new keys with its version. */
  async function stamped(): Promise<ForceFeedback> {
    deck.stop();
    deck = await NeutralDeck.start({ version: STAMP });

    return new ForceFeedback(silentLogger);
  }

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    it("writes no migration for a fresh key, on its appearance or a later settings event", async () => {
      const host = new OrderedActionHost(new ForceFeedback(silentLogger), { holdSends });

      host.appear({});
      await host.drain();
      host.piWrite({ mode: "wheel-lfe", direction: "decrease" });
      await host.drain();

      expect(host.sent).toEqual([]);
      expect(host.stored).toEqual({ mode: "wheel-lfe", direction: "decrease" });
      host.expectNoHandlerErrors();
    });

    it("re-applies the migration onto a newer settings event during the appear, keeping the PI change", async () => {
      const action = await stamped();
      const host = new OrderedActionHost(action, { holdSends });

      // The key appears with a retired Mode; while its handler runs, the user
      // flips the direction. The PI writes its whole form from its own view:
      // the retired Mode, no stamp.
      host.appear({ mode: "wheel-lfe-intensity", direction: "increase" });
      const sentBeforeChange = host.sent.length;
      host.piWrite({ mode: "wheel-lfe-intensity", direction: "decrease" });
      await host.drain();

      const expected = { mode: "wheel-lfe", direction: "decrease", addedWithVersion: STAMP };

      expect(host.stored).toEqual(expected);
      expect(action["getContextSettings"](host.context.id)).toEqual(expected);
      // Nothing the plugin wrote after the change carries the old direction back.
      expect(host.sent.slice(sentBeforeChange).filter((written) => written.direction === "increase")).toEqual([]);
      host.expectNoHandlerErrors();
    });

    it("keeps both the stamp and the migration through one appearance", async () => {
      const host = new OrderedActionHost(await stamped(), { holdSends });

      host.appear({ mode: "haptic-lfe-intensity", direction: "increase" });
      await host.drain();

      expect(host.stored).toEqual({ mode: "bass-shaker-lfe", direction: "increase", addedWithVersion: STAMP });
      host.expectNoHandlerErrors();
    });

    it("migrates a retired Mode a later settings event delivers, onto the stamped record", async () => {
      const host = new OrderedActionHost(await stamped(), { holdSends });

      host.appear({ mode: "wheel-lfe", direction: "increase" });
      await host.drain();
      // A PI whole-form write from an old view: the retired Mode, and no stamp.
      host.piWrite({ mode: "haptic-lfe-intensity", direction: "increase" });
      await host.drain();

      expect(host.stored).toEqual({ mode: "bass-shaker-lfe", direction: "increase", addedWithVersion: STAMP });
      host.expectNoHandlerErrors();
    });
  });

  /** `migrate-lfe-intensity.test.ts`' fixtures, plus stamped and blank-stamp keys. */
  const FIXTURES: Record<string, unknown>[] = [
    { mode: "wheel-lfe-intensity", direction: "increase", flagsOverlay: true },
    { mode: "haptic-lfe-intensity", direction: "decrease" },
    ...["auto-compute-ffb-force", "ffb-force", "wheel-lfe", "bass-shaker-lfe"].map((mode) => ({
      mode,
      direction: "increase",
    })),
    { direction: "decrease" },
    { mode: "wheel-lfe", dial: { setting: "haptic-lfe-intensity", pressAction: "auto-ffb", borderColor: "#123456" } },
    { mode: "wheel-lfe-intensity", dial: { setting: "wheel-lfe-intensity" } },
    { dial: { setting: "ffb-force" } },
    {},
    { mode: "wheel-lfe-intensity", addedWithVersion: "1.10.0" },
    { mode: "wheel-lfe", addedWithVersion: "1.10.0" },
    { mode: "haptic-lfe-intensity", addedWithVersion: "" },
  ];

  /**
   * `delivered` with each plugin write added where it lacks it: the stamp, and
   * the `dial.setting` seed — the value the action's builder seeds, or any
   * other rotation value a seed can write.
   */
  function withPluginWrites(delivered: Record<string, unknown>, dialSetting: string): Record<string, unknown> {
    const written: Record<string, unknown> = { addedWithVersion: STAMP, ...delivered };

    if (written.dial === undefined) written.dial = { setting: dialSetting };

    return written;
  }

  /** The `dial.setting` values a seed may write for `delivered`: the builder's, then every rotation value. */
  function seedValues(delivered: Record<string, unknown>): string[] {
    const seeded = seedDialFromLegacySetting(migrateLfeIntensityModes(delivered).migrated, TURNED, "mode");
    const built = (seeded?.dial as { setting?: string } | undefined)?.setting;

    return [...(built === undefined ? [] : [built]), ...TURNED];
  }

  it("never answers differently once the plugin's own writes are in the settings", () => {
    for (const delivered of FIXTURES) {
      for (const dialSetting of seedValues(delivered)) {
        expect(
          migrateLfeIntensityModes(withPluginWrites(delivered, dialSetting)).changed,
          `${JSON.stringify(delivered)} + dial.setting ${dialSetting}`,
        ).toBe(migrateLfeIntensityModes(delivered).changed);
      }
    }
  });

  it("never deletes or rewrites a held seed's keys", () => {
    for (const delivered of FIXTURES.filter((fixture) => fixture.dial === undefined)) {
      for (const dialSetting of seedValues(delivered)) {
        const { migrated } = migrateLfeIntensityModes({ ...delivered, dial: { setting: dialSetting } });

        expect(migrated.dial, `${JSON.stringify(delivered)} + dial.setting ${dialSetting}`).toEqual({
          setting: dialSetting,
        });
      }
    }
  });
});
