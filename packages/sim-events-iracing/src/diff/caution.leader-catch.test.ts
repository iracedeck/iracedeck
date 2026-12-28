/**
 * The leader catching the pace car (issue #1170), as the caution diff reads it:
 * which edge starts the wait, whose place is measured, and which ticks measure
 * nothing. When a distance counts as caught is `race-model`'s own test.
 */
import { forwardGapMeters, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { LEADER_CATCH_DISTANCE_M } from "@iracedeck/race-model";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { createInitialState, type TranslatorState } from "../state.js";
import { type CautionDiffOptions, diffCaution } from "./caution.js";
import type { PendingEvent } from "./types.js";

const PACE = 64;
const PLAYER = 5;
const LEADER = 3;
const SECOND = 7;
const LAP = 2381.5;
const PACE_CAR_PLACE = 0.05;

const RACING = 0x10040000;
const WAVING = 0x10048000;
const STATIC = 0x10044000;
const GREEN = 0x00000004;

const sessionInfo = {
  DriverInfo: {
    PaceCarIdx: PACE,
    DriverCarIdx: PLAYER,
    Drivers: [
      { CarIdx: LEADER, CarNumber: "09" },
      { CarIdx: SECOND, CarNumber: "22" },
    ],
  },
} as Record<string, unknown>;

type Tick = {
  flags?: number;
  paceCar?: TrkLoc;
  /** Metres behind the pace car, by car. */
  gaps?: Record<number, number>;
  surfaces?: Record<number, TrkLoc>;
};

function tick({ flags = WAVING, paceCar = TrkLoc.OnTrack, gaps = {}, surfaces = {} }: Tick): TelemetryData {
  const places = new Array(72).fill(-1);
  const trackSurfaces = new Array(72).fill(TrkLoc.NotInWorld);

  places[PACE] = PACE_CAR_PLACE;
  trackSurfaces[PACE] = paceCar;

  for (const [carIdx, meters] of Object.entries(gaps)) {
    places[Number(carIdx)] = (PACE_CAR_PLACE - meters / LAP + 1) % 1;
    trackSurfaces[Number(carIdx)] = TrkLoc.OnTrack;
  }

  for (const [carIdx, surface] of Object.entries(surfaces)) trackSurfaces[Number(carIdx)] = surface;

  return {
    SessionFlags: flags,
    SessionState: 4,
    CarIdxLapDistPct: places,
    CarIdxTrackSurface: trackSurfaces,
  } as unknown as TelemetryData;
}

/** The race order, first to last. */
function order(...cars: number[]): number[] {
  const positions = new Array(72).fill(0);

  cars.forEach((carIdx, i) => (positions[carIdx] = i + 1));

  return positions;
}

function setup(state: TranslatorState = createInitialState()) {
  const events: PendingEvent[] = [];
  const emit = (e: PendingEvent): void => void events.push(e);
  const run = (
    t: Tick,
    positions: number[] | null = order(LEADER, SECOND, PLAYER),
    options: CautionDiffOptions = { trackLengthMeters: LAP },
    info: Record<string, unknown> | null = sessionInfo,
  ): void => diffCaution(state, tick(t), info, positions, emit, options);

  return {
    state,
    run,
    emit,
    names: (): string[] => events.map((e) => e.event),
    catches: (): unknown[] => events.filter((e) => e.event === "caution.leaderCaughtPaceCar").map((e) => e.data),
  };
}

const FAR = { [LEADER]: 1000, [SECOND]: 1100, [PLAYER]: 1500 };
const NEAR = { [LEADER]: LEADER_CATCH_DISTANCE_M - 10, [SECOND]: 300, [PLAYER]: 700 };

/** Green running, the throw, and the pace car coming out with the leader far behind. */
function deployed(state?: TranslatorState) {
  const s = setup(state);

  s.run({ flags: RACING, paceCar: TrkLoc.AproachingPits, gaps: FAR });
  s.run({ paceCar: TrkLoc.AproachingPits, gaps: FAR });
  s.run({ gaps: FAR });
  expect(s.names()).toEqual(["paceCar.deployed"]);

  return s;
}

describe("the leader catching the pace car (issue #1170)", () => {
  it("is measured by a gap that reads 19.5 m on the captured field with the leader already behind the pace car", () => {
    const [captured] = JSON.parse(
      readFileSync(new URL("./__fixtures__/caution-lineup-20260919.json", import.meta.url), "utf-8"),
    ) as [TelemetryData];

    // Slot 19 leads, and slot 20 is the pace car.
    expect(Math.abs((forwardGapMeters(captured, 19, 20, LAP) ?? 0) - 19.5)).toBeLessThan(0.05);
  });

  it("is reported once, with the leader's number, between the pace car coming out and the pickup", () => {
    const s = deployed();

    s.run({ gaps: { ...NEAR, [LEADER]: LEADER_CATCH_DISTANCE_M + 10 } });
    expect(s.catches()).toEqual([]);

    s.run({ gaps: NEAR });
    s.run({ gaps: { ...NEAR, [LEADER]: 20 } });
    s.run({ flags: STATIC, gaps: { ...NEAR, [LEADER]: 20 } });

    expect(s.names()).toEqual(["paceCar.deployed", "caution.leaderCaughtPaceCar", "caution.fieldCaught"]);
    expect(s.catches()).toEqual([{ leaderCarNumber: "09", playerAtFront: false }]);
  });

  it("follows the pace car on the tick it comes out right in front of the leader", () => {
    const s = setup();

    s.run({ flags: RACING, paceCar: TrkLoc.AproachingPits, gaps: NEAR });
    s.run({ paceCar: TrkLoc.AproachingPits, gaps: NEAR });
    s.run({ gaps: NEAR });

    expect(s.names()).toEqual(["paceCar.deployed", "caution.leaderCaughtPaceCar"]);
  });

  it("never comes from a pace car that waits parked on a track surface, only from it rolling out", () => {
    const s = setup();

    s.run({ flags: RACING, gaps: NEAR });
    s.run({ gaps: NEAR });
    s.run({ paceCar: TrkLoc.AproachingPits, gaps: NEAR });
    expect(s.catches()).toEqual([]);

    s.run({ gaps: NEAR });
    expect(s.catches()).toHaveLength(1);
  });

  it("ends its wait when the pace car pulls off, and at the pickup", () => {
    const off = deployed();

    off.run({ paceCar: TrkLoc.AproachingPits, gaps: NEAR });
    expect(off.state.leaderCatch.phase).toBe("idle");

    const pickup = deployed();

    pickup.run({ flags: STATIC, gaps: NEAR });
    pickup.run({ flags: STATIC, gaps: NEAR });
    expect([...off.catches(), ...pickup.catches()]).toEqual([]);
  });

  it("says nothing for a caution that was static from the start", () => {
    const s = setup();

    s.run({ flags: RACING, paceCar: TrkLoc.AproachingPits, gaps: NEAR });
    s.run({ flags: STATIC, paceCar: TrkLoc.AproachingPits, gaps: NEAR });
    s.run({ flags: STATIC, gaps: NEAR });

    expect(s.catches()).toEqual([]);
  });

  it("measures nothing on a tick with the green out", () => {
    const s = deployed();

    s.run({ flags: WAVING | GREEN, gaps: NEAR });
    expect(s.catches()).toEqual([]);

    // The control: the same tick without the green.
    s.run({ gaps: NEAR });
    expect(s.catches()).toHaveLength(1);
  });

  it("measures nothing without a track length, session info or lap distances", () => {
    const s = deployed();

    s.run({ gaps: NEAR }, undefined, {});
    s.run({ gaps: NEAR }, undefined, undefined, null);
    diffCaution(
      s.state,
      { ...tick({ gaps: NEAR }), CarIdxLapDistPct: undefined } as unknown as TelemetryData,
      sessionInfo,
      order(LEADER),
      () => expect.unreachable(),
      { trackLengthMeters: LAP },
    );

    expect(s.catches()).toEqual([]);
    expect(s.state.leaderCatch.phase).toBe("armed");
  });

  it("does not measure a leader on pit road, and measures the car that takes the lead from them", () => {
    const s = deployed();

    s.run({ gaps: NEAR, surfaces: { [LEADER]: TrkLoc.AproachingPits } });
    expect(s.catches()).toEqual([]);

    s.run({ gaps: { ...NEAR, [SECOND]: 140 }, surfaces: { [LEADER]: TrkLoc.InPitStall } }, order(SECOND, LEADER));
    expect(s.catches()).toEqual([{ leaderCarNumber: "22", playerAtFront: false }]);
  });

  it("never takes another car near the pace car for the leader", () => {
    const s = deployed();

    s.run({ gaps: { [LEADER]: 900, [SECOND]: 40, [PLAYER]: 20 } });

    expect(s.catches()).toEqual([]);
  });

  it("says the player is at the front when they lead, and when they are between the leader and the pace car", () => {
    const leads = deployed();

    leads.run({ gaps: { [PLAYER]: 100, [LEADER]: 200 } }, order(PLAYER, LEADER));
    expect(leads.catches()).toEqual([{ leaderCarNumber: null, playerAtFront: true }]);

    const between = deployed();

    between.run({ gaps: { ...NEAR, [PLAYER]: 60 } });
    expect(between.catches()).toEqual([{ leaderCarNumber: "09", playerAtFront: true }]);
  });

  it("does not take a player on pit road for the front, wherever the lane has them level with", () => {
    const s = deployed();

    s.run({ gaps: { ...NEAR, [PLAYER]: 60 }, surfaces: { [PLAYER]: TrkLoc.AproachingPits } });

    expect(s.catches()).toEqual([{ leaderCarNumber: "09", playerAtFront: false }]);
  });

  it("still reports the catch when the player's own place is unknown", () => {
    const s = deployed();

    s.run({ gaps: { [LEADER]: 100 } });

    expect(s.catches()).toEqual([{ leaderCarNumber: "09", playerAtFront: false }]);
  });

  it("comes again in the next caution", () => {
    const s = deployed();

    s.run({ gaps: NEAR });
    s.run({ flags: STATIC, gaps: NEAR });
    s.run({ flags: RACING, paceCar: TrkLoc.AproachingPits, gaps: FAR });
    s.run({ paceCar: TrkLoc.AproachingPits, gaps: FAR });
    s.run({ gaps: NEAR });

    expect(s.catches()).toHaveLength(2);
  });

  it("reports nothing on a seeding tick, goes on waiting after it, and forgets a caution that is over", () => {
    const back = deployed();

    back.state.cautionInitialized = false;
    back.run({ gaps: NEAR });
    expect(back.catches()).toEqual([]);
    back.run({ gaps: NEAR });
    expect(back.catches()).toHaveLength(1);

    const over = deployed();

    over.state.cautionInitialized = false;
    over.run({ flags: RACING, gaps: NEAR });
    expect(over.state.leaderCatch.phase).toBe("idle");
  });

  describe("after a replay glance", () => {
    /** The first tick back seeds again, on the state the replay wipe keeps. */
    const lookAway = (s: ReturnType<typeof setup>): void => {
      s.state.cautionInitialized = false;
    };

    it("still comes in a caution that was thrown, pace car and all, while the driver looked away", () => {
      const s = setup();

      s.run({ flags: RACING, paceCar: TrkLoc.AproachingPits, gaps: FAR });
      lookAway(s);
      s.run({ gaps: FAR });
      s.run({ gaps: FAR });
      expect(s.names()).toEqual([]);
      s.run({ gaps: NEAR });

      expect(s.names()).toEqual(["caution.leaderCaughtPaceCar"]);
    });

    it("still comes when a pace car that waits parked on the track drove off meanwhile, and not when it is parked yet", () => {
      const parked = setup();

      parked.run({ gaps: FAR });
      lookAway(parked);
      parked.run({ gaps: FAR });
      parked.run({ gaps: NEAR });
      expect(parked.names()).toEqual([]);

      const s = setup();

      s.run({ gaps: FAR });
      s.state.cautionPaceCarSurface = {
        carIdx: PACE,
        surface: TrkLoc.OnTrack,
        place: PACE_CAR_PLACE - 0.01,
        isSurfaceStale: false,
        isPlaceStale: false,
      };
      lookAway(s);
      s.run({ gaps: FAR });
      s.run({ gaps: NEAR });
      expect(s.names()).toEqual(["caution.leaderCaughtPaceCar"]);
    });

    it("still comes when the first ticks back know the pace car's surface but not its place", () => {
      const s = setup();
      const withoutPlaces = (t: Tick): void =>
        diffCaution(s.state, { ...tick(t), CarIdxLapDistPct: undefined }, sessionInfo, null, s.emit, {
          trackLengthMeters: LAP,
        });

      s.run({ gaps: FAR });
      s.state.cautionPaceCarSurface = { ...s.state.cautionPaceCarSurface!, place: PACE_CAR_PLACE - 0.01 };
      lookAway(s);
      withoutPlaces({ gaps: FAR });
      withoutPlaces({ gaps: FAR });
      s.run({ gaps: FAR });
      s.run({ gaps: NEAR });
      expect(s.names()).toEqual(["caution.leaderCaughtPaceCar"]);

      // The surface was never in doubt, so its own change is still news while the place is.
      const off = setup();

      off.run({ gaps: FAR });
      lookAway(off);
      diffCaution(off.state, { ...tick({ gaps: FAR }), CarIdxLapDistPct: undefined }, sessionInfo, null, off.emit);
      off.run({ paceCar: TrkLoc.AproachingPits, gaps: FAR });
      expect(off.names()).toEqual(["paceCar.off"]);
    });

    it("comes in a second caution when the first one, already reported, ended meanwhile", () => {
      const s = deployed();

      s.run({ gaps: NEAR });
      lookAway(s);
      s.run({ paceCar: TrkLoc.AproachingPits, gaps: FAR });
      s.run({ gaps: FAR });
      s.run({ gaps: NEAR });

      expect(s.catches()).toHaveLength(2);
    });

    it("still comes, and reports no late move, when the first ticks back cannot read the pace car", () => {
      const s = setup();

      s.run({ flags: RACING, paceCar: TrkLoc.AproachingPits, gaps: FAR });
      lookAway(s);
      s.run({ gaps: FAR }, undefined, undefined, null);
      s.run({ gaps: FAR }, undefined, undefined, null);
      s.run({ gaps: FAR });
      expect(s.names()).toEqual([]);
      s.run({ gaps: NEAR });
      expect(s.names()).toEqual(["caution.leaderCaughtPaceCar"]);

      // Only that one comparison is with the past: the next move is news again.
      s.run({ paceCar: TrkLoc.AproachingPits, gaps: FAR });
      expect(s.names()).toEqual(["caution.leaderCaughtPaceCar", "paceCar.off"]);
    });

    it("comes in a second caution when the tick that finds the first one's pace car gone is not the first back", () => {
      const s = deployed();

      s.run({ gaps: NEAR });
      lookAway(s);
      s.run({ gaps: FAR }, undefined, undefined, null);
      s.run({ paceCar: TrkLoc.AproachingPits, gaps: FAR });
      s.run({ gaps: FAR });
      s.run({ gaps: NEAR });

      expect(s.catches()).toHaveLength(2);
    });
  });
});
