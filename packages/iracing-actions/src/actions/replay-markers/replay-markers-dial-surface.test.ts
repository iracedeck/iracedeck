import { silentLogger } from "@iracedeck/logger";
import type { MarkerOrigin, ReplayMarkersState } from "@iracedeck/sim-contract";
import { createFakeCommander, type FakeCommander } from "@iracedeck/sim-contract/testing";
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
import { MARKERS_DIAL } from "./replay-markers-dial-surface.js";
import { addedText, longPressOutcome } from "./replay-markers-dial-view.js";
import { ReplayMarkersDialSettings } from "./replay-markers-settings.js";
import { CONFIRMATION_FLASH_MS, ReplayMarkers } from "./replay-markers.js";

// Every image and every command, in a replay and from the car, is held to a recording of the old dial
// in `replay-markers.replay.test.ts`; what a turn does to the replay is the engine's.

const NEXT_IMAGE_MS = 120;
/** Longer than a press may last before it is a long one. */
const HOLD_MS = 600;

const HAND: MarkerOrigin = { kind: "manual" };

/** 200 s into the recording, on the third of four markers. */
const ON_THE_THIRD: ReplayMarkersState = {
  places: [50, 120, 199, 260],
  at: 200,
  canAdd: true,
  playing: 3,
  reviewed: { kind: "incident", count: 4 },
  next: { number: 4, origin: HAND },
  previous: { number: 2, origin: HAND },
  nearest: { number: 3, within: 1, origin: { kind: "incident", count: 4 } },
  nearestOwn: { number: 4, within: 60, origin: HAND },
};
const NONE: ReplayMarkersState = {
  ...ON_THE_THIRD,
  places: [],
  playing: null,
  reviewed: null,
  next: null,
  previous: null,
  nearest: null,
  nearestOwn: null,
};

let deck: NeutralDeck;
let commander: FakeCommander;
let action: ReplayMarkers;
let send: MockInstance<FakeCommander["send"]>;

beforeEach(async () => {
  vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
  vi.useFakeTimers();
  commander = createFakeCommander();
  send = vi.spyOn(commander, "send");
  deck = await NeutralDeck.start({ commander });
  action = new ReplayMarkers(silentLogger);
  tell({});
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function tell(markers: Partial<ReplayMarkersState> | null, isOnScreen = true): void {
  deck.state({ replay: { isOnScreen, markers: markers && { ...ON_THE_THIRD, ...markers } } });
}

const withDial = (dial: Record<string, unknown> = {}) => ({ dial });
const dialOf = (dial: Record<string, unknown> = {}) => ReplayMarkersDialSettings.parse(dial);

async function appear(settings: Record<string, unknown>, ctx = dialContext()): Promise<TestContext> {
  await action.onWillAppear(eventOf(ctx, settings));

  return ctx;
}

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

const asked = () => commander.sent.map(({ intent, value }) => [intent, value]);

describe("a turn", () => {
  it("asks for as many markers on as it had detents, with no most", async () => {
    const ctx = await appear(withDial());

    await action.onDialRotate(turnOf(ctx, withDial(), 9));
    await action.onDialRotate(turnOf(ctx, withDial(), -2));

    const origin = { contextId: "dial", isDial: true, isRepeat: true };

    expect(commander.sent).toEqual([
      expect.objectContaining({ intent: "replay.nextMarker", steps: 9, origin }),
      expect.objectContaining({ intent: "replay.previousMarker", steps: 2, origin }),
    ]);
  });

  it("doesn't wait for the one before, which can wait for a search to land", async () => {
    const ctx = await appear(withDial());

    send.mockReturnValue(new Promise(() => {}));
    await action.onDialRotate(turnOf(ctx, withDial(), 1));
    await action.onDialRotate(turnOf(ctx, withDial(), 1));

    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("the button and the touch strip", () => {
  const GESTURES = { pressAction: "add", longPressAction: "delete", tapAction: "delete", longTouchAction: "add" };

  it("each do what their slot is set to, with the dial's own seconds", async () => {
    // The key's own settings, which a dial has no part in.
    const settings = {
      secondsBack: 30,
      deleteWindow: 2,
      ...withDial({ ...GESTURES, secondsBack: 8, deleteWindow: 20 }),
    };
    const ctx = await appear(settings);

    await press(ctx, settings);
    await press(ctx, settings, HOLD_MS);
    await action.onTouchTap(touchOf(ctx, settings, false));
    await action.onTouchTap(touchOf(ctx, settings, true));

    const add = ["replay.addMarker", 8];
    const remove = ["replay.deleteMarker", { within: 20, sparesIncidents: false }];

    expect(asked()).toEqual([add, remove, remove, add]);
  });

  it("add with a press, delete with a long one and do nothing on a touch until told otherwise", async () => {
    const ctx = await appear({});

    await press(ctx, {});
    await press(ctx, {}, HOLD_MS);
    await action.onTouchTap(touchOf(ctx, {}, false));
    await action.onTouchTap(touchOf(ctx, {}, true));

    expect(asked().map(([intent]) => intent)).toEqual(["replay.addMarker", "replay.deleteMarker"]);
  });

  it("a turn while pressed runs neither press", async () => {
    const ctx = await appear({});

    await action.onDialDown(eventOf(ctx, {}));
    await action.onDialRotate(turnOf(ctx, {}, 1, true));
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    await action.onDialUp(eventOf(ctx, {}));

    expect(asked().map(([intent]) => intent)).toEqual(["replay.nextMarker"]);
  });

  it("on a knob, which reports no release, the press runs however long it lasts (#1013)", async () => {
    vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
    const settings = withDial({ pressAction: "delete" });
    const ctx = await appear(settings, dialContext("knob", KNOB));

    await press(ctx, settings, HOLD_MS);

    expect(asked().map(([intent]) => intent)).toEqual(["replay.deleteMarker"]);
    expect(ctx.setTriggerDescription).not.toHaveBeenCalled();
  });
});

describe("the screen", () => {
  it.each<[string, Partial<ReplayMarkersState> | null, boolean, Record<string, unknown>, string[]]>([
    ["on a marker", {}, true, {}, ["MARKERS", "3 / 4", "INCIDENT 4x"]],
    ["between two", { playing: null, reviewed: null }, true, {}, ["MARKERS", "4"]],
    ["with none", NONE, true, {}, ["MARKERS", "NONE"]],
    ["from the car", { playing: null }, false, {}, ["MARKERS", "4", "ADD −5 s"]],
    ["from the car, 0 s back", { playing: null }, false, { secondsBack: 0 }, ["MARKERS", "4", "ADD 0 s"]],
    ["from the car, with another press", { playing: null }, false, { pressAction: "delete" }, ["MARKERS", "4"]],
    ["when the markers can't be told", null, true, {}, ["MARKERS"]],
  ])("%s", async (_when, markers, isOnScreen, dial, texts) => {
    tell(markers, isOnScreen);

    expect(await textsOn(await appear(withDial(dial)))).toEqual(texts);
  });

  it("is drawn for a change it shows and for no other", async () => {
    const ctx = await appear({});

    await imageOn(ctx);
    const drawn = ctx.setDialCanvas.mock.calls.length;

    tell({ at: 200.5, nearest: { number: 3, within: 2, origin: HAND } });
    await imageOn(ctx);
    expect(ctx.setDialCanvas.mock.calls).toHaveLength(drawn);

    // Only what lights a side.
    tell({ next: null });
    await imageOn(ctx);
    expect(ctx.setDialCanvas.mock.calls).toHaveLength(drawn + 1);
  });

  it("says which marker it added, and then how many there are", async () => {
    const ctx = await appear({});

    send.mockImplementationOnce(async () => {
      tell({ places: [50, 120, 195, 199, 260], playing: 4 });

      return "sent";
    });
    await press(ctx, {});
    expect(await textsOn(ctx)).toEqual(["MARKERS", "ADDED 3 / 5", "INCIDENT 4x"]);

    await vi.advanceTimersByTimeAsync(CONFIRMATION_FLASH_MS);
    expect(await textsOn(ctx)).toEqual(["MARKERS", "4 / 5", "INCIDENT 4x"]);
  });

  it("says that it deleted one, and nothing when the press came to nothing", async () => {
    const settings = withDial({ pressAction: "delete" });
    const ctx = await appear(settings);

    await press(ctx, settings);
    expect(await textsOn(ctx)).toContain("DELETED");
    await vi.advanceTimersByTimeAsync(CONFIRMATION_FLASH_MS);

    commander.outcome = "not-sent";
    await press(ctx, settings);
    expect(await textsOn(ctx)).toContain("3 / 4");
  });
});

describe("while the button is held", () => {
  it("shows what letting go would do, once it is a long press, until it is let go", async () => {
    const ctx = await appear({});

    await action.onDialDown(eventOf(ctx, {}));
    expect(await textsOn(ctx)).toContain("3 / 4");
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(await textsOn(ctx)).toContain("DELETE 3 / 4");

    commander.outcome = "not-sent";
    await action.onDialUp(eventOf(ctx, {}));
    expect(await textsOn(ctx)).toContain("3 / 4");
  });

  it.each<[string, Record<string, unknown>, Partial<ReplayMarkersState>, string | null]>([
    ["delete", {}, {}, "DELETE 3 / 4"],
    [
      "delete, nothing within the window",
      { deleteWindow: 5 },
      { nearest: { number: 1, within: 6, origin: HAND } },
      null,
    ],
    ["delete, no markers", {}, NONE, null],
    ["add", { longPressAction: "add" }, {}, "ADD −5 s"],
    ["add, no seconds back", { longPressAction: "add", secondsBack: 0 }, NONE, "ADD 0 s"],
    ["add, where one is within a second", { longPressAction: "add", secondsBack: 2 }, {}, null],
    // The same second, written with other digits.
    ["add, where one is a second away", { longPressAction: "add" }, { places: [11_760 / 60 + 1e-9] }, null],
    ["add, in a session that isn't recorded", { longPressAction: "add" }, { canAdd: false }, null],
    ["nothing", { longPressAction: "none" }, {}, null],
  ])("%s", (_name, dial, markers, outcome) => {
    expect(longPressOutcome({ ...ON_THE_THIRD, ...markers }, dialOf(dial))).toBe(outcome);
  });

  it("shows nothing for a press that would come to nothing", async () => {
    tell(NONE);
    const ctx = await appear({});
    const before = await imageOn(ctx);

    await action.onDialDown(eventOf(ctx, {}));
    await vi.advanceTimersByTimeAsync(HOLD_MS);

    expect(await imageOn(ctx)).toBe(before);
  });
});

it("an Add is named by the place nearest to where it was asked for, the start at the least", () => {
  expect(addedText({ ...ON_THE_THIRD, places: [0, 120] }, 3, 5)).toBe("ADDED 1 / 2");
  expect(addedText({ ...ON_THE_THIRD, places: [50, 195.02, 199] }, 200, 5)).toBe("ADDED 2 / 3");
});

it("tells the user what each input does", () => {
  expect(buildTriggerDescription(MARKERS_DIAL, dialOf())).toEqual({
    rotate: "Next / previous marker",
    push: "Add marker (hold: Delete marker)",
  });
});

describePressShapes({
  dialContext: (id) => dialContext(id),
  appear: async (ctx, dial) => void (await appear(withDial(dial), ctx)),
  ...actionPressShapes(() => action, withDial),
  gesture: "add",
  setThresholdMs: (ms) => deck.set({ dualPressThresholdMs: ms }),
  readsStoredSettings: false,
  keyCases: [{ name: "a key acts on key down", settings: { mode: "add" }, shape: undefined }],
});

const LATE = withDial({ pressAction: "add", longPressAction: "add", tapAction: "add", longTouchAction: "add" });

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
