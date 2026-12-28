import { describe, expect, expectTypeOf, it } from "vitest";

import {
  RACE_LAPS_REMAINING_MARKS,
  RACE_TIME_REMAINING_MARKS,
  TRAFFIC_REJOIN_NEAR_MAX_SECONDS,
  TRAFFIC_REJOIN_NEAR_MIN_SECONDS,
  TRAFFIC_REJOIN_OVER_TEN_S,
  TRAFFIC_REJOIN_RIGHT_BEHIND_S,
} from "./index.js";
import type {
  CarIdentity,
  PitLaneLandmarkLearned,
  PitLaneLandmarkName,
  PitLaneLandmarkSample,
  PitLaneLandmarkSummary,
  PitLaneTrackIdentity,
  QualifyingInvalidationSnapshot,
  SessionCategory,
  SessionClass,
  SessionDescriptor,
  SessionKind,
  SessionStartConditions,
  SimEventMap,
  SimEventName,
  TrackIdentity,
  TrafficPitExit,
  TrafficPitExitMerge,
  TrafficPitExitVerdict,
  TrafficRejoin,
  TrafficRejoinNear,
  TrafficRejoinPack,
  TrafficRejoinRightBehind,
  TrafficRejoinVerdict,
} from "./index.js";

/**
 * #1587 named the practice / qualifying / race union `SessionCategory`. The
 * three payload fields that spelled it inline must keep exactly the type they
 * had, so a published shape cannot drift through the alias (type test: a
 * mismatch fails `pnpm typecheck`).
 */
describe("SessionCategory", () => {
  it("is the same union the session-typed payloads always carried", () => {
    expectTypeOf<SessionCategory>().toEqualTypeOf<"practice" | "qualifying" | "race">();
    expectTypeOf<SessionStartConditions["sessionType"]>().toEqualTypeOf<"practice" | "qualifying" | "race">();
    expectTypeOf<QualifyingInvalidationSnapshot["sessionType"]>().toEqualTypeOf<
      "practice" | "qualifying" | "race" | undefined
    >();
    expectTypeOf<SimEventMap["lap.completed"]["data"]["sessionType"]>().toEqualTypeOf<
      "practice" | "qualifying" | "race" | undefined
    >();
  });

  it("is what a classified session carries, beside the solo-qualifying and testing flags", () => {
    expectTypeOf<SessionClass>().toEqualTypeOf<{
      readonly category: "practice" | "qualifying" | "race";
      readonly soloQualifying: boolean;
      readonly testing: boolean;
    }>();
  });
});

/**
 * #1814: the session read types usage data reads through the translator. Each
 * is pinned field by field, so changing what a reader is handed is a
 * deliberate edit here too, and the pit-lane identity is pinned to extend the
 * one track identity (type test: a mismatch fails `pnpm typecheck`).
 */
describe("SessionKind, TrackIdentity, CarIdentity and SessionDescriptor", () => {
  it("SessionKind is the five kinds a profile or a usage count tells apart", () => {
    expectTypeOf<SessionKind>().toEqualTypeOf<"test" | "practice" | "qualifying" | "race" | "replay">();
  });

  it("TrackIdentity is the sim, its id of the layout and its two names", () => {
    expectTypeOf<TrackIdentity>().toEqualTypeOf<{
      sim: string;
      trackId: number;
      trackName: string;
      trackConfigName: string;
    }>();
  });

  it("PitLaneTrackIdentity extends TrackIdentity with the version and the length", () => {
    expectTypeOf<PitLaneTrackIdentity>().toExtend<TrackIdentity>();
    expectTypeOf<Omit<PitLaneTrackIdentity, keyof TrackIdentity>>().toEqualTypeOf<{
      trackVersion: string | null;
      trackLength: string;
      trackLengthM: number | null;
    }>();
    expectTypeOf<Pick<PitLaneTrackIdentity, keyof TrackIdentity>>().toEqualTypeOf<TrackIdentity>();
  });

  it("CarIdentity is the sim, its id of the car model and its name of it", () => {
    expectTypeOf<CarIdentity>().toEqualTypeOf<{ sim: string; carId: number; carName: string }>();
  });

  it("SessionDescriptor carries raw values, null for unknown, and no identifier of the event", () => {
    expectTypeOf<SessionDescriptor>().toEqualTypeOf<{
      readonly sim: string;
      readonly kind: SessionKind | null;
      readonly eventType: "official" | "hosted" | "league" | "ai" | "test" | null;
      readonly team: boolean;
      readonly scheduledSeconds: number | null;
      readonly scheduledLaps: number | null;
      readonly track: Readonly<TrackIdentity>;
      readonly trackDisplayName: string;
      readonly car: Readonly<CarIdentity> | null;
      readonly carClass: string;
    }>();
  });

  it("SessionDescriptor's track and car cannot be written through it, as the translator freezes them", () => {
    // Never called: the function exists for the compiler, which must refuse both writes.
    const write = (descriptor: SessionDescriptor): void => {
      // @ts-expect-error -- the track is read-only through the descriptor
      descriptor.track.trackName = "renamed";

      if (descriptor.car !== null) {
        // @ts-expect-error -- the car is read-only through the descriptor
        descriptor.car.carId = 1;
      }
    };

    expect(write).toBeTypeOf("function");
  });
});

/**
 * #1112: the catalog declares the landmark payload inline, beside
 * `@iracedeck/track-data`'s model types it must match, because the catalog
 * imports nothing. This pins the catalog's side field by field, so changing
 * the published shape is a deliberate edit here too (type test: a mismatch
 * fails `pnpm typecheck`). The two copies are pinned to each other by a
 * two-way equality test in `@iracedeck/sim-events-iracing`, which depends on
 * both; this package cannot see track-data.
 */
describe("pitLane.landmarkLearned", () => {
  it("carries the track, the landmark, the accepted sample and the summary", () => {
    expectTypeOf<SimEventMap["pitLane.landmarkLearned"]["event"]>().toEqualTypeOf<"pitLane.landmarkLearned">();
    expectTypeOf<SimEventMap["pitLane.landmarkLearned"]["data"]>().toEqualTypeOf<{
      track: {
        sim: string;
        trackId: number;
        trackName: string;
        trackConfigName: string;
        trackVersion: string | null;
        trackLength: string;
        trackLengthM: number | null;
      };
      landmark: "approachStart" | "pitRoadStart" | "pitRoadEnd" | "blendEnd";
      sample: { pct: number; estTime: number; carClassId: number; key: string; at: number };
      summary: { pct: number; estTimeByClass: Record<string, number>; samples: number; published: boolean };
    }>();
  });

  it("names its parts with the catalog's own types", () => {
    type Data = SimEventMap["pitLane.landmarkLearned"]["data"];
    expectTypeOf<Data>().toEqualTypeOf<PitLaneLandmarkLearned>();
    expectTypeOf<Data["track"]>().toEqualTypeOf<PitLaneTrackIdentity>();
    expectTypeOf<Data["landmark"]>().toEqualTypeOf<PitLaneLandmarkName>();
    expectTypeOf<Data["sample"]>().toEqualTypeOf<PitLaneLandmarkSample>();
    expectTypeOf<Data["summary"]>().toEqualTypeOf<PitLaneLandmarkSummary>();
  });
});

/** #1081: the same arrangement for a recorded fuel lap, whose copy in track-data the store folds. */
describe("fuel.lapRecorded", () => {
  it("carries the track, the car and the lap", () => {
    expectTypeOf<SimEventMap["fuel.lapRecorded"]["event"]>().toEqualTypeOf<"fuel.lapRecorded">();
    expectTypeOf<SimEventMap["fuel.lapRecorded"]["data"]>().toEqualTypeOf<{
      track: PitLaneTrackIdentity;
      car: { carId: number; carPath: string };
      lap: {
        subSessionId: number;
        sessionNum: number;
        lap: number;
        endedAt: string;
        sessionKind: "test" | "practice" | "race" | null;
        fuelUsed: number;
        lapTime: number;
      };
    }>();
  });
});

/** #2067: the same arrangement for a clip of the pit approach zone. */
describe("pitLane.zoneClipped", () => {
  it("carries the track and the clip", () => {
    expectTypeOf<SimEventMap["pitLane.zoneClipped"]["event"]>().toEqualTypeOf<"pitLane.zoneClipped">();
    expectTypeOf<SimEventMap["pitLane.zoneClipped"]["data"]>().toEqualTypeOf<{
      track: PitLaneTrackIdentity;
      clip: {
        by: "player" | "other";
        subSessionId: number;
        sessionNum: number;
        carIdx: number;
        lap: number;
        at: string;
      };
    }>();
  });
});

/**
 * #1113: the approaching-traffic payloads are sim-neutral verdicts. A rejoin
 * verdict names a fixed band and only `near` carries a number, with whether it
 * is the band's first call; no verdict reassures (amended 2026-11-20), and a
 * tow or a reset that ends the stop is an empty event of its own; a pit-exit verdict carries the nearest car's
 * relative arrival for logs, and the merge warning always carries it. Pinned so a change to what the callouts read is a
 * deliberate edit here too (type test: a mismatch fails `pnpm typecheck`).
 */
describe("the traffic.rejoin and traffic.pitExit families", () => {
  it("carries a rejoin band, and for near its whole seconds and whether it is the first call", () => {
    expectTypeOf<SimEventMap["traffic.rejoin"]["event"]>().toEqualTypeOf<"traffic.rejoin">();
    expectTypeOf<SimEventMap["traffic.rejoin"]["data"]>().toEqualTypeOf<
      { verdict: "rightBehind" } | { verdict: "near"; seconds: number; first: boolean } | { verdict: "pack" }
    >();
    expectTypeOf<SimEventMap["traffic.rejoin"]["data"]>().toEqualTypeOf<TrafficRejoin>();
    expectTypeOf<TrafficRejoin>().toEqualTypeOf<TrafficRejoinRightBehind | TrafficRejoinNear | TrafficRejoinPack>();
    expectTypeOf<TrafficRejoin["verdict"]>().toEqualTypeOf<TrafficRejoinVerdict>();
    expectTypeOf<TrafficRejoinVerdict>().toEqualTypeOf<"rightBehind" | "near" | "pack">();
  });

  it("ends a stop taken off the track with an empty event of its own (amended 2026-11-20)", () => {
    expectTypeOf<SimEventMap["traffic.rejoinTowed"]["event"]>().toEqualTypeOf<"traffic.rejoinTowed">();
    expectTypeOf<SimEventMap["traffic.rejoinTowed"]["data"]>().toEqualTypeOf<Record<string, never>>();
  });

  it("refuses a rejoin payload whose fields do not match its verdict", () => {
    // @ts-expect-error a near call always carries its seconds
    const nearWithoutSeconds: TrafficRejoin = { verdict: "near", first: true };
    // @ts-expect-error a near call always says whether it is the first
    const nearWithoutFirst: TrafficRejoin = { verdict: "near", seconds: 5 };
    // @ts-expect-error right behind speaks no number
    const rightBehindWithSeconds: TrafficRejoin = { verdict: "rightBehind", seconds: 1 };
    // @ts-expect-error the reassuring lines are gone (amended 2026-11-20): no over ten
    const overTen: TrafficRejoin = { verdict: "overTen" };
    // @ts-expect-error a pack speaks no number: it is one call for the whole group
    const packWithSeconds: TrafficRejoin = { verdict: "pack", seconds: 3 };
    // @ts-expect-error nor clear
    const clear: TrafficRejoin = { verdict: "clear" };
    // @ts-expect-error the old instructions are gone: the engineer never says hold
    const hold: TrafficRejoin = { verdict: "hold", seconds: 4 };
    // @ts-expect-error nor go
    const go: TrafficRejoin = { verdict: "go" };

    expectTypeOf([
      nearWithoutSeconds,
      nearWithoutFirst,
      rightBehindWithSeconds,
      overTen,
      packWithSeconds,
      clear,
      hold,
      go,
    ]).toBeArray();
  });

  it("publishes the rejoin band edges as values, the near seconds derived from them", () => {
    // The maintainer's fixed edges (2026-11-11): both the translator and the
    // Race Engineer import these, so a change here is a change to the contract.
    expect([TRAFFIC_REJOIN_RIGHT_BEHIND_S, TRAFFIC_REJOIN_OVER_TEN_S]).toEqual([2, 10]);
    expect([TRAFFIC_REJOIN_NEAR_MIN_SECONDS, TRAFFIC_REJOIN_NEAR_MAX_SECONDS]).toEqual([2, 9]);
    expect(TRAFFIC_REJOIN_NEAR_MIN_SECONDS).toBe(TRAFFIC_REJOIN_RIGHT_BEHIND_S);
    expect(TRAFFIC_REJOIN_NEAR_MAX_SECONDS).toBe(TRAFFIC_REJOIN_OVER_TEN_S - 1);
  });

  it("carries a pit-exit verdict and the nearest car's relative arrival", () => {
    expectTypeOf<SimEventMap["traffic.pitExit"]["event"]>().toEqualTypeOf<"traffic.pitExit">();
    expectTypeOf<SimEventMap["traffic.pitExit"]["data"]>().toEqualTypeOf<{
      verdict: "clear" | "traffic";
      seconds?: number;
    }>();
    expectTypeOf<SimEventMap["traffic.pitExit"]["data"]>().toEqualTypeOf<TrafficPitExit>();
    expectTypeOf<TrafficPitExit["verdict"]>().toEqualTypeOf<TrafficPitExitVerdict>();
  });

  it("carries the merge warning's nearest timed car, always, and nothing else", () => {
    expectTypeOf<SimEventMap["traffic.pitExitMerge"]["event"]>().toEqualTypeOf<"traffic.pitExitMerge">();
    expectTypeOf<SimEventMap["traffic.pitExitMerge"]["data"]>().toEqualTypeOf<{ seconds: number }>();
    expectTypeOf<SimEventMap["traffic.pitExitMerge"]["data"]>().toEqualTypeOf<TrafficPitExitMerge>();
  });

  it("announces that the pit exit is near with an empty event, promising no call", () => {
    expectTypeOf<SimEventMap["traffic.pitExitApproaching"]["event"]>().toEqualTypeOf<"traffic.pitExitApproaching">();
    expectTypeOf<SimEventMap["traffic.pitExitApproaching"]["data"]>().toEqualTypeOf<Record<string, never>>();
  });

  it("ends a pit exit with an empty event of its own", () => {
    expectTypeOf<SimEventMap["traffic.pitExitEnded"]["event"]>().toEqualTypeOf<"traffic.pitExitEnded">();
    expectTypeOf<SimEventMap["traffic.pitExitEnded"]["data"]>().toEqualTypeOf<Record<string, never>>();
  });
});

/**
 * #1759: the sim-state family. Both carry the value-change shape of
 * pitsOpen.changed, a boolean from and to, so a consumer reads the new
 * state as the to field (type test: a mismatch fails pnpm typecheck).
 */
describe("sim.pauseChanged and sim.liveViewChanged", () => {
  it("carries the pause state as a value change", () => {
    expectTypeOf<SimEventMap["sim.pauseChanged"]["event"]>().toEqualTypeOf<"sim.pauseChanged">();
    expectTypeOf<SimEventMap["sim.pauseChanged"]["data"]>().toEqualTypeOf<{ from: boolean; to: boolean }>();
  });

  it("carries whether the live view of the car is off the screen as a value change", () => {
    expectTypeOf<SimEventMap["sim.liveViewChanged"]["event"]>().toEqualTypeOf<"sim.liveViewChanged">();
    expectTypeOf<SimEventMap["sim.liveViewChanged"]["data"]>().toEqualTypeOf<{ from: boolean; to: boolean }>();
  });

  it("takes the shape pitsOpen.changed has", () => {
    expectTypeOf<SimEventMap["sim.pauseChanged"]["data"]>().toEqualTypeOf<SimEventMap["pitsOpen.changed"]["data"]>();
    expectTypeOf<SimEventMap["sim.liveViewChanged"]["data"]>().toEqualTypeOf<SimEventMap["pitsOpen.changed"]["data"]>();
  });

  it("names both in SimEventName", () => {
    const names: SimEventName[] = ["sim.pauseChanged", "sim.liveViewChanged"];

    expect(names).toEqual(["sim.pauseChanged", "sim.liveViewChanged"]);
  });
});

/** The race distance events (#1974) and the marks their publisher and the callouts share. */
describe("race distance", () => {
  it("has #939's lap marks, none at one lap to go", () => {
    expect(RACE_LAPS_REMAINING_MARKS).toEqual([400, 300, 200, 100, 50, 25, 20, 15, 10, 5, 3, 2]);
  });

  it("has every full hour from 23 to 1 and #939's minute marks, in minutes", () => {
    const hours = Array.from({ length: 23 }, (_, i) => (23 - i) * 60);

    expect(RACE_TIME_REMAINING_MARKS).toEqual([...hours, 50, 40, 30, 20, 15, 10, 5]);
  });

  it("carries these payloads", () => {
    expectTypeOf<SimEventMap["race.lapsRemaining.crossed"]["data"]>().toEqualTypeOf<{
      count: (typeof RACE_LAPS_REMAINING_MARKS)[number];
      atHalfway: boolean;
    }>();
    expectTypeOf<SimEventMap["race.timeRemaining.crossed"]["data"]>().toEqualTypeOf<{
      minutes: (typeof RACE_TIME_REMAINING_MARKS)[number];
      atHalfway: boolean;
    }>();
    expectTypeOf<SimEventMap["race.halfway.crossed"]["data"]>().toEqualTypeOf<{
      unit: "laps" | "minutes";
      remaining: number;
    }>();
  });
});

describe("incident ahead (#1978)", () => {
  it("carries the first car, the size, the place and what set it off", () => {
    expectTypeOf<SimEventMap["incidentAhead.raised"]["data"]>().toEqualTypeOf<{
      carIdx: number;
      carCount: number;
      distanceMeters: number;
      cornersAhead: number | null;
      corner: { name: string; slug: string; startPct: number } | null;
      trigger: "crash" | "entered-range";
    }>();
  });
});
