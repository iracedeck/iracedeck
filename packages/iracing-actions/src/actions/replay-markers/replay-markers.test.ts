import { DIMMED_OPACITY } from "@iracedeck/icon-composer";
import { silentLogger } from "@iracedeck/logger";
import type { MarkerOrigin, MarkerPick, NearMarker, ReplayMarkersState, SimIntent } from "@iracedeck/sim-contract";
import { createFakeCommander, type FakeCommander } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  dialContext,
  eventOf,
  keyContext,
  lastImage,
  type TestContext,
  textsOf,
  turnOf,
} from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import type { ReplayBusyLook, ReplayBusySurface } from "../../shared/replay-busy-indicator.js";
import { CONFIRMATION_FLASH_MS, REPLAY_MARKERS_UUID, ReplayMarkers } from "./replay-markers.js";

// Every image and every command, in a replay and from the car, is held to a recording of the old action
// in `replay-markers.replay.test.ts`; what a press does to the replay and the list is the engine's.

// The replay busy indicator (#1437) has its own tests: here a test says what it shows.
const busy = vi.hoisted(() => {
  const looks = new Map<string, unknown>();
  const surfaces = new Map<string, { redraw: (look: never) => void; drawsWorking?: boolean }>();

  return {
    looks,
    surfaces,
    show: (token: string, look: unknown) => {
      looks.set(token, look);
      surfaces.get(token)?.redraw(look as never);
    },
  };
});

vi.mock("../../shared/replay-busy-indicator.js", () => ({
  registerReplayBusySurface: (surface: ReplayBusySurface) => {
    busy.surfaces.set(surface.token, surface);

    return () => {
      if (busy.surfaces.get(surface.token) === surface) busy.surfaces.delete(surface.token);
    };
  },
  getReplayBusyLook: (token: string) => busy.looks.get(token) ?? { kind: "rest" },
}));

const WORKING: ReplayBusyLook = { kind: "working", tick: 0 } as ReplayBusyLook;
const REST: ReplayBusyLook = { kind: "rest" } as ReplayBusyLook;

/** Longer than a key waits between two images. */
const NEXT_IMAGE_MS = 120;

const HAND: MarkerOrigin = { kind: "manual" };
const INCIDENT: MarkerOrigin = { kind: "incident", count: 4 };
const pick = (origin: MarkerOrigin = HAND, number = 1): MarkerPick => ({ number, origin });
const near = (within: number, origin: MarkerOrigin = HAND): NearMarker => ({ ...pick(origin), within });

const NONE: ReplayMarkersState = {
  places: [],
  at: 200,
  canAdd: true,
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

beforeEach(async () => {
  vi.useFakeTimers();
  busy.looks.clear();
  busy.surfaces.clear();
  commander = createFakeCommander();
  deck = await NeutralDeck.start({ commander });
  action = new ReplayMarkers(silentLogger);
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
});

function tell(markers: Partial<ReplayMarkersState> | null, isOnScreen = true): void {
  deck.state({ replay: { isOnScreen, markers: markers && { ...NONE, ...markers } } });
}

async function appear(settings: Record<string, unknown>, ctx = keyContext()): Promise<TestContext> {
  await action.onWillAppear(eventOf(ctx, settings));

  return ctx;
}

const redrawn = () => vi.advanceTimersByTimeAsync(NEXT_IMAGE_MS);
const press = (ctx: TestContext, settings: Record<string, unknown>) => action.onKeyDown(eventOf(ctx, settings));
const asked = (): [SimIntent, unknown][] => commander.sent.map(({ intent, value }) => [intent, value]);
const title = (ctx: TestContext): string => textsOf(lastImage(ctx)).slice(-2).join(" ");
/** Whether the key says that a press would do nothing. */
const isGrey = (ctx: TestContext): boolean => lastImage(ctx).includes(`opacity="${DIMMED_OPACITY}"`);

it("keeps the id its keys are stored under", () => {
  expect(REPLAY_MARKERS_UUID).toBe("com.iracedeck.sd.core.replay-markers");
});

describe("a Next or a Previous key", () => {
  it.each([
    ["next", "replay.nextMarker", "MARKER NEXT"],
    ["previous", "replay.previousMarker", "MARKER PREVIOUS"],
  ] as const)("%s asks for its step, and is grey with nothing to go to", async (mode, intent, shown) => {
    tell({ [mode]: pick() });
    const key = await appear({ mode });

    expect(title(key)).toBe(shown);
    expect(isGrey(key)).toBe(false);

    await press(key, { mode });
    expect(commander.sent).toEqual([expect.objectContaining({ intent, origin: { contextId: "key" } })]);

    tell({});
    await redrawn();
    expect(title(key)).toBe(shown);
    expect(isGrey(key)).toBe(true);
  });

  it("asks even while it is grey, since the search it waits for may land before a marker", async () => {
    tell({});
    const key = await appear({ mode: "next" });

    await press(key, { mode: "next" });

    expect(asked()).toEqual([["replay.nextMarker", undefined]]);
  });

  it("doesn't wait for the step, which can wait for a search to land", async () => {
    tell({ next: pick() });
    const key = await appear({ mode: "next" });

    vi.spyOn(commander, "send").mockReturnValue(new Promise(() => {}));

    await press(key, { mode: "next" });
  });

  it("is redrawn when the count of the incident it goes to changes, and not when nothing it shows does", async () => {
    tell({ next: pick(INCIDENT, 2) });
    const key = await appear({ mode: "next" });

    expect(textsOf(lastImage(key))).toContain("4x");
    const drawn = key.setImage.mock.calls.length;

    // Another marker went in before it: the same incident with another number.
    tell({ next: pick(INCIDENT, 3), at: 201 });
    await redrawn();
    expect(key.setImage.mock.calls).toHaveLength(drawn);

    tell({ next: pick({ kind: "incident", count: 6 }, 3) });
    await redrawn();
    expect(textsOf(lastImage(key))).toContain("6x");
  });
});

describe("an Add key", () => {
  const SETTINGS = { mode: "add", secondsBack: "7" };

  it("adds as many seconds back as it says, flashes ADDED, and goes back", async () => {
    tell({});
    const key = await appear(SETTINGS);

    await press(key, SETTINGS);
    await redrawn();

    expect(asked()).toEqual([["replay.addMarker", 7]]);
    expect(title(key)).toBe("MARKER ADDED");

    await vi.advanceTimersByTimeAsync(CONFIRMATION_FLASH_MS);
    expect(title(key)).toBe("MARKER ADD");
  });

  it("shows nothing when the moment was marked already", async () => {
    tell({});
    const key = await appear(SETTINGS);

    commander.outcome = "not-sent";
    await press(key, SETTINGS);
    await redrawn();

    expect(title(key)).toBe("MARKER ADD");
  });

  it("is never grey, not even without the sim", async () => {
    tell(null);
    expect(isGrey(await appear(SETTINGS))).toBe(false);
  });

  it("flashes its own title, whatever the user's is, and drops the flash with new settings or the key", async () => {
    const settings = { ...SETTINGS, titleOverrides: { titleText: "MINE" } };

    tell({});
    const key = await appear(settings);

    expect(textsOf(lastImage(key))).toContain("MINE");

    await press(key, settings);
    await redrawn();
    expect(title(key)).toBe("MARKER ADDED");

    await action.onDidReceiveSettings(eventOf(key, settings));
    await redrawn();
    expect(textsOf(lastImage(key))).toContain("MINE");

    await press(key, settings);
    await action.onWillDisappear(eventOf(key, settings));
    const drawn = key.setImage.mock.calls.length;

    await vi.advanceTimersByTimeAsync(2 * CONFIRMATION_FLASH_MS);
    expect(key.setImage.mock.calls).toHaveLength(drawn);
  });
});

describe("a Delete key", () => {
  const SETTINGS = { mode: "delete", deleteWindow: 8 };

  it("deletes within its own window, and is grey with nothing in it", async () => {
    tell({ nearest: near(8) });
    const key = await appear(SETTINGS);

    expect(isGrey(key)).toBe(false);

    await press(key, SETTINGS);
    await redrawn();
    expect(asked()).toEqual([["replay.deleteMarker", { within: 8, sparesIncidents: false }]]);
    expect(title(key)).toBe("MARKER DELETED");

    tell({ nearest: near(9) });
    await vi.advanceTimersByTimeAsync(CONFIRMATION_FLASH_MS);
    expect(title(key)).toBe("MARKER DELETE");
    expect(isGrey(key)).toBe(true);
  });

  it("reaches one added at an incident, from the car too", async () => {
    tell({ nearest: near(3, INCIDENT) }, false);
    const key = await appear(SETTINGS);

    expect(textsOf(lastImage(key))).toContain("4x");
    await press(key, SETTINGS);

    expect(asked()).toEqual([["replay.deleteMarker", { within: 8, sparesIncidents: false }]]);
  });
});

describe("an Add / Delete key", () => {
  const SETTINGS = { mode: "add-delete" };

  it("is Delete with a marker in its window and Add otherwise, and does what it shows", async () => {
    tell({ nearest: near(3), nearestOwn: near(3) });
    const key = await appear(SETTINGS);

    expect(title(key)).toBe("MARKER DELETE");
    await press(key, SETTINGS);

    tell({ nearest: near(11), nearestOwn: near(11) });
    await vi.advanceTimersByTimeAsync(CONFIRMATION_FLASH_MS + NEXT_IMAGE_MS);
    expect(title(key)).toBe("MARKER ADD");
    expect(isGrey(key)).toBe(false);
    await press(key, SETTINGS);

    expect(asked()).toEqual([
      ["replay.deleteMarker", { within: 10, sparesIncidents: false }],
      ["replay.addMarker", 5],
    ]);
  });

  it("from the car passes over the markers added at an incident, and asks for that too (#1854)", async () => {
    tell({ nearest: near(1, INCIDENT) }, false);
    const key = await appear(SETTINGS);

    expect(title(key)).toBe("MARKER ADD");

    tell({ nearest: near(1, INCIDENT), nearestOwn: near(4) }, false);
    await redrawn();
    expect(title(key)).toBe("MARKER DELETE");

    await press(key, SETTINGS);
    expect(asked()).toEqual([["replay.deleteMarker", { within: 10, sparesIncidents: true }]]);
  });

  it("does what it showed when the markers have moved on since, and never the other", async () => {
    tell({ nearest: near(3), nearestOwn: near(3) });
    const key = await appear(SETTINGS);

    tell({ nearest: near(3, INCIDENT), nearestOwn: near(3) });
    expect(textsOf(lastImage(key))).toContain("4x");
    // Too soon after that image to be drawn yet.
    tell({});
    expect(title(key)).toBe("MARKER DELETE");
    await press(key, SETTINGS);

    expect(asked()).toEqual([["replay.deleteMarker", { within: 10, sparesIncidents: false }]]);
  });

  it("goes on doing what it showed at the press while it flashes", async () => {
    tell({});
    const key = await appear(SETTINGS);

    await press(key, SETTINGS);
    tell({ nearest: near(5), nearestOwn: near(5) });
    await redrawn();
    expect(title(key)).toBe("MARKER ADDED");
    await press(key, SETTINGS);

    expect(asked().map(([intent]) => intent)).toEqual(["replay.addMarker", "replay.addMarker"]);
  });

  it("does nothing on a press that comes before it shows its mode, and nothing off the deck", async () => {
    tell({});
    const key = await appear({ mode: "next" });

    await press(key, SETTINGS);
    await press(keyContext("another"), SETTINGS);

    expect(commander.sent).toEqual([]);
  });
});

describe("the mark of a jump being worked on (#1437)", () => {
  it.each([
    ["next", true],
    ["previous", true],
    ["add", false],
    ["delete", false],
    ["add-delete", false],
  ])("a %s key can show it: %s", async (mode, canShow) => {
    const key = await appear({ mode });

    expect(busy.surfaces.has("key")).toBe(canShow);

    if (canShow) expect(busy.surfaces.get("key")?.drawsWorking).toBe(true);

    await action.onWillDisappear(eventOf(key, { mode }));
    expect(busy.surfaces.size).toBe(0);
  });

  it("follows the key's mode", async () => {
    const key = await appear({ mode: "add" });

    await action.onDidReceiveSettings(eventOf(key, { mode: "next" }));
    expect(busy.surfaces.has("key")).toBe(true);
    await action.onDidReceiveSettings(eventOf(key, { mode: "previous" }));
    expect(busy.surfaces.has("key")).toBe(true);
    await action.onDidReceiveSettings(eventOf(key, { mode: "delete" }));
    expect(busy.surfaces.has("key")).toBe(false);
  });

  it("takes the artwork's place, grey or not, and gives it back", async () => {
    tell({});
    const key = await appear({ mode: "next" });
    const grey = lastImage(key);

    busy.show("key", WORKING);
    await redrawn();
    expect(lastImage(key)).not.toBe(grey);
    expect(isGrey(key)).toBe(false);

    busy.show("key", REST);
    await redrawn();
    expect(lastImage(key)).toBe(grey);
  });

  it("is on the first image of a key that comes back while its jump goes on, and stays with new settings", async () => {
    tell({});
    busy.looks.set("key", WORKING);
    const key = await appear({ mode: "next" });
    const working = lastImage(key);

    expect(key.setImage).toHaveBeenCalledOnce();
    expect(isGrey(key)).toBe(false);

    await action.onDidReceiveSettings(eventOf(key, { mode: "next" }));
    await redrawn();
    expect(lastImage(key)).toBe(working);
  });
});

it("a dial's settings and leaving stay its own: a key beside it goes on", async () => {
  tell({ next: pick() });
  const key = await appear({ mode: "next" });
  const dial = await appear({}, dialContext());

  await action.onWillDisappear(eventOf(dial, {}));
  await action.onDialRotate(turnOf(dial, {}, 1));
  await press(key, { mode: "next" });

  expect(commander.sent.map(({ origin }) => origin.contextId)).toEqual(["key"]);
});
