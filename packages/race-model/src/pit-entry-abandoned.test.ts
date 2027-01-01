import { describe, expect, it } from "vitest";

import {
  createPitEntryAbandonedState,
  PIT_ABANDON_ON_TRACK_S,
  PIT_ABANDON_SPEED_GAIN_MPS,
  type PitEntryPlace,
  type PitEntryReading,
  stepPitEntryAbandoned,
} from "./pit-entry-abandoned.js";

/** A stretch of driving: where, for how long, and its speed from start to end. */
type Leg = { place: PitEntryPlace; seconds: number; from?: number | null; to?: number };

/** The seconds from the call at which the entry was off, one per time it was answered. */
function drive(legs: readonly Leg[], perSecond = 60, called = true, startS = 100): number[] {
  const state = createPitEntryAbandonedState();
  const offAt: number[] = [];
  let reading = 0;

  for (const { place, seconds, from = 40, to } of legs) {
    const count = Math.round(seconds * perSecond);

    for (let i = 0; i < count; i++, reading++) {
      const step: PitEntryReading = {
        wasCalled: called && reading === 0,
        place,
        speedMps: from === null ? null : from + (((to ?? from) - from) * i) / count,
        sessionTimeS: startS + reading / perSecond,
      };

      if (stepPitEntryAbandoned(state, step)) offAt.push(reading / perSecond);
    }
  }

  return offAt;
}

const ZONE: Leg = { place: "entry-zone", seconds: 1 };

describe.each([60, 5])("a called pit entry, at %i readings a second", (perSecond) => {
  /** One reading late at most, and the one the track is first read on. */
  const slack = 2 / perSecond + 0.001;

  it("is off once the car speeds up on the track", () => {
    // 6 m/s gained over 2 s, so 3 m/s after one.
    const [at, ...more] = drive([ZONE, { place: "track", seconds: 2, from: 40, to: 46 }], perSecond);

    expect(at).toBeGreaterThanOrEqual(2);
    expect(at).toBeLessThan(2 + slack);
    expect(more).toEqual([]);
  });

  it("is off after the time on the track at a steady speed, once", () => {
    const [at, ...more] = drive([ZONE, { place: "track", seconds: 10 }], perSecond);

    expect(at).toBeGreaterThanOrEqual(1 + PIT_ABANDON_ON_TRACK_S - 0.001);
    expect(at).toBeLessThan(1 + PIT_ABANDON_ON_TRACK_S + slack);
    expect(more).toEqual([]);
  });

  it("measures the speed from the slowest since it came back, not from the zone", () => {
    const brakes: Leg = { place: "track", seconds: 1, from: 50, to: 30 };

    expect(drive([{ ...ZONE, from: 20 }, brakes], perSecond)).toEqual([]);
    expect(drive([ZONE, brakes, { place: "track", seconds: 0.8, from: 30, to: 40 }], perSecond)).toHaveLength(1);
  });

  it("stands when the car wavers over the edge for 0.35 s and then pits", () => {
    const pits: Leg = { place: "in-pits-or-gone", seconds: 20, from: 15 };
    const waver: Leg = { place: "track", seconds: 0.35, from: 40, to: 41 };

    expect(drive([ZONE, waver, ZONE, pits], perSecond)).toEqual([]);
  });

  it("starts both measures over in the zone", () => {
    const nearly: Leg = { place: "track", seconds: 1.6, from: 40, to: 42 };

    expect(drive([ZONE, nearly, ZONE, nearly, ZONE], perSecond)).toEqual([]);
  });

  it("neither counts time off the track nor starts over there", () => {
    const wide: Leg = { place: "off-track", seconds: 5 };
    const back: Leg = { place: "track", seconds: 1.2 };
    const [at] = drive([ZONE, back, wide, { ...back, seconds: 2 }], perSecond);

    expect(drive([ZONE, wide], perSecond)).toEqual([]);
    expect(at).toBeGreaterThan(1 + 1.2 + 5 + 0.7);
    expect(at).toBeLessThan(1 + 1.2 + 5 + 1.2 + slack);
  });

  it("is closed by the pits or by leaving the world, the reading it was called on included", () => {
    const gone: Leg = { place: "in-pits-or-gone", seconds: 1 };
    const out: Leg = { place: "track", seconds: 10, from: 20, to: 60 };

    expect(drive([ZONE, gone, out], perSecond)).toEqual([]);
    expect(drive([gone, out], perSecond)).toEqual([]);
  });

  it("is never off without a call", () => {
    expect(drive([ZONE, { place: "track", seconds: 10, from: 20, to: 60 }], perSecond, false)).toEqual([]);
  });

  it("goes by the time alone without a speed", () => {
    expect(drive([ZONE, { place: "track", seconds: 1.5, from: null }], perSecond)).toEqual([]);
    expect(drive([ZONE, { place: "track", seconds: 3, from: null }], perSecond)).toHaveLength(1);
  });
});

describe("a called pit entry and the clock", () => {
  const called: PitEntryReading = { wasCalled: true, place: "entry-zone", speedMps: 40, sessionTimeS: 500 };
  const onTrack: PitEntryReading = { ...called, wasCalled: false, place: "track" };

  it("closes when the session time jumps back", () => {
    const state = createPitEntryAbandonedState();

    stepPitEntryAbandoned(state, called);
    stepPitEntryAbandoned(state, onTrack);

    expect(stepPitEntryAbandoned(state, { ...onTrack, sessionTimeS: 3 })).toBe(false);
    expect(state.isOpen).toBe(false);
    expect(stepPitEntryAbandoned(state, { ...onTrack, sessionTimeS: 30, speedMps: 80 })).toBe(false);
  });

  it("opens an entry called on the reading the time jumped back", () => {
    const state = createPitEntryAbandonedState();

    stepPitEntryAbandoned(state, { ...onTrack, sessionTimeS: 900 });
    stepPitEntryAbandoned(state, called);

    expect(state.isOpen).toBe(true);
  });

  it("goes by the speed alone without a session time", () => {
    const state = createPitEntryAbandonedState();
    const step = (reading: Partial<PitEntryReading>): boolean =>
      stepPitEntryAbandoned(state, { ...onTrack, sessionTimeS: null, ...reading });

    step({ ...called, sessionTimeS: null });

    for (let i = 0; i < 1000; i++) expect(step({})).toBe(false);

    expect(step({ speedMps: 40 + PIT_ABANDON_SPEED_GAIN_MPS })).toBe(true);
  });

  it("is off again for the next call", () => {
    const state = createPitEntryAbandonedState();

    for (const at of [500, 600]) {
      stepPitEntryAbandoned(state, { ...called, sessionTimeS: at });
      stepPitEntryAbandoned(state, { ...onTrack, sessionTimeS: at + 1 });

      expect(stepPitEntryAbandoned(state, { ...onTrack, sessionTimeS: at + 3.1 })).toBe(true);
    }
  });

  it("changes nothing while the clock stands still", () => {
    const state = createPitEntryAbandonedState();

    stepPitEntryAbandoned(state, called);
    stepPitEntryAbandoned(state, { ...onTrack, speedMps: 40, sessionTimeS: 501 });

    expect(stepPitEntryAbandoned(state, { ...onTrack, speedMps: 60, sessionTimeS: 501 })).toBe(false);
    expect(stepPitEntryAbandoned(state, { ...onTrack, speedMps: 60, sessionTimeS: 501.1 })).toBe(true);
  });

  it("counts no time up to the first reading that has one again", () => {
    const state = createPitEntryAbandonedState();

    stepPitEntryAbandoned(state, called);
    stepPitEntryAbandoned(state, { ...onTrack, speedMps: 40, sessionTimeS: 501 });
    stepPitEntryAbandoned(state, { ...onTrack, speedMps: 40, sessionTimeS: null });

    expect(stepPitEntryAbandoned(state, { ...onTrack, speedMps: 40, sessionTimeS: 511 })).toBe(false);
    expect(stepPitEntryAbandoned(state, { ...onTrack, speedMps: 40, sessionTimeS: 513.1 })).toBe(true);
  });
});
