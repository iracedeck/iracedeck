import type { IncidentAhead } from "@iracedeck/event-bus";
import { Flags, SessionState, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import type { CornerMarker } from "@iracedeck/track-data";
import { beforeEach, describe, expect, it } from "vitest";

import {
  createIncidentAheadState,
  createTrafficArrivalState,
  type IncidentAheadState,
  resetTrafficArrivalMotion,
  type TrafficArrivalState,
} from "../state.js";
import {
  diffIncidentAhead,
  INCIDENT_CONFIRM_S,
  INCIDENT_GAP_KEEP_S,
  INCIDENT_GETAWAY_S,
  INCIDENT_LINGER_S,
  INCIDENT_PIT_EXIT_S,
  INCIDENT_SAME_CORNER_S,
  type IncidentAheadContext,
} from "./incident-ahead.js";
import { updateTrafficReferenceCurves } from "./traffic-arrival.js";

const TRACK_M = 5000;
const DT = 0.1;
const PLAYER = 0;
const PACE_CAR = 5;
const SPECTATOR = 6;

/** Speeds (m/s). */
const RACING = 50;
const LIMPING = 6;

const MARKERS: CornerMarker[] = [
  { startPct: 0.05, name: "Turn 1", slug: "turn-1" },
  { startPct: 0.3, name: "Turn 2", slug: "turn-2" },
  { startPct: 0.34, name: "Turn 3", slug: "turn-3" },
  { startPct: 0.38, name: "Turn 4", slug: "turn-4" },
  { startPct: 0.9, name: "Turn 5", slug: "turn-5" },
];

type Car = { m: number; speed: number; surface: number };

/** A state that has run up to now, its first wait long over. */
const settled = (): IncidentAheadState => ({
  ...createIncidentAheadState(),
  notBefore: 0,
  lastTickAt: time,
  finish: { over: false, chequered: false, playerPct: null, lap: 0, at: time },
});

let slice: IncidentAheadState;
let motion: TrafficArrivalState;
let time: number;
let cars: Car[];
let telemetry: Partial<TelemetryData>;
let context: Partial<IncidentAheadContext>;

beforeEach(() => {
  time = 100;
  slice = settled();
  motion = createTrafficArrivalState();
  cars = [];
  telemetry = {};
  context = {};
  car(PLAYER, 1000);
});

/** Puts a car on the track, `m` meters into the lap. */
function car(idx: number, m: number, speed = RACING, surface: number = TrkLoc.OnTrack): void {
  cars[idx] = { m, speed, surface };
}

/** Runs the sim for `seconds` and returns what was published, with the second it was published at. */
function run(seconds: number): Array<IncidentAhead & { at: number }> {
  const published: Array<IncidentAhead & { at: number }> = [];
  const from = time;

  for (let i = 0; i < Math.round(seconds / DT); i++) {
    time += DT;

    for (const c of cars) if (c) c.m += c.speed * DT;

    const tick = {
      SessionTime: time,
      SessionState: SessionState.Racing,
      SessionFlags: 0,
      LapCompleted: Math.floor(cars[PLAYER]!.m / TRACK_M),
      IsOnTrack: true,
      Speed: cars[PLAYER]!.speed,
      CarIdxLapDistPct: Array.from(cars, (c) => (c ? (((c.m / TRACK_M) % 1) + 1) % 1 : -1)),
      CarIdxTrackSurface: Array.from(cars, (c) => c?.surface ?? TrkLoc.NotInWorld),
      CarIdxEstTime: Array.from(cars, () => 0),
      ...telemetry,
    } as TelemetryData;

    updateTrafficReferenceCurves(motion, tick, null, TRACK_M);
    diffIncidentAhead(
      slice,
      motion,
      tick,
      {
        othersOnTheRoad: true,
        underCaution: false,
        finished: false,
        playerCarIdx: PLAYER,
        playerInPits: false,
        paceCarIdx: PACE_CAR,
        roster: { spectators: new Set([SPECTATOR]), paceCars: new Set(), userIds: new Map() },
        trackLengthMeters: TRACK_M,
        cornerMarkers: null,
        ...context,
      },
      ({ data }) => published.push({ ...data, at: time - from }),
      silentLogger,
    );
  }

  return published;
}

describe("diffIncidentAhead: what a stopped car is", () => {
  it("publishes a car that stops ahead, once, about two seconds after it stopped", () => {
    car(1, 1800, 0);

    const [incident, ...more] = run(10);

    expect(incident).toMatchObject({ carIdx: 1, carCount: 1, trigger: "crash", cornersAhead: null, corner: null });
    expect(incident!.at).toBeGreaterThan(INCIDENT_CONFIRM_S);
    expect(incident!.at).toBeLessThan(INCIDENT_CONFIRM_S + 1);
    expect(incident!.distanceMeters).toBeCloseTo(800 - incident!.at * RACING, -1);
    expect(more).toEqual([]);
  });

  it("takes a car off the track as one on it, and one going backwards", () => {
    car(1, 1800, 0, TrkLoc.OffTrack);
    car(2, 2300, -5);
    expect(run(10).map((i) => i.carIdx)).toEqual([1, 2]);
  });

  it("says nothing of cars that run wide at speed, spin briefly or take a slow corner", () => {
    car(1, 1800, 40, TrkLoc.OffTrack);
    car(2, 1900, 13);
    car(3, 1700, 0);
    expect(run(1.8)).toEqual([]);
    cars[3]!.speed = RACING;
    expect(run(8)).toEqual([]);
  });

  it("ignores the pit lane, the pace car, a spectator and a car out of the world", () => {
    car(1, 1800, 0, TrkLoc.InPitStall);
    car(2, 1800, 0, TrkLoc.AproachingPits);
    car(3, 1800, 0, TrkLoc.NotInWorld);
    car(PACE_CAR, 1800, 0);
    car(SPECTATOR, 1800, 0);
    expect(run(10)).toEqual([]);
  });

  it("keeps a slow car through a blink out of the world", () => {
    car(1, 2000, 0);
    run(1.5);
    cars[1]!.surface = TrkLoc.NotInWorld;
    run(DT);
    cars[1]!.surface = TrkLoc.OnTrack;
    // About when it would have been published without the blink.
    expect(run(1.8)).toHaveLength(1);
  });

  it("forgets a car that was towed away before it was confirmed", () => {
    car(1, 2000, 0);
    run(1.5);
    cars[1]!.surface = TrkLoc.NotInWorld;
    expect(run(10)).toEqual([]);
  });
});

describe("diffIncidentAhead: incidents", () => {
  it("counts the cars close together as one incident, those still stopping included", () => {
    car(1, 1800, 0);
    car(2, 1950, RACING);
    run(1);
    car(2, 1950, 0);
    // A second behind the first: slow long enough to count, not to be confirmed.
    expect(run(8)).toMatchObject([{ carIdx: 1, carCount: 2 }]);
  });

  it("names the car the player reaches first", () => {
    car(1, 1900, 0);
    car(2, 1800, 0);
    expect(run(8)).toMatchObject([{ carIdx: 2, carCount: 2 }]);
  });

  it("publishes two apart, the nearest first", () => {
    car(1, 1900, 0);
    car(2, 1600, 0);
    expect(run(8).map((i) => [i.carIdx, i.carCount])).toEqual([
      [2, 1],
      [1, 1],
    ]);
  });

  it("does not publish a car that joins an incident already published", () => {
    car(1, 1900, 0);
    run(4);
    car(2, 1950, 0);
    expect(run(5)).toEqual([]);
  });

  it("does not publish two incidents again when a car links them", () => {
    car(1, 1700, 0);
    car(2, 2000, 0);
    expect(run(3)).toHaveLength(2);
    car(3, 1850, 0);
    expect(run(5)).toEqual([]);
  });

  it("follows a limping car as one incident, however far it goes", () => {
    cars[PLAYER]!.speed = LIMPING + 4;
    car(1, 1600, LIMPING);
    expect(run(30)).toHaveLength(1);
    // Faster than a stopped car, slower than one driving again.
    cars[1]!.speed = 11;
    run(INCIDENT_LINGER_S + 5);
    cars[1]!.speed = LIMPING;
    expect(run(30)).toEqual([]);
  });

  it("is a new incident at the same place only once the last one has ended", () => {
    cars[PLAYER]!.speed = 10;
    car(1, 1900, 0);
    expect(run(4)).toHaveLength(1);

    delete cars[1];
    run(INCIDENT_LINGER_S - 4);
    car(2, 1900, 0);
    expect(run(4)).toEqual([]);

    delete cars[2];
    run(INCIDENT_LINGER_S + 2);
    car(3, 1900, 0);
    expect(run(4)).toMatchObject([{ carIdx: 3 }]);
  });
});

describe("diffIncidentAhead: cars that move on", () => {
  it("does not publish a car that has been towed or drove off since it was last read", () => {
    car(1, 1800, 0);
    // Half a second is spent on measuring its speed.
    run(2.3);
    cars[1]!.surface = TrkLoc.NotInWorld;
    expect(run(10)).toEqual([]);

    car(2, 1900, 0);
    run(2);
    cars[2]!.speed = 20;
    expect(run(10)).toEqual([]);
  });

  it("publishes a crash beside a limping car that was published somewhere else", () => {
    cars[PLAYER]!.speed = 10;
    car(1, 1300, LIMPING);
    expect(run(4)).toHaveLength(1);
    run(60);
    car(2, cars[1]!.m + 50, 0);
    expect(run(4)).toMatchObject([{ carIdx: 2, carCount: 2 }]);
    expect(run(20)).toEqual([]);
  });

  it("does not publish a crash behind the player for the limping car ahead", () => {
    cars[PLAYER]!.speed = 10;
    car(1, 1300, LIMPING);
    expect(run(4)).toHaveLength(1);
    run(45);
    cars[1]!.m = cars[PLAYER]!.m + 100;
    motion = createTrafficArrivalState();
    car(2, cars[PLAYER]!.m - 50, 0);
    expect(run(4)).toEqual([]);
  });

  it("is one incident once a limping car has reached the other stopped car", () => {
    cars[PLAYER]!.m = 0;
    cars[PLAYER]!.speed = 10;
    car(1, 2000, 0);
    car(2, 1600, LIMPING);
    run(58);
    cars[2]!.speed = 0;
    expect(run(60)).toMatchObject([{ carIdx: 2, carCount: 2 }]);
  });

  it("is one incident when a car between two others stops a moment later", () => {
    car(1, 1700, 0);
    car(2, 2000, 0);
    car(3, 1850, RACING);
    run(0.5);
    car(3, 1850, 0);
    expect(run(8)).toMatchObject([{ carIdx: 1, carCount: 3 }]);
  });

  it("does not count a car that has limped away from the others", () => {
    cars[PLAYER]!.m = 0;
    cars[PLAYER]!.speed = 10;
    car(1, 1400, 0);
    car(2, 1410, LIMPING);
    expect(run(60)).toMatchObject([{ carIdx: 1, carCount: 1 }]);
  });
});

describe("diffIncidentAhead: a published car that jumps", () => {
  it("is confirmed afresh at its new place", () => {
    cars[PLAYER]!.speed = 10;
    car(1, 1300, 0);
    expect(run(4)).toHaveLength(1);
    cars[1]!.m = 1900;

    const [incident, ...more] = run(10);

    expect(incident).toMatchObject({ carIdx: 1, trigger: "crash" });
    expect(incident!.at).toBeGreaterThan(INCIDENT_CONFIRM_S);
    expect(more).toEqual([]);
  });
});

describe("diffIncidentAhead: gaps in the ticks", () => {
  beforeEach(() => {
    cars[PLAYER]!.speed = 10;
  });

  /** Nothing runs for `seconds`, as in a replay view; the speeds are measured afresh after it. */
  function away(seconds: number): void {
    time += seconds;
    motion = resetTrafficArrivalMotion(motion);
  }

  it("does not publish a limping car again after a replay view", () => {
    car(1, 1500, LIMPING);
    expect(run(4)).toHaveLength(1);
    away(30);
    cars[1]!.m += 30 * LIMPING;
    expect(run(20)).toEqual([]);
  });

  it("publishes a car that drove on and crashed again during a replay view", () => {
    car(1, 1500, 0);
    expect(run(4)).toHaveLength(1);
    away(30);
    cars[PLAYER]!.m = 2700;
    car(1, 3500, 0);
    expect(run(10)).toMatchObject([{ carIdx: 1 }]);
  });

  it("publishes another car that stopped at a cleared place during a replay view", () => {
    car(1, 1500, 0);
    expect(run(4)).toHaveLength(1);
    away(30);
    delete cars[1];
    car(2, 1500, 0);
    expect(run(10)).toMatchObject([{ carIdx: 2 }]);
  });

  it("does not call an incident a fresh crash when it can't know", () => {
    car(1, 2300, 0);
    run(4);
    away(30);
    cars[PLAYER]!.m = 1290;
    cars[PLAYER]!.speed = RACING;
    expect(run(10)).toMatchObject([{ carIdx: 1, trigger: "entered-range" }]);
  });

  it("publishes another car at the same place after a long time away", () => {
    car(1, 1500, 0);
    expect(run(4)).toHaveLength(1);
    away(1200);
    delete cars[1];
    car(2, 1550, 0);
    expect(run(10)).toMatchObject([{ carIdx: 2 }]);
  });

  it("lets a place go while the cars can't be read", () => {
    car(1, 1900, 0);
    expect(run(4)).toHaveLength(1);
    telemetry = { CarIdxTrackSurface: undefined };
    run(INCIDENT_LINGER_S + 2);
    telemetry = {};
    delete cars[1];
    car(2, 1900, 0);
    expect(run(4)).toMatchObject([{ carIdx: 2 }]);
  });

  it("starts again when the clock has run backwards", () => {
    time = 3000;
    run(1);
    time = 100;
    motion = createTrafficArrivalState();
    car(1, 1500, 0);
    expect(run(12)).toHaveLength(1);
  });
});

describe("diffIncidentAhead: range", () => {
  it("publishes an incident further on once the player is within a kilometre", () => {
    car(1, 3000, 0);

    const [incident] = run(30);

    expect(incident).toMatchObject({ trigger: "entered-range" });
    expect(incident!.distanceMeters).toBeGreaterThan(990);
    expect(incident!.distanceMeters).toBeLessThanOrEqual(1000);
  });

  it("knows a car that stopped out of range from the first, though the player is in range once it is confirmed", () => {
    car(1, 2100, 0);
    expect(run(5)).toMatchObject([{ carIdx: 1, trigger: "entered-range" }]);
  });

  it("calls it a crash when the car it names stopped in range, whatever stands behind that one", () => {
    cars[PLAYER]!.speed = 10;
    car(1, 1900, 0);
    car(2, 2070, 0);
    expect(run(5)).toMatchObject([{ carIdx: 1, carCount: 2, trigger: "crash" }]);
  });

  it("measures over the start/finish line", () => {
    cars[PLAYER]!.m = 4700;
    car(1, 200, 0);
    expect(run(5)).toMatchObject([{ carIdx: 1, trigger: "crash" }]);
  });

  it("says nothing of an incident behind, on a short track either", () => {
    context = { cornerMarkers: MARKERS };
    car(1, 950, 0);
    expect(run(10)).toEqual([]);

    // 800 m round: everything is within a kilometre.
    slice = settled();
    motion = createTrafficArrivalState();
    context = { trackLengthMeters: 800 };
    cars[PLAYER]!.m = 1000;
    cars[PLAYER]!.speed = 10;
    car(1, 900, 0);
    expect(run(5)).toEqual([]);
  });

  it("is in range three corners ahead, however far, and names the corner", () => {
    context = { cornerMarkers: MARKERS };
    car(1, 2100, 0);
    expect(run(3)).toMatchObject([{ cornersAhead: 3, corner: { name: "Turn 4", slug: "turn-4", startPct: 0.38 } }]);
  });

  it("is out of range past both a kilometre and three corners", () => {
    context = { cornerMarkers: [{ startPct: 0.25, name: "Turn 1b", slug: "turn-1b" }, ...MARKERS] };
    car(1, 2400, 0);
    expect(run(3)).toHaveLength(0);

    // The player passes Turn 1b, still more than a kilometre away.
    const [incident] = run(3);

    expect(incident).toMatchObject({ cornersAhead: 3 });
    expect(incident!.distanceMeters).toBeGreaterThan(1000);
  });

  it("names the lap's last corner for a car between the line and the first one", () => {
    context = { cornerMarkers: MARKERS };
    cars[PLAYER]!.m = 4700;
    car(1, 5100, 0);
    expect(run(3)).toMatchObject([{ cornersAhead: 0, corner: { name: "Turn 5" } }]);
  });
});

describe("diffIncidentAhead: one call per corner", () => {
  // Turn 1 runs from 250 m to 1500 m, Turn 4 from 1900 m to 4500 m.
  beforeEach(() => {
    context = { cornerMarkers: MARKERS };
    cars[PLAYER]!.speed = 20;
  });

  it("takes two incidents in one corner as one that involves both cars", () => {
    car(1, 1950, 0);
    car(2, 2400, 0);
    expect(run(20)).toMatchObject([{ carIdx: 1, carCount: 2, corner: { slug: "turn-4" } }]);
  });

  it("takes in the one still out of range", () => {
    context = { cornerMarkers: [{ startPct: 0.25, name: "Turn 1b", slug: "turn-1b" }, ...MARKERS] };
    car(1, 1950, 0);
    car(2, 2900, 0);
    expect(run(60)).toMatchObject([{ carIdx: 1, carCount: 2 }]);
  });

  it("takes in the whole of an incident that runs on into the next corner", () => {
    context = { cornerMarkers: [...MARKERS.slice(0, 4), { startPct: 0.5, name: "Turn 4b", slug: "turn-4b" }] };
    car(1, 1950, 0);
    car(2, 2400, 0);
    car(3, 2550, 0);
    expect(run(20)).toMatchObject([{ carIdx: 1, carCount: 3, corner: { slug: "turn-4" } }]);
  });

  it("publishes two in different corners, however close", () => {
    car(1, 1650, 0);
    car(2, 1950, 0);
    expect(run(5)).toMatchObject([
      { carIdx: 1, carCount: 1, corner: { slug: "turn-2" } },
      { carIdx: 2, carCount: 1, corner: { slug: "turn-4" } },
    ]);
  });

  it("takes in one that stops there moments after the call, and publishes a later one", () => {
    car(1, 1950, 0);
    expect(run(3)).toHaveLength(1);
    car(2, 2400, 0);
    expect(run(INCIDENT_SAME_CORNER_S)).toEqual([]);
    car(3, 2700, 0);
    expect(run(4)).toMatchObject([{ carIdx: 3, carCount: 1 }]);
  });

  it("publishes the same car again when it drives on and stops again later, in the same corner too", () => {
    car(1, 1950, 0);
    expect(run(3)).toHaveLength(1);
    cars[1]!.speed = 30;
    run(INCIDENT_SAME_CORNER_S + 1);
    cars[1]!.speed = 0;
    expect(run(4)).toMatchObject([{ carIdx: 1, corner: { slug: "turn-4" } }]);
  });

  it("keeps two in one corner apart where the corners are not known", () => {
    context = {};
    car(1, 1500, 0);
    car(2, 1900, 0);
    expect(run(5)).toHaveLength(2);
  });
});

describe("diffIncidentAhead: too close to call", () => {
  it("never publishes one the player reaches within three seconds, slower a moment later or not", () => {
    // Confirmed within three seconds, 100 m or so ahead.
    car(1, 1250, 0);
    expect(run(3.2)).toEqual([]);
    cars[PLAYER]!.speed = 10;
    expect(run(8)).toEqual([]);
  });

  it("publishes it when the player is slow enough to be warned in time", () => {
    cars[PLAYER]!.speed = 15;
    car(1, 1100, 0);
    expect(run(4)).toMatchObject([{ carIdx: 1 }]);
  });

  it("still publishes another one further on in the same corner", () => {
    context = { cornerMarkers: [{ startPct: 0.05, name: "Turn 1", slug: "turn-1" }] };
    car(1, 1210, 0);
    car(2, 1700, 0);
    expect(run(4)).toMatchObject([{ carIdx: 2, carCount: 1 }]);
  });
});

describe("diffIncidentAhead: when it stays silent", () => {
  it("uses up the incident the player is in, and holds one further on until they drive", () => {
    cars[PLAYER]!.speed = 0;
    car(1, 1050, 0);
    car(2, 1700, 0);
    expect(run(10)).toEqual([]);
    cars[PLAYER]!.speed = RACING;
    expect(run(3)).toMatchObject([{ carIdx: 2 }]);
  });

  it("waits while the player is in the pits, for one beside them too", () => {
    context = { playerInPits: true };
    cars[PLAYER]!.speed = 0;
    car(1, 1150, 0);
    expect(run(10)).toEqual([]);
    cars[PLAYER]!.speed = 15;
    expect(run(2)).toEqual([]);
    context = {};
    expect(run(2)).toMatchObject([{ carIdx: 1, trigger: "entered-range" }]);
  });

  it("sees a car that stops where the racing line runs through the pit approach, not one on pit road", () => {
    car(1, 1800, 0, TrkLoc.AproachingPits);
    car(2, 2300, 0, TrkLoc.AproachingPits);
    telemetry = { CarIdxOnPitRoad: [false, false, true] };
    expect(run(8)).toMatchObject([{ carIdx: 1 }]);
  });

  describe("a car leaving the pits", () => {
    /** Car 1 comes off pit road, slowly, into the lane to the track. */
    function leavePitRoad(): void {
      cars[PLAYER]!.speed = 10;
      car(1, 1800, LIMPING, TrkLoc.AproachingPits);
      telemetry = { CarIdxOnPitRoad: [false, true] };
      run(3);
      telemetry = { CarIdxOnPitRoad: [false, false] };
    }

    it("is no incident in the lane behind pit road, however slow and however long", () => {
      leavePitRoad();
      expect(run(5)).toEqual([]);
      cars[1]!.speed = 0;
      expect(run(INCIDENT_PIT_EXIT_S + 5)).toEqual([]);
    });

    it("is no incident on the track while it gets going", () => {
      leavePitRoad();
      run(3);
      cars[1]!.surface = TrkLoc.OnTrack;
      expect(run(10)).toEqual([]);
      cars[1]!.speed = RACING;
      expect(run(3)).toEqual([]);
    });

    it("is one when it crashes after it got going", () => {
      leavePitRoad();
      cars[1]!.surface = TrkLoc.OnTrack;
      cars[1]!.speed = 20;
      run(2);
      cars[1]!.speed = 0;
      expect(run(4)).toMatchObject([{ carIdx: 1, trigger: "crash" }]);
    });

    it("is one when it stalls on the track", () => {
      leavePitRoad();
      cars[1]!.surface = TrkLoc.OnTrack;
      cars[1]!.speed = 0;
      expect(run(INCIDENT_PIT_EXIT_S)).toEqual([]);
      expect(run(4)).toMatchObject([{ carIdx: 1 }]);
    });

    it("is no incident when it slows to join, however fast it drove the lane", () => {
      leavePitRoad();
      cars[1]!.speed = 17;
      run(3);
      cars[1]!.surface = TrkLoc.OnTrack;
      cars[1]!.speed = LIMPING;
      expect(run(8)).toEqual([]);
    });

    it("is still in the lane when its edge reads as the track for a moment", () => {
      leavePitRoad();
      cars[1]!.surface = TrkLoc.OnTrack;
      run(0.3);
      cars[1]!.surface = TrkLoc.AproachingPits;
      cars[1]!.speed = 0;
      expect(run(INCIDENT_PIT_EXIT_S + 5)).toEqual([]);
    });

    it("is not one leaving them any more after a long gap in the ticks", () => {
      leavePitRoad();
      time += INCIDENT_GAP_KEEP_S + 1;
      car(1, cars[PLAYER]!.m + 600, 0);
      expect(run(INCIDENT_GETAWAY_S + 4)).toMatchObject([{ carIdx: 1 }]);
    });

    it("is not one any more when the gap ends under a caution", () => {
      leavePitRoad();
      time += INCIDENT_GAP_KEEP_S + 1;
      context = { underCaution: true };
      run(1);
      context = {};
      car(1, cars[PLAYER]!.m + 600, 0);
      expect(run(INCIDENT_GETAWAY_S + 4)).toMatchObject([{ carIdx: 1 }]);
    });

    it("is one leaving them when the gap ends with it on pit road", () => {
      leavePitRoad();
      time += INCIDENT_GAP_KEEP_S + 1;
      telemetry = { CarIdxOnPitRoad: [false, true] };
      run(DT);
      telemetry = { CarIdxOnPitRoad: [false, false] };
      cars[1]!.speed = 0;
      expect(run(INCIDENT_GETAWAY_S + 4)).toEqual([]);
    });

    it("is one when it stalls after the session restarted in place, the player having finished", () => {
      context = { finished: true };
      leavePitRoad();
      cars[1]!.surface = TrkLoc.OnTrack;
      cars[1]!.speed = 0;
      run(1);
      time = 5;
      motion = createTrafficArrivalState();
      context = {};
      expect(run(INCIDENT_PIT_EXIT_S + 4)).toMatchObject([{ carIdx: 1 }]);
    });

    it("is followed through a full-course caution", () => {
      context = { underCaution: true };
      leavePitRoad();
      run(2);
      context = {};
      expect(run(INCIDENT_GETAWAY_S + 5)).toEqual([]);
    });

    it("stays one leaving the pits through a blink out of the world", () => {
      leavePitRoad();
      cars[1]!.surface = TrkLoc.NotInWorld;
      run(0.5);
      cars[1]!.surface = TrkLoc.AproachingPits;
      expect(run(5)).toEqual([]);
    });
  });

  it("never sees a car on pit road, whatever its surface reads", () => {
    car(1, 1800, 0);
    telemetry = { CarIdxOnPitRoad: [false, true] };
    expect(run(6)).toEqual([]);
  });

  it("takes a car on pit road as in the pits while it is out of the world too: its next stop is new", () => {
    cars[PLAYER]!.speed = 10;
    car(1, 1800, 0);
    expect(run(4)).toHaveLength(1);
    cars[1]!.surface = TrkLoc.NotInWorld;
    telemetry = { CarIdxOnPitRoad: [false, true] };
    run(INCIDENT_LINGER_S + 2);
    cars[1]!.surface = TrkLoc.OnTrack;
    telemetry = {};
    // Long enough not to be one that is still leaving the pits.
    expect(run(INCIDENT_PIT_EXIT_S + 4)).toMatchObject([{ carIdx: 1 }]);
  });

  it.each([Flags.Yellow, Flags.YellowWaving])("leaves an incident to the local yellow for good (%i)", (flag) => {
    cars[PLAYER]!.speed = 10;
    car(1, 1900, 0);
    telemetry = { SessionFlags: flag };
    expect(run(4)).toEqual([]);
    telemetry = {};
    expect(run(10)).toEqual([]);
  });

  it("leaves an incident to the local yellow while the player stands still too", () => {
    cars[PLAYER]!.speed = 0;
    car(1, 1700, 0);
    telemetry = { SessionFlags: Flags.Yellow };
    run(4);
    telemetry = {};
    cars[PLAYER]!.speed = 10;
    expect(run(10)).toEqual([]);
  });

  it("does not let a yellow use up an incident that is out of range", () => {
    car(1, 2600, 0);
    telemetry = { SessionFlags: Flags.Yellow };
    run(4);
    telemetry = {};
    expect(run(20)).toMatchObject([{ carIdx: 1, trigger: "entered-range" }]);
  });

  it.each<[string, Partial<TelemetryData>, Partial<IncidentAheadContext>]>([
    ["before the green", { SessionState: SessionState.ParadeLaps }, {}],
    ["once the player has finished", { SessionState: SessionState.Checkered }, { finished: true }],
    ["under a full-course caution", {}, { underCaution: true }],
    ["on the caution flag, whatever the phase says", { SessionFlags: Flags.Caution }, {}],
    ["on the waving caution flag, whatever the phase says", { SessionFlags: Flags.CautionWaving }, {}],
    ["in a lone session", {}, { othersOnTheRoad: false }],
    ["while the session type can't be read", {}, { othersOnTheRoad: null }],
    ["out of the car", { IsOnTrack: false }, {}],
    ["without a player", {}, { playerCarIdx: -1 }],
    ["without a track length", {}, { trackLengthMeters: null }],
    ["without a clock", { SessionTime: undefined }, {}],
  ])("%s", (_when, tick, ctx) => {
    telemetry = tick;
    context = ctx;
    car(1, 1800, 0);
    expect(run(10)).toEqual([]);
  });

  it("still publishes after the leader's finish, up to the line and not beyond it", () => {
    telemetry = { SessionState: SessionState.Checkered };
    cars[PLAYER]!.m = 4000;
    car(1, 4700, 0);
    // Two that have finished and stand just past the line, one within reach of the incident's radius.
    car(2, 5050, 0);
    car(3, 4850, 0);
    car(4, 5300, 0);
    expect(run(15)).toMatchObject([{ carIdx: 1, carCount: 2 }]);
  });

  it("counts none beyond the line in the last corner's call after the leader's finish", () => {
    context = { cornerMarkers: MARKERS };
    cars[PLAYER]!.m = 4000;
    car(1, 4600, 0);
    car(2, 5100, 0);

    const before = structuredClone({ slice, motion, cars, time });

    expect(run(8)).toMatchObject([{ carIdx: 1, carCount: 2 }]);

    ({ slice, motion, cars, time } = before);
    telemetry = { SessionState: SessionState.Checkered };
    expect(run(8)).toMatchObject([{ carIdx: 1, carCount: 1 }]);
  });

  it("takes the player's place crossing the line as their finish, before the lap count says so", () => {
    telemetry = { SessionState: SessionState.Checkered, LapCompleted: 0 };
    cars[PLAYER]!.m = 4800;
    car(1, 5400, 0);
    // One further round, for the cool-down lap.
    car(2, 7500, 0);
    expect(run(60)).toEqual([]);
  });

  it.each([
    ["finished during a replay view, half a lap or more ago too", 4000, 7000, 0],
    ["was still on the last lap when a replay view ended", 1000, 2000, 1],
  ])("knows the player %s", (_what, before, after, calls) => {
    telemetry = { SessionState: SessionState.Checkered };
    cars[PLAYER]!.m = before;
    run(1);
    time += 40;
    motion = resetTrafficArrivalMotion(motion);
    cars[PLAYER]!.m = after;
    car(1, after + 1200, 0);
    expect(run(15)).toHaveLength(calls);
  });

  it("does not take a reset to the pits, or a crossing as the flag came out, for the finish", () => {
    cars[PLAYER]!.m = 4990;
    run(DT);
    telemetry = { SessionState: SessionState.Checkered };
    run(1);
    expect(slice.finish.over).toBe(false);

    cars[PLAYER]!.m = 9500;
    run(1);
    // Put in a stall just past the line, a tick out of the world first or not.
    context = { playerInPits: true };
    telemetry = { ...telemetry, LapCompleted: 1 };
    cars[PLAYER] = { m: 5100, speed: 0, surface: TrkLoc.InPitStall };
    run(1);
    expect(slice.finish.over).toBe(false);

    context = {};
    car(PLAYER, 5400);
    car(1, 6300, 0);
    expect(run(8)).toHaveLength(1);
  });

  it("stays silent when the plugin connects under the chequered flag, and calls again in the next race", () => {
    slice = createIncidentAheadState();
    telemetry = { SessionState: SessionState.Checkered };
    car(1, 1900, 0);
    cars[PLAYER]!.speed = 10;
    expect(run(15)).toEqual([]);

    telemetry = {};
    expect(run(INCIDENT_GETAWAY_S + INCIDENT_CONFIRM_S + 1)).toHaveLength(1);
  });

  it("lets a standing start get away, and publishes the car that stalled", () => {
    cars[PLAYER]!.speed = 0;
    [1, 2, 3].forEach((idx) => car(idx, 1000 + idx * 20, 0));
    telemetry = { SessionState: SessionState.Warmup };
    run(10);

    telemetry = {};
    run(4);
    [PLAYER, 1, 2].forEach((idx) => (cars[idx]!.speed = 10));
    // Ahead of the player still when it counts.
    cars[3]!.m = 1400;
    expect(run(INCIDENT_GETAWAY_S + INCIDENT_CONFIRM_S)).toMatchObject([{ carIdx: 3, carCount: 1 }]);
  });

  it.each([
    ["connects", () => createIncidentAheadState()],
    ["comes back from a replay view", () => ({ ...settled(), lastTickAt: time - 30 })],
  ])("lets the grid get away when the plugin %s at the green", (_when, fresh) => {
    slice = fresh();
    cars[PLAYER]!.speed = 10;
    [1, 2, 3].forEach((idx) => car(idx, 1010 + idx * 20, 0));
    // The cars ahead take longer than a stop needs to be confirmed.
    expect(run(INCIDENT_CONFIRM_S + 1)).toEqual([]);
    [1, 2, 3].forEach((idx) => (cars[idx]!.speed = RACING));
    expect(run(10)).toEqual([]);
  });

  it("keeps what it published through a tick it can't read", () => {
    cars[PLAYER]!.speed = 10;
    car(1, 1900, 0);
    expect(run(4)).toHaveLength(1);
    telemetry = { SessionState: SessionState.Invalid };
    run(DT);
    telemetry = {};
    expect(run(5)).toEqual([]);
  });

  it("does not publish an incident again after a replay glance, and does publish a new one", () => {
    cars[PLAYER]!.speed = 10;
    car(1, 1900, 0);
    expect(run(4)).toHaveLength(1);

    time += 30;
    motion = resetTrafficArrivalMotion(motion);
    car(2, 1500, 0);
    expect(run(INCIDENT_LINGER_S + 5)).toMatchObject([{ carIdx: 2 }]);
  });
});
