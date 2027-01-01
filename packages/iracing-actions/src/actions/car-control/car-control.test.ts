import { silentLogger } from "@iracedeck/logger";
import type { CarState } from "@iracedeck/sim-contract";
import { createFakeCommander, type FakeCommander } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ignitionTemplate from "../../../icons/car-control-ignition.svg";
import starterTemplate from "../../../icons/car-control-starter.svg";
import {
  dialContext,
  eventOf,
  keyContext,
  lastImage,
  type TestContext,
  textsOf,
} from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { CarControl, CarControlSettings } from "./car-control.js";
import { STARTER_CHUK_MS, STARTER_CRANK_FRAMES_MS } from "./starter-flash.js";

// What every control draws and sends over iRacing is in `moved-actions.replay.test.ts`.

const VISOR_CAR = { hasVisorTearoffs: true, hasSingleWipe: false, hasWiperSwitch: false } as const;
const WIPER_CAR = { hasVisorTearoffs: false, hasSingleWipe: true, hasWiperSwitch: true } as const;

let deck: NeutralDeck;
let commander: FakeCommander;
let release: ReturnType<typeof vi.spyOn>;
let action: CarControl;
let key: TestContext;

const sent = (): string[] => commander.sent.map(({ intent, press }) => (press ? `${intent} (${press})` : intent));

async function appear(settings: Record<string, unknown>, context = key): Promise<void> {
  await action.onWillAppear(eventOf(context, settings));
}

beforeEach(async () => {
  vi.useFakeTimers();
  commander = createFakeCommander();
  release = vi.spyOn(commander, "release");
  deck = await NeutralDeck.start({ commander });
  action = new CarControl(silentLogger);
  key = keyContext();
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
});

describe("what a press asks for", () => {
  it.each([
    ["pit-speed-limiter", "controls.togglePitLimiter"],
    ["push-to-pass", "controls.pushToPass"],
    ["drs", "controls.drs"],
    ["tear-off-visor", "controls.tearOffVisor"],
    ["ignition", "controls.ignition"],
    ["pause-sim", "session.togglePause"],
    ["second-up-shift", "controls.shiftUp"],
    ["second-down-shift", "controls.shiftDown"],
    ["starter", "controls.startEngine (hold)"],
    ["headlight-flash", "controls.flashHeadlights (hold)"],
    ["handbrake", "controls.handbrake (hold)"],
    ["second-clutch", "controls.clutch (hold)"],
    ["enter-exit-tow", "session.enterOrLeaveCar (hold)"],
    ["escape", "interface.escape (hold)"],
  ])("%s asks for %s, from a key and from a dial", async (control, asked) => {
    await action.onKeyDown(eventOf(key, { control }));
    await action.onKeyUp(eventOf(key, { control }));
    await action.onDialDown(eventOf(dialContext(), { control }));
    await action.onDialUp(eventOf(dialContext(), { control }));

    expect(sent()).toEqual([asked, asked]);
  });
});

describe("auto-hold", () => {
  const press = (settings: Record<string, unknown>, context = key) => action.onKeyDown(eventOf(context, settings));
  const ESCAPE = { control: "escape", autoHold: true };
  const TOW = { control: "enter-exit-tow", autoHoldStates: ["tow"] };

  it("holds Escape for a second and a half, whenever the key is let go", async () => {
    await press(ESCAPE);
    await action.onKeyUp(eventOf(key, ESCAPE));
    await vi.advanceTimersByTimeAsync(1499);
    expect(release).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(sent()).toEqual(["interface.escape (hold)"]);
    expect(release).toHaveBeenCalledExactlyOnceWith("key");
  });

  it("ends at a second press, which asks for nothing more", async () => {
    await press(ESCAPE);
    await press(ESCAPE);

    expect(sent()).toHaveLength(1);
    expect(release).toHaveBeenCalledOnce();
  });

  it("holds the car's key only in the states the user chose it for", async () => {
    deck.state({ car: { isDriverIn: true, isInPitStall: false }, session: { kind: "race" } });
    await press(TOW);
    await vi.advanceTimersByTimeAsync(1500);
    expect(release).toHaveBeenCalledExactlyOnceWith("key");

    deck.state({ car: { isDriverIn: true, isInPitStall: true }, session: { kind: "race" } });
    await press(TOW);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent()).toHaveLength(2);
    expect(release).toHaveBeenCalledOnce();
  });

  it("never holds it for getting in, which takes one press", async () => {
    await press({ control: "enter-exit-tow", autoHoldStates: ["exit-car", "reset-to-pits", "tow"] });
    await vi.advanceTimersByTimeAsync(5000);

    expect(release).not.toHaveBeenCalled();
  });
});

describe("Wipers and Visor (#1463)", () => {
  const SETTINGS = { control: "wipers-and-visor" };

  async function pressFor(ms: number, settings: Record<string, unknown> = SETTINGS): Promise<void> {
    await action.onKeyDown(eventOf(key, settings));
    await vi.advanceTimersByTimeAsync(ms);
    await action.onKeyUp(eventOf(key, settings));
  }

  it("tears off a visor film as the key goes down", async () => {
    deck.car(VISOR_CAR);
    await action.onKeyDown(eventOf(key, SETTINGS));
    expect(sent()).toEqual(["controls.tearOffVisor"]);

    await action.onKeyUp(eventOf(key, SETTINGS));
    expect(sent()).toHaveLength(1);
  });

  it("wipes once on a tap and switches the wipers on a long press, or the other way round", async () => {
    deck.car(WIPER_CAR);
    await pressFor(10);
    await pressFor(700);
    expect(sent()).toEqual(["controls.triggerWipers", "controls.toggleWipers"]);

    await pressFor(10, { ...SETTINGS, wipersOnTap: "toggle" });
    expect(sent().at(-1)).toBe("controls.toggleWipers");
  });

  it("follows the user's long-press time", async () => {
    deck.car(WIPER_CAR);
    deck.set({ dualPressThresholdMs: 1000 });
    await pressFor(700);

    expect(sent()).toEqual(["controls.triggerWipers"]);
  });

  it("does nothing until it knows the car, or if the car changed during the press", async () => {
    await pressFor(10);

    deck.car(WIPER_CAR);
    await action.onKeyDown(eventOf(key, SETTINGS));
    deck.car({});
    await action.onKeyUp(eventOf(key, SETTINGS));

    expect(sent()).toEqual([]);
  });

  it("shows what a tap does in the car, and warns only of a binding that car needs", async () => {
    deck.stop();
    deck = await NeutralDeck.start();
    deck.bind("cockpitMiscTriggerWipers");
    await appear(SETTINGS);
    expect(textsOf(lastImage(key))).toEqual(["WIPERS", "VISOR"]);
    expect(lastImage(key)).not.toContain("<polygon");

    deck.car(WIPER_CAR);
    await vi.advanceTimersByTimeAsync(200);
    expect(textsOf(lastImage(key))).toEqual(["TRIGGER", "WIPERS"]);
    expect(lastImage(key)).not.toContain("<polygon");

    deck.car(VISOR_CAR);
    await vi.advanceTimersByTimeAsync(200);
    expect(textsOf(lastImage(key))).toContain("TEAR OFF");
    expect(lastImage(key)).toContain("<polygon");
  });
});

describe("the Starter's flash (#1438)", () => {
  const STARTER = { control: "starter" };
  const images = (): number => key.setImage.mock.calls.length;
  const isLit = (): boolean => !lastImage(key).includes('<g opacity="0.45">');
  const says = (): string | undefined => textsOf(lastImage(key)).at(-1);
  const engine = (state: CarState["engine"]) => deck.car({ isDriverIn: true, engine: state });
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const letGo = () => action.onKeyUp(eventOf(key, STARTER));

  /** A press, and what waits behind it for the first frame. */
  async function press(settings: Record<string, unknown> = STARTER): Promise<void> {
    await action.onKeyDown(eventOf(key, settings));
    await wait(0);
  }

  beforeEach(async () => {
    engine("stopped");
    await appear(STARTER);
    await wait(200);
  });

  it("blinks slowly first and then faster, for as long as the key is held", async () => {
    expect([...STARTER_CRANK_FRAMES_MS].sort((a, b) => b - a)).toEqual(STARTER_CRANK_FRAMES_MS);
    expect(STARTER_CRANK_FRAMES_MS.at(-1)).toBeGreaterThanOrEqual(100);

    await press();
    let lit = true;

    for (const frame of [...STARTER_CRANK_FRAMES_MS, 120, 120]) {
      expect([isLit(), says()]).toEqual([lit, "OFF"]);

      const before = images();

      await wait(frame - 1);
      expect(images()).toBe(before);
      await wait(1);
      lit = !lit;
    }
  });

  it("starts after the hold has gone out, but doesn't wait for it to arrive", async () => {
    vi.spyOn(commander, "send").mockReturnValue(new Promise(() => {}));
    void action.onKeyDown(eventOf(key, STARTER));

    expect(commander.send).toHaveBeenCalledOnce();
    expect(isLit()).toBe(false);

    await wait(0);
    expect(isLit()).toBe(true);
  });

  it("goes on while the engine cranks, and ends as soon as it runs", async () => {
    await press();
    engine("cranking");
    await wait(STARTER_CRANK_FRAMES_MS[0]);
    expect([isLit(), says()]).toEqual([false, "ON"]);

    await wait(STARTER_CRANK_FRAMES_MS[1] + 100);
    engine("running");
    await wait(100);
    const before = images();

    expect([isLit(), says()]).toEqual([true, "ON"]);
    await wait(3000);
    expect(images()).toBe(before);
  });

  it("ends when the key is let go", async () => {
    await press();
    await letGo();
    expect(isLit()).toBe(false);

    const before = images();

    await wait(3000);
    expect(images()).toBe(before);
  });

  it("ends when the sim closes under a key that is still held", async () => {
    await press();
    await deck.closeSim();
    await wait(200);
    expect(isLit()).toBe(false);

    const before = images();

    await wait(3000);
    expect(images()).toBe(before);
  });

  it("starts from the first frame again at the next press", async () => {
    await press();
    await wait(3000);
    await letGo();
    await press();
    await wait(STARTER_CRANK_FRAMES_MS[0] - 1);
    expect(isLit()).toBe(true);
    await wait(1);
    expect(isLit()).toBe(false);
  });

  it("dims once on an engine that runs already, however short the press", async () => {
    engine("running");
    await wait(200);
    await press();
    await letGo();
    expect([isLit(), says()]).toEqual([false, "ON"]);

    await wait(STARTER_CHUK_MS - 1);
    expect(isLit()).toBe(false);
    await wait(1);
    expect(isLit()).toBe(true);
  });

  it("is left out when the Starter has no binding, since nothing is sent", async () => {
    deck.stop();
    deck = await NeutralDeck.start();
    engine("stopped");
    await appear(STARTER);
    await press();

    expect(isLit()).toBe(false);
  });

  it("ends with the key's settings, and with the key", async () => {
    await press();
    await action.onDidReceiveSettings(eventOf(key, STARTER));
    let before = images();

    await wait(3000);
    expect(isLit()).toBe(false);
    expect(images()).toBe(before);

    await press();
    await action.onWillDisappear(eventOf(key, STARTER));
    before = images();
    await wait(3000);
    expect(images()).toBe(before);
  });

  it("doesn't start for a press of another control", async () => {
    await press({ control: "ignition" });

    expect(isLit()).toBe(false);
  });
});

describe("the press sound's shape (#269)", () => {
  const HOLD = { kind: "hold", thresholdMs: 640 };
  const TAP = { kind: "tap" };

  const shapeOf = (settings: Record<string, unknown>) => {
    const shape = action.keyPressShape(eventOf(key, settings));

    expect(action.dialPressShape(eventOf(dialContext(), settings))).toEqual(shape);

    return shape;
  };

  beforeEach(() => deck.set({ dualPressThresholdMs: 640 }));

  it("is a hold for the controls that last as long as the press", () => {
    for (const control of ["headlight-flash", "handbrake", "second-clutch"]) {
      expect(shapeOf({ control })).toEqual(HOLD);
    }
  });

  it("is a tap for the rest", () => {
    for (const control of ["ignition", "pit-speed-limiter", "pause-sim", "push-to-pass", "drs", "second-up-shift"]) {
      expect(shapeOf({ control })).toEqual(TAP);
    }
  });

  it("is a tap where the car or the sim says when to let go, with and without auto-hold (#2267)", () => {
    expect(shapeOf({ control: "starter" })).toEqual(TAP);
    expect(shapeOf({ control: "escape" })).toEqual(TAP);
    expect(shapeOf({ control: "escape", autoHold: true })).toEqual(TAP);

    const onTrack = { isDriverIn: true, isInPitStall: false };
    const sims = {
      "enter-car": { car: { isDriverIn: false } },
      "exit-car": { car: { isDriverIn: true, isInPitStall: true } },
      "reset-to-pits": { car: onTrack, session: { kind: "practice" } },
      tow: { car: onTrack, session: { kind: "race" } },
    } as const;

    for (const [state, sim] of Object.entries(sims)) {
      deck.state(sim);
      expect(shapeOf({ control: "enter-exit-tow" })).toEqual(TAP);
      expect(shapeOf({ control: "enter-exit-tow", autoHoldStates: [state] })).toEqual(TAP);
    }
  });

  it("follows the car for Wipers and Visor", () => {
    const settings = { control: "wipers-and-visor" };

    expect(shapeOf(settings)).toEqual({ kind: "none" });
    deck.car(VISOR_CAR);
    expect(shapeOf(settings)).toEqual(TAP);
    deck.car(WIPER_CAR);
    expect(shapeOf(settings)).toEqual({ kind: "release", thresholdMs: 640, short: true, long: true });
  });
});

describe("the settings", () => {
  it("read an unknown pit speed unit as auto and keep the key's others (#1476)", () => {
    expect(CarControlSettings.safeParse({ control: "warp-drive" }).success).toBe(false);
    expect(CarControlSettings.parse({ control: "escape", autoHold: "true", pitSpeedUnit: "knots" })).toMatchObject({
      control: "escape",
      autoHold: true,
      pitSpeedUnit: "auto",
    });
  });
});

describe("the Ignition's and the Starter's title (#561)", () => {
  const titleOf = (template: string) => JSON.parse(/<desc>([\s\S]*?)<\/desc>/.exec(template)![1]).title;

  it("says nothing the status bar or the artwork says already", () => {
    expect(titleOf(ignitionTemplate).text).toBe("IGNITION");
    expect(titleOf(starterTemplate)).toMatchObject({ text: "ENGINE\nSTART", showTitle: false });
  });

  it("can't be moved onto them", () => {
    for (const template of [ignitionTemplate, starterTemplate]) {
      expect(titleOf(template).locked).toEqual(
        expect.arrayContaining(["showTitle", "fontSize", "position", "customPosition"]),
      );
    }
  });
});
