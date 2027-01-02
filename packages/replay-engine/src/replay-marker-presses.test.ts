import { REPLAY_EXIT_GRACE_MS, ReplayPosMode } from "@iracedeck/iracing-sdk";
import { _resetReplaySessionStore, MARKER_ORIGIN_INCIDENT } from "@iracedeck/replay-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getReplayGateView, pressReplayCommand } from "./replay-command-gate.js";
import type { FakeReplayOptions } from "./replay-command-gate.test-support.js";
import { currentReplayCursorOwner } from "./replay-cursor.js";
import { _resetReplayEngine } from "./replay-engine-reset.js";
import { onMarkersChange, pressAddMarker, pressDeleteMarker, pressMarkerStep } from "./replay-marker-presses.js";
import { endMarkersSim, type MarkersSim, startMarkersSim } from "./replay-markers-deck.test-support.js";
import { pendingReplayTarget } from "./replay-position-state.js";

// How a jump runs from its first command to its last is `replay-markers.test.ts`'s and the gate's own tests'.

const PAUSED = { speed: 0, slowMotion: false };
const AT_1X = { speed: 1, slowMotion: false };
const SENT = { kind: "sent", ok: true };
const KEY = { origin: "marker-key" };
const DIAL = { origin: "marker-dial", isDial: true, repeat: true };

/** A paused replay at 12 000 with markers on both sides. */
const start = (options: FakeReplayOptions = {}): MarkersSim =>
  startMarkersSim({ frame: 12_000, speed: PAUSED, ...options }, { frame: 5_000 }, { frame: 15_000 }, { frame: 25_000 });

const seeks = ({ sim }: MarkersSim): number[] =>
  sim.calls
    .filter((call) => call.startsWith(`setPlayPosition ${ReplayPosMode.Begin} `))
    .map((call) => Number(call.split(" ")[2]));

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
afterEach(endMarkersSim);

describe("a step", () => {
  it.each([
    ["next", 1, 15_000],
    ["next", 2, 25_000],
    ["next", 9, 25_000],
    ["previous", 1, 5_000],
    ["previous", 9, 5_000],
  ] as const)("%s by %i goes to %i in one jump, stopping at the end of the list", async (direction, steps, frame) => {
    const deck = start();

    expect(await pressMarkerStep(direction, { ...DIAL, steps })).toEqual(SENT);

    expect(seeks(deck)).toEqual([frame]);
  });

  it("to one added at an incident lands 59 frames on from where it is stored, and the next press goes on from there (#1641)", async () => {
    const incident = { origin: MARKER_ORIGIN_INCIDENT };
    const deck = startMarkersSim(
      { frame: 12_000, speed: PAUSED },
      { frame: 15_000, ...incident },
      { frame: 25_000, ...incident },
    );

    await pressMarkerStep("next", KEY);
    await vi.advanceTimersByTimeAsync(2_000);
    await pressMarkerStep("next", KEY);
    await vi.advanceTimersByTimeAsync(2_000);
    await pressMarkerStep("previous", KEY);

    expect(seeks(deck)).toEqual([15_059, 25_059, 15_059]);
    expect(deck.frames()).toEqual([15_000, 25_000]);
  });

  it("returns with the jump under way, its marker the target every other press steps on from", async () => {
    const deck = start({ speed: AT_1X });

    await pressMarkerStep("next", KEY);

    expect(deck.sim.calls).toEqual(["setPlaySpeed 0"]);
    expect(currentReplayCursorOwner()).toBe("next");
    expect(pendingReplayTarget()).toMatchObject({ frame: 15_000, origin: "marker-key" });
    expect(deck.logged.info).toEqual(["Jumped to next marker"]);

    await pressMarkerStep("next", DIAL);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(currentReplayCursorOwner()).toBeNull();
    expect(seeks(deck).at(-1)).toBe(25_000);
    // The speed from before the first of the two.
    expect(deck.sim.speed()).toEqual(AT_1X);
    expect(deck.sim.thrown).toBe(0);
  });

  it.each([
    ["remember", AT_1X],
    ["play", AT_1X],
    ["stopped", PAUSED],
  ] as const)("leaves the replay as the setting says: %s", async (playback, speed) => {
    const deck = start({ speed: AT_1X });

    deck.playback = playback;
    await pressMarkerStep("next", KEY);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(deck.sim.speed()).toEqual(speed);
  });

  it("waits for a search of the plugin's to land, shows as waiting, and starts there (#1660)", async () => {
    const deck = start({ minSeekMs: 1_500, searches: { nextSession: (from) => from + 8_000 } });

    pressReplayCommand({ kind: "search", search: "nextSession" }, { by: "next-session", origin: "another key" });
    await vi.advanceTimersByTimeAsync(REPLAY_EXIT_GRACE_MS + 100);

    const pressed = pressMarkerStep("next", KEY);

    expect(deck.sim.calls).toEqual(["nextSession"]);
    expect(getReplayGateView("marker-key").waiting).not.toBeNull();

    await vi.advanceTimersByTimeAsync(5_000);

    // From where the search landed, 20 000; from 12 000 it would have been 15 000.
    expect(await pressed).toEqual(SENT);
    expect(seeks(deck)).toEqual([25_000]);
    expect(deck.sim.thrown).toBe(0);
  });

  it("goes nowhere in a saved replay read mid-seek, where there is no place to start from (#1660)", async () => {
    const deck = start({ minSeekMs: 5_000 });

    deck.sessionInfo = { WeekendInfo: { SimMode: "replay" } };
    // A seek that is not the plugin's.
    deck.sim.replay.setPlayPosition(ReplayPosMode.Begin, 40_000);
    await vi.advanceTimersByTimeAsync(REPLAY_EXIT_GRACE_MS + 100);

    expect(await pressMarkerStep("next", KEY)).toEqual({ kind: "not-sent", reason: "no cursor" });
    expect(seeks(deck)).toEqual([40_000]);
  });

  it("goes nowhere with no marker that way", async () => {
    const deck = startMarkersSim({ frame: 12_000, speed: PAUSED }, { frame: 5_000 });

    expect(await pressMarkerStep("next", KEY)).toMatchObject({ kind: "not-sent" });
    expect(deck.sim.calls).toEqual([]);
  });

  it("goes nowhere from the car, and says why", async () => {
    const deck = start();

    deck.sim.leave();
    await vi.advanceTimersByTimeAsync(REPLAY_EXIT_GRACE_MS + 100);

    expect(await pressMarkerStep("previous", DIAL)).toMatchObject({ kind: "not-sent" });
    expect(deck.sim.calls).toEqual([]);
    expect(deck.logged.debug).toEqual([expect.stringMatching(/^Dial previous marker: no replay on screen/)]);
  });
});

describe("adding", () => {
  it("marks the moment that many seconds before the one on screen, and tells of it", () => {
    const deck = start();
    const listener = vi.fn();
    const end = onMarkersChange(listener);

    expect(pressAddMarker(5)).toEqual(SENT);
    expect(deck.frames()).toEqual([5_000, 11_700, 15_000, 25_000]);
    expect(deck.sim.calls).toEqual([]);
    expect(listener).toHaveBeenCalledOnce();

    end();
    pressAddMarker(20);
    expect(listener).toHaveBeenCalledOnce();
  });

  it("has marked it, and told the others, also when a listener fails", () => {
    start();
    const listener = vi.fn();

    onMarkersChange(() => {
      throw new Error("listener");
    });
    onMarkersChange(listener);

    expect(pressAddMarker(5)).toEqual(SENT);
    expect(listener).toHaveBeenCalledOnce();
  });

  it("says that a moment marked already wasn't, and tells of nothing", () => {
    const deck = start();
    const listener = vi.fn();

    pressAddMarker(5);
    onMarkersChange(listener);

    expect(pressAddMarker(5)).toMatchObject({ kind: "not-sent" });
    expect(deck.frames()).toHaveLength(4);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("deleting", () => {
  it("takes the nearest no further away than asked, and tells of it", () => {
    const deck = start();
    const listener = vi.fn();

    onMarkersChange(listener);

    expect(pressDeleteMarker({ within: 49, sparesIncidents: false })).toMatchObject({ kind: "not-sent" });
    expect(listener).not.toHaveBeenCalled();

    expect(pressDeleteMarker({ within: 50, sparesIncidents: false })).toEqual(SENT);
    expect(deck.frames()).toEqual([5_000, 25_000]);
    expect(listener).toHaveBeenCalledOnce();
  });

  it("passes over one added at an incident when told to (#1854)", () => {
    const deck = startMarkersSim({ frame: 12_000 }, { frame: 12_000, origin: MARKER_ORIGIN_INCIDENT });

    expect(pressDeleteMarker({ within: 60, sparesIncidents: true })).toMatchObject({ kind: "not-sent" });
    expect(pressDeleteMarker({ within: 60, sparesIncidents: false })).toEqual(SENT);
    expect(deck.frames()).toEqual([]);
  });
});

describe("with nothing to read", () => {
  const CASES: Readonly<Record<string, (deck: MarkersSim) => void>> = {
    "no sim": (deck) => void (deck.connected = false),
    "no marker store": () => _resetReplaySessionStore(),
    "no telemetry": (deck) => void vi.spyOn(deck.sim, "telemetry").mockReturnValue(null as never),
  };

  it.each(Object.keys(CASES))("%s: every press does nothing and says so", async (name) => {
    const deck = start();

    CASES[name](deck);

    expect(await pressMarkerStep("next", KEY)).toMatchObject({ kind: "not-sent" });
    expect(pressAddMarker(5)).toMatchObject({ kind: "not-sent" });
    expect(pressDeleteMarker({ within: 60, sparesIncidents: false })).toMatchObject({ kind: "not-sent" });
    expect(deck.sim.calls).toEqual([]);
    expect(deck.logged.warn).toEqual([]);
  });
});

it("a reset ends every listener", () => {
  start();

  const listener = vi.fn();

  onMarkersChange(listener);
  _resetReplayEngine();
  _resetReplaySessionStore();
  start();
  pressAddMarker(5);

  expect(listener).not.toHaveBeenCalled();
});
