import { matchDeprecations } from "@iracedeck/app-constants";
import { dataUriToSvg, isSimHubReachable } from "@iracedeck/deck-core";
import { type ILogger, silentLogger } from "@iracedeck/logger";
import { simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetBlackBoxDispatchQueue } from "../../shared/black-box.js";
import { describeLateInput } from "../../shared/dial-late-input.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { setupDialView } from "../../shared/setup-dial-surface.js";
import { DialSettings, SETUP_CHASSIS_DIAL } from "./setup-chassis-dial.js";
import { SETUP_CHASSIS_UUID, SetupChassis } from "./setup-chassis.js";

/**
 * What only Setup Chassis's dial does: its two gestures of its own, the arrows
 * beside a spring and the units it is shown in (#953). What every setup dial
 * does is in `../../shared/setup-dial-surface.test.ts`, and what turning it
 * presses in `../setup-actions.test.ts`.
 */

vi.mock("@iracedeck/deck-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-core")>()),
  isSimHubReachable: vi.fn(() => true),
}));

function dialContext(id: string) {
  return {
    id,
    isKey: () => false,
    isDial: () => true,
    dialCanvas: () => ({ id: "sd-plus-strip", width: 200, height: 100 }) as const,
    setDialCanvas: vi.fn().mockResolvedValue(undefined),
    setImage: vi.fn().mockResolvedValue(undefined),
    setTitle: vi.fn().mockResolvedValue(undefined),
    setSettings: vi.fn().mockResolvedValue(undefined),
    setFeedback: vi.fn().mockResolvedValue(undefined),
    setTriggerDescription: vi.fn().mockResolvedValue(undefined),
  };
}

type DialContext = ReturnType<typeof dialContext>;

function basicEvent(action: DialContext, settings: Record<string, unknown> = {}) {
  return { action, payload: { settings }, isSuperseded: () => false, hasAppearanceEnded: () => false };
}

function dialSettings(dial: Record<string, unknown>) {
  return { dial };
}

/** The last frame pushed to the dial's screen, as an SVG. */
function lastBox(ctx: DialContext): string {
  return dataUriToSvg(ctx.setDialCanvas.mock.calls.at(-1)?.[0] as string);
}

/** The arrow on one side of the box, or undefined when it has none. */
function marker(svg: string, side: "left" | "right"): string | undefined {
  return new RegExp(`<polygon data-side="${side}"[^>]*>`).exec(svg)?.[0];
}

let deck: NeutralDeck;
let action: SetupChassis;
const warn = vi.fn();

beforeEach(async () => {
  vi.useFakeTimers();
  vi.mocked(isSimHubReachable).mockReturnValue(true);
  resetBlackBoxDispatchQueue();
  warn.mockReset();
  deck = await NeutralDeck.start();
  deck.car({});

  const logger: ILogger = { ...silentLogger, warn, createScope: () => logger };

  action = new SetupChassis(logger);
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function appear(ctx: DialContext, settings: Record<string, unknown> = {}) {
  await action.onWillAppear(basicEvent(ctx, settings) as never);
}

describe("Setup Chassis's dial", () => {
  describe("the units of a spring (#953)", () => {
    const shown = (units: string, unitSystem: "metric" | "imperial") =>
      setupDialView<DialSettings>(SETUP_CHASSIS_DIAL).view(
        simState({ pit: { leftRearSpringChange: 0.003175 }, display: { unitSystem } }),
        DialSettings.parse({ setting: "lr-spring", units }),
        null,
      ).value;

    it("are the sim's own unless the dial says otherwise", () => {
      expect(shown("auto", "metric")).toBe("3 mm");
      expect(shown("auto", "imperial")).toBe('0.125"');
      expect(shown("imperial", "metric")).toBe('0.125"');
      expect(shown("metric", "imperial")).toBe("3 mm");
    });

    it("and its gestures are the default for a value from a newer version, which loses nothing else", () => {
      expect(DialSettings.parse({ setting: "rr-spring", units: "furlongs", pressAction: "launch" })).toMatchObject({
        setting: "rr-spring",
        units: "auto",
        pressAction: "none",
      });
    });
  });

  const lateInputSettings = dialSettings({
    setting: "lr-spring",
    pressAction: "toggle-spring-side",
    longPressAction: "toggle-spring-side",
    tapAction: "toggle-spring-side",
    longTouchAction: "toggle-spring-side",
  });

  describeLateInput({
    appear: async (id) => {
      const ctx = dialContext(id);
      await appear(ctx, lateInputSettings);

      return ctx;
    },
    disappear: (ctx) => action.onWillDisappear(basicEvent(ctx, lateInputSettings) as never),
    rotate: (ctx) =>
      action.onDialRotate({ action: ctx, payload: { settings: lateInputSettings, ticks: 1, pressed: false } } as never),
    down: (ctx) => action.onDialDown(basicEvent(ctx, lateInputSettings) as never),
    up: (ctx) => action.onDialUp(basicEvent(ctx, lateInputSettings) as never),
    touchTap: (ctx, hold) =>
      action.onTouchTap({ action: ctx, payload: { settings: lateInputSettings, tapPos: [0, 0], hold } } as never),
    contexts: () => action["dialSurface"]["contextsState"],
    sent: (ctx) => ({
      tapBinding: deck.tap,
      setDialCanvas: ctx.setDialCanvas,
      setTriggerDescription: ctx.setTriggerDescription,
      setSettings: ctx.setSettings,
    }),
  });

  it("reads a gesture from what the dial was last set to, not from the input's own settings", async () => {
    const ctx = dialContext("d-stored");
    await appear(ctx, lateInputSettings);
    ctx.setSettings.mockClear();

    await action.onTouchTap({
      action: ctx,
      payload: { settings: dialSettings({ setting: "lr-spring" }), tapPos: [0, 0], hold: false },
    } as never);

    expect(ctx.setSettings).toHaveBeenCalled();
  });

  describe("the arrows beside a spring (#953)", () => {
    it.each([
      ["lr-spring", "left", "right"],
      ["rr-spring", "right", "left"],
    ] as const)("light the side %s is on", async (setting, lit, dim) => {
      const ctx = dialContext("d1");
      await appear(ctx, dialSettings({ setting }));

      expect(marker(lastBox(ctx), lit)).not.toContain("opacity");
      expect(marker(lastBox(ctx), dim)).toContain("opacity");
    });

    it("aren't there for another value", async () => {
      const ctx = dialContext("d1");
      await appear(ctx, dialSettings({ setting: "front-arb" }));

      expect(lastBox(ctx)).not.toContain("data-side");
    });
  });

  describe("Show Pit Stop Black Box (#953)", () => {
    beforeEach(() => {
      deck.bind("blackBoxLapTiming", "blackBoxPitStop");
    });

    it("opens the box on a press and on a touch", async () => {
      const ctx = dialContext("d1");
      const settings = dialSettings({
        setting: "lr-spring",
        pressAction: "show-pit-stop-black-box",
        tapAction: "show-pit-stop-black-box",
      });
      await appear(ctx, settings);

      expect(ctx.setTriggerDescription).toHaveBeenLastCalledWith(
        expect.objectContaining({ push: "Show Pit Stop Box", touch: "Show Pit Stop Box" }),
      );

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialUp(basicEvent(ctx, settings) as never);
      await action.onTouchTap({ action: ctx, payload: { settings, tapPos: [0, 0], hold: false } } as never);

      expect(deck.tapSequence.mock.calls.map(([keys]) => keys)).toEqual([
        ["blackBoxLapTiming", "blackBoxPitStop"],
        ["blackBoxLapTiming", "blackBoxPitStop"],
      ]);
      expect(deck.tap).not.toHaveBeenCalled();
    });

    it("previews nothing while it is held, since no sim says which box is open", async () => {
      const ctx = dialContext("d1");
      const settings = dialSettings({ setting: "lr-spring", longPressAction: "show-pit-stop-black-box" });
      await appear(ctx, settings);
      ctx.setDialCanvas.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await vi.advanceTimersByTimeAsync(600);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
    });
  });

  describe("Switch LR/RR Spring gesture (#953)", () => {
    it("flips the dial from LR to RR spring on a short press, preserving the keypad settings", async () => {
      const ctx = dialContext("d1");
      const settings = {
        setting: "differential-preload",
        dial: { setting: "lr-spring", pressAction: "toggle-spring-side" },
      };
      await appear(ctx, settings);

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(ctx.setSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          setting: "differential-preload",
          dial: expect.objectContaining({ setting: "rr-spring", pressAction: "toggle-spring-side" }),
        }),
      );
    });

    it("re-renders the strip for the new side after the flip", async () => {
      const ctx = dialContext("d1");
      const settings = { dial: { setting: "lr-spring", pressAction: "toggle-spring-side" } };
      await appear(ctx, settings);
      ctx.setDialCanvas.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      const svg = lastBox(ctx);

      expect(marker(svg, "right")).not.toContain("opacity");
      expect(svg).toContain("RR SPR");
    });

    it("toggles back on the next press without a settings echo", async () => {
      const ctx = dialContext("d1");
      const settings = { dial: { setting: "lr-spring", pressAction: "toggle-spring-side" } };
      await appear(ctx, settings);

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialUp(basicEvent(ctx, settings) as never);
      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      const lastWrite = ctx.setSettings.mock.calls.at(-1)?.[0] as { dial: { setting: string } };
      expect(lastWrite.dial.setting).toBe("lr-spring");
    });

    it("jumps to the LR spring when a non-spring setting is selected", async () => {
      const ctx = dialContext("d1");
      const settings = { dial: { setting: "differential-preload", tapAction: "toggle-spring-side" } };
      await appear(ctx, settings);

      await action.onTouchTap({ action: ctx, payload: { settings, hold: false } } as never);

      const lastWrite = ctx.setSettings.mock.calls.at(-1)?.[0] as { dial: { setting: string } };
      expect(lastWrite.dial.setting).toBe("lr-spring");
    });

    it("writes the flip onto the full stored settings when the input's payload is {} (#1929)", async () => {
      const ctx = dialContext("d-empty");
      const settings = { setting: "front-arb", dial: { setting: "lr-spring", pressAction: "toggle-spring-side" } };
      await appear(ctx, settings);
      ctx.setSettings.mockClear();

      // A host that backfills input payloads from a cache with no entry for the context.
      await action.onDialDown(basicEvent(ctx, {}) as never);
      await action.onDialUp(basicEvent(ctx, {}) as never);

      expect(ctx.setSettings.mock.calls).toEqual([
        [{ setting: "front-arb", dial: { setting: "rr-spring", pressAction: "toggle-spring-side" } }],
      ]);
      expect(warn).not.toHaveBeenCalled();
    });

    it("never merges over the input's payload: a stale one is not the base of the write (#1929)", async () => {
      const ctx = dialContext("d-stale");
      const settings = { setting: "front-arb", dial: { setting: "lr-spring", pressAction: "toggle-spring-side" } };
      await appear(ctx, settings);
      ctx.setSettings.mockClear();
      const stale = { setting: "rear-arb", dial: { setting: "lr-spring", pressAction: "toggle-spring-side" } };

      await action.onDialDown(basicEvent(ctx, stale) as never);
      await action.onDialUp(basicEvent(ctx, stale) as never);

      expect(ctx.setSettings.mock.calls).toEqual([
        [{ setting: "front-arb", dial: { setting: "rr-spring", pressAction: "toggle-spring-side" } }],
      ]);
    });

    it("a second press while the first write is in flight flips back, not the same way (#957)", async () => {
      const ctx = dialContext("d-double");
      const settings = { dial: { setting: "lr-spring", pressAction: "toggle-spring-side" } };
      await appear(ctx, settings);
      ctx.setSettings.mockClear();
      // The first write never settles until released, like a slow host.
      let release: () => void = () => {};
      ctx.setSettings.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));

      await action.onDialDown(basicEvent(ctx, settings) as never);
      const first = action.onDialUp(basicEvent(ctx, settings) as never);
      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialUp(basicEvent(ctx, settings) as never);
      release();
      await first;

      const sides = ctx.setSettings.mock.calls.map((call) => (call[0] as { dial: { setting: string } }).dial.setting);
      expect(sides).toEqual(["rr-spring", "lr-spring"]);
    });

    it("keeps the migrated spring ids when a flip lands before the next appearance (#1928)", async () => {
      const ctx = dialContext("d-legacy");
      const legacy = { setting: "left-spring", dial: { setting: "left-spring", pressAction: "toggle-spring-side" } };
      await appear(ctx, legacy);
      expect(ctx.setSettings.mock.calls).toEqual([
        [{ setting: "lr-spring", dial: { setting: "lr-spring", pressAction: "toggle-spring-side" } }],
      ]);
      ctx.setSettings.mockClear();

      // The press carries what the host held before it stored the rename: the
      // flip is written onto the record, so neither id goes back to its old name.
      await action.onDialDown(basicEvent(ctx, legacy) as never);
      await action.onDialUp(basicEvent(ctx, legacy) as never);

      expect(ctx.setSettings.mock.calls).toEqual([
        [{ setting: "lr-spring", dial: { setting: "rr-spring", pressAction: "toggle-spring-side" } }],
      ]);
    });
  });

  describe("hold preview (#1120)", () => {
    const held = (dial: Record<string, unknown> = {}) =>
      dialSettings({ setting: "lr-spring", pressAction: "none", longPressAction: "toggle-spring-side", ...dial });

    it("draws the pending side when the hold passes the threshold, and not before", async () => {
      const ctx = dialContext("hp1");
      const settings = held();
      deck.state({ pit: { leftRearSpringChange: 0.00254 } });
      await appear(ctx, settings);
      ctx.setDialCanvas.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(499);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);

      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(1);
      const decoded = lastBox(ctx);

      expect(decoded).toContain(">RR SPR<");
      expect(decoded).toContain("data-pending-bar");
      // The live spring offset is replaced for the duration.
      expect(decoded).not.toContain(">3 mm<");
    });

    it("flips the side marker with the previewed text so the arrow cannot disagree", async () => {
      const ctx = dialContext("hp2");
      const settings = held();
      await appear(ctx, settings);

      const before = lastBox(ctx);

      // Before the hold: LR is the edited side, so the left arrow is lit.
      expect(marker(before, "left")).not.toContain("opacity");
      expect(marker(before, "right")).toContain("opacity");

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(500);

      const during = lastBox(ctx);

      expect(during).toContain(">RR SPR<");
      expect(marker(during, "right")).not.toContain("opacity");
      expect(marker(during, "left")).toContain("opacity");
    });

    it("previews LR SPR from a non-spring setting, which has no marker of its own", async () => {
      const ctx = dialContext("hp3");
      const settings = held({ setting: "differential-preload" });
      await appear(ctx, settings);

      expect(lastBox(ctx)).not.toContain("data-side");

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(500);

      const during = lastBox(ctx);

      expect(during).toContain(">LR SPR<");
      expect(marker(during, "left")).not.toContain("opacity");
    });

    it("selects the side the preview promised when the hold is released", async () => {
      const ctx = dialContext("hp4");
      const settings = held();
      await appear(ctx, settings);

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(500);
      const promised = lastBox(ctx).includes(">RR SPR<") ? "rr-spring" : "lr-spring";
      ctx.setDialCanvas.mockClear();

      await action.onDialUp(basicEvent(ctx, settings) as never);

      const lastWrite = ctx.setSettings.mock.calls.at(-1)?.[0] as { dial: { setting: string } };

      expect(lastWrite.dial.setting).toBe(promised);
      // The normal frame is back: the new side as the LABEL, no pending mark.
      const decoded = lastBox(ctx);

      expect(decoded).not.toContain("data-pending-bar");
      expect(decoded).toContain(">RR SPR<");
    });
  });

  describe("dial gesture writes (#1929)", () => {
    // Switch LR/RR Spring writes `dial.setting` through the writer the action
    // binds to the input event, onto the context's newest settings record,
    // never over the input's payload. Every case runs on the REAL record.
    const stored = {
      setting: "front-arb",
      dial: { setting: "lr-spring", pressAction: "toggle-spring-side" },
    };
    const switched = (settings: typeof stored, side = "rr-spring") => ({
      ...settings,
      dial: { ...settings.dial, setting: side },
    });

    function event(ctx: DialContext, settings: Record<string, unknown>, superseded = () => false) {
      return { action: ctx, payload: { settings }, isSuperseded: superseded };
    }

    function surfaceSide(id: string): string | undefined {
      const contexts = action["dialSurface"]["contextsState"] as ReadonlyMap<string, { dial: { setting: string } }>;

      return contexts.get(id)?.dial.setting;
    }

    function recordOf(id: string) {
      return action["getContextSettings"](id);
    }

    describe.each(["immediate", "deferred"] as const)("over a host whose write resolves %s", (host) => {
      // The deferred host resolves each write only when the test releases it,
      // as the Mirabox and Ulanzi websocket does: a Property Inspector change
      // can arrive while the plugin's write is still in flight.
      let held: Array<() => void> = [];

      function hostContext(id: string) {
        const ctx = dialContext(id);
        held = [];

        if (host === "deferred") {
          ctx.setSettings.mockImplementation(() => new Promise<void>((resolve) => held.push(resolve)));
        }

        return ctx;
      }

      /** Lets `work` run, releasing every write it holds, until it settles. */
      async function settle<T>(work: Promise<T>): Promise<T> {
        let done = false;
        const tracked = work.finally(() => {
          done = true;
        });

        for (let turn = 0; turn < 200 && !done; turn++) {
          for (const release of held.splice(0)) release();

          await Promise.resolve();
        }

        return tracked;
      }

      async function flush(): Promise<void> {
        for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      }

      async function press(ctx: DialContext, settings: Record<string, unknown>) {
        await action.onDialDown(event(ctx, settings) as never);

        return action.onDialUp(event(ctx, settings) as never);
      }

      it("applies a superseded gesture's patch onto the newer settings", async () => {
        const ctx = hostContext("w-superseded");
        let piArrived = false;
        const superseded = () => piArrived;
        await action.onWillAppear(event(ctx, stored, superseded) as never);
        await action.onDialDown(event(ctx, stored, superseded) as never);

        // The PI's change arrives while the release is handled, queued behind it.
        piArrived = true;
        await settle(action.onDialUp(event(ctx, stored, superseded) as never));

        // Not written over the older settings: parked for the newer ones.
        expect(ctx.setSettings).not.toHaveBeenCalled();

        const pi = { ...stored, setting: "rear-arb", dial: { ...stored.dial, units: "metric" } };
        await settle(action.onDidReceiveSettings(event(ctx, pi) as never));

        expect(ctx.setSettings.mock.calls).toEqual([[switched(pi)]]);
        expect(recordOf("w-superseded")).toEqual(switched(pi));
      });

      it("leaves the surface on the record's side after a superseded gesture's settings event", async () => {
        const ctx = hostContext("w-superseded-ctx");
        let piArrived = false;
        const superseded = () => piArrived;
        await action.onWillAppear(event(ctx, stored, superseded) as never);
        await action.onDialDown(event(ctx, stored, superseded) as never);
        piArrived = true;
        await settle(action.onDialUp(event(ctx, stored, superseded) as never));
        const pi = { ...stored, setting: "rear-arb" };
        await settle(action.onDidReceiveSettings(event(ctx, pi) as never));

        expect(surfaceSide("w-superseded-ctx")).toBe("rr-spring");
      });

      it("a PI's third value for the gesture's key, arriving before the write, wins", async () => {
        const ctx = hostContext("w-third");
        let piArrived = false;
        const superseded = () => piArrived;
        await action.onWillAppear(event(ctx, stored, superseded) as never);
        await action.onDialDown(event(ctx, stored, superseded) as never);

        // The PI's change arrives while the release is handled, so the
        // gesture's write parks behind it.
        piArrived = true;
        await settle(action.onDialUp(event(ctx, stored, superseded) as never));
        const pi = { ...stored, dial: { ...stored.dial, setting: "rear-arb" } };
        await settle(action.onDidReceiveSettings(event(ctx, pi) as never));

        // The parked write yields: the host keeps the object the PI stored.
        expect(ctx.setSettings).not.toHaveBeenCalled();
        expect(recordOf("w-third")).toEqual(pi);
        expect(surfaceSide("w-third")).toBe("rear-arb");
      });

      it("writes over a value the dial does not know, arriving before the write", async () => {
        const ctx = hostContext("w-unknown");
        let piArrived = false;
        const superseded = () => piArrived;
        await action.onWillAppear(event(ctx, stored, superseded) as never);
        await action.onDialDown(event(ctx, stored, superseded) as never);

        // A settings change carrying a Mode this build does not know (a newer
        // version's) arrives while the release is handled; the write parks.
        piArrived = true;
        await settle(action.onDialUp(event(ctx, stored, superseded) as never));
        const newer = { ...stored, dial: { ...stored.dial, setting: "lf-mystery" } };
        await settle(action.onDidReceiveSettings(event(ctx, newer) as never));

        // Not a choice the dial accepts, so the gesture does not yield to it.
        expect(ctx.setSettings.mock.calls).toEqual([[switched(newer)]]);
        expect(recordOf("w-unknown")).toEqual(switched(newer));
        expect(surfaceSide("w-unknown")).toBe("rr-spring");
      });

      it("keeps both the gesture and a PI change made after the write", async () => {
        const ctx = hostContext("w-pi-after");
        await action.onWillAppear(event(ctx, stored) as never);

        const up = press(ctx, stored);
        await flush();

        // The write is sent at once (and, on the deferred host, still in flight).
        expect(ctx.setSettings.mock.calls).toEqual([[switched(stored)]]);

        // The PI, refreshed by that write, changes the keypad setting. The context's
        // events run one at a time, so its settings event lands after the gesture.
        await settle(up);
        const pi = { ...switched(stored), setting: "rear-arb" };
        await settle(action.onDidReceiveSettings(event(ctx, pi) as never));

        expect(ctx.setSettings).toHaveBeenCalledTimes(1);
        expect(recordOf("w-pi-after")).toEqual(pi);
        expect(surfaceSide("w-pi-after")).toBe("rr-spring");

        // The next press flips from the PI's object and keeps its change.
        await settle(press(ctx, pi));

        expect(ctx.setSettings.mock.calls.at(-1)).toEqual([switched(pi, "lr-spring")]);
      });

      it("writes the patch onto the full record when the input's payload is {}", async () => {
        const ctx = hostContext("w-empty");
        await action.onWillAppear(event(ctx, stored) as never);

        await settle(press(ctx, {}));

        expect(ctx.setSettings.mock.calls).toEqual([[switched(stored)]]);
        expect(recordOf("w-empty")).toEqual(switched(stored));
        expect(warn).not.toHaveBeenCalled();
      });

      it("a second press while the first write is in flight flips back (#957)", async () => {
        const ctx = hostContext("w-double");
        await action.onWillAppear(event(ctx, stored) as never);

        // The first write is in flight (on the deferred host) when the second press lands.
        const first = press(ctx, stored);
        await flush();
        const second = press(ctx, stored);
        await settle(Promise.all([first, second]));

        expect(ctx.setSettings.mock.calls.map(([written]) => written.dial.setting)).toEqual(["rr-spring", "lr-spring"]);
        expect(recordOf("w-double")).toEqual(stored);
      });

      it("the deprecation badge reads the written side at once", async () => {
        // The badge decision BaseAction.showsDeprecation makes (#1813), with
        // badges on: the rules matched over the context's newest record.
        const rule = {
          id: "test-setup-chassis-dial-rr-spring",
          actionUuids: [SETUP_CHASSIS_UUID],
          deprecatedIn: "3.12.0",
          setting: {
            surface: "dial",
            paths: ["dial.setting"],
            unsetValue: "differential-preload",
            values: ["rr-spring"],
          },
          replacement: { actionUuid: "com.iracedeck.sd.core.test", actionName: "Test" },
        } as const;
        const showsDeprecation = (id: string) => matchDeprecations([rule], "dial", recordOf(id)).length > 0;
        const ctx = hostContext("w-badge");
        await action.onWillAppear(event(ctx, stored) as never);

        expect(showsDeprecation("w-badge")).toBe(false);

        const up = press(ctx, stored);
        await flush();

        // Decided on the record, which took the write before it was awaited.
        expect(showsDeprecation("w-badge")).toBe(true);

        await settle(up);

        expect(showsDeprecation("w-badge")).toBe(true);
      });
    });
  });
});
