import { forwardGapMeters, type TelemetryData } from "@iracedeck/iracing-sdk";
import { LEADER_CATCH_DISTANCE_M } from "@iracedeck/race-model";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { createInitialState } from "../../state.js";
import { diffCaution } from "../caution.js";

type FixtureTick = {
  t: number;
  SessionFlags: number;
  SessionState: number;
  CarIdxPosition: number[];
  CarIdxLapDistPct: number[];
  CarIdxTrackSurface: number[];
};

const ticks = JSON.parse(
  readFileSync(new URL("./caution-leader-catch-20261228.json", import.meta.url), "utf-8"),
) as FixtureTick[];

const LEADER = 5;
const PACE_CAR = 20;
const TRACK_LENGTH_M = 2381.5;

const sessionInfo = {
  DriverInfo: { PaceCarIdx: PACE_CAR, DriverCarIdx: 0, Drivers: [{ CarIdx: LEADER, CarNumber: "07" }] },
};

const cautions = [
  { name: "thrown with the leader on the back straight", from: 146, to: 225, isPickedUp: true },
  { name: "thrown with the leader just past the line", from: 386, to: 474, isPickedUp: true },
  { name: "thrown with the leader just short of the line", from: 715, to: 790, isPickedUp: false },
].map((caution) => ({ ...caution, ticks: ticks.filter(({ t }) => t >= caution.from && t <= caution.to) }));

const gapAt = (tick: FixtureTick): number =>
  forwardGapMeters(tick as unknown as TelemetryData, LEADER, PACE_CAR, TRACK_LENGTH_M) ?? Number.NaN;

/** How fast the leader closes on the pace car (m/s) over the half second before a reading. */
function closingSpeed(readings: FixtureTick[], i: number): number | null {
  const before = readings.findLast((tick) => tick.t <= readings[i].t - 0.5);

  if (!before || readings[i].t - before.t > 0.7) return null;

  return (gapAt(before) - gapAt(readings[i])) / (readings[i].t - before.t);
}

/** The first reading at which the leader closes at under 80 % of the median of the 5 s before: they brake. */
function brakingReading(readings: FixtureTick[]): FixtureTick | undefined {
  return readings.find((tick, i) => {
    const now = closingSpeed(readings, i);

    if (now === null || gapAt(tick) > 300) return false;

    const run = readings
      .map((other, j) => (other.t < tick.t && other.t >= tick.t - 5 ? closingSpeed(readings, j) : null))
      .filter((speed) => speed !== null)
      .sort((a, b) => a - b);

    return now < 0.8 * run[Math.floor(run.length / 2)];
  });
}

/** The events of one caution, each with the reading it came on. */
function replay(readings: FixtureTick[]): Array<{ event: string; data: unknown; tick: FixtureTick }> {
  const state = createInitialState();
  const events: Array<{ event: string; data: unknown; tick: FixtureTick }> = [];

  for (const tick of readings) {
    diffCaution(
      state,
      tick as unknown as TelemetryData,
      sessionInfo,
      tick.CarIdxPosition,
      ({ event, data }) => events.push({ event, data, tick }),
      { trackLengthMeters: TRACK_LENGTH_M },
    );
  }

  return events;
}

describe("the 2026-12-28 capture of a leader catching the pace car", () => {
  it.each(cautions)(
    "reports the catch once, before the leader brakes, in the caution $name",
    ({ ticks: readings, isPickedUp }) => {
      const events = replay(readings);

      expect(events.map(({ event }) => event)).toEqual([
        "paceCar.deployed",
        "caution.leaderCaughtPaceCar",
        ...(isPickedUp ? ["caution.fieldCaught"] : []),
      ]);

      const [, caught] = events;

      expect(caught.data).toEqual({ leaderCarNumber: "07", playerAtFront: false });
      expect(caught.tick).toBe(
        readings.find((tick) => tick.t >= events[0].tick.t && gapAt(tick) <= LEADER_CATCH_DISTANCE_M),
      );

      expect(caught.tick.t).toBeLessThan(brakingReading(readings)?.t ?? Number.NEGATIVE_INFINITY);
    },
  );

  it("has the leader braking 142, 160 and 159 m behind the pace car, which the distance rounds up from", () => {
    const [first, second, third] = cautions.map((caution) => gapAt(brakingReading(caution.ticks) as FixtureTick));

    // The kept readings are 0.05 s apart, up to 2 m of closing.
    expect(Math.abs(first - 142.5)).toBeLessThan(3);
    expect(Math.abs(second - 159.6)).toBeLessThan(3);
    expect(Math.abs(third - 158.8)).toBeLessThan(3);
    expect(LEADER_CATCH_DISTANCE_M).toBe(Math.ceil(Math.max(first, second, third) / 25) * 25);
  });

  it("has no car closer behind the pace car than the leader when they brake", () => {
    for (const { ticks: readings } of cautions) {
      const tick = brakingReading(readings) as FixtureTick;
      const gaps = tick.CarIdxLapDistPct.slice(0, PACE_CAR).map(
        (_, carIdx) => forwardGapMeters(tick as unknown as TelemetryData, carIdx, PACE_CAR, TRACK_LENGTH_M) ?? Infinity,
      );

      expect(gaps.indexOf(Math.min(...gaps))).toBe(LEADER);
    }
  });

  it("has the pace car coming out 1,100 to 1,800 m ahead of the leader, and the caught leader settling 20 m behind it", () => {
    const deployed = cautions.map((caution) => replay(caution.ticks)[0].tick);

    expect(deployed.map((tick) => Math.round(gapAt(tick) / 100) * 100)).toEqual([1100, 1800, 1700]);

    for (const { ticks: readings } of cautions.filter(({ isPickedUp }) => isPickedUp)) {
      expect(gapAt(readings.at(-1) as FixtureTick)).toBeCloseTo(19.8, 0);
    }
  });
});
