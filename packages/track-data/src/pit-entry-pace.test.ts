/** Unit tests for recognising a pit entry by how the player usually drives past it (issue #2066). */
import { describe, expect, it } from "vitest";

import {
  createPitEntryPace,
  lastZoneEntryPace,
  PIT_ENTRY_CONFIRM_M,
  PIT_ENTRY_PASSES,
  pitEntryConfirmDistanceM,
  pitEntryConfirmWaitS,
  type PitEntryPace,
  type PitEntryPaceReading,
  stepPitEntryPace,
} from "./pit-entry-pace.js";

const TRACK_M = 4000;
/** How far into the zone the racing line leaves it, as at Oran Park. */
const ZONE_M = 80;

/** What one drive past the pit entry looks like. */
type Pass = {
  /** The speed, in m/s, by the distance from the start of the zone. */
  speed: (metres: number) => number;
  /** Anything else a tick says, by the same distance. */
  says?: (metres: number) => Partial<PitEntryPaceReading>;
  /** Where the car leaves the stretch for the rest of the lap. */
  to?: number;
};

/** One car driven past the pit entry, lap after lap, over one memory. */
class Driver {
  readonly memory: PitEntryPace = createPitEntryPace();
  timeS = 100;

  constructor(
    readonly zoneStartPct = 0.9,
    readonly hz = 60,
    readonly always: Partial<PitEntryPaceReading> = {},
  ) {}

  tick(metres: number, speedMps: number, says: Partial<PitEntryPaceReading> = {}) {
    return stepPitEntryPace(this.memory, {
      pct: (((this.zoneStartPct + metres / TRACK_M) % 1) + 1) % 1,
      speedMps,
      timeS: this.timeS,
      trackLengthM: TRACK_M,
      zoneStartPct: this.zoneStartPct,
      pitRoadStartPct: null,
      onTrack: metres < 0 || metres >= ZONE_M,
      inZone: metres >= 0 && metres < ZONE_M,
      entered: false,
      sincePitRoadS: null,
      zoneClipped: true,
      firstRacingLapDone: true,
      hold: false,
      ...this.always,
      ...says,
    });
  }

  /** Past the pit entry from 250 m before it; where in the zone the car was first said to be slowing for the pits. */
  pass({ speed, says = () => ({}), to = 600 }: Pass): number | null {
    let called: number | null = null;

    for (let metres = -250; metres < to;) {
      const mps = speed(metres);

      if (this.tick(metres, mps, says(metres)).slowing && metres >= 0 && metres < ZONE_M) called ??= metres;

      this.timeS += 1 / this.hz;
      metres += Math.max(mps, 1) / this.hz;
    }

    // The rest of the lap, out of sight.
    this.timeS += 60;

    return called;
  }

  passes(count: number, pass: Pass = USUAL): void {
    for (let i = 0; i < count; i++) this.pass(pass);
  }
}

/** Out of the last corner and up to speed, through the zone. */
const USUAL: Pass = { speed: (metres) => 40 + (metres + 250) * 0.03 };
/** The same, until the car brakes at `from`: `perMetre` m/s lost on each metre. */
const braking = (from: number, perMetre = 0.5, base: Pass["speed"] = USUAL.speed): Pass => ({
  speed: (metres) => (metres < from ? base(metres) : Math.max(15, base(from) - (metres - from) * perMetre)),
});

describe("stepPitEntryPace: slowing for the pits (#2066)", () => {
  it("recognises a car that brakes where its driver usually speeds up, within 15 m", () => {
    const driver = new Driver();

    driver.passes(2);

    const called = driver.pass(braking(10));

    expect(called).toBeGreaterThan(10);
    expect(called).toBeLessThan(25);
  });

  it("recognises a car already braking on its first tick in the zone", () => {
    const driver = new Driver();

    driver.passes(2);

    expect(driver.pass(braking(-40))).toBeLessThan(1);
  });

  it("asks for 3 m/s over 15 m", () => {
    const driver = new Driver();

    driver.passes(2);

    expect(driver.pass(braking(10, 2.9 / 15))).toBeNull();
    expect(driver.pass(braking(10, 3.1 / 15))).not.toBeNull();
  });

  it("says nothing where the usual speed falls too", () => {
    const driver = new Driver();

    driver.passes(2, braking(-30, 0.25));

    expect(driver.pass(braking(-30))).toBeNull();
  });

  it("says nothing of a slow exit that speeds up, a cool-down lap or a lift", () => {
    const driver = new Driver();

    driver.passes(2);

    expect(driver.pass({ speed: (metres) => 20 + (metres + 250) * 0.03 })).toBeNull();
    expect(driver.pass({ speed: () => 25 })).toBeNull();
    expect(driver.pass(braking(-60, 1 / 15))).toBeNull();
  });

  it("measures a sim with 5 updates a second like one with 60", () => {
    const driver = new Driver(0.9, 5);

    driver.passes(2);

    expect(driver.pass(braking(10))).toBeLessThan(35);
    expect(driver.pass(USUAL)).toBeNull();
  });

  it("works across the start/finish line", () => {
    const driver = new Driver(0.01);

    driver.passes(2);

    expect(driver.pass(braking(10))).toBeLessThan(25);
  });
});

describe("stepPitEntryPace: which signs count (#2066)", () => {
  it("takes the zone's edge at a track nobody clips, and never the slowing there", () => {
    const driver = new Driver(0.9, 60, { zoneClipped: false });

    driver.passes(2);

    expect(driver.pass(braking(10))).toBeNull();
    expect(driver.tick(0, 50)).toEqual({ atZoneEdge: true, slowing: false });
  });

  it("learns at a track nobody clips, for when it turns out to be clipped", () => {
    const driver = new Driver();

    driver.passes(2, { ...USUAL, says: () => ({ zoneClipped: false }) });

    expect(driver.pass(braking(10))).not.toBeNull();
  });

  it("takes neither before the first racing lap is done, at any track", () => {
    const driver = new Driver();

    driver.passes(2);

    expect(driver.pass({ ...braking(10), says: () => ({ firstRacingLapDone: false }) })).toBeNull();
    expect(driver.tick(0, 50, { firstRacingLapDone: false, zoneClipped: false }).atZoneEdge).toBe(false);
  });
});

describe("stepPitEntryPace: don't judge now (#2066)", () => {
  it("holds for 3 s after the last sign, and no longer", () => {
    // 50 m/s before the brakes: 3 s are about 150 m.
    const held = new Driver();
    const free = new Driver();

    held.passes(2);
    free.passes(2);

    expect(held.pass({ ...braking(10), says: (metres) => ({ hold: metres < 0 && metres > -10 }) })).toBeNull();
    expect(free.pass({ ...braking(10), says: (metres) => ({ hold: metres < -200 }) })).not.toBeNull();
  });

  it("forgets a hold from before the sim's clock started over", () => {
    const driver = new Driver();

    driver.passes(2);
    driver.tick(-1000, 50, { hold: true });
    driver.timeS = 5;
    // Its own first tick counts as the hold's; well before the zone that is over.
    driver.tick(-1000, 50);
    driver.timeS = 20;

    expect(driver.pass(braking(10))).not.toBeNull();
  });
});

describe("stepPitEntryPace: the usual speed (#2066)", () => {
  it("is known from two passes on", () => {
    const driver = new Driver();

    driver.passes(1);
    expect(driver.memory.usual).toBeNull();
    expect(driver.pass({ ...braking(10), says: () => ({ hold: true }) })).toBeNull();

    driver.passes(1);
    expect(driver.memory.usual).not.toBeNull();
  });

  it("is the median of the last five, so it follows a slower pace and shrugs off one bad lap", () => {
    const driver = new Driver();
    const zone = (): number => driver.memory.usual![30]!;

    driver.passes(PIT_ENTRY_PASSES);

    const fast = zone();

    driver.passes(1, { speed: () => 20 });
    expect(zone()).toBeCloseTo(fast, 1);

    driver.passes(3, { speed: (metres) => USUAL.speed(metres) - 10 });
    expect(zone()).toBeCloseTo(fast - 10, 1);
    expect(driver.memory.passes).toHaveLength(PIT_ENTRY_PASSES);
  });

  it.each<[string, Pass]>([
    ["its approach was confirmed as an entry", { ...USUAL, says: (m) => ({ entered: m > 50 }) }],
    ["the entry was confirmed after the stretch", { ...USUAL, says: (m) => ({ entered: m > 300 }) }],
    ["it was not to be judged for a moment", { ...USUAL, says: (m) => ({ hold: m > -50 && m < -40 }) }],
    ["it began within 20 s of leaving pit road", { ...USUAL, says: () => ({ sincePitRoadS: 19 }) }],
    ["the car did not stay on the track after it", { ...USUAL, says: (m) => (m > 200 ? { onTrack: false } : {}) }],
    ["the speed was missing on it", { ...USUAL, says: (m) => (m > 0 && m < 5 ? { speedMps: null } : {}) }],
  ])("takes no pass when %s", (_, pass) => {
    const driver = new Driver();

    driver.passes(1);
    driver.pass(pass);

    expect(driver.memory.passes).toHaveLength(1);
  });

  it("counts the 5 s on the track alone, on an approach that goes on beyond the stretch", () => {
    const driver = new Driver();
    const long = (m: number) => ({ onTrack: m < 0 || m >= 500, inZone: m >= 0 && m < 500 });

    // 10 s of zone after the stretch, then too little track.
    driver.pass({ ...USUAL, says: long, to: 600 });
    expect(driver.memory.passes).toHaveLength(0);

    driver.pass({ ...USUAL, says: long, to: 1000 });
    expect(driver.memory.passes).toHaveLength(1);
  });

  it("takes no pass from a car that was moved, or that a gap in the telemetry hides", () => {
    const driver = new Driver();

    driver.pass({ ...USUAL, to: 0 });
    // A tow on the very next tick, to where the stretch is over.
    driver.timeS -= 60;

    for (let metres = 150; metres < 600; metres++, driver.timeS += 1 / 50) driver.tick(metres, 50);

    expect(driver.memory.passes).toHaveLength(0);

    driver.pass({ ...USUAL, to: 0 });

    // A replay glance: the memory is kept, the drive is not.
    for (let metres = 10; metres < 600; metres++, driver.timeS += 1 / 50) driver.tick(metres, 50);

    expect(driver.memory.passes).toHaveLength(0);
  });

  it("keeps the passes while the start of the zone moves by 100 m at most, and starts over beyond that", () => {
    const driver = new Driver();

    driver.passes(2);
    // As at Oran Park South, by the line through the corner (#2227).
    driver.tick(1000, 50, { zoneStartPct: 0.9 - 65 / TRACK_M });
    driver.tick(1001, 50, { zoneStartPct: 0.9 + 99 / TRACK_M });
    expect(driver.memory.passes).toHaveLength(2);
    expect(driver.memory.usual).not.toBeNull();

    driver.tick(1002, 50, { zoneStartPct: 0.9 + 101 / TRACK_M });
    expect(driver.memory.passes).toHaveLength(0);
    expect(driver.memory.usual).toBeNull();
  });

  it("reaches past the pit-road line, wherever the start of the zone moved meanwhile (#2227)", () => {
    const driver = new Driver();

    // The line 240 m past the first start, and 180 m past the one published by the time it is learned.
    driver.passes(2);
    driver.tick(1000, 50, { zoneStartPct: 0.9 + 60 / TRACK_M, pitRoadStartPct: 0.9 + 240 / TRACK_M });
    expect(driver.memory.passes).toHaveLength(2);
    expect(driver.memory.stretch?.lengthM).toBe(150 + 260);
  });

  it("reaches to the pit-road line on a long approach, and keeps the passes when that is learned (#2227)", () => {
    const line = { pitRoadStartPct: 0.9 + 443 / TRACK_M };
    const zone = (metres: number) => ({
      ...line,
      onTrack: metres < 0 || metres >= 443,
      inZone: metres >= 0 && metres < 443,
    });
    const driver = new Driver();

    driver.passes(2);
    // Judged as far as the passes go.
    expect(driver.pass({ ...braking(10), says: () => line, to: 60 })).not.toBeNull();
    driver.passes(2, { ...USUAL, says: () => line, to: 900 });
    expect(driver.memory.passes).toHaveLength(4);

    // The line a few metres on, as another car teaches it.
    driver.tick(1000, 50, { pitRoadStartPct: 0.9 + 448 / TRACK_M });
    expect(driver.memory.passes).toHaveLength(4);

    let slowingAt: number | null = null;

    for (let metres = -250; metres < 440; driver.timeS += 1 / 60) {
      const mps = braking(380).speed(metres);

      if (driver.tick(metres, mps, zone(metres)).slowing) slowingAt ??= metres;

      metres += mps / 60;
    }

    expect(slowingAt).toBeGreaterThan(380);
    expect(slowingAt).toBeLessThan(400);
  });

  it("goes on with the last start of the zone while none is published, and learns nothing before the first (#2227)", () => {
    const driver = new Driver();

    driver.passes(2, { ...USUAL, says: () => ({ zoneStartPct: null }) });
    expect(driver.memory.passes).toHaveLength(0);

    driver.passes(2);
    expect(driver.pass({ ...braking(10), says: () => ({ zoneStartPct: null }) })).toBeLessThan(25);
  });

  it.each<[string, Partial<PitEntryPaceReading>]>([
    ["track length", { trackLengthM: null }],
    ["speed", { speedMps: null }],
    ["position", { pct: null }],
    ["clock", { timeS: null }],
  ])("judges and learns nothing without a %s, and keeps what it knows", (_, missing) => {
    const driver = new Driver();

    driver.passes(2);

    expect(driver.pass({ ...braking(10), says: () => missing })).toBeNull();
    expect(driver.memory.passes).toHaveLength(2);
  });
});

describe("pitEntryConfirmDistanceM (#2227)", () => {
  it("is 100 m, and none where the racing line runs through the zone", () => {
    expect(pitEntryConfirmDistanceM(false)).toBe(PIT_ENTRY_CONFIRM_M);
    expect(pitEntryConfirmDistanceM(true)).toBeNull();
  });
});

describe("pitEntryConfirmWaitS (#2227)", () => {
  it("is longer where only the pit-road line confirms an entry", () => {
    expect(pitEntryConfirmWaitS(pitEntryConfirmDistanceM(false))).toBe(10);
    expect(pitEntryConfirmWaitS(pitEntryConfirmDistanceM(true))).toBe(25);
  });
});

describe("lastZoneEntryPace (#2066)", () => {
  it("is unknown until the usual speed is", () => {
    const driver = new Driver();

    expect(lastZoneEntryPace(driver.memory)).toBe("unknown");
    driver.passes(2);
    expect(lastZoneEntryPace(driver.memory)).toBe("unknown");
    driver.passes(1);
    expect(lastZoneEntryPace(driver.memory)).toBe("usual");
  });

  it("is slow from 10 % below the usual speed, on entering the zone", () => {
    const driver = new Driver();

    driver.passes(PIT_ENTRY_PASSES);
    driver.pass({ speed: (metres) => USUAL.speed(metres) * 0.92 });
    expect(lastZoneEntryPace(driver.memory)).toBe("usual");

    driver.pass({ speed: (metres) => USUAL.speed(metres) * 0.88 });
    expect(lastZoneEntryPace(driver.memory)).toBe("slow");

    // Slow only once in the zone: the entry was at the usual speed.
    driver.pass(braking(5));
    expect(lastZoneEntryPace(driver.memory)).toBe("usual");
  });

  it("is judged on the first tick in the zone that has every value", () => {
    const driver = new Driver();

    driver.passes(PIT_ENTRY_PASSES);
    driver.pass({
      speed: (metres) => USUAL.speed(metres) * 0.8,
      says: (metres) => (metres >= 0 && metres < 1 ? { speedMps: null } : {}),
    });
    expect(lastZoneEntryPace(driver.memory)).toBe("slow");
  });

  it("is known on an oval so short that the stretch is more than half a lap", () => {
    const driver = new Driver();
    const lengthM = 402;
    const says = (metres: number): Partial<PitEntryPaceReading> => ({
      trackLengthM: lengthM,
      pct: (((0.9 + metres / lengthM) % 1) + 1) % 1,
    });

    for (let lap = 0; lap < 3; lap++) driver.pass({ ...USUAL, says });

    expect(lastZoneEntryPace(driver.memory)).toBe("usual");
  });
});
