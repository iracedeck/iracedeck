/**
 * What is HEARD when a line is raised on the very tick the live view is left
 * (issue #1759, amended 2026-11-30).
 *
 * The translator publishes `sim.liveViewChanged → true` first in its tick,
 * before the pre-guard events: the start countdown and `session.changed`, both
 * of which run while the driver sits in the garage. The scenario engine's
 * live-view clear then runs before the lines those events fire, so they queue
 * after it and play, as a line fired anywhere outside the car does. Published
 * after them, the clear would drop a countdown mark waiting behind a playing
 * line (the diff has already recorded it as fired, so it never comes again).
 * The race brief is held by its `triggerDelay`, which the clear leaves armed,
 * so it outlived the clear in either order; its case here guards the brief
 * from the garage end to end, not the order alone. This runs the harness's
 * whole stack (`heard-rig.test-util.ts`): the real translator, the real engine
 * and the plugins' wiring, with only the device replaced.
 */
import { selectableDriverNames } from "@iracedeck/audio-scenarios";
import { TrackWetness } from "@iracedeck/event-bus";
import { type SessionInfo, SessionState, type TelemetryData } from "@iracedeck/iracing-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getAudioAssetsManifest } from "./bootstrap-settings.js";
import { type ClipDurations, useHeardRig } from "./heard-rig.test-util.js";
import type { TelemetryPatch } from "./mock-sdk-controller.js";
import { setHarnessRaceStartSnapshot } from "./race-start-snapshot.js";
import type { TelemetryStep } from "./scenario-shortcuts.js";

/** The clip of the Driver Name setting `seedGlobalSettings` seeds: the first selectable name. */
const SEEDED_NAME = `names/${selectableDriverNames(getAudioAssetsManifest())[0]}`;

/** The race result runs long, so it is still playing when the countdown mark arrives. */
const CLIP_MS: ClipDurations = [
  [/\/race-end/, 2500],
  [/\/start-lights\//, 900],
];

/** The race preset as a standing start, so the translator runs the pre-start countdown (#829). */
const standingStart = (preset: SessionInfo): SessionInfo =>
  ({
    ...preset,
    WeekendInfo: { ...(preset.WeekendInfo as Record<string, unknown>), WeekendOptions: { StandingStart: 1 } },
  }) as unknown as SessionInfo;

/** The driver out of the car: iRacing reports the garage through `IsReplayPlaying`. */
const OUT_OF_CAR = { IsReplayPlaying: true, IsOnTrack: false } as const;
/** Back in the car. */
const IN_CAR = { IsReplayPlaying: false, IsOnTrack: true } as const;

/** One tick on this telemetry, then a hold. */
const tick = (patch: Partial<TelemetryData>, holdMs = 0): TelemetryStep => ({
  patch: patch as TelemetryPatch,
  tick: true,
  holdMs,
});

describe("a line raised on the tick the live view is left is heard (issue #1759)", () => {
  const { boot, apply, publish, heard, heardAndCleared } = useHeardRig(CLIP_MS);

  /**
   * On the grid before a standing start: the fresh connect settled (its race
   * brief has no race-start snapshot here, so it is silent and out of the
   * way), the countdown observed and its ceiling seeded above the 90 s mark,
   * and the race result playing on the Voice bus — a lighter line than the
   * countdown, which waits behind it.
   */
  function gridWithResultPlaying(): void {
    boot("race", { ticking: false, sessionInfo: standingStart });
    apply([
      tick({ ...IN_CAR, SessionState: SessionState.GetInCar, SessionTimeRemain: 120 }, 30_000),
      tick({ ...IN_CAR, SessionState: SessionState.GetInCar, SessionTimeRemain: 100 }),
    ]);
    heardAndCleared();
    publish("race.finished", { position: 2, classPosition: 2, isMultiClass: false });
    apply([{ patch: {}, holdMs: 200 }]);
  }

  it("a countdown mark crossed as the driver climbs out still plays, after the line it waited behind", () => {
    gridWithResultPlaying();

    apply([tick({ ...OUT_OF_CAR, SessionState: SessionState.GetInCar, SessionTimeRemain: 85 }, 10_000)]);

    expect(heard()).toEqual([
      SEEDED_NAME,
      "race-end/second-place",
      "start-lights/countdown-90",
    ]);
  });

  it("control: the same mark crossed in the car plays the same way — the leave drops nothing that was raised with it", () => {
    gridWithResultPlaying();

    apply([tick({ ...IN_CAR, SessionState: SessionState.GetInCar, SessionTimeRemain: 85 }, 10_000)]);

    expect(heard()).toEqual([
      SEEDED_NAME,
      "race-end/second-place",
      "start-lights/countdown-90",
    ]);
  });

  describe("the race brief", () => {
    /** "Time to race. <Name>, qualifying put us to P 5.", with the harness's seeded name, and the conditions after it. */
    const BRIEF = [
      "race-start/time-to-race",
      SEEDED_NAME,
      "race-start/qualifying-put-us-to",
      "position-number/5",
      "session-start/track-temp-intro",
      "numbers-degrees/28",
      "session-start/air-temp-intro",
      "numbers-degrees/20",
      "session-start/wetness-intro",
      "session-start/wetness-dry",
    ];

    beforeEach(() => {
      // What the plugin reads from `QualifyResultsInfo` and the weather, as the
      // harness's Race Start buttons push it.
      setHarnessRaceStartSnapshot({
        driverName: "niklas",
        tempUnit: "celsius",
        trackTemp: 28,
        airTemp: 20,
        wetness: TrackWetness.Dry,
        playerCarPosition: 5,
      });
    });

    afterEach(() => {
      setHarnessRaceStartSnapshot(null);
    });

    it("a fresh connect in the garage briefs: the session.changed on the leave tick queues the brief after the clear", () => {
      // The translator starts in the live view, so its first garage tick is
      // the leave, and the same tick's fresh-connect `session.changed` (a race,
      // pre-green) arms the brief behind its trigger delay.
      boot("race", { ticking: false });
      apply([tick({ ...OUT_OF_CAR, SessionState: SessionState.GetInCar }, 30_000)]);

      expect(heard()).toEqual(BRIEF);
    });

    it("control: the same connect in the car briefs the same way", () => {
      boot("race", { ticking: false });
      apply([tick({ ...IN_CAR, SessionState: SessionState.GetInCar }, 30_000)]);

      expect(heard()).toEqual(BRIEF);
    });
  });
});
