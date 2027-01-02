import { REPLAY_EXIT_GRACE_MS } from "@iracedeck/iracing-sdk";
import { MARKER_ORIGIN_INCIDENT, REPLAY_FILE_FRAME_LAG, type ReplayMarker } from "@iracedeck/replay-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pressAddMarker, pressMarkerStep } from "./replay-marker-presses.js";
import { endMarkersSim, type MarkersSim, startMarkersSim } from "./replay-markers-deck.test-support.js";
import { createMarkersReader, markersState } from "./replay-markers-view.js";
import { createReplayStateGroup } from "./replay-state-group.js";

/** How much later than stored one added at an incident is in the replay, in seconds. */
const LAG = REPLAY_FILE_FRAME_LAG / 60;

/** The frame looked at, 200 s into the recording. */
const FRAME = 12_000;
const at = (seconds: number, more: Partial<ReplayMarker> = {}): Partial<ReplayMarker> => ({
  frame: FRAME + seconds * 60,
  ...more,
});
const incident = (seconds: number, incidentCount?: number) =>
  at(seconds, { origin: MARKER_ORIGIN_INCIDENT, incidentCount });

const pausedWith = (...markers: Partial<ReplayMarker>[]): MarkersSim =>
  startMarkersSim({ frame: FRAME, speed: { speed: 0, slowMotion: false } }, ...markers);

const read = () => markersState(createMarkersReader()()!);

/** From the car, which is past the grace a replay is held through. */
async function goLive({ sim }: MarkersSim): Promise<void> {
  sim.leave();
  await vi.advanceTimersByTimeAsync(REPLAY_EXIT_GRACE_MS + 100);
}

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
afterEach(endMarkersSim);

describe("the markers as the state has them", () => {
  it("none", () => {
    pausedWith();

    expect(read()).toEqual({
      places: [],
      at: 200,
      canAdd: true,
      playing: null,
      reviewed: null,
      next: null,
      previous: null,
      nearest: null,
      nearestOwn: null,
    });
  });

  it("has each in seconds, the one that plays, and those on both sides of it", () => {
    pausedWith(at(-90), incident(-1, 4), incident(30), at(90));

    expect(read()).toMatchObject({
      places: [110, 199 + LAG, 230 + LAG, 290],
      playing: 2,
      reviewed: { kind: "incident", count: 4 },
      next: { number: 3, origin: { kind: "incident", count: null } },
      previous: { number: 1, origin: { kind: "manual" } },
      nearest: { number: 2, within: 1, origin: { kind: "incident", count: 4 } },
      nearestOwn: { number: 1, within: 90 },
    });
  });

  it("is still reviewing one that no longer plays, for ten seconds", () => {
    pausedWith(at(-10));
    expect(read()).toMatchObject({ playing: null, reviewed: { kind: "manual" } });
    endMarkersSim();
    vi.useFakeTimers();

    pausedWith(at(-11));
    expect(read()).toMatchObject({ playing: null, reviewed: null });
  });

  it("counts a started second as a whole one, so that a window in seconds holds what a press would reach", () => {
    pausedWith({ frame: FRAME - 301 });

    expect(read().nearest?.within).toBe(6);
  });

  it("measures from where the driver pressed Add as well", () => {
    pausedWith(at(-50, { pressFrame: FRAME - 300 }));

    expect(read().nearest?.within).toBe(5);
  });

  it("has no steps from the car, and still the nearest", async () => {
    const deck = pausedWith(at(-90), at(30));

    await goLive(deck);

    expect(read()).toMatchObject({ playing: null, reviewed: null, next: null, previous: null });
    expect(read().nearest).not.toBeNull();
  });

  it("has one added at an incident where it is stored from the car, and where a jump to it lands in a replay (#1641)", async () => {
    const deck = pausedWith(incident(-20));

    expect(read().places).toEqual([180 + LAG]);

    await goLive(deck);

    expect(read().places).toEqual([180]);
  });

  it("is where a jump under way leads", async () => {
    pausedWith(at(30), at(90));
    await pressMarkerStep("next", { origin: "a key" });

    expect(read()).toMatchObject({ playing: 1, next: { number: 2 } });
  });

  it("can't add in a session that isn't the one recorded", () => {
    const deck = pausedWith();

    deck.sessionInfo = { WeekendInfo: { SubSessionID: 77 } };

    expect(read().canAdd).toBe(false);
  });

  it("is unknown without the sim", () => {
    const deck = pausedWith(at(30));

    deck.connected = false;

    expect(createMarkersReader()()).toBeNull();
  });
});

describe("the reader", () => {
  it("hands out the same reading until something in it changes", () => {
    pausedWith(at(30));

    const reader = createMarkersReader();
    const first = reader();

    expect(reader()).toBe(first);

    pressAddMarker(5);

    expect(reader()).not.toBe(first);
    expect(reader()?.markers).toHaveLength(2);
  });
});

describe("the replay's state group", () => {
  /** How many markers it told of, each time it told of anything. */
  function follow(): number[] {
    const provider = createReplayStateGroup({ onTick: () => () => undefined });
    const told: number[] = [];

    provider.capture();
    provider.signal.onChange(() => told.push(provider.capture()().markers?.places.length ?? -1));

    return told;
  }

  it("tells at once of a marker added, although nothing in the sim changed", () => {
    pausedWith(at(30));

    const told = follow();

    pressAddMarker(5);

    expect(told).toEqual([2]);
  });

  it("has none without the sim", () => {
    const deck = pausedWith(at(30));

    deck.connected = false;

    expect(createReplayStateGroup({ onTick: () => () => undefined }).capture()().markers).toBeNull();
  });
});
