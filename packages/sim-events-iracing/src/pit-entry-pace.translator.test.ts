/**
 * The pit entry called by the player's pace, through the real tick (issue
 * #2066): the zone's start and its clips learned from two rivals, the usual
 * speed from the player's own laps, the call while they brake for the pits,
 * and what keeps and clears that memory. The judgement itself is tested in
 * track-data, the signs of "don't judge now" in `diff/pit-entry-pace.test.ts`.
 */
import { _resetEventBus, getEventBus, initializeEventBus, type PitLaneZoneClipped } from "@iracedeck/event-bus";
import {
  CarLeftRight,
  ReplayStateTracker,
  type SDKController,
  SessionState,
  type TelemetryCallback,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import { PIT_ZONE_UNAVAILABLE, type PitZoneClip, type PitZoneLoader, type PitZoneSection } from "@iracedeck/track-data";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetSimEventsIracing, getOvertakeTelemetryGate, initializeSimEventsIracing } from "./translator.js";

const TRACK_M = 4000;
/** Where the approach zone starts, and how much of it the racing line runs through. */
const ZONE_PCT = 0.9;
const CLIP_M = 60;
const TICK_S = 0.05;

/** A logger whose scopes are itself, so a step writing through a scope (the traffic detectors') has one to write to. */
function createMockLogger(): ILogger {
  const logger = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    withLevel: vi.fn(),
    createScope: vi.fn(),
  } as unknown as ILogger;

  vi.mocked(logger.createScope).mockReturnValue(logger);

  return logger;
}

type MockController = SDKController & {
  __tick: (telemetry: TelemetryData) => void;
  __disconnect: () => void;
  sessionInfo: Record<string, unknown>;
};

function createMockController(): MockController {
  const subscribers = new Map<string, TelemetryCallback>();
  const replayState = new ReplayStateTracker();
  const controller = {
    sessionInfo: {
      SessionInfo: {
        Sessions: [
          { SessionNum: 0, SessionType: "Practice" },
          { SessionNum: 1, SessionType: "Race" },
        ],
      },
      WeekendInfo: {
        TrackID: 123,
        TrackName: "testtrack",
        TrackLength: "4.00 km",
        SubSessionID: 555,
        SimMode: "full",
      },
      DriverInfo: { DriverCarIdx: 0, PaceCarIdx: 5, Drivers: [{ CarIdx: 0, CarID: 171, CarNumber: "10" }] },
    },
    subscribe: (id: string, cb: TelemetryCallback) => {
      subscribers.set(id, cb);
      cb(null, false);
    },
    unsubscribe: (id: string) => {
      subscribers.delete(id);
    },
    getSessionInfo: () => controller.sessionInfo,
    getReplayState: (nowMs: number = Date.now()) => replayState.read(nowMs),
    // The translator's pause listener (#1759): registered, never told here.
    onPauseChange: () => () => undefined,
    getPauseState: () => ({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null }),
    getSessionInfoHealth: () => ({ repairedKeys: [], failed: null, legacyMode: false }),
  } as unknown as MockController;

  controller.__tick = (telemetry) => {
    replayState.step(telemetry, controller.sessionInfo, Date.now());

    for (const cb of [...subscribers.values()]) cb(telemetry, true);
  };
  controller.__disconnect = () => {
    // As the real controller does: the replay state is reset before the
    // subscribers hear of the disconnect.
    replayState.reset();

    for (const cb of [...subscribers.values()]) cb(null, false);
  };

  return controller;
}

const usual = (): number => 50;
/** Hard on the brakes from 20 m before the zone. */
const braking = (metres: number): number => (metres < -20 ? 50 : Math.max(20, 50 - (metres + 20) * 0.35));

describe("the pit entry called by the player's pace, through handleTick (issue #2066)", () => {
  let controller: MockController;
  let seconds: number;
  let calledAt: number[];
  let metresNow: number;

  beforeEach(() => {
    vi.useFakeTimers();
    initializeEventBus(createMockLogger());
    controller = createMockController();
    initializeSimEventsIracing(getEventBus(), controller, createMockLogger(), { onStepError: "rethrow" });
    seconds = 100;
    calledAt = [];
    getEventBus().subscribe("pitLane.approaching", () => calledAt.push(metresNow));
  });

  afterEach(() => {
    _resetSimEventsIracing();
    _resetEventBus();
    vi.useRealTimers();
  });

  /** Start the translator over with the store's reader in place, and answer the clips it publishes from there on. */
  function withStore(loadPitZone: PitZoneLoader): PitLaneZoneClipped[] {
    const published: PitLaneZoneClipped[] = [];

    _resetSimEventsIracing();
    initializeSimEventsIracing(getEventBus(), controller, createMockLogger(), { onStepError: "rethrow", loadPitZone });
    getEventBus().subscribe("pitLane.zoneClipped", (ev) => published.push(ev.data));

    return published;
  }

  /** One tick with the player, and two rivals where they are given, `metres` from the start of the zone. */
  function tick(
    player: { metres: number; mps: number; surface: TrkLoc; onPitRoad?: boolean },
    rivals: { metres: number; surface: TrkLoc } | null = null,
    more: Partial<TelemetryData> = {},
  ): void {
    const pct = (metres: number): number => (ZONE_PCT + metres / TRACK_M + 1) % 1;
    const out = { surface: TrkLoc.NotInWorld, pct: -1 };
    const rival = rivals === null ? out : { surface: rivals.surface, pct: pct(rivals.metres) };
    const cars = [{ surface: player.surface, pct: pct(player.metres) }, rival, rival, out, out, out];

    metresNow = player.metres;
    controller.__tick({
      SessionTime: seconds,
      SessionNum: 1,
      SessionState: SessionState.Racing,
      SessionFlags: 0,
      SessionLapsRemainEx: 20,
      SessionTimeRemain: 1800,
      OnPitRoad: player.onPitRoad ?? false,
      PlayerCarInPitStall: false,
      IsOnTrack: true,
      IsReplayPlaying: false,
      PlayerTrackSurface: player.surface,
      PlayerTrackSurfaceMaterial: 0,
      PlayerCarMyIncidentCount: 0,
      PitSvFlags: 0,
      EngineWarnings: 0,
      Speed: player.mps,
      CarLeftRight: CarLeftRight.Off,
      CarDistAhead: 500_000,
      Lap: 4,
      LapCompleted: 3,
      LapDistPct: pct(player.metres),
      FuelLevel: 10,
      CarIdxLapCompleted: cars.map((car) => (car.pct < 0 ? -1 : 3)),
      CarIdxLap: cars.map((car) => (car.pct < 0 ? -1 : 4)),
      CarIdxLapDistPct: cars.map((car) => car.pct),
      CarIdxTrackSurface: cars.map((car) => car.surface),
      CarIdxOnPitRoad: cars.map((_, carIdx) => carIdx === 0 && player.onPitRoad === true),
      CarIdxEstTime: cars.map((car) => (car.pct < 0 ? -1 : car.pct * 80)),
      CarIdxClass: cars.map(() => 20),
      CarIdxLastLapTime: cars.map(() => 80),
      ...more,
    } as TelemetryData);
    seconds += TICK_S;
    vi.advanceTimersByTime(TICK_S * 1000);
  }

  /** Two rivals through the zone and on, which teaches its start and that the racing line clips it. */
  function rivalsClipTheZone(more: Partial<TelemetryData> = {}): void {
    for (let metres = -20; metres < 400; metres += 2) {
      const surface = metres >= 0 && metres < CLIP_M ? TrkLoc.AproachingPits : TrkLoc.OnTrack;

      tick({ metres: -1000, mps: 40, surface: TrkLoc.OnTrack }, { metres, surface }, more);
    }
  }

  /** The player from before the stretch to `untilM`, in the zone between `fromM` and `toM`, or from there on when `pits`. */
  function drive(
    speed: (metres: number) => number,
    {
      untilM = 560,
      pits = false,
      fromM = 0,
      toM = CLIP_M,
      more = {},
    }: { untilM?: number; pits?: boolean; fromM?: number; toM?: number; more?: Partial<TelemetryData> } = {},
  ): void {
    // The rest of the lap.
    seconds += 90;
    vi.advanceTimersByTime(90_000);

    for (let metres = -200; metres < untilM; metres += speed(metres) * TICK_S) {
      const inZone = metres >= fromM && (pits || metres < toM);

      tick({ metres, mps: speed(metres), surface: inZone ? TrkLoc.AproachingPits : TrkLoc.OnTrack }, null, more);
    }
  }

  it("calls the entry while the player brakes in the zone, short of its confirmation, after two silent laps", () => {
    rivalsClipTheZone();
    drive(usual);
    drive(usual);
    expect(calledAt).toEqual([]);

    drive(braking, { untilM: 90, pits: true });
    expect(calledAt).toHaveLength(1);
    expect(calledAt[0]).toBeLessThan(15);
  });

  it("control: before the usual speed is known, the same entry waits for its confirmation", () => {
    rivalsClipTheZone();
    drive(usual);

    drive(braking, { untilM: 90, pits: true });
    expect(calledAt).toEqual([]);
    tick({ metres: 90, mps: 20, surface: TrkLoc.AproachingPits, onPitRoad: true });
    expect(calledAt).toEqual([90]);
  });

  it("keeps the usual speed over a replay glance and into the next session", () => {
    const practice = { SessionNum: 0 };

    rivalsClipTheZone(practice);
    drive(usual, { more: practice });
    drive(usual, { more: practice });

    for (let i = 0; i < 40; i++) {
      tick({ metres: -1000, mps: 0, surface: TrkLoc.OnTrack }, null, { ...practice, IsReplayPlaying: true });
    }

    // The view stays a replay for a moment after it closes.
    for (let i = 0; i < 40; i++) tick({ metres: -1000, mps: 0, surface: TrkLoc.OnTrack });

    // The race loads the zone's start again, from the store in the plugin and from the rivals here.
    rivalsClipTheZone();
    drive(braking, { untilM: 90, pits: true });
    expect(calledAt).toHaveLength(1);
    expect(calledAt[0]).toBeLessThan(15);
  });

  it("forgets the usual speed on a disconnect", () => {
    rivalsClipTheZone();
    drive(usual);
    drive(usual);
    controller.__disconnect();
    rivalsClipTheZone();

    drive(braking, { untilM: 90, pits: true });
    expect(calledAt).toEqual([]);
  });

  it("before the first racing lap is done, waits for the confirmation at a track nobody clips, and learns no clip", () => {
    const lapOne = { LapCompleted: 0 };

    // Pushed wide into the zone and out again, by all three.
    drive(usual, { more: lapOne });
    expect(calledAt).toEqual([]);

    // The next lap the zone's edge is an entry again.
    drive(braking, { untilM: 90, pits: true });
    expect(calledAt).toHaveLength(1);
    expect(calledAt[0]).toBeLessThan(5);
  });

  describe("a racing line that stays in the zone for over 100 m (issue #2227)", () => {
    /** Oran Park South, 30 December 2026: how far before the pit-road line Niklas entered the zone, by lap, but for his stop. */
    const ENTERED_M = [82, 82, 82, 138, 144, 141, 136, 141];
    /** The pit-road line, from the late edge of the zone; the racing line leaves the zone just before it. */
    const LINE_M = 82;
    const line = (enteredM: number) => ({ fromM: LINE_M - enteredM, toM: LINE_M - 6 });

    it("is silent on every lap once the track is known, and calls the stop while he brakes for it", () => {
      rivalsClipTheZone();

      for (const enteredM of ENTERED_M) drive(usual, line(enteredM));

      expect(calledAt).toEqual([]);

      drive(braking, { fromM: LINE_M - 110, pits: true, untilM: LINE_M });
      expect(calledAt).toHaveLength(1);
      expect(calledAt[0]).toBeLessThan(15);
    });

    it("teaches the track from the first lap, which is called at the zone's edge as at any new track", () => {
      drive(usual, line(141));
      drive(usual, line(141));
      drive(usual, line(141));

      expect(calledAt).toHaveLength(1);
      expect(calledAt[0]).toBeLessThan(LINE_M - 141 + 5);
    });

    it("calls a stop that begins further than 100 m into the zone while he brakes, not at the line", () => {
      const late = (metres: number): number => (metres < 130 ? 50 : Math.max(20, 50 - (metres - 130) * 0.4));

      rivalsClipTheZone();
      drive(usual, { toM: 190 });
      drive(usual, { toM: 190 });
      drive(late, { pits: true, untilM: 195 });

      expect(calledAt).toHaveLength(1);
      expect(calledAt[0]).toBeGreaterThan(130);
      expect(calledAt[0]).toBeLessThan(150);
    });
  });

  describe("what is remembered per track (issue #2067)", () => {
    const TRACK = {
      sim: "iracing",
      trackId: 123,
      trackName: "testtrack",
      trackConfigName: "",
      trackVersion: null,
      trackLength: "4.00 km",
      trackLengthM: 4000,
    };
    const lap = (number: number): Partial<TelemetryData> => ({ Lap: number, LapCompleted: number - 1 });
    const storedClip = (number: number): PitZoneClip => ({
      by: "player",
      subSessionId: 900,
      sessionNum: 0,
      carIdx: 0,
      lap: number,
      at: new Date(Date.now() - number * 3_600_000).toISOString(),
    });
    const stored = (...clips: PitZoneClip[]): PitZoneSection => ({ version: 1, trackLength: "4.00 km", clips });

    it("a known track is silent on the first pass; control: an unknown one calls once and then not", () => {
      withStore(() => stored(storedClip(2), storedClip(1)));
      drive(usual);
      expect(calledAt).toEqual([]);

      withStore(() => stored(storedClip(1)));
      drive(usual);
      expect(calledAt).toHaveLength(1);
      drive(usual);
      expect(calledAt).toHaveLength(1);
    });

    it("at a known track, a stop after one lap is called at the pit-road line, and one after two while braking", () => {
      for (const [laps, calls] of [
        [1, [90]],
        [2, [expect.closeTo(1, 0)]],
      ] as const) {
        withStore(() => stored(storedClip(2), storedClip(1)));
        // Teaches the zone's start.
        rivalsClipTheZone();
        calledAt = [];

        for (let done = 0; done < laps; done++) drive(usual);

        drive(braking, { untilM: 90, pits: true });
        tick({ metres: 90, mps: 20, surface: TrkLoc.AproachingPits, onPitRoad: true });
        expect(calledAt, `${laps} laps`).toEqual(calls);
      }
    });

    it("asks for the track once a connection", () => {
      const loader = vi.fn<PitZoneLoader>(() => null);

      withStore(loader);
      drive(usual, { untilM: 0, more: { SessionNum: 0 } });
      drive(usual, { untilM: 0 });
      expect(loader.mock.calls).toEqual([[TRACK]]);

      controller.__disconnect();
      drive(usual, { untilM: 0 });
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it("a file that can't be read yet is asked for again, and counts from then on", () => {
      let answer: ReturnType<PitZoneLoader> = PIT_ZONE_UNAVAILABLE;

      withStore(() => answer);
      drive(usual, { untilM: -100 });
      answer = stored(storedClip(2), storedClip(1));
      drive(usual);
      expect(calledAt).toEqual([]);
    });

    it("starts over at another track, and at another length of the same", () => {
      const weekend = controller.sessionInfo.WeekendInfo as Record<string, unknown>;

      for (const changed of [{ TrackID: 124 }, { TrackLength: "4.05 km" }]) {
        controller.sessionInfo = { ...controller.sessionInfo, WeekendInfo: weekend };
        withStore((track) =>
          track.trackId === 123 && track.trackLength === "4.00 km" ? stored(storedClip(2), storedClip(1)) : null,
        );
        calledAt = [];
        drive(usual);
        expect(calledAt).toEqual([]);

        controller.sessionInfo = { ...controller.sessionInfo, WeekendInfo: { ...weekend, ...changed } };
        drive(usual);
        expect(calledAt).toHaveLength(1);
      }
    });

    it("publishes the player's clips once the usual speed is known, a lap at a time, and not a slow one", () => {
      const published = withStore(() => null);

      rivalsClipTheZone();
      expect(published.splice(0)).toMatchObject([
        { track: TRACK, clip: { by: "other", subSessionId: 555, sessionNum: 1, carIdx: 1, lap: 4 } },
        { track: TRACK, clip: { by: "other", carIdx: 2 } },
      ]);

      // The two laps that teach it say nothing.
      drive(usual, { more: lap(5) });
      drive(usual, { more: lap(6) });
      expect(published).toEqual([]);

      drive(usual, { more: { ...lap(7), CarIdxLap: [7, -1, -1, -1, -1, -1] } });
      drive(() => 40, { more: lap(8) });
      drive(usual, { more: { ...lap(9), CarIdxLap: [9, -1, -1, -1, -1, -1] } });
      expect(published.map(({ clip }) => [clip.by, clip.carIdx, clip.lap])).toEqual([
        ["player", 0, 7],
        ["player", 0, 9],
      ]);
    });

    it("publishes nobody's clip of the first racing lap, and none in a replay", () => {
      const published = withStore(() => null);

      rivalsClipTheZone({ LapCompleted: 0 });
      rivalsClipTheZone({ IsReplayPlaying: true });
      expect(published).toEqual([]);
    });
  });

  describe("getOvertakeTelemetryGate().onTrack", () => {
    const onTrack = (): boolean | undefined => getOvertakeTelemetryGate()?.onTrack;

    it("counts the zone while the entry is unconfirmed, and not from its confirmation on", () => {
      rivalsClipTheZone();
      drive(usual, { untilM: 30 });
      expect(onTrack()).toBe(true);

      tick({ metres: 31, mps: 50, surface: TrkLoc.AproachingPits, onPitRoad: true });
      expect(onTrack()).toBe(false);
      tick({ metres: 33, mps: 50, surface: TrkLoc.AproachingPits });
      expect(onTrack()).toBe(false);
    });

    it.each([
      ["off the track", TrkLoc.OffTrack],
      ["in the stall", TrkLoc.InPitStall],
      ["out of the world", TrkLoc.NotInWorld],
    ])("does not count a car %s", (_, surface) => {
      drive(usual, { untilM: -100 });
      expect(onTrack()).toBe(true);
      tick({ metres: -98, mps: 50, surface });
      expect(onTrack()).toBe(false);
    });
  });
});
