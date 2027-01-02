/**
 * Replay Control's dial (#1316) on the neutral contract (#714): what each mode
 * reads and each turn and gesture asks for, and what the action does around it.
 * That its images are the ones it drew before the move is
 * `replay-control-dial.replay.test.ts`'s, over a recorded session.
 */
import { dataUriToSvg, type DeckTriggerDescription } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import { type SimIntent, type SimState, UNKNOWN_REPLAY } from "@iracedeck/sim-contract";
import { createFakeCommander, type FakeCommander, simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { describeLateInput } from "../../shared/dial-late-input.test-support.js";
import { describePressThreshold } from "../../shared/dial-press-threshold.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { actionPressShapes, describePressShapes } from "../../shared/press-shape.test-support.js";
import {
  _resetReplayBusyIndicator,
  REPLAY_BUSY_FRAME_MS,
  REPLAY_BUSY_NOT_DONE_MS,
} from "../../shared/replay-busy-indicator.js";
import { REPLAY_DIAL_GESTURE_COMMANDS } from "./replay-control-commands.js";
import { type ActiveGesture, GESTURES, resolveDialGesture } from "./replay-control-dial-gestures.js";
import { DIAL_MODES, REPLAY_DIAL_MODE_LABELS } from "./replay-control-dial-modes.js";
import {
  type IncidentTarget,
  REPLAY_DIAL_GESTURES,
  REPLAY_DIAL_MODES,
  type ReplayControlDialMode,
  ReplayControlDialSettings,
} from "./replay-control-dial-settings.js";
import { buildTriggerDescription, longPressOutcome, replayDialView } from "./replay-control-dial-view.js";
import { ReplayControl } from "./replay-control.js";

type Groups = NonNullable<Parameters<typeof simState>[0]>;

const dialOf = (stored: Record<string, unknown> = {}): ReplayControlDialSettings =>
  ReplayControlDialSettings.parse(stored);

/** A replay on screen, with a car on camera. */
const inReplay = (replay: Groups["replay"] = {}, camera: Groups["camera"] = {}): Groups => ({
  replay: { isOnScreen: true, speed: 1, ...replay },
  camera: { carNumber: "42", canShowMyCar: true, ...camera },
});

/** The driver's own car, live. */
const LIVE: Groups = { camera: { carNumber: "42", canShowMyCar: true } };

const CAMERA_MODES: readonly ReplayControlDialMode[] = ["track-order", "car-number", "race-position"];
const REPLAY_MODES = REPLAY_DIAL_MODES.filter((mode) => !CAMERA_MODES.includes(mode));
const CAMERA_GESTURES: readonly ActiveGesture[] = [
  "jump-to-my-car",
  "focus-on-leader",
  "focus-on-incident",
  "focus-on-most-exciting",
];
const ACTIVE_GESTURES = Object.keys(GESTURES) as ActiveGesture[];

describe("what a turn asks for", () => {
  const turn = (mode: ReplayControlDialMode, ticks: number, state = inReplay(), stored = {}) =>
    DIAL_MODES[mode].turn(ticks, simState(state), dialOf({ mode, ...stored }));

  it("Speed Control goes along the ticked speeds, and nowhere from its ends", () => {
    expect(turn("speed", 1)).toEqual({ intent: "replay.setSpeed", value: 2 });
    expect(turn("speed", -5)).toEqual({ intent: "replay.setSpeed", value: -0.5 });
    expect(turn("speed", 1, inReplay({ speed: 8 }))).toBeNull();
    expect(turn("speed", 1, inReplay(), { speedStops: { 2: false } })).toEqual({ intent: "replay.setSpeed", value: 4 });
  });

  it("Speed Control reads a speed the sim doesn't tell as a pause", () => {
    expect(turn("speed", 1, inReplay({ speed: null }))).toEqual({ intent: "replay.setSpeed", value: 0.25 });
  });

  it.each<[ReplayControlDialMode, SimIntent, SimIntent]>([
    ["frame-jog", "replay.frameForward", "replay.frameBackward"],
    ["lap", "replay.nextLap", "replay.previousLap"],
    ["session", "replay.nextSession", "replay.previousSession"],
    ["incident", "replay.nextIncident", "replay.previousIncident"],
    ["track-order", "camera.nextCar", "camera.previousCar"],
    // Clockwise the number on the dial gets lower: P4, then P3.
    ["car-number", "camera.previousCarNumber", "camera.nextCarNumber"],
    ["race-position", "camera.previousPosition", "camera.nextPosition"],
  ])("%s takes a step a detent, all in one", (mode, clockwise, counterClockwise) => {
    expect(turn(mode, 1)).toEqual({ intent: clockwise, steps: 1 });
    expect(turn(mode, 37)).toEqual({ intent: clockwise, steps: 37 });
    expect(turn(mode, -3)).toEqual({ intent: counterClockwise, steps: 3 });
  });

  it.each<[IncidentTarget, SimIntent, SimIntent]>([
    ["all-cars", "replay.nextIncident", "replay.previousIncident"],
    ["viewed-car", "replay.viewedCar.incident.next", "replay.viewedCar.incident.previous"],
    ["always-my-car", "replay.myCar.incident.next", "replay.myCar.incident.previous"],
  ])("Incident goes through those of %s (#1641)", (incidentTarget, clockwise, counterClockwise) => {
    expect(turn("incident", 2, inReplay(), { incidentTarget })).toEqual({ intent: clockwise, steps: 2 });
    expect(turn("incident", -1, inReplay(), { incidentTarget })).toEqual({ intent: counterClockwise, steps: 1 });
  });
});

describe("what each mode reads", () => {
  const read = (mode: ReplayControlDialMode, state: Groups, stored = {}) =>
    DIAL_MODES[mode].read(simState(state), dialOf({ mode, ...stored }));

  it("Speed Control: the speed, and the one to resume at while paused", () => {
    expect(read("speed", inReplay({ speed: -0.25 }))).toMatchObject({ value: "-1/4x", caption: "" });
    expect(read("speed", inReplay({ speed: 0, resumeSpeed: -4 }))).toMatchObject({
      value: "PAUSED",
      caption: "◄ 4x",
    });
    expect(read("speed", inReplay({ speed: 0 })).caption).toBe("► 1x");
  });

  it("Speed Control's marks agree with its turns, at every speed", () => {
    const dial = dialOf();

    for (const speed of [-16, -8, -1, -0.25, 0, 0.0625, 3, 8, 16]) {
      const state = simState(inReplay({ speed }));

      expect(DIAL_MODES.speed.read(state, dial).sides, String(speed)).toEqual({
        left: DIAL_MODES.speed.turn(-1, state, dial) !== null,
        right: DIAL_MODES.speed.turn(1, state, dial) !== null,
      });
    }
  });

  it("Frame Jog: the moment to the hundredth, over how it plays", () => {
    expect(read("frame-jog", inReplay({ time: 83.456, speed: 0 }))).toMatchObject({
      value: "1:23.46",
      caption: "PAUSED",
    });
    expect(read("frame-jog", inReplay({ time: null })).value).toBe("");
  });

  it("Lap: the lap of the laps, over the time; its marks follow where there is one to go to", () => {
    const canStep = { ...UNKNOWN_REPLAY.canStep, lap: { back: false, forward: true } };

    expect(read("lap", inReplay({ lap: 12, lapsTotal: 25, time: 83.4, canStep }))).toMatchObject({
      value: "12/25",
      caption: "1:23",
      sides: { left: false, right: true },
    });
  });

  it("Session: its name in capitals, over the lap; its marks follow where there is one to go to", () => {
    const canStep = { ...UNKNOWN_REPLAY.canStep, session: { back: true, forward: false } };

    expect(read("session", inReplay({ sessionName: "Lone Qualify", lap: 2, canStep }))).toMatchObject({
      value: "LONE QUALIFY",
      caption: "2",
      sides: { left: true, right: false },
    });
    expect(read("session", inReplay()).value).toBe("");
  });

  it("Incident: the time", () => {
    expect(read("incident", inReplay({ time: 83.4 }))).toMatchObject({ value: "1:23", caption: "" });
  });

  it("Incident of one car (#1641): that car's number, and its marks follow where there is one to go to", () => {
    const canStep = {
      ...UNKNOWN_REPLAY.canStep,
      viewedCar: { incident: { back: true, forward: false } },
      myCar: { incident: { back: false, forward: true } },
    };
    const state = { ...inReplay({ time: 83.4, canStep }), car: { number: "7" } };

    expect(read("incident", state, { incidentTarget: "viewed-car" })).toMatchObject({
      value: "1:23",
      caption: "#42",
      sides: { left: true, right: false },
    });
    expect(read("incident", state, { incidentTarget: "always-my-car" })).toMatchObject({
      value: "1:23",
      caption: "#7",
      sides: { left: false, right: true },
    });
    expect(read("incident", { ...state, car: { number: null } }, { incidentTarget: "always-my-car" }).caption).toBe("");
  });

  it.each(["lap", "session", "incident"] as const)(
    "%s counts down the steps of its own search, and no other's",
    (mode) => {
      const other = mode === "lap" ? "session" : "lap";
      const caption = (search: NonNullable<Groups["replay"]>["search"]) => read(mode, inReplay({ search })).caption;

      expect(caption({ for: mode, stepsLeft: 3 })).toBe("+3");
      expect(caption({ for: mode, stepsLeft: -2 })).toBe("-2");
      expect(caption({ for: mode, stepsLeft: 0 })).toBe(caption(null));
      expect(caption({ for: other, stepsLeft: 3 })).toBe(caption(null));
    },
  );

  it("Track Order: the car between the one behind and the one ahead", () => {
    const beside = { onTrack: { behind: "7", ahead: "112" }, byNumber: null, byPosition: null };

    expect(read("track-order", inReplay({}, { beside }))).toMatchObject({
      value: "#42",
      neighbours: { left: "#7", right: "#112" },
    });
    expect(read("track-order", inReplay({}, { carNumber: null }))).toMatchObject({ value: "", neighbours: null });
  });

  it("Cars by Number and by Position: the higher number on the left, where counter-clockwise leads", () => {
    const beside = {
      onTrack: null,
      byNumber: { previous: "41", next: "77" },
      byPosition: { previous: 3, current: 4, next: 5 },
    };
    const state = inReplay({}, { position: 9, beside });

    expect(read("car-number", state)).toMatchObject({ value: "#42", neighbours: { left: "#77", right: "#41" } });
    expect(read("race-position", state)).toMatchObject({
      value: "P4",
      caption: "#42",
      neighbours: { left: "P5", right: "P3" },
      sides: { left: true, right: true },
    });
    // A car the order leaves out has no place in it, whatever the standings say.
    const leftOut = { ...beside, byPosition: { previous: 3, current: null, next: 5 } };
    expect(read("race-position", inReplay({}, { position: 9, beside: leftOut }))).toMatchObject({ value: "P--" });
    // With no cars beside it, the place is all there is to go by.
    expect(read("race-position", inReplay({}, { position: 1 }))).toMatchObject({ value: "P1", neighbours: null });
    expect(read("race-position", inReplay())).toMatchObject({
      value: "P--",
      neighbours: null,
      sides: { left: false, right: false },
    });
  });
});

describe("the modes", () => {
  it("each has a label of its own", () => {
    expect(REPLAY_DIAL_MODE_LABELS).toHaveLength(REPLAY_DIAL_MODES.length);
    expect(new Set(REPLAY_DIAL_MODE_LABELS).size).toBe(REPLAY_DIAL_MODES.length);
  });

  it("the ones that move only the camera work live, and no other (#1806)", () => {
    expect(REPLAY_DIAL_MODES.filter((mode) => DIAL_MODES[mode].worksLive)).toEqual(CAMERA_MODES);
  });
});

describe("the gestures", () => {
  const asks = (gesture: ActiveGesture, replay: Groups["replay"] = {}) =>
    GESTURES[gesture].request(simState(inReplay(replay)));

  it("Play/Pause pauses a replay that moves either way, and resumes a paused one at its last speed", () => {
    expect(asks("play-pause", { speed: 4 })).toEqual({ intent: "replay.stop" });
    expect(asks("play-pause", { speed: -0.5 })).toEqual({ intent: "replay.stop" });
    expect(asks("play-pause", { speed: 0, resumeSpeed: -2 })).toEqual({ intent: "replay.setSpeed", value: -2 });
    expect(asks("play-pause", { speed: 0, resumeSpeed: null })).toEqual({ intent: "replay.setSpeed", value: 1 });
  });

  it("the rest ask for the same whatever the replay does", () => {
    expect(asks("set-1x-play", { speed: -8 })).toEqual({ intent: "replay.setSpeed", value: 1 });
    expect(asks("reverse")).toEqual({ intent: "replay.reverse" });
    expect(asks("jump-to-live")).toEqual({ intent: "replay.jumpToLive" });
    expect(asks("jump-to-race-start")).toEqual({ intent: "replay.jumpToRaceStart" });
    expect(asks("jump-to-my-car")).toEqual({ intent: "camera.myCar" });
    expect(asks("focus-on-leader")).toEqual({ intent: "camera.leader" });
    expect(asks("focus-on-incident")).toEqual({ intent: "camera.incident" });
    expect(asks("focus-on-most-exciting")).toEqual({ intent: "camera.mostExciting" });
  });

  it.each(ACTIVE_GESTURES)("%s asks for nothing its row of the catalog leaves out", (gesture) => {
    const listed = JSON.stringify(REPLAY_DIAL_GESTURE_COMMANDS[gesture]);

    for (const speed of [0, 1]) expect(listed).toContain(`"${asks(gesture, { speed }).intent}"`);
  });

  it("the ones that move only the camera work live, and no other (#1806)", () => {
    expect(ACTIVE_GESTURES.filter((gesture) => GESTURES[gesture].worksLive)).toEqual(CAMERA_GESTURES);
  });

  it.each(REPLAY_DIAL_MODES)("Mode default in %s is the way back from its turns (#801)", (mode) => {
    expect(resolveDialGesture("mode-default", mode)).toBe(
      CAMERA_MODES.includes(mode) ? "jump-to-my-car" : "set-1x-play",
    );
  });

  it("any other pick is the same in every mode, and None is none", () => {
    for (const mode of REPLAY_DIAL_MODES) {
      expect(resolveDialGesture("none", mode)).toBeNull();

      for (const gesture of ACTIVE_GESTURES) expect(resolveDialGesture(gesture, mode)).toBe(gesture);
    }

    expect(REPLAY_DIAL_GESTURES).toHaveLength(ACTIVE_GESTURES.length + 2);
  });
});

describe("what letting go would lead to (#1120)", () => {
  const outcome = (longPressAction: string, state: Groups | null, mode = "speed") =>
    longPressOutcome(state && simState(state), dialOf({ mode, longPressAction }));

  it("says it", () => {
    expect(outcome("play-pause", inReplay({ speed: 4 }))).toBe("PAUSE");
    expect(outcome("play-pause", inReplay({ speed: 0, resumeSpeed: -4 }))).toBe("◄ 4x");
    expect(outcome("set-1x-play", inReplay({ speed: 4 }))).toBe("► 1x");
    expect(outcome("reverse", inReplay({ speed: 4 }))).toBe("◄ 4x");
    expect(outcome("reverse", inReplay({ speed: 0, resumeSpeed: -2 }))).toBe("► 2x");
    expect(outcome("play-pause", inReplay({ speed: null }))).toBeNull();
    expect(outcome("reverse", inReplay({ speed: null }))).toBeNull();
    expect(outcome("jump-to-live", inReplay())).toBe("LIVE");
    expect(outcome("jump-to-race-start", inReplay({ hasRace: true }))).toBe("START");
    expect(outcome("jump-to-my-car", inReplay())).toBe("MY CAR");
    expect(outcome("mode-default", inReplay(), "track-order")).toBe("MY CAR");
  });

  it("promises nothing where nothing would happen, or nobody can tell what", () => {
    expect(outcome("jump-to-race-start", inReplay({ hasRace: false }))).toBeNull();
    expect(outcome("jump-to-my-car", inReplay({}, { canShowMyCar: false }))).toBeNull();
    expect(outcome("focus-on-leader", inReplay())).toBeNull();
    expect(outcome("none", inReplay())).toBeNull();
  });

  it.each(ACTIVE_GESTURES)("%s says something live only if it works there, and nothing with no sim", (gesture) => {
    expect(outcome(gesture, LIVE) !== null).toBe(gesture === "jump-to-my-car");
    expect(outcome(gesture, null)).toBeNull();
  });
});

describe("what the dial's screen shows", () => {
  const shown = (state: Groups | null, stored: Record<string, unknown> = {}, isHeld = false) =>
    replayDialView.view(state && simState(state), dialOf(stored), { isHeld, mark: undefined });

  it.each(REPLAY_MODES)("%s reads nothing outside a replay, where a turn does nothing", (mode) => {
    expect(shown(inReplay(), { mode }).readout).not.toBeNull();
    expect(shown(LIVE, { mode }).readout).toBeNull();
    expect(shown(null, { mode }).readout).toBeNull();
  });

  it.each(CAMERA_MODES)("%s reads the camera live too, and nothing with no sim", (mode) => {
    expect(shown(LIVE, { mode }).readout).not.toBeNull();
    expect(shown(null, { mode }).readout).toBeNull();
  });

  it("the outcome is there only while the button is held", () => {
    expect(shown(inReplay(), {}, true).outcome).toBe("► 1x");
    expect(shown(inReplay()).outcome).toBeNull();
  });

  it("warns of a missing binding only where a turn does something", () => {
    const dial = dialOf({ mode: "track-order" });

    expect(replayDialView.needs(dial, shown(LIVE, { mode: "track-order" }))).not.toBeNull();
    expect(replayDialView.needs(dial, shown(null, { mode: "track-order" }))).toBeNull();
  });
});

describe("the host's hints", () => {
  it("name the turn and the gestures, the long press in brackets", () => {
    expect(buildTriggerDescription(dialOf({ mode: "frame-jog", tapAction: "reverse" }))).toEqual({
      rotate: "Next / previous frame",
      push: "Play/Pause (hold: Set 1x and play)",
      touch: "Reverse direction",
    } satisfies DeckTriggerDescription);
  });

  it("name what Mode default does in the dial's mode", () => {
    expect(buildTriggerDescription(dialOf({ mode: "race-position" })).push).toBe("Play/Pause (hold: Jump to My Car)");
  });

  it("leave out what does nothing", () => {
    expect(buildTriggerDescription(dialOf({ pressAction: "none", longTouchAction: "jump-to-live" }))).toEqual({
      rotate: "Replay speed",
      push: "Hold: Set 1x and play",
      longTouch: "Jump to Live",
    });
    expect(buildTriggerDescription(dialOf({ pressAction: "none", longPressAction: "none" }))).toEqual({
      rotate: "Replay speed",
    });
  });
});

const STRIP = { id: "sd-plus-strip", width: 200, height: 100 } as const;

function dialContext(id = "dial-1") {
  return {
    id,
    isKey: () => false,
    isDial: () => true,
    dialCanvas: () => STRIP,
    setDialCanvas: vi.fn(async (_image: string) => {}),
    setImage: vi.fn(async () => {}),
    setTitle: vi.fn(async () => {}),
    setSettings: vi.fn(async () => {}),
    setFeedback: vi.fn(async () => {}),
    setTriggerDescription: vi.fn(async () => {}),
  };
}

type DialContext = ReturnType<typeof dialContext>;

const event = (action: DialContext, dial: Record<string, unknown>, payload: Record<string, unknown> = {}) =>
  ({
    action,
    payload: { settings: { dial }, ...payload },
    isSuperseded: () => false,
    hasAppearanceEnded: () => false,
  }) as never;

describe("the dial", () => {
  let deck: NeutralDeck;
  let sim: FakeCommander;
  let action: ReplayControl;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
    sim = createFakeCommander();
    deck = await NeutralDeck.start({ commander: sim });
    deck.state(inReplay());
    action = new ReplayControl(silentLogger);
  });

  afterEach(() => {
    _resetReplayBusyIndicator();
    deck.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function appear(ctx: DialContext, dial: Record<string, unknown> = {}): Promise<DialContext> {
    await action.onWillAppear(event(ctx, dial));

    return ctx;
  }

  const change = (ctx: DialContext, dial: Record<string, unknown>) => action.onDidReceiveSettings(event(ctx, dial));
  const disappear = (ctx: DialContext) => action.onWillDisappear(event(ctx, {}));
  const turn = (ctx: DialContext, dial: Record<string, unknown>, ticks: number, pressed = false) =>
    action.onDialRotate(event(ctx, dial, { ticks, pressed }));
  const down = (ctx: DialContext, dial: Record<string, unknown> = {}) => action.onDialDown(event(ctx, dial));
  const up = (ctx: DialContext) => action.onDialUp(event(ctx, {}));
  const touch = (ctx: DialContext, dial: Record<string, unknown>, hold: boolean) =>
    action.onTouchTap(event(ctx, dial, { tapPos: [0, 0], hold }));
  const asked = () => sim.sent.map(({ intent }) => intent);

  /** Presses the dial for `ms`, and lets go. */
  async function press(ctx: DialContext, dial: Record<string, unknown> = {}, ms = 0): Promise<void> {
    await down(ctx, dial);
    await vi.advanceTimersByTimeAsync(ms);
    await up(ctx);
  }

  /** The dial's screen, once everything drawn has gone out. */
  async function screen(ctx: DialContext): Promise<string> {
    await vi.advanceTimersByTimeAsync(110);

    return dataUriToSvg(ctx.setDialCanvas.mock.lastCall?.[0] ?? "");
  }

  const markOn = (svg: string): string | null => /data-caption-mark="([\w-]+)"/.exec(svg)?.[1] ?? null;

  describePressShapes({
    dialContext: (id) => dialContext(id),
    appear: async (ctx, dial) => {
      await appear(ctx, dial);
    },
    ...actionPressShapes(() => action),
    gesture: "jump-to-live",
    setThresholdMs: (ms) => {
      deck.set({ dualPressThresholdMs: ms });
    },
    readsStoredSettings: false,
  });

  const everySlot = {
    pressAction: "jump-to-live",
    longPressAction: "jump-to-live",
    tapAction: "jump-to-live",
    longTouchAction: "jump-to-live",
  };

  describeLateInput({
    appear: (id) => appear(dialContext(id), everySlot),
    disappear,
    rotate: (ctx) => turn(ctx, everySlot, 1),
    down: (ctx) => down(ctx, everySlot),
    up,
    touchTap: (ctx, hold) => touch(ctx, everySlot, hold),
    contexts: () => action["dialSurface"]["contextsState"],
    sent: (ctx) => ({
      setDialCanvas: ctx.setDialCanvas,
      setTriggerDescription: ctx.setTriggerDescription,
      send: { mock: { calls: sim.sent } },
    }),
  });

  describe("a turn", () => {
    it("asks for its steps as the turn of a dial", async () => {
      const dial = { mode: "lap" };
      const ctx = await appear(dialContext(), dial);

      await turn(ctx, dial, -3);

      expect(sim.sent).toEqual([
        { intent: "replay.previousLap", steps: 3, origin: { contextId: "dial-1", isDial: true, isRepeat: true } },
      ]);
    });

    it("of no detents, or beyond the last speed, asks for nothing", async () => {
      const ctx = await appear(dialContext());

      await turn(ctx, {}, 0);
      deck.state(inReplay({ speed: 8 }));
      await turn(ctx, {}, 1);

      expect(sim.sent).toEqual([]);
    });

    it.each(REPLAY_MODES)("in %s asks for nothing outside a replay", async (mode) => {
      deck.state(LIVE);
      const ctx = await appear(dialContext(), { mode });

      await turn(ctx, { mode }, 1);

      expect(sim.sent).toEqual([]);
    });

    it.each(CAMERA_MODES)("in %s switches the camera live too, and asks for nothing with no sim", async (mode) => {
      deck.state(LIVE);
      const ctx = await appear(dialContext(), { mode });

      await turn(ctx, { mode }, 1);
      deck.state(null);
      await turn(ctx, { mode }, 1);

      expect(sim.sent).toHaveLength(1);
    });

    it("of the camera is wanted for as long as that very dial is on the screen", async () => {
      const dial = { mode: "track-order" };
      const ctx = await appear(dialContext(), dial);

      await turn(ctx, dial, 1);
      const isStillWanted = sim.sent[0].isStillWanted;

      expect(isStillWanted?.()).toBe(true);
      await disappear(ctx);
      expect(isStillWanted?.()).toBe(false);
      await appear(dialContext(), dial);
      expect(isStillWanted?.()).toBe(false);
    });

    it("of the replay is never taken back, so it isn't asked whether it is wanted", async () => {
      const ctx = await appear(dialContext());

      await turn(ctx, {}, 1);

      expect(sim.sent[0]).not.toHaveProperty("isStillWanted");
    });
  });

  describe("a press", () => {
    const dial = { pressAction: "reverse", longPressAction: "jump-to-live" };

    it("is short or long by how long it is held, as no part of a turn", async () => {
      const ctx = await appear(dialContext(), dial);

      await press(ctx, dial, 400);
      await press(ctx, dial, 600);

      expect(sim.sent).toEqual([
        { intent: "replay.reverse", origin: { contextId: "dial-1", isDial: true, isRepeat: false } },
        { intent: "replay.jumpToLive", origin: { contextId: "dial-1", isDial: true, isRepeat: false } },
      ]);
    });

    it("that is turned meanwhile only turns", async () => {
      const ctx = await appear(dialContext(), dial);

      await down(ctx, dial);
      await turn(ctx, dial, 1, true);
      await vi.advanceTimersByTimeAsync(600);
      await up(ctx);

      expect(asked()).toEqual(["replay.setSpeed"]);
    });

    it("whose start was never told, or whose end was lost, does nothing by itself", async () => {
      const ctx = await appear(dialContext(), dial);

      await up(ctx);
      await down(ctx, dial);
      await vi.advanceTimersByTimeAsync(600);
      await press(ctx, dial);

      expect(asked()).toEqual(["replay.reverse"]);
    });

    it("does nothing with None", async () => {
      const none = { pressAction: "none", longPressAction: "none" };
      const ctx = await appear(dialContext(), none);

      await press(ctx, none);
      await press(ctx, none, 600);

      expect(sim.sent).toEqual([]);
    });

    it.each(ACTIVE_GESTURES)("of %s live asks for it only if it moves the camera alone", async (pressAction) => {
      deck.state(LIVE);
      const ctx = await appear(dialContext(), { pressAction });

      await press(ctx, { pressAction });
      deck.state(null);
      await press(ctx, { pressAction });

      expect(sim.sent).toHaveLength(CAMERA_GESTURES.includes(pressAction) ? 1 : 0);
    });

    it("is never long where the host can't tell a hold", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      const ctx = await appear(dialContext(), dial);

      await press(ctx, dial, 5000);
      await touch(ctx, { tapAction: "jump-to-live" }, false);

      expect(asked()).toEqual(["replay.reverse"]);
      expect(ctx.setTriggerDescription).not.toHaveBeenCalled();
    });
  });

  it("a touch does what its slot says, and nothing at first", async () => {
    const dial = { tapAction: "focus-on-leader", longTouchAction: "reverse" };
    const ctx = await appear(dialContext(), dial);

    await touch(ctx, {}, false);
    await touch(ctx, {}, true);
    await touch(ctx, dial, false);
    await touch(ctx, dial, true);

    expect(asked()).toEqual(["camera.leader", "replay.reverse"]);
  });

  describe("a hold", () => {
    const LIVE_ON_HOLD = { pressAction: "none", longPressAction: "jump-to-live" };
    const isShown = async (ctx: DialContext, text = "LIVE") => (await screen(ctx)).includes(`>${text}<`);

    describePressThreshold({
      setThresholdMs: (ms) => {
        deck.set({ dualPressThresholdMs: ms });
      },
      press: async () => {
        held = await appear(dialContext(), LIVE_ON_HOLD);
        await vi.advanceTimersByTimeAsync(110);
        await down(held, LIVE_ON_HOLD);
      },
      release: async () => {
        await up(held);
        await vi.advanceTimersByTimeAsync(110);
      },
      lastFrame: () => dataUriToSvg(held.setDialCanvas.mock.lastCall?.[0] ?? ""),
      longFired: () => sim.sent.length > 0,
    });
    let held: DialContext;

    async function hold(dial: Record<string, unknown>): Promise<DialContext> {
      const ctx = await appear(dialContext(), dial);

      await down(ctx, dial);
      await vi.advanceTimersByTimeAsync(500);

      return ctx;
    }

    it("shows its outcome from the threshold until it is let go, and asks for nothing yet", async () => {
      const ctx = await hold(LIVE_ON_HOLD);

      expect(await isShown(ctx)).toBe(true);
      expect(sim.sent).toEqual([]);
      await up(ctx);
      expect(await isShown(ctx)).toBe(false);
    });

    it("ends its outcome with a turn, and with new settings", async () => {
      const ctx = await hold(LIVE_ON_HOLD);

      await turn(ctx, LIVE_ON_HOLD, 1, true);
      expect(await isShown(ctx)).toBe(false);

      await up(ctx);
      await down(ctx, LIVE_ON_HOLD);
      await vi.advanceTimersByTimeAsync(500);
      expect(await isShown(ctx)).toBe(true);
      await change(ctx, LIVE_ON_HOLD);
      expect(await isShown(ctx)).toBe(false);
    });

    it("whose end was lost is over with the next press (#1840)", async () => {
      const ctx = await hold(LIVE_ON_HOLD);

      await down(ctx, LIVE_ON_HOLD);

      expect(await isShown(ctx)).toBe(false);
    });

    it("follows the sim while it lasts: what can't be told at first shows once it can", async () => {
      deck.state(inReplay({}, { canShowMyCar: false }));
      const ctx = await hold({ longPressAction: "jump-to-my-car" });

      expect(await isShown(ctx, "MY CAR")).toBe(false);
      deck.state(inReplay());
      expect(await isShown(ctx, "MY CAR")).toBe(true);
      deck.state(null);
      expect(await isShown(ctx, "MY CAR")).toBe(false);
    });

    it("leaves nothing behind when the dial goes", async () => {
      const ctx = await appear(dialContext(), LIVE_ON_HOLD);

      await screen(ctx);
      await down(ctx, LIVE_ON_HOLD);
      await disappear(ctx);

      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("the mark of its own work (#1437)", () => {
    const working = { underWaySince: 1 };

    it("turns while a jump of the dial's is under way, and goes with it", async () => {
      const dial = { mode: "lap" };
      const ctx = await appear(dialContext(), dial);

      await turn(ctx, dial, 1);
      sim.tell("dial-1", working);
      const first = await screen(ctx);

      expect(markOn(first)).toBe("working");
      await vi.advanceTimersByTimeAsync(2 * REPLAY_BUSY_FRAME_MS);
      expect(await screen(ctx)).not.toBe(first);
      sim.tell("dial-1", {});
      expect(markOn(await screen(ctx))).toBeNull();
    });

    it("says it waits, and for a second that it failed, whatever was asked", async () => {
      const ctx = await appear(dialContext());

      await turn(ctx, {}, 1);
      sim.tell("dial-1", { isWaiting: true });
      expect(markOn(await screen(ctx))).toBe("waiting");
      sim.tell("dial-1", {}, true);
      expect(markOn(await screen(ctx))).toBe("not-done");
      await vi.advanceTimersByTimeAsync(REPLAY_BUSY_NOT_DONE_MS);
      expect(markOn(await screen(ctx))).toBeNull();
    });

    it("is not there for a speed, which may take a short jump of the sim's own", async () => {
      const ctx = await appear(dialContext());

      await turn(ctx, {}, 1);
      sim.tell("dial-1", working);

      expect(markOn(await screen(ctx))).toBeNull();
    });

    it("is not there for a speed on a dial that turned laps before", async () => {
      const ctx = await appear(dialContext(), { mode: "lap" });

      await turn(ctx, { mode: "lap" }, 1);
      await turn(ctx, { mode: "track-order" }, 1);
      sim.tell("dial-1", working);
      expect(markOn(await screen(ctx))).toBe("working");

      await turn(ctx, { mode: "speed" }, 1);
      sim.tell("dial-1", working);
      expect(markOn(await screen(ctx))).toBeNull();
    });

    it("follows the last input that moved the replay, before the sim says a word", async () => {
      const dial = { pressAction: "play-pause", longPressAction: "jump-to-live" };
      const ctx = await appear(dialContext(), dial);
      const send = sim.send.bind(sim);

      vi.spyOn(sim, "send").mockImplementation((intent, options) => {
        sim.tell("dial-1", working);

        return send(intent, options);
      });

      await press(ctx, dial, 600);
      expect(markOn(await screen(ctx))).toBe("working");
      await press(ctx, dial);
      expect(markOn(await screen(ctx))).toBeNull();
    });

    it.each([
      ["reverse", 0],
      ["jump-to-my-car", 1],
    ])("stays through a %s that moves no replay", async (pressAction, speed) => {
      const dial = { mode: "lap", pressAction };
      const ctx = await appear(dialContext(), dial);

      deck.state(inReplay({ speed }));
      await turn(ctx, dial, 1);
      sim.tell("dial-1", working);
      await press(ctx, dial);

      expect(asked()).toHaveLength(2);
      expect(markOn(await screen(ctx))).toBe("working");
    });

    it.each([
      [{ mode: "session" }, "working"],
      [{ pressAction: "jump-to-race-start" }, "working"],
      [{ longPressAction: "jump-to-live" }, null],
      [{ mode: "frame-jog" }, null],
    ])("of a jump that outlived its dial is on the first image of %j: %s", async (dial, mark) => {
      sim.tell("dial-1", working);
      const ctx = await appear(dialContext(), dial);

      expect(markOn(dataUriToSvg(ctx.setDialCanvas.mock.calls[0][0]))).toBe(mark);
      expect(markOn(await screen(ctx))).toBe(mark);
    });

    it("stays through a change of settings, a failure's second too", async () => {
      const ctx = await appear(dialContext());

      sim.tell("dial-1", {}, true);
      await change(ctx, { pressAction: "jump-to-live" });

      expect(markOn(await screen(ctx))).toBe("not-done");
      await vi.advanceTimersByTimeAsync(REPLAY_BUSY_NOT_DONE_MS);
      expect(markOn(await screen(ctx))).toBeNull();
    });

    it("takes the place of what only says how the replay plays, and stands beside the rest", async () => {
      deck.state(inReplay({ speed: 0, time: 83, lap: 2 }));
      const speed = await appear(dialContext("speed"));
      const lap = await appear(dialContext("lap"), { mode: "lap" });

      expect(await screen(speed)).toContain("► 1x");
      sim.tell("speed", { isWaiting: true });
      sim.tell("lap", { isWaiting: true });

      expect(await screen(speed)).not.toContain("► 1x");
      expect(await screen(lap)).toContain("1:23");
    });

    it("draws nothing once the dial has gone", async () => {
      const ctx = await appear(dialContext());

      await screen(ctx);
      await disappear(ctx);
      ctx.setDialCanvas.mockClear();
      sim.tell("dial-1", { isWaiting: true });
      await vi.advanceTimersByTimeAsync(1000);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
    });
  });

  describe("its screen", () => {
    it("is drawn again only when what it shows changes", async () => {
      const ctx = await appear(dialContext());

      await screen(ctx);
      ctx.setDialCanvas.mockClear();
      deck.state(inReplay({ time: 12, lap: 3 }));
      await vi.advanceTimersByTimeAsync(1000);
      expect(ctx.setDialCanvas).not.toHaveBeenCalled();

      deck.state(inReplay({ speed: 2 }));
      expect(await screen(ctx)).toContain(">2x<");
    });

    it("dims to its label where a turn does nothing", async () => {
      deck.state(LIVE);
      const ctx = await appear(dialContext());
      const svg = await screen(ctx);

      expect(svg).toContain(">SPEED<");
      expect(svg).not.toContain(">PAUSED<");
    });

    it("follows new settings at once, with their hints", async () => {
      const ctx = await appear(dialContext());

      await change(ctx, { mode: "frame-jog" });

      expect(await screen(ctx)).toContain(">FRAME<");
      expect(ctx.setTriggerDescription).toHaveBeenLastCalledWith(
        expect.objectContaining({ rotate: "Next / previous frame" }),
      );
    });
  });
});

/** Every state a mode reads is one a sim can be in: nothing here throws on a sim that says nothing. */
it.each(REPLAY_DIAL_MODES)("%s reads a sim that says nothing", (mode) => {
  const silent: SimState = simState({ replay: { isOnScreen: true } });

  expect(() => DIAL_MODES[mode].read(silent, dialOf({ mode }))).not.toThrow();
});
