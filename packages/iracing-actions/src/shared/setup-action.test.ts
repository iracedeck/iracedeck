import { dataUriToSvg, type KeyLook } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import type { CarState } from "@iracedeck/sim-contract";
import { simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SETUP_TRACTION, SetupTraction, type SetupTractionSettings } from "../actions/setup-traction/setup-traction.js";
import { NeutralDeck } from "./neutral-deck.test-support.js";
import { OrderedActionHost } from "./ordered-action-host.test-support.js";
import { setupKeyView } from "./setup-key-view.js";

/**
 * What every setup action's keys do, and how its settings are written, seen
 * through Setup Traction. What each action's own tables say is in
 * `actions/setup-actions.test.ts`.
 */

const keys = setupKeyView<SetupTractionSettings>(SETUP_TRACTION.key);

let deck: NeutralDeck;

beforeEach(async () => {
  deck = await NeutralDeck.start();
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
});

const parse = (settings: Record<string, unknown>): SetupTractionSettings => SETUP_TRACTION.parse(settings);

/** A key on the deck, and the images it was sent. */
function fakeEvent(id: string, settings: Record<string, unknown> = {}) {
  const images: string[] = [];

  return {
    images,
    action: {
      id,
      isKey: () => true,
      isDial: () => false,
      dialCanvas: () => null,
      setTitle: vi.fn(async () => {}),
      setImage: vi.fn(async (image: string) => void images.push(dataUriToSvg(image))),
      setSettings: vi.fn(async () => {}),
    },
    payload: { settings },
    isSuperseded: () => false,
    hasAppearanceEnded: () => false,
  };
}

describe("what a key shows", () => {
  const ird = simState({ car: { tractionControlOn: true, tractionControl1: 3, tractionControl2: 0 } });
  const shown = (settings: Record<string, unknown>) => keys.view(ird, parse(settings), undefined);

  it("is on, off or neither for the TC Toggle, from slot 1", () => {
    expect(shown({ setting: "tc-toggle" })).toEqual({ toggle: "on", value: null });
    expect(
      keys.view(
        simState({ car: { tractionControlOn: false, tractionControl1: 0 } }),
        parse({ setting: "tc-toggle" }),
        undefined,
      ).toggle,
    ).toBe("off");
    expect(
      keys.view(simState({ car: { tractionControl2: 3 } }), parse({ setting: "tc-toggle" }), undefined).toggle,
    ).toBe("na");
    expect(keys.view(null, parse({ setting: "tc-toggle" }), undefined).toggle).toBe("na");
  });

  it("is the slot's level for a View key and for a paired style with a value", () => {
    expect(shown({ setting: "view-tc-slot-1" }).value).toBe("3");
    expect(shown({ setting: "view-tc-slot-2" }).value).toBe("0");
    expect(shown({ setting: "view-tc-slot-3" }).value).toBe("---");
    expect(shown({ setting: "tc-slot-1", keyStyle: "split" }).value).toBe("3");
  });

  it("is the same for two levels that are shown the same, so the key is not drawn again", () => {
    for (const mode of [{ setting: "view-tc-slot-1" }, { setting: "tc-slot-1", keyStyle: "split" }]) {
      const at = (level: number) => keys.view(simState({ car: { tractionControl1: level } }), parse(mode), undefined);

      expect(at(4.3)).toEqual(at(4));
      expect(at(5)).not.toEqual(at(4));
    }
  });

  it("is nothing of the car for a style without a value", () => {
    expect(shown({ setting: "tc-slot-1", keyStyle: "legacy" })).toEqual({ value: null });
    expect(shown({ setting: "tc-slot-1", keyStyle: "big-glyph" })).toEqual({ value: null });
  });
});

describe("what a key needs bound", () => {
  const needsOf = (settings: SetupTractionSettings) => keys.needs(settings, { value: null });

  it("is both steps for a View key, and nothing for one a press does nothing on", () => {
    expect(needsOf(parse({ setting: "view-tc-slot-2" }))).toEqual({
      kind: "all",
      intents: ["tractionControl.slot2.increase", "tractionControl.slot2.decrease"],
    });
    expect(needsOf(parse({ setting: "view-tc-slot-2", dualPressEnabled: false }))).toBeNull();
  });
});

describe("how a key is drawn", () => {
  const look: KeyLook = { bindingMissing: false };
  const draw = (settings: Record<string, unknown>, car: Partial<CarState> = {}, its: KeyLook = look): string => {
    const parsed = parse(settings);

    return dataUriToSvg(keys.draw(keys.view(simState({ car }), parsed, undefined), parsed, its, {}));
  };

  it("titles each slot's icon and draws its two directions apart", () => {
    for (const slot of [1, 2, 3, 4]) {
      const increase = draw({ setting: `tc-slot-${slot}`, direction: "increase" });
      const decrease = draw({ setting: `tc-slot-${slot}`, direction: "decrease" });

      expect(increase).toContain(`>TC${slot}<`);
      expect(decrease).toContain(`>TC${slot}<`);
      expect(increase).not.toBe(decrease);
    }
  });

  it("shows the toggle's state in its status bar and in the colour of the border", () => {
    expect(draw({ setting: "tc-toggle" }, { tractionControlOn: true, tractionControl1: 2 })).toContain(">ON</text>");
    expect(draw({ setting: "tc-toggle" }, { tractionControlOn: false, tractionControl1: 0 })).toContain(">OFF</text>");

    const unknown = draw({ setting: "tc-toggle" }, {}, { bindingMissing: false, borderOverrides: { enabled: true } });

    expect(unknown).toContain(">N/A</text>");
    expect(unknown).toContain("#888888");
  });

  it("puts the warning over every kind of key", () => {
    for (const settings of [
      { setting: "tc-toggle" },
      { setting: "tc-slot-1" },
      { setting: "view-tc-slot-1" },
      { setting: "tc-slot-1", keyStyle: "split" },
      { setting: "tc-slot-1", keyStyle: "big-glyph" },
    ]) {
      expect(draw(settings), JSON.stringify(settings)).not.toContain("<polygon");
      expect(draw(settings, {}, { bindingMissing: true }), JSON.stringify(settings)).toContain("<polygon");
    }
  });
});

describe("a setup action's key", () => {
  let action: SetupTraction;

  beforeEach(() => {
    action = new SetupTraction(silentLogger);
  });

  describe("tap behavior", () => {
    it.each([
      [{ setting: "tc-toggle" }, "setupTractionTcToggle"],
      ...[1, 2, 3, 4].flatMap(
        (slot) =>
          [
            [{ setting: `tc-slot-${slot}`, direction: "increase" }, `setupTractionTcSlot${slot}Increase`],
            [{ setting: `tc-slot-${slot}`, direction: "decrease" }, `setupTractionTcSlot${slot}Decrease`],
          ] as const,
      ),
    ] as const)("%o taps %s once", async (settings, binding) => {
      await action.onKeyDown(fakeEvent("action-1", settings) as any);

      expect(deck.tap.mock.calls).toEqual([[binding]]);
    });
  });

  describe("drawing a key on the deck", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      deck.car({ tractionControlOn: true, tractionControl1: 3, tractionControl2: 5 });
    });

    it("draws the level of the View's own slot, and draws again when that changes", async () => {
      const ev = fakeEvent("action-1", { setting: "view-tc-slot-2" });
      await action.onWillAppear(ev as any);

      expect(ev.images.at(-1)).toContain(">5<");
      ev.images.length = 0;

      deck.car({ tractionControlOn: true, tractionControl1: 4, tractionControl2: 5 });
      await vi.advanceTimersByTimeAsync(200);
      expect(ev.images).toEqual([]);

      deck.car({ tractionControlOn: true, tractionControl1: 4, tractionControl2: 6 });
      await vi.advanceTimersByTimeAsync(200);
      expect(ev.images).toHaveLength(1);
      expect(ev.images[0]).toContain(">6<");
    });

    it("draws the toggle again only when it goes on or off", async () => {
      const ev = fakeEvent("action-1", { setting: "tc-toggle" });
      await action.onWillAppear(ev as any);
      ev.images.length = 0;

      deck.car({ tractionControlOn: true, tractionControl1: 4 });
      await vi.advanceTimersByTimeAsync(200);
      expect(ev.images).toEqual([]);

      deck.car({ tractionControlOn: false, tractionControl1: 0 });
      await vi.advanceTimersByTimeAsync(200);
      expect(ev.images).toHaveLength(1);
      expect(ev.images[0]).toContain(">OFF<");
    });

    it("warns while a binding the key needs is not set, and stops when it is", async () => {
      const ev = fakeEvent("action-1", { setting: "tc-slot-1", direction: "increase" });
      await action.onWillAppear(ev as any);

      expect(ev.images.at(-1)).toContain("<polygon");

      deck.bind("setupTractionTcSlot1Decrease");
      await vi.advanceTimersByTimeAsync(200);
      expect(ev.images.at(-1)).toContain("<polygon");

      deck.bind("setupTractionTcSlot1Increase");
      await vi.advanceTimersByTimeAsync(200);
      expect(ev.images.at(-1)).not.toContain("<polygon");
    });
  });

  describe("dual-press dispatch (issue #540)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      // It takes its clock when it is built.
      action = new SetupTraction(silentLogger);
    });

    const view = { setting: "view-tc-slot-1", dualPressEnabled: true };
    /** Holds a View key for `ms`. */
    const press = async (ms: number, settings: Record<string, unknown> = view): Promise<void> => {
      await action.onKeyDown(fakeEvent("action-1", settings) as any);
      expect(deck.tap).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(ms);
      await action.onKeyUp(fakeEvent("action-1", settings) as any);
    };

    it("steps up on a short press and down on a long one, by default", async () => {
      await press(100);
      expect(deck.tap.mock.calls).toEqual([["setupTractionTcSlot1Increase"]]);

      deck.tap.mockClear();
      await press(600);
      expect(deck.tap.mock.calls).toEqual([["setupTractionTcSlot1Decrease"]]);
    });

    it("turns the two round with the plugin-wide setting", async () => {
      deck.set({ dualPressDirections: "tap-decreases" });
      await press(100);
      expect(deck.tap.mock.calls).toEqual([["setupTractionTcSlot1Decrease"]]);

      deck.tap.mockClear();
      await press(600);
      expect(deck.tap.mock.calls).toEqual([["setupTractionTcSlot1Increase"]]);
    });

    it("sends nothing for a key-up without a key-down", async () => {
      await action.onKeyUp(fakeEvent("action-1", view) as any);

      expect(deck.tap).not.toHaveBeenCalled();
    });

    it("sends nothing with dual-press off", async () => {
      await press(100, { ...view, dualPressEnabled: false });

      expect(deck.tap).not.toHaveBeenCalled();
    });

    it.each([
      [
        "the mode has changed by the key-up",
        () => action.onKeyUp(fakeEvent("action-1", { setting: "tc-slot-1" }) as any),
      ],
      ["the key has disappeared", () => action.onWillDisappear(fakeEvent("action-1", view) as any)],
    ])("forgets the press when %s", async (_case, end) => {
      await action.onKeyDown(fakeEvent("action-1", view) as any);
      await end();
      await action.onKeyUp(fakeEvent("action-1", view) as any);

      expect(deck.tap).not.toHaveBeenCalled();
    });
  });

  describe("paired key styles", () => {
    it("parses keyStyle/pairPosition with defaults and catch-degradation", () => {
      const parsed = parse({ setting: "tc-slot-1" });
      expect(parsed.keyStyle).toBe("legacy");
      expect(parsed.pairPosition).toBe("auto");
      const degraded = parse({ setting: "tc-slot-1", keyStyle: "hologram" });
      expect(degraded.keyStyle).toBe("legacy");
      expect(degraded.setting).toBe("tc-slot-1"); // catch keeps the rest of the parse alive
    });
  });

  describe("hold-to-repeat wiring", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it("steps again and again while a paired-style key is held", async () => {
      const send = vi.spyOn(action as any, "sendIntent");
      const settings = { setting: "tc-slot-1", direction: "increase", keyStyle: "split" };

      await action.onKeyDown(fakeEvent("action-1", settings) as any);
      expect(deck.tap).toHaveBeenCalledTimes(1); // immediate first step

      await vi.advanceTimersByTimeAsync(500 + 150 * 3 + 20); // hold threshold + 3 intervals
      expect(deck.tap.mock.calls.length).toBeGreaterThanOrEqual(3);

      await action.onKeyUp(fakeEvent("action-1", settings) as any);
      const after = deck.tap.mock.calls.length;

      await vi.advanceTimersByTimeAsync(1000);
      expect(deck.tap.mock.calls.length).toBe(after); // stopped on release

      // Only the first is a new press; the sim is told the others are the same one, held.
      expect(send.mock.calls.map(([, options]) => (options as any).origin.isRepeat ?? false)).toEqual([
        false,
        ...Array.from({ length: after - 1 }, () => true),
      ]);
    });

    it("stops for new settings though the title is slow to send", async () => {
      const held = fakeEvent("action-1", { setting: "tc-slot-1", direction: "increase", keyStyle: "split" });
      const changed = fakeEvent("action-1", { setting: "tc-slot-2", direction: "increase", keyStyle: "split" });

      await action.onWillAppear(held as any);
      await action.onKeyDown(held as any);
      changed.action.setTitle.mockReturnValue(new Promise(() => {}));
      await action.onDidReceiveSettings(changed as any);
      deck.tap.mockClear();
      await vi.advanceTimersByTimeAsync(2000);

      expect(deck.tap).not.toHaveBeenCalled();
    });

    it("does not arm repeat for a legacy-style key", async () => {
      await action.onKeyDown(
        fakeEvent("action-1", { setting: "tc-slot-1", direction: "increase", keyStyle: "legacy" }) as any,
      );
      await vi.advanceTimersByTimeAsync(2000);

      expect(deck.tap).toHaveBeenCalledTimes(1);
    });
  });
});

// #1794 WI 2: a fresh key's keyStyle rides the stamp's write
// (`firstAppearanceUpdate`, #1928) and the dial.setting seed goes through
// `seedSettings` onto the newest record; the action reads the record after its
// writes. Each case runs over a host whose sends settle at once and one whose
// sends settle only when released: a synthetic delayed settlement, which keeps
// the handler parked in its awaited write while newer events queue behind it,
// so a PI change can arrive before the plugin's write is reflected.
describe("settings writes onto the newest record (#1928)", () => {
  const STAMP = "3.10.0";

  /** The action in a plugin that stamps new keys with its version. */
  async function stamped(warn: (message: string) => void = () => {}): Promise<SetupTraction> {
    deck.stop();
    deck = await NeutralDeck.start({ version: STAMP });

    return new SetupTraction({ ...silentLogger, warn });
  }

  /** The action with no stamp, so a write is the action's own. */
  function unstamped(): SetupTraction {
    return new SetupTraction(silentLogger);
  }

  /** The settings the key was last drawn with. */
  function lastDrawn(action: SetupTraction): () => SetupTractionSettings | undefined {
    const draw = vi.spyOn(action["keyView"], "draw");

    return () => draw.mock.lastCall?.[1] as SetupTractionSettings | undefined;
  }

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    describe("keypad keyStyle seed", () => {
      it("a fresh key with a PI change during the appear ends with the change plus split", async () => {
        const action = await stamped();
        const drawn = lastDrawn(action);
        const host = new OrderedActionHost(action, { holdSends });
        const change = { setting: "tc-slot-2", direction: "decrease" };

        host.appear({});
        host.piWrite(change);
        await host.drain();

        expect(host.stored).toEqual({ ...change, keyStyle: "split", addedWithVersion: STAMP });
        expect(action["getContextSettings"](host.context.id)).toEqual(host.stored);
        // Drawn from the record: the PI's payload carried no keyStyle.
        expect(drawn()).toMatchObject({ setting: "tc-slot-2", direction: "decrease", keyStyle: "split" });
        host.expectNoHandlerErrors();
      });

      it("a PI whole-form write without the seed, after the seed was written, gets it back", async () => {
        const action = await stamped();
        const drawn = lastDrawn(action);
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        await host.drain();

        expect(host.sent).toEqual([{ keyStyle: "split", addedWithVersion: STAMP }]);

        // The PI's view predates the seed.
        host.piWrite({ setting: "tc-slot-2" });
        await host.drain();

        expect(host.sent).toEqual([
          { keyStyle: "split", addedWithVersion: STAMP },
          { setting: "tc-slot-2", keyStyle: "split", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ setting: "tc-slot-2", keyStyle: "split", addedWithVersion: STAMP });
        expect(drawn()?.keyStyle).toBe("split");
        host.expectNoHandlerErrors();
      });

      it("never seeds a key delivered with settings but no keyStyle, across appearances and settings events", async () => {
        const warn = vi.fn();
        const action = await stamped(warn);
        const drawn = lastDrawn(action);
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ setting: "tc-slot-1" });
        await host.drain();
        host.piWrite({ setting: "tc-slot-2" });
        await host.drain();
        host.disappear();
        host.appear({ setting: "tc-slot-2" });
        host.piWrite({ setting: "tc-slot-2", direction: "decrease" });
        await host.drain();

        // Every write only stamps what the host delivered or the PI wrote: none adds a keyStyle.
        expect(host.sent).toEqual([
          { setting: "tc-slot-1", addedWithVersion: STAMP },
          { setting: "tc-slot-2", addedWithVersion: STAMP },
          // The second appearance waits behind the disappear; its stamp lands on the PI change that arrived meanwhile.
          { setting: "tc-slot-2", direction: "decrease", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ setting: "tc-slot-2", direction: "decrease", addedWithVersion: STAMP });
        expect(drawn()?.keyStyle).toBe("legacy");
        // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
        expect(warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("never overwrites a stored keyStyle", async () => {
        const warn = vi.fn();
        const action = await stamped(warn);
        const drawn = lastDrawn(action);
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ setting: "tc-slot-2", keyStyle: "legacy" });
        host.piWrite({ setting: "tc-slot-2", keyStyle: "edge-chevrons" });
        await host.drain();

        expect(host.sent).toEqual([
          { setting: "tc-slot-2", keyStyle: "legacy", addedWithVersion: STAMP },
          { setting: "tc-slot-2", keyStyle: "edge-chevrons", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ setting: "tc-slot-2", keyStyle: "edge-chevrons", addedWithVersion: STAMP });
        expect(drawn()?.keyStyle).toBe("edge-chevrons");
        // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
        expect(warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("keeps a style the user picked in a PI change during a fresh key's appear", async () => {
        const warn = vi.fn();
        const action = await stamped(warn);
        const drawn = lastDrawn(action);
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        host.piWrite({ keyStyle: "legacy" });
        await host.drain();
        // A later whole-form write keeps the user's pick too.
        host.piWrite({ keyStyle: "legacy", setting: "tc-slot-2" });
        await host.drain();

        expect(host.sent).toEqual([
          // The appear runs before the PI change arrives, so the fresh key is seeded first; the user's pick replaces it.
          { addedWithVersion: STAMP, keyStyle: "split" },
          { keyStyle: "legacy", addedWithVersion: STAMP },
          { keyStyle: "legacy", setting: "tc-slot-2", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ keyStyle: "legacy", setting: "tc-slot-2", addedWithVersion: STAMP });
        expect(drawn()?.keyStyle).toBe("legacy");
        // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
        expect(warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("keeps both the stamp and the seed through one appearance", async () => {
        const action = await stamped();
        const drawn = lastDrawn(action);
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        await host.drain();

        expect(host.sent).toEqual([{ addedWithVersion: STAMP, keyStyle: "split" }]);
        expect(host.stored).toEqual({ addedWithVersion: STAMP, keyStyle: "split" });
        expect(drawn()?.keyStyle).toBe("split");
        host.expectNoHandlerErrors();
      });

      it("keeps the stamp, the seed and a PI change made during the appear", async () => {
        const action = await stamped();
        const drawn = lastDrawn(action);
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        host.piWrite({ setting: "tc-slot-3" });
        await host.drain();

        expect(host.stored).toEqual({ setting: "tc-slot-3", keyStyle: "split", addedWithVersion: STAMP });
        expect(drawn()).toMatchObject({ setting: "tc-slot-3", keyStyle: "split" });
        host.expectNoHandlerErrors();
      });
    });

    describe("dial dial.setting seed", () => {
      /** The dial surface, its lifecycle members spied. */
      function spyDialSurface(action: SetupTraction) {
        const surface = action["dialSurface"];

        return {
          willAppear: vi.spyOn(surface, "willAppear").mockResolvedValue(undefined),
          didReceiveSettings: vi.spyOn(surface, "didReceiveSettings").mockResolvedValue(undefined),
        };
      }

      it("lands the seed and keeps a PI change made during the appear", async () => {
        const action = unstamped();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ setting: "tc-slot-2" });
        host.piWrite({ setting: "tc-slot-2", dial: { pressAction: "toggle-tc" } });
        await host.drain();

        expect(host.stored).toEqual({
          setting: "tc-slot-2",
          dial: { pressAction: "toggle-tc", setting: "tc-slot-2" },
        });
        // The surface is handed the record, not the PI's payload (which would parse to tc-slot-1).
        expect(surface.didReceiveSettings).toHaveBeenLastCalledWith(
          host.context,
          expect.objectContaining({ setting: "tc-slot-2", pressAction: "toggle-tc" }),
        );
        host.expectNoHandlerErrors();
      });

      it("keeps a stored dial's own setting, from a PI change during the appear", async () => {
        const action = unstamped();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ setting: "tc-slot-2" });
        host.piWrite({ setting: "tc-slot-2", dial: { setting: "tc-slot-3" } });
        await host.drain();

        expect(host.sent).toEqual([]);
        expect(host.stored).toEqual({ setting: "tc-slot-2", dial: { setting: "tc-slot-3" } });
        expect(surface.didReceiveSettings).toHaveBeenLastCalledWith(
          host.context,
          expect.objectContaining({ setting: "tc-slot-3" }),
        );
        host.expectNoHandlerErrors();
      });

      it("never seeds a dial delivered with a dial stored", async () => {
        const action = unstamped();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ setting: "tc-slot-2", dial: { setting: "tc-slot-1" } });
        host.piWrite({ setting: "tc-slot-2" });
        await host.drain();

        expect(host.sent).toEqual([]);
        expect(surface.willAppear).toHaveBeenCalledWith(
          host.context,
          expect.objectContaining({ setting: "tc-slot-1" }),
        );
        host.expectNoHandlerErrors();
      });

      it("hands the dial surface the record on appear and after a PI write that dropped the seed", async () => {
        const action = await stamped();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ setting: "tc-slot-2" });
        await host.drain();

        expect(host.stored).toEqual({ setting: "tc-slot-2", addedWithVersion: STAMP, dial: { setting: "tc-slot-2" } });
        expect(surface.willAppear).toHaveBeenCalledExactlyOnceWith(
          host.context,
          expect.objectContaining({ setting: "tc-slot-2" }),
        );

        // A PI whole-form write from a view older than the seed and the stamp.
        host.piWrite({ setting: "tc-slot-2" });
        await host.drain();

        expect(host.stored).toEqual({ setting: "tc-slot-2", dial: { setting: "tc-slot-2" }, addedWithVersion: STAMP });
        expect(surface.didReceiveSettings).toHaveBeenLastCalledWith(
          host.context,
          expect.objectContaining({ setting: "tc-slot-2" }),
        );
        host.expectNoHandlerErrors();
      });
    });
  });
});
