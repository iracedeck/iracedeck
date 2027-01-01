import { BINDING_WARNING_GLYPH } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import type { CameraState, SimIntent } from "@iracedeck/sim-contract";
import { cameraState, createFakeCommander, type FakeCommander, simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import { buildTriggerDescription } from "../../shared/command-dial-surface.js";
import {
  dialContext,
  eventOf,
  KNOB,
  lastImage,
  type TestContext,
  textsOf,
  touchOf,
  turnOf,
} from "../../shared/deck-events.test-support.js";
import { describeLateInput } from "../../shared/dial-late-input.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { actionPressShapes, describePressShapes } from "../../shared/press-shape.test-support.js";
import { renderAutoGroupMarker } from "./auto-group-marker.js";
import { createAutoGroupSim } from "./auto-group-sim.test-support.js";
import { _resetAutoGroup, autoGroupOwner } from "./auto-group.js";
import { CameraControls } from "./camera-controls.js";
import { DIAL_MODES, type DialMode, DialSettings, GESTURE_ACTIONS } from "./camera-dial-settings.js";
import { CAMERA_DIAL, dialOffersAutoGroup } from "./camera-dial-surface.js";
import { AUTO_GROUP_PREVIEW_TEXT, showDial } from "./camera-dial-view.js";

// Every image and every command of the dial is held to a recording of the old one in
// `moved-actions.replay.test.ts`; the drawings alone are `camera-dial-render.test.ts`'s.

const sim = vi.hoisted(() => ({ controller: undefined as unknown }));

vi.mock("@iracedeck/deck-iracing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-iracing")>()),
  getController: () => sim.controller,
}));

/** Longer than a dial waits between two images. */
const NEXT_IMAGE_MS = 120;
/** Longer than a press may last before it is a long one. */
const HOLD_MS = 600;

/** A car on camera among others, in a session that has the default groups. */
const ON_CAMERA: Partial<CameraState> = {
  carNumber: "42",
  position: 4,
  canShowMyCar: true,
  group: "Cockpit",
  groups: ["Nose", "Cockpit", "Chase"],
  subCamera: "CamB",
  subCamerasBeside: { previous: "CamA", next: "CamC" },
  beside: {
    onTrack: { behind: "7", ahead: "8" },
    byNumber: { previous: "3", next: "99" },
    byPosition: { previous: 3, current: 4, next: 5 },
  },
};

let deck: NeutralDeck;
let commander: FakeCommander;
let action: CameraControls;
let send: MockInstance<FakeCommander["send"]>;

beforeEach(async () => {
  vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
  vi.useFakeTimers();
  _resetAutoGroup();
  sim.controller = createAutoGroupSim();
  commander = createFakeCommander();
  send = vi.spyOn(commander, "send");
  deck = await NeutralDeck.start({ commander });
  action = new CameraControls(silentLogger);
});

afterEach(() => {
  action._dispose();
  _resetAutoGroup();
  deck.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const withDial = (dial: Record<string, unknown>) => ({ dial: { mode: "car-number", ...dial } });

async function appear(settings: Record<string, unknown>, ctx = dialContext()): Promise<TestContext> {
  await action.onWillAppear(eventOf(ctx, settings));

  return ctx;
}

/** Lets the dial draw what waits, and reads it. */
async function imageOn(ctx: TestContext): Promise<string> {
  await vi.advanceTimersByTimeAsync(NEXT_IMAGE_MS);

  return lastImage(ctx);
}

const textsOn = async (ctx: TestContext) => textsOf(await imageOn(ctx));

async function press(ctx: TestContext, settings: Record<string, unknown>, heldMs = 0): Promise<void> {
  await action.onDialDown(eventOf(ctx, settings));
  await vi.advanceTimersByTimeAsync(heldMs);
  await action.onDialUp(eventOf(ctx, settings));
}

const asked = () => commander.sent.map(({ intent }) => intent);

describe("a turn", () => {
  it.each<[DialMode, SimIntent, SimIntent]>([
    ["camera", "camera.nextGroup", "camera.previousGroup"],
    ["sub-camera", "camera.nextSubCamera", "camera.previousSubCamera"],
    // Where the strip shows a number the clockwise turn lowers it (#884, #973).
    ["car-number", "camera.previousCarNumber", "camera.nextCarNumber"],
    ["race-position", "camera.previousPosition", "camera.nextPosition"],
    // The car ahead on the track (#886, #1277).
    ["track-order", "camera.nextCar", "camera.previousCar"],
    ["driving", "camera.nextDrivingCamera", "camera.previousDrivingCamera"],
  ])("in %s asks for the way it goes, and the other way when reversed", async (mode, clockwise, counterClockwise) => {
    for (const reverseRotation of [false, "true"]) {
      const settings = withDial({ mode, reverseRotation });
      const ctx = await appear(settings);

      await action.onDialRotate(turnOf(ctx, settings, 1));
      await action.onDialRotate(turnOf(ctx, settings, -1));
    }

    expect(asked()).toEqual([clockwise, counterClockwise, counterClockwise, clockwise]);
  });

  it.each(DIAL_MODES)("in %s takes as many cars as it had detents, and one of anything else (#1840)", async (mode) => {
    const settings = withDial({ mode });
    const ctx = await appear(settings);

    await action.onDialRotate(turnOf(ctx, settings, -9));

    expect(commander.sent).toHaveLength(1);
    expect(commander.sent[0]).toMatchObject({
      origin: { contextId: "dial", isDial: true, isRepeat: true },
      steps: mode === "car-number" || mode === "race-position" ? 9 : 1,
    });
  });

  it("among cameras steps through the groups the user ticked for every dial", async () => {
    deck.set({ cameraGroupSubset: { groups: { Nose: true, Chase: true } } });
    const settings = withDial({ mode: "camera" });
    const ctx = await appear(settings);

    await action.onDialRotate(turnOf(ctx, settings, 1));

    expect(commander.sent[0].value).toEqual(["Nose", "Chase"]);
  });

  it("is wanted for as long as the dial is on the deck (#1428)", async () => {
    const settings = withDial({});
    const ctx = await appear(settings);

    await action.onDialRotate(turnOf(ctx, settings, 1));
    expect(commander.sent[0].isStillWanted?.()).toBe(true);

    await action.onWillDisappear(eventOf(ctx, settings));
    expect(commander.sent[0].isStillWanted?.()).toBe(false);
  });
});

describe("the button and the touch strip", () => {
  const GESTURES = {
    pressAction: "focus-my-car",
    longPressAction: "focus-on-incident",
    tapAction: "change-camera",
    longTouchAction: "focus-on-leader",
  };

  it("each ask for what their slot is set to", async () => {
    const settings = withDial(GESTURES);
    const ctx = await appear(settings);

    await press(ctx, settings);
    await press(ctx, settings, HOLD_MS);
    await action.onTouchTap(touchOf(ctx, settings, false));
    await action.onTouchTap(touchOf(ctx, settings, true));

    expect(asked()).toEqual(["camera.myCar", "camera.incident", "camera.nextGroup", "camera.leader"]);
    expect(commander.sent[0].origin).toMatchObject({ contextId: "dial", isDial: true });
    expect(commander.sent[0].steps).toBeUndefined();
    // As a turn does, with the groups every dial steps through.
    expect(commander.sent[2].value).toEqual(expect.arrayContaining(["Cockpit"]));
  });

  it("a turn while pressed runs neither press", async () => {
    const settings = withDial(GESTURES);
    const ctx = await appear(settings);

    await action.onDialDown(eventOf(ctx, settings));
    await action.onDialRotate(turnOf(ctx, settings, 1, true));
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    await action.onDialUp(eventOf(ctx, settings));

    expect(asked()).toEqual(["camera.previousCarNumber"]);
  });

  it("on a knob, which reports no release, the press runs however long it lasts (#1013)", async () => {
    vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
    const settings = withDial(GESTURES);
    const ctx = await appear(settings, dialContext("knob", KNOB));

    await press(ctx, settings, HOLD_MS);

    expect(asked()).toEqual(["camera.myCar"]);
  });

  it("Focus Car, pick from grid is a key's mode, whatever a dial stores of it", async () => {
    const settings = { target: "focus-select-car", ...withDial({}) };
    const ctx = await appear(settings);

    await press(ctx, settings);

    expect(commander.sent).toEqual([]);
  });
});

describe("the hints a host shows", () => {
  const hints = (dial: Record<string, unknown>) => buildTriggerDescription(CAMERA_DIAL, DialSettings.parse(dial));

  it.each<[DialMode, string]>([
    ["camera", "Cycle Cameras"],
    ["sub-camera", "Cycle Sub-Cameras"],
    ["car-number", "Cycle Cars by Number"],
    ["race-position", "Cycle Cars by Position"],
    ["track-order", "Cycle Cars by Track Order"],
    ["driving", "Cycle Driving Cameras"],
  ])("name what a turn goes through in %s", (mode, rotate) => {
    expect(hints({ mode })).toEqual({ rotate });
  });

  it("name each gesture by its label on the settings page", () => {
    expect(
      hints({
        pressAction: "focus-my-car",
        longPressAction: "auto-group",
        tapAction: "focus-on-most-exciting",
        longTouchAction: "change-camera",
      }),
    ).toMatchObject({
      push: "Focus My Car (hold: Auto Group on/off)",
      touch: "Focus on Most Exciting",
      longTouch: "Change Camera",
    });
  });
});

describe("what the dial shows", () => {
  const shown = (dial: Record<string, unknown>, camera: Partial<CameraState> = ON_CAMERA, local = {}) =>
    showDial(simState({ camera, car: { number: "12" } }), DialSettings.parse(dial), {
      isHeld: false,
      runsAutoGroup: false,
      ...local,
    });

  it.each<[DialMode, string | null, string | null, string | null]>([
    ["camera", "Nose", "Cockpit", "Chase"],
    ["sub-camera", "CamA", "CamB", "CamC"],
    // On the right what a turn clockwise leads to: the lower number, the better place.
    ["car-number", "99", "42", "3"],
    ["race-position", "5", "42", "3"],
    // The sim itself picks where these go, and a guess would look like a promise.
    ["track-order", null, "42", null],
    ["driving", null, "Cockpit", null],
  ])("in %s: %s, %s, %s, and mirrored when reversed (#884)", (mode, left, center, right) => {
    expect(shown({ mode })).toMatchObject({ left, center, right });
    expect(shown({ mode, reverseRotation: true })).toMatchObject({ left: right, center, right: left });
  });

  it("the camera's sides go by the ticked groups, as the turn does", () => {
    deck.set({ cameraGroupSubset: { groups: { Cockpit: true, Chase: true } } });

    expect(shown({ mode: "camera" })).toMatchObject({ left: "Chase", right: "Chase" });
  });

  it("no sides where the sim's list isn't known, and the car alone where it has no place", () => {
    expect(shown({ mode: "camera" }, { group: "Cockpit" })).toMatchObject({
      center: "Cockpit",
      left: null,
      right: null,
    });
    expect(
      shown(
        { mode: "race-position" },
        {
          ...ON_CAMERA,
          beside: { ...ON_CAMERA.beside!, byPosition: { previous: 3, current: null, next: 5 } },
        },
      ),
    ).toMatchObject({
      center: "42",
      position: null,
      left: "5",
    });
    expect(shown({ mode: "race-position" }, { carNumber: "42", position: 4 })).toMatchObject({
      center: "42",
      position: null,
      left: null,
    });
  });

  it("nothing without a sim, or with no car on camera", () => {
    const nothing = { center: null, left: null, right: null, position: null, pending: null };

    expect(showDial(null, DialSettings.parse({}))).toMatchObject(nothing);
    expect(shown({}, {})).toMatchObject(nothing);
    expect(cameraState().carNumber).toBeNull();
  });

  describe("while it is held", () => {
    const held = (longPressAction: string, camera?: Partial<CameraState>, runsAutoGroup = false) =>
      shown({ longPressAction }, camera, { isHeld: true, runsAutoGroup }).pending;

    it("the driver's own car, never the one on camera, and none when there is none to go to (#1120, #1806)", () => {
      expect(held("focus-my-car")).toBe("#12");
      expect(held("focus-my-car", { ...ON_CAMERA, canShowMyCar: false })).toBeNull();
    });

    it("whether Auto Group will be on, which is the plugin's own to know", () => {
      expect(held("auto-group")).toBe(AUTO_GROUP_PREVIEW_TEXT.on);
      expect(held("auto-group", {}, true)).toBe(AUTO_GROUP_PREVIEW_TEXT.off);
    });

    it("nothing for what the sim picks", () => {
      for (const gesture of GESTURE_ACTIONS.filter((each) => each !== "focus-my-car" && each !== "auto-group")) {
        expect(held(gesture), gesture).toBeNull();
      }
    });
  });
});

describe("the screen", () => {
  it("draws the mode's name over the three, and the mode's name alone without the sim", async () => {
    const ctx = await appear(withDial({}));

    expect(await textsOn(ctx)).toEqual(["CAR #"]);

    deck.state({ camera: ON_CAMERA });
    expect((await textsOn(ctx)).sort()).toEqual(["#3", "#42", "#99", "CAR #"]);

    deck.state(null);
    expect(await textsOn(ctx)).toEqual(["CAR #"]);
  });

  it("a knob shows the same in its corners, and of a sub-camera its name alone", async () => {
    const number = await appear(withDial({}), dialContext("number", KNOB));
    const camera = await appear(withDial({ mode: "sub-camera" }), dialContext("camera", KNOB));

    deck.bind("cameraControlsSubCameraNext", "cameraControlsSubCameraPrevious");
    deck.state({ camera: ON_CAMERA });

    expect((await textsOn(number)).sort()).toEqual(["#3", "#42", "#99", "CAR #"]);
    expect((await textsOn(camera)).sort()).toEqual(["CAMB", "SUB-CAMERA"]);
  });

  it("shows new settings and the user's colours at once (#811)", async () => {
    const ctx = await appear(withDial({}));

    deck.state({ camera: ON_CAMERA });
    await action.onDidReceiveSettings(eventOf(ctx, withDial({ mode: "driving", colors: { valueColor: "#123456" } })));

    const image = await imageOn(ctx);

    expect(textsOf(image)).toEqual(expect.arrayContaining(["DRIVING CAM", "COCKPIT"]));
    expect(image).toContain("#123456");
  });

  it("follows the groups ticked for every dial", async () => {
    const ctx = await appear(withDial({ mode: "camera" }));

    deck.state({ camera: ON_CAMERA });
    const before = await imageOn(ctx);

    deck.set({ cameraGroupSubset: { groups: { Cockpit: true } } });

    expect(await imageOn(ctx)).not.toBe(before);
  });

  it("previews a long press from its threshold to its release (#1120)", async () => {
    const settings = withDial({ longPressAction: "focus-my-car" });
    const ctx = await appear(settings);

    deck.state({ camera: ON_CAMERA, car: { number: "12" } });
    await textsOn(ctx);
    await action.onDialDown(eventOf(ctx, settings));
    expect(await textsOn(ctx)).toContain("#42");

    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(textsOf(lastImage(ctx))).toContain("#12");
    expect(textsOf(lastImage(ctx))).not.toContain("#42");

    await action.onDialUp(eventOf(ctx, settings));
    expect(await textsOn(ctx)).toContain("#42");
  });

  it("previews nothing any more once the dial turns: the release then runs nothing", async () => {
    const settings = withDial({ longPressAction: "focus-my-car" });
    const ctx = await appear(settings);

    deck.state({ camera: ON_CAMERA, car: { number: "12" } });
    await action.onDialDown(eventOf(ctx, settings));
    await vi.advanceTimersByTimeAsync(HOLD_MS + NEXT_IMAGE_MS);
    expect(textsOf(lastImage(ctx))).toContain("#12");

    await action.onDialRotate(turnOf(ctx, settings, 1, true));

    expect(await textsOn(ctx)).toContain("#42");
  });
});

describe("a missing binding", () => {
  // Which commands need one is iRacing's table to say, so its own commander is asked.
  beforeEach(async () => {
    action._dispose();
    deck.stop();
    deck = await NeutralDeck.start();
    action = new CameraControls(silentLogger);
  });

  it.each([
    ["sub-camera", "cameraControlsSubCameraNext", "cameraControlsSubCameraPrevious"],
    ["track-order", "replayControlNextCar", "replayControlPrevCar"],
  ])("warns in %s until both ways have one (#612, #852, #1277)", async (mode, next, previous) => {
    const ctx = await appear(withDial({ mode }));

    deck.state({ camera: ON_CAMERA });
    deck.bind(next);
    expect(await imageOn(ctx)).toContain(BINDING_WARNING_GLYPH);

    deck.bind(previous);
    expect(await imageOn(ctx)).not.toContain(BINDING_WARNING_GLYPH);
  });

  it.each(["camera", "car-number", "race-position", "driving"])("never warns in %s, which needs none", async (mode) => {
    const ctx = await appear(withDial({ mode }));

    deck.state({ camera: ON_CAMERA });

    expect(await imageOn(ctx)).not.toContain(BINDING_WARNING_GLYPH);
  });
});

describe("Auto Group on/off (#1656)", () => {
  const AUTO = withDial({ pressAction: "auto-group" });
  const isMarked = async (ctx: TestContext) => (await imageOn(ctx)).includes('data-auto-group-marker="on"');

  it("starts and stops with the dial's press, sends nothing itself and marks the dial that runs it", async () => {
    const ctx = await appear(AUTO);

    deck.state({ camera: ON_CAMERA });
    expect(await isMarked(ctx)).toBe(false);

    await press(ctx, AUTO);
    expect(autoGroupOwner()).toBe("dial");
    expect(await isMarked(ctx)).toBe(true);

    await press(ctx, AUTO);
    expect(autoGroupOwner()).toBeNull();
    expect(await isMarked(ctx)).toBe(false);
    expect(commander.sent).toEqual([]);
  });

  it.each(["pressAction", "longPressAction", "tapAction", "longTouchAction"])("runs from %s", async (slot) => {
    const settings = withDial({ [slot]: "auto-group" });
    const ctx = await appear(settings);

    if (slot === "tapAction" || slot === "longTouchAction") {
      await action.onTouchTap(touchOf(ctx, settings, slot === "longTouchAction"));
    } else {
      await press(ctx, settings, slot === "longPressAction" ? HOLD_MS : 0);
    }

    expect(autoGroupOwner()).toBe("dial");
  });

  it("moves its mark to a dial of another instance that takes it over", async () => {
    const other = new CameraControls(silentLogger);
    const first = await appear(AUTO, dialContext("first"));
    const second = dialContext("second");

    await other.onWillAppear(eventOf(second, AUTO));
    await press(first, AUTO);
    await other.onDialDown(eventOf(second, AUTO));
    await other.onDialUp(eventOf(second, AUTO));

    expect(await isMarked(first)).toBe(false);
    expect(await isMarked(second)).toBe(true);
    other._dispose();
  });

  it("goes on without its dial, which is marked again when it is back", async () => {
    const ctx = await appear(AUTO);

    await press(ctx, AUTO);
    await action.onWillDisappear(eventOf(ctx, AUTO));
    expect(autoGroupOwner()).toBe("dial");

    expect(await isMarked(await appear(AUTO))).toBe(true);
  });

  it("previews what the release leads to, also when another dial takes it over mid-hold", async () => {
    const settings = withDial({ longPressAction: "auto-group" });
    const ctx = await appear(settings);
    const other = await appear(AUTO, dialContext("other"));

    await action.onDialDown(eventOf(ctx, settings));
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(await textsOn(ctx)).toContain("AUTO ON");
    await action.onDialUp(eventOf(ctx, settings));

    await action.onDialDown(eventOf(ctx, settings));
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(await textsOn(ctx)).toContain("AUTO OFF");

    await press(other, AUTO);
    expect(await textsOn(ctx)).toContain("AUTO ON");
  });

  it("stops when its dial no longer offers it, and goes on while a slot does", async () => {
    const ctx = await appear(AUTO);

    await press(ctx, AUTO);
    await action.onDidReceiveSettings(eventOf(ctx, withDial({ tapAction: "auto-group" })));
    expect(autoGroupOwner()).toBe("dial");

    await action.onDidReceiveSettings(eventOf(ctx, withDial({})));
    expect(autoGroupOwner()).toBeNull();
    expect(await isMarked(ctx)).toBe(false);
  });

  it("another dial's settings don't stop it", async () => {
    const ctx = await appear(AUTO, dialContext("first"));
    const other = await appear(AUTO, dialContext("other"));

    await press(ctx, AUTO);
    await action.onDidReceiveSettings(eventOf(other, withDial({})));

    expect(autoGroupOwner()).toBe("first");
  });

  it("a knob offers it with its press alone", () => {
    const offers = (dial: Record<string, unknown>) => dialOffersAutoGroup(DialSettings.parse(dial));

    expect(offers({ longTouchAction: "auto-group" })).toBe(true);
    vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
    expect(offers({ longTouchAction: "auto-group" })).toBe(false);
    expect(offers({ pressAction: "auto-group" })).toBe(true);
  });

  it("the mark is drawn in the dial's own colours, on a knob too", async () => {
    const settings = withDial({ pressAction: "auto-group", colors: { labelColor: "#abcdef" } });
    const ctx = await appear(settings, dialContext("knob", KNOB));

    await press(ctx, settings);

    expect(await imageOn(ctx)).toContain(
      renderAutoGroupMarker(KNOB, { border: "#2ecc71", label: "#abcdef", value: "#2ecc71", background: "#0d0d0d" }),
    );
  });
});

describe("the dial's stored settings", () => {
  it("take the mode's name from before the rework, and a checkbox as text (#803)", () => {
    expect(DialSettings.parse({ mode: "car", reverseRotation: "false", pressAction: "focus-my-car" })).toMatchObject({
      mode: "car-number",
      reverseRotation: false,
      pressAction: "focus-my-car",
    });
  });

  it("start with nothing on any gesture, turning as the mode does", () => {
    expect(DialSettings.parse(undefined)).toMatchObject({
      reverseRotation: false,
      pressAction: "none",
      longPressAction: "none",
      tapAction: "none",
      longTouchAction: "none",
      autoGroupPick: "in-order",
    });
  });

  it("junk in Auto Group's own two leaves the rest", () => {
    expect(DialSettings.parse({ mode: "driving", autoGroupPick: 7, autoGroupSubset: 7 })).toMatchObject({
      mode: "driving",
      autoGroupPick: "in-order",
    });
  });
});

describePressShapes({
  dialContext: (id) => dialContext(id),
  appear: async (ctx, dial) => void (await appear(withDial(dial), ctx)),
  ...actionPressShapes(() => action, withDial),
  gesture: "focus-my-car",
  setThresholdMs: (ms) => deck.set({ dualPressThresholdMs: ms }),
  readsStoredSettings: false,
  keyCases: [
    { name: "a mode that asks for one thing acts on key down", settings: { target: "cycle-car" }, shape: undefined },
    { name: "Auto Group acts on key down too", settings: { target: "auto-group" }, shape: undefined },
  ],
});

const LATE = withDial({
  pressAction: "focus-my-car",
  longPressAction: "focus-my-car",
  tapAction: "focus-my-car",
  longTouchAction: "focus-my-car",
});

describeLateInput({
  appear: (id) => appear(LATE, dialContext(id)),
  disappear: (ctx) => action.onWillDisappear(eventOf(ctx, LATE)),
  rotate: (ctx) => action.onDialRotate(turnOf(ctx, LATE, 1)),
  down: (ctx) => action.onDialDown(eventOf(ctx, LATE)),
  up: (ctx) => action.onDialUp(eventOf(ctx, LATE)),
  touchTap: (ctx, hold) => action.onTouchTap(touchOf(ctx, LATE, hold)),
  contexts: () => action["dialSurface"]["contextsState"],
  sent: (ctx) => ({ send, setDialCanvas: ctx.setDialCanvas, setTriggerDescription: ctx.setTriggerDescription }),
});
