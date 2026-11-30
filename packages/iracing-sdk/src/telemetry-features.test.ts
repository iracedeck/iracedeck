import { EngineWarnings, Flags, SessionState, type TelemetryData } from "@iracedeck/iracing-native";
import { describe, expect, it } from "vitest";

import {
  getTireChangeGranularity,
  hasPitLimiter,
  hasVisor,
  hasWipers,
  initialPauseState,
  initialReplayState,
  isPenaltyFlagActive,
  isPitLimiterEngaged,
  isPostRace,
  isPreGreen,
  isReplayExitUnsettled,
  nextPauseState,
  nextReplayState,
  pauseReadNoted,
  type PauseState,
  REPLAY_EXIT_GRACE_MS,
  replayLastShownAt,
  replayLeftForLive,
  replaySeekHeld,
  type ReplaySeekHoldUntil,
  type ReplayState,
  replayStateAt,
  resolveReplayFrame,
  SIM_PAUSE_THRESHOLD_MS,
} from "./telemetry-features.js";

/** Build a minimal TelemetryData mock from a partial set of fields. */
function telemetry(fields: Partial<TelemetryData>): TelemetryData {
  return fields as TelemetryData;
}

/** A tick that reads as a replay at `frame`. */
const replayTick = (frame: number): TelemetryData =>
  telemetry({ IsReplayPlaying: true, ReplayFrameNum: frame, ReplayFrameNumEnd: 100 });

/** A tick that reads as live, the recording `end` frames long. */
const liveTick = (end: number): TelemetryData =>
  telemetry({ IsReplayPlaying: false, ReplayFrameNum: 0, ReplayFrameNumEnd: end });

const LIVE_SESSION = { WeekendInfo: { SimMode: "full" } };
const SAVED_REPLAY = { WeekendInfo: { SimMode: "replay" } };

/** A seek hold until `untilMs`, its cap past the sighting (`maxPastSightingMs`) a minute unless a case says otherwise (#1429). */
function holding(untilMs: number, maxPastSightingMs = 60_000): ReplaySeekHoldUntil {
  return { untilMs, maxPastSightingMs };
}

/** Steps `state` through `ticks`, each `[telemetry, nowMs]`, in a live session unless `sessionInfo` says otherwise. */
function run(ticks: readonly [TelemetryData, number][], sessionInfo: unknown = LIVE_SESSION): ReplayState {
  return ticks.reduce((state, [tick, nowMs]) => nextReplayState(state, tick, sessionInfo, nowMs), initialReplayState());
}

describe("telemetry-features", () => {
  describe("hasPitLimiter", () => {
    it("returns true when dcPitSpeedLimiterToggle is present", () => {
      expect(hasPitLimiter(telemetry({ dcPitSpeedLimiterToggle: false }))).toBe(true);
      expect(hasPitLimiter(telemetry({ dcPitSpeedLimiterToggle: true }))).toBe(true);
    });

    it("returns false when the field is absent", () => {
      expect(hasPitLimiter(telemetry({}))).toBe(false);
    });

    it("returns false for null telemetry", () => {
      expect(hasPitLimiter(null)).toBe(false);
    });
  });

  describe("isPitLimiterEngaged", () => {
    it("returns true when the EngineWarnings PitSpeedLimiter bit is set", () => {
      expect(isPitLimiterEngaged(telemetry({ EngineWarnings: EngineWarnings.PitSpeedLimiter }))).toBe(true);
    });

    it("reads only the limiter bit when other warnings are set beside it", () => {
      const others = EngineWarnings.WaterTempWarning | EngineWarnings.RevLimiterActive;
      expect(isPitLimiterEngaged(telemetry({ EngineWarnings: others | EngineWarnings.PitSpeedLimiter }))).toBe(true);
      expect(isPitLimiterEngaged(telemetry({ EngineWarnings: others }))).toBe(false);
    });

    it("returns false when the bit is clear", () => {
      expect(isPitLimiterEngaged(telemetry({ EngineWarnings: 0 }))).toBe(false);
    });

    // #1548: the driver control's VALUE is not the engaged state, in either direction.
    it("ignores the dcPitSpeedLimiterToggle value", () => {
      expect(isPitLimiterEngaged(telemetry({ dcPitSpeedLimiterToggle: true, EngineWarnings: 0 }))).toBe(false);
      expect(
        isPitLimiterEngaged(
          telemetry({ dcPitSpeedLimiterToggle: false, EngineWarnings: EngineWarnings.PitSpeedLimiter }),
        ),
      ).toBe(true);
    });

    it("returns false when EngineWarnings is absent", () => {
      expect(isPitLimiterEngaged(telemetry({ dcPitSpeedLimiterToggle: true }))).toBe(false);
    });

    it("returns false for null telemetry", () => {
      expect(isPitLimiterEngaged(null)).toBe(false);
    });
  });

  describe("hasVisor", () => {
    it("returns true when dcTearOffVisor is present", () => {
      expect(hasVisor(telemetry({ dcTearOffVisor: false }))).toBe(true);
    });

    it("returns false when the field is absent", () => {
      expect(hasVisor(telemetry({}))).toBe(false);
    });

    it("returns false for null telemetry", () => {
      expect(hasVisor(null)).toBe(false);
    });
  });

  describe("hasWipers", () => {
    it("returns true when dcToggleWindshieldWipers is present", () => {
      expect(hasWipers(telemetry({ dcToggleWindshieldWipers: false }))).toBe(true);
    });

    it("returns true when dcTriggerWindshieldWipers is present", () => {
      expect(hasWipers(telemetry({ dcTriggerWindshieldWipers: false }))).toBe(true);
    });

    it("returns true when both wiper fields are present", () => {
      expect(hasWipers(telemetry({ dcToggleWindshieldWipers: false, dcTriggerWindshieldWipers: false }))).toBe(true);
    });

    it("returns false when neither wiper field is present", () => {
      expect(hasWipers(telemetry({}))).toBe(false);
    });

    it("returns false for null telemetry", () => {
      expect(hasWipers(null)).toBe(false);
    });
  });

  describe("getTireChangeGranularity", () => {
    it("returns corner when all four corner fields are present", () => {
      expect(
        getTireChangeGranularity(
          telemetry({ dpLFTireChange: 0, dpRFTireChange: 0, dpLRTireChange: 0, dpRRTireChange: 0 }),
        ),
      ).toBe("corner");
    });

    it("returns corner when any single corner field is present", () => {
      expect(getTireChangeGranularity(telemetry({ dpRRTireChange: 0 }))).toBe("corner");
    });

    it("returns side when only the side fields are present", () => {
      expect(getTireChangeGranularity(telemetry({ dpLTireChange: 0, dpRTireChange: 0 }))).toBe("side");
    });

    it("returns side when only one side field is present", () => {
      expect(getTireChangeGranularity(telemetry({ dpRTireChange: 0 }))).toBe("side");
    });

    it("returns all when only dpTireChange is present", () => {
      expect(getTireChangeGranularity(telemetry({ dpTireChange: 0 }))).toBe("all");
    });

    it("resolves an unexpected corner + all combination to the finer level", () => {
      expect(getTireChangeGranularity(telemetry({ dpLFTireChange: 0, dpTireChange: 0 }))).toBe("corner");
    });

    it("resolves an unexpected side + all combination to the finer level", () => {
      expect(getTireChangeGranularity(telemetry({ dpLTireChange: 0, dpTireChange: 0 }))).toBe("side");
    });

    it("reads presence, not value", () => {
      expect(getTireChangeGranularity(telemetry({ dpTireChange: 1 }))).toBe("all");
    });

    it("returns null when no field is present", () => {
      expect(getTireChangeGranularity(telemetry({}))).toBeNull();
    });

    it("returns null for null or undefined telemetry", () => {
      expect(getTireChangeGranularity(null)).toBeNull();
      expect(getTireChangeGranularity(undefined)).toBeNull();
    });
  });

  describe("isPreGreen", () => {
    it("returns true for the pre-racing states (Invalid / GetInCar / Warmup / ParadeLaps)", () => {
      expect(isPreGreen(telemetry({ SessionState: SessionState.Invalid }))).toBe(true);
      expect(isPreGreen(telemetry({ SessionState: SessionState.GetInCar }))).toBe(true);
      expect(isPreGreen(telemetry({ SessionState: SessionState.Warmup }))).toBe(true);
      expect(isPreGreen(telemetry({ SessionState: SessionState.ParadeLaps }))).toBe(true);
    });

    it("returns false once racing and for the post-racing states", () => {
      expect(isPreGreen(telemetry({ SessionState: SessionState.Racing }))).toBe(false);
      expect(isPreGreen(telemetry({ SessionState: SessionState.Checkered }))).toBe(false);
      expect(isPreGreen(telemetry({ SessionState: SessionState.CoolDown }))).toBe(false);
    });

    it("returns false when SessionState is absent (back-compat default)", () => {
      expect(isPreGreen(telemetry({}))).toBe(false);
    });

    it("returns false for null/undefined telemetry", () => {
      expect(isPreGreen(null)).toBe(false);
      expect(isPreGreen(undefined)).toBe(false);
    });
  });

  describe("isPenaltyFlagActive", () => {
    it("returns true when the Black bit is set", () => {
      expect(isPenaltyFlagActive(telemetry({ SessionFlags: Flags.Black }))).toBe(true);
    });

    it("returns true when the Disqualify bit is set (alone or with Black)", () => {
      expect(isPenaltyFlagActive(telemetry({ SessionFlags: Flags.Disqualify }))).toBe(true);
      expect(isPenaltyFlagActive(telemetry({ SessionFlags: Flags.Black | Flags.Disqualify }))).toBe(true);
    });

    it("returns true when a penalty bit rides alongside unrelated bits (the captured #846 escalation)", () => {
      // SessionFlags 0x10050000 — StartHidden | Servicible | Black.
      expect(isPenaltyFlagActive(telemetry({ SessionFlags: 268763136 }))).toBe(true);
    });

    it("returns false for non-penalty flags (Furled is a warning, not a penalty)", () => {
      expect(isPenaltyFlagActive(telemetry({ SessionFlags: Flags.Furled }))).toBe(false);
      expect(isPenaltyFlagActive(telemetry({ SessionFlags: Flags.Green | Flags.Yellow }))).toBe(false);
      expect(isPenaltyFlagActive(telemetry({ SessionFlags: 0 }))).toBe(false);
    });

    it("returns false when SessionFlags is absent (don't punish missing data)", () => {
      expect(isPenaltyFlagActive(telemetry({}))).toBe(false);
    });

    it("returns false for null/undefined telemetry", () => {
      expect(isPenaltyFlagActive(null)).toBe(false);
      expect(isPenaltyFlagActive(undefined)).toBe(false);
    });
  });

  describe("isPostRace", () => {
    it("returns true for the post-racing states (Checkered / CoolDown)", () => {
      expect(isPostRace(telemetry({ SessionState: SessionState.Checkered }))).toBe(true);
      expect(isPostRace(telemetry({ SessionState: SessionState.CoolDown }))).toBe(true);
    });

    it("returns false for the pre-racing and racing states", () => {
      expect(isPostRace(telemetry({ SessionState: SessionState.Invalid }))).toBe(false);
      expect(isPostRace(telemetry({ SessionState: SessionState.GetInCar }))).toBe(false);
      expect(isPostRace(telemetry({ SessionState: SessionState.Warmup }))).toBe(false);
      expect(isPostRace(telemetry({ SessionState: SessionState.ParadeLaps }))).toBe(false);
      expect(isPostRace(telemetry({ SessionState: SessionState.Racing }))).toBe(false);
    });

    it("returns false when SessionState is absent (back-compat default)", () => {
      expect(isPostRace(telemetry({}))).toBe(false);
    });

    it("returns false for null/undefined telemetry", () => {
      expect(isPostRace(null)).toBe(false);
      expect(isPostRace(undefined)).toBe(false);
    });
  });

  describe("resolveReplayFrame (#1162)", () => {
    it("reads ReplayFrameNumEnd on a live tick — ReplayFrameNum is a constant 0 while driving", () => {
      expect(
        resolveReplayFrame(
          telemetry({ IsReplayPlaying: false, IsOnTrack: true, ReplayFrameNum: 0, ReplayFrameNumEnd: 30821 }),
        ),
      ).toBe(30821);
    });

    it("reads ReplayFrameNum in a replay — the absolute position over the recording", () => {
      expect(
        resolveReplayFrame(telemetry({ IsReplayPlaying: true, ReplayFrameNum: 55657, ReplayFrameNumEnd: 26000 })),
      ).toBe(55657);
    });

    it("still reads ReplayFrameNum in a paused replay (speed 0, IsReplayPlaying true)", () => {
      expect(
        resolveReplayFrame(
          telemetry({ IsReplayPlaying: true, ReplayPlaySpeed: 0, ReplayFrameNum: 44373, ReplayFrameNumEnd: 100 }),
        ),
      ).toBe(44373);
    });

    it("treats a missing IsReplayPlaying as live", () => {
      expect(resolveReplayFrame(telemetry({ ReplayFrameNum: 7, ReplayFrameNumEnd: 900 }))).toBe(900);
    });

    it("returns null when the field the mode needs is missing", () => {
      expect(resolveReplayFrame(telemetry({ IsReplayPlaying: false, ReplayFrameNum: 0 }))).toBeNull();
      expect(resolveReplayFrame(telemetry({ IsReplayPlaying: true, ReplayFrameNumEnd: 100 }))).toBeNull();
    });

    it("returns null when the field is not a finite number", () => {
      expect(resolveReplayFrame(telemetry({ IsReplayPlaying: true, ReplayFrameNum: Number.NaN }))).toBeNull();
      expect(resolveReplayFrame(telemetry({ ReplayFrameNumEnd: "30821" as unknown as number }))).toBeNull();
    });

    it("returns null for null/undefined telemetry", () => {
      expect(resolveReplayFrame(null)).toBeNull();
      expect(resolveReplayFrame(undefined)).toBeNull();
    });
  });

  describe("the debounced replay state (#1324)", () => {
    it("holds the replay for 1 s after the last replay tick — #1230's margin over the ~300 ms blip", () => {
      expect(REPLAY_EXIT_GRACE_MS).toBe(1_000);
    });

    it("starts live with nothing sighted", () => {
      expect(initialReplayState()).toMatchObject({ inReplay: false, frame: null, replaySeenAt: null });
    });

    describe("nextReplayState", () => {
      it("enters a replay at once, with the tick's ReplayFrameNum", () => {
        const state = run([[replayTick(500), 0]]);

        expect(state.inReplay).toBe(true);
        expect(state.frame).toBe(500);
      });

      it("stays in the replay while the flag has read false for 999 ms, and leaves at 1 000 ms", () => {
        const ticks: [TelemetryData, number][] = [[replayTick(500), 0]];

        for (let t = 10; t < 999; t += 10) ticks.push([liveTick(900), t]);

        const at999 = nextReplayState(run(ticks), liveTick(900), LIVE_SESSION, 999);
        const at1000 = nextReplayState(at999, liveTick(900), LIVE_SESSION, 1_000);

        expect(at999.inReplay).toBe(true);
        expect(at1000.inReplay).toBe(false);
      });

      it("holds the last replay frame through the grace and reads ReplayFrameNumEnd once live", () => {
        const inGrace = run([
          [replayTick(500), 0],
          [liveTick(900), 300],
        ]);
        const live = nextReplayState(inGrace, liveTick(901), LIVE_SESSION, 1_000);

        expect(inGrace.frame).toBe(500);
        expect(live).toMatchObject({ inReplay: false, frame: 901 });
      });

      it("runs the grace from the LAST replay tick, so a seek blip inside a longer replay never leaves", () => {
        const state = run([
          [replayTick(500), 0],
          [replayTick(560), 1_000],
          [liveTick(900), 1_999],
        ]);

        expect(state).toMatchObject({ inReplay: true, frame: 560 });
      });

      it("is always in a replay in a saved replay, whatever the flag reads", () => {
        const state = run([[liveTick(900), 5_000]], SAVED_REPLAY);

        expect(state.inReplay).toBe(true);
      });

      it("in a saved replay reads ReplayFrameNum past the grace, and the held frame inside it", () => {
        // Past the grace: no sighting at all, the tick's own ReplayFrameNum.
        // This branch is unverified against the sim (see replayStateAt).
        const pastGrace = run(
          [[telemetry({ IsReplayPlaying: false, ReplayFrameNum: 777, ReplayFrameNumEnd: 100 }), 5_000]],
          SAVED_REPLAY,
        );
        const inGrace = run(
          [
            [replayTick(500), 0],
            [telemetry({ IsReplayPlaying: false, ReplayFrameNum: 777, ReplayFrameNumEnd: 100 }), 300],
          ],
          SAVED_REPLAY,
        );

        expect(pastGrace.frame).toBe(777);
        expect(inGrace.frame).toBe(500);
      });

      it.each([null, undefined])(
        "keeps the saved-replay answer through a %s session-info read (an empty or unparsable YAML read), so one such tick cannot drop a paused saved replay",
        (missing) => {
          const saved = run([[liveTick(900), 5_000]], SAVED_REPLAY);
          const held = nextReplayState(saved, liveTick(900), missing, 5_010);
          // Live stays live too: a missing read never invents a saved replay.
          const live = nextReplayState(run([[liveTick(900), 0]]), liveTick(900), missing, 10);

          expect(held).toMatchObject({ inReplay: true, replayOnlySession: true });
          expect(live).toMatchObject({ inReplay: false, replayOnlySession: false });
        },
      );

      it("takes a session-info read without the field as live, and a reset clears the saved-replay answer", () => {
        const saved = run([[liveTick(900), 5_000]], SAVED_REPLAY);
        const noField = nextReplayState(saved, liveTick(900), { WeekendInfo: {} }, 5_010);
        const reset = nextReplayState(initialReplayState(), liveTick(900), null, 5_020);

        expect(noField).toMatchObject({ inReplay: false, replayOnlySession: false });
        expect(reset).toMatchObject({ inReplay: false, replayOnlySession: false });
      });

      it("reads a missing or non-finite frame as null without changing the answer", () => {
        const replay = run([[telemetry({ IsReplayPlaying: true, ReplayFrameNum: Number.NaN }), 0]]);
        const live = run([[telemetry({ IsReplayPlaying: false }), 0]]);

        expect(replay).toMatchObject({ inReplay: true, frame: null });
        expect(live).toMatchObject({ inReplay: false, frame: null });
      });

      it("drops the sighting once the replay is left, so a later entry starts a fresh grace", () => {
        const left = run([
          [replayTick(500), 0],
          [liveTick(900), 1_000],
        ]);
        const reentered = nextReplayState(left, replayTick(600), LIVE_SESSION, 1_010);

        expect(left.replaySeenAt).toBeNull();
        expect(reentered).toMatchObject({ inReplay: true, frame: 600, replaySeenAt: 1_010 });
      });
    });

    describe("replayStateAt", () => {
      it("sees the grace expire between ticks, at the caller's time", () => {
        const state = run([
          [replayTick(500), 0],
          [liveTick(900), 300],
        ]);

        expect(replayStateAt(state, 999)).toMatchObject({ inReplay: true, frame: 500 });
        expect(replayStateAt(state, 1_000)).toMatchObject({ inReplay: false, frame: 900 });
      });

      it("keeps a replay tick in the replay however late it is read", () => {
        const state = run([[replayTick(500), 0]]);

        expect(replayStateAt(state, 60_000)).toMatchObject({ inReplay: true, frame: 500 });
      });

      it("keeps a saved replay in the replay however late it is read", () => {
        const state = run([[liveTick(900), 0]], SAVED_REPLAY);

        expect(replayStateAt(state, 60_000).inReplay).toBe(true);
      });

      it("returns the same object when the answer has not changed", () => {
        const state = run([
          [replayTick(500), 0],
          [liveTick(900), 300],
        ]);

        expect(replayStateAt(state, 500)).toBe(state);
        expect(replayStateAt(state, 1_000)).not.toBe(state);
      });
    });

    describe("the cursor read (#1660)", () => {
      it("is the tick's frame on a replay tick", () => {
        expect(run([[replayTick(500), 0]])).toMatchObject({ frame: 500, cursorFrame: 500 });
        expect(run([[replayTick(500), 0]], SAVED_REPLAY)).toMatchObject({ frame: 500, cursorFrame: 500 });
      });

      it("is the held frame inside the grace, and none once it has run out, between ticks too", () => {
        const inGrace = run([
          [replayTick(500), 0],
          [liveTick(900), 300],
        ]);

        expect(inGrace).toMatchObject({ inReplay: true, frame: 500, cursorFrame: 500 });
        expect(replayStateAt(inGrace, 999)).toMatchObject({ cursorFrame: 500 });
        // The live edge is the frame from here on, never the cursor.
        expect(replayStateAt(inGrace, 1_000)).toMatchObject({ inReplay: false, frame: 900, cursorFrame: null });
      });

      it("is the held frame through a seek hold past the grace, and none past the hold and its grace", () => {
        let state = replaySeekHeld(run([[replayTick(500), 0]]), holding(5_000), 10);

        for (let t = 50; t <= 4_950; t += 50) state = nextReplayState(state, liveTick(900), LIVE_SESSION, t);

        expect(state).toMatchObject({ inReplay: true, frame: 500, cursorFrame: 500 });
        expect(replayStateAt(state, 5_999)).toMatchObject({ cursorFrame: 500 });
        expect(nextReplayState(state, liveTick(901), LIVE_SESSION, 6_000)).toMatchObject({
          inReplay: false,
          frame: 901,
          cursorFrame: null,
        });
      });

      it("is none in a saved replay past the grace whose tick reads mid-seek at frame 0", () => {
        const midSeek = telemetry({ IsReplayPlaying: false, ReplayFrameNum: 0, ReplayFrameNumEnd: 100 });
        const state = run(
          [
            [replayTick(500), 0],
            [midSeek, 300],
            [midSeek, 1_000],
          ],
          SAVED_REPLAY,
        );

        expect(state).toMatchObject({ inReplay: true, frame: 0, cursorFrame: null });
      });

      it("is never the live edge: a live session from the car has a frame and no cursor", () => {
        expect(run([[liveTick(900), 0]])).toMatchObject({ inReplay: false, frame: 900, cursorFrame: null });
        expect(initialReplayState().cursorFrame).toBeNull();
      });

      it("is cleared by replayLeftForLive, as the grace is, and the state it leaves is consistent", () => {
        const inGrace = run([
          [replayTick(500), 0],
          [liveTick(900), 300],
        ]);
        const left = replayLeftForLive(inGrace, 300);

        expect(left).toMatchObject({ inReplay: false, frame: 900, cursorFrame: null });
        expect(replayStateAt(left, 300)).toBe(left);
      });

      it("keeps the frame a tick still reading the replay shows after replayLeftForLive, as inReplay does", () => {
        const left = replayLeftForLive(run([[replayTick(500), 0]]), 0);

        expect(left).toMatchObject({ inReplay: true, frame: 500, cursorFrame: 500 });
        expect(replayStateAt(left, 0)).toBe(left);
      });
    });

    describe("replayLastShownAt (#1656)", () => {
      it("is null before any replay", () => {
        expect(replayLastShownAt(run([[liveTick(900), 0]]))).toBeNull();
      });

      it("is the last replay tick, through the grace", () => {
        const state = run([
          [replayTick(500), 0],
          [replayTick(510), 100],
          [liveTick(900), 400],
        ]);

        expect(replayLastShownAt(state)).toBe(100);
      });

      it("is the seek hold's capped end when it runs past the last sighting", () => {
        const sighted = run([[replayTick(500), 100]]);

        expect(replayLastShownAt(replaySeekHeld(sighted, holding(2_000), 100))).toBe(2_000);
        expect(replayLastShownAt(replaySeekHeld(sighted, holding(9_000, 3_000), 100))).toBe(3_100);
      });

      it("is the time of the plugin's own exit to live once the sighting is dropped for it", () => {
        expect(replayLastShownAt(replayLeftForLive(run([[replayTick(500), 0]]), 250))).toBe(250);
      });

      it("is null once the step that saw the grace run out has dropped the sighting", () => {
        const state = run([
          [replayTick(500), 0],
          [liveTick(900), REPLAY_EXIT_GRACE_MS + 10],
        ]);

        expect(state.inReplay).toBe(false);
        expect(replayLastShownAt(state)).toBeNull();
      });
    });

    describe("isReplayExitUnsettled (#1656)", () => {
      it("is true while only the grace holds the replay: a seek's blip or an exit, not yet told apart", () => {
        const state = run([
          [replayTick(500), 0],
          [liveTick(900), 300],
        ]);

        expect(isReplayExitUnsettled(state)).toBe(true);
        expect(isReplayExitUnsettled(replayStateAt(state, REPLAY_EXIT_GRACE_MS))).toBe(false);
      });

      it("is false on a replay tick and live", () => {
        expect(isReplayExitUnsettled(run([[replayTick(500), 0]]))).toBe(false);
        expect(isReplayExitUnsettled(run([[liveTick(900), 0]]))).toBe(false);
      });

      it("is false in a saved replay, which has no live to leave for", () => {
        const state = run(
          [
            [replayTick(500), 0],
            [liveTick(900), 300],
          ],
          SAVED_REPLAY,
        );

        expect(state.inReplay).toBe(true);
        expect(isReplayExitUnsettled(state)).toBe(false);
      });
    });

    describe("replayLeftForLive", () => {
      it("ends the grace at once outside a saved replay: the next false tick is the car", () => {
        const left = replayLeftForLive(run([[replayTick(500), 0]]), 0);
        const next = nextReplayState(left, liveTick(900), LIVE_SESSION, 50);

        expect(left.replaySeenAt).toBeNull();
        expect(next).toMatchObject({ inReplay: false, frame: 900 });
      });

      it("reads live at once when the exit lands inside a grace already running", () => {
        const inGrace = run([
          [replayTick(500), 0],
          [liveTick(900), 300],
        ]);
        const left = replayLeftForLive(inGrace, 300);

        expect(inGrace).toMatchObject({ inReplay: true, frame: 500 });
        expect(left).toMatchObject({ inReplay: false, frame: 900 });
      });

      it("does not record the replay ticks before iRacing applies the command, so no grace follows them", () => {
        const left = replayLeftForLive(run([[replayTick(500), 0]]), 0);
        const applying = nextReplayState(left, replayTick(500), LIVE_SESSION, 20);
        const live = nextReplayState(applying, liveTick(900), LIVE_SESSION, 40);

        expect(applying).toMatchObject({ inReplay: true, frame: 500, replaySeenAt: null });
        expect(live).toMatchObject({ inReplay: false, frame: 900, liveExitAt: null });
      });

      it("records replay ticks again once a live tick has been seen", () => {
        const left = replayLeftForLive(run([[replayTick(500), 0]]), 0);
        const live = nextReplayState(left, liveTick(900), LIVE_SESSION, 40);
        const reentered = nextReplayState(live, replayTick(600), LIVE_SESSION, 60);
        const blip = nextReplayState(reentered, liveTick(900), LIVE_SESSION, 300);

        expect(blip).toMatchObject({ inReplay: true, frame: 600 });
      });

      it("lapses after the grace when iRacing ignored the command, so the next seek's blip keeps its grace", () => {
        const left = replayLeftForLive(run([[replayTick(500), 0]]), 0);
        const ignored = nextReplayState(left, replayTick(500), LIVE_SESSION, 1_000);
        const blip = nextReplayState(ignored, liveTick(900), LIVE_SESSION, 1_300);

        expect(ignored).toMatchObject({ liveExitAt: null, replaySeenAt: 1_000 });
        expect(blip).toMatchObject({ inReplay: true, frame: 500 });
      });

      it("does nothing in a saved replay, where goToEnd only seeks to the end of the file", () => {
        const state = run([[replayTick(500), 0]], SAVED_REPLAY);

        expect(replayLeftForLive(state, 0)).toBe(state);
      });

      it("clears a seek hold, so the jump to live is not held as a seek (#1429)", () => {
        const held = replaySeekHeld(run([[replayTick(500), 0]]), holding(60_000), 10);
        const left = replayLeftForLive(held, 20);
        const next = nextReplayState(left, liveTick(900), LIVE_SESSION, 50);

        expect(left.seekHeldUntil).toBeNull();
        expect(next).toMatchObject({ inReplay: false, frame: 900 });
      });
    });

    // A seek of the plugin's own reads as the car until the cursor lands: a
    // long jump outlasts the grace, and a sustained spin leaves the flag true
    // only in windows of a tick or two (#1429).
    describe("replaySeekHeld (#1429)", () => {
      /** The ticks of a seek under way, every 50 ms from `fromMs` to `toMs` inclusive, over `state`. */
      function seeking(state: ReplayState, fromMs: number, toMs: number, sessionInfo: unknown = LIVE_SESSION) {
        let next = state;

        for (let t = fromMs; t <= toMs; t += 50) next = nextReplayState(next, liveTick(900), sessionInfo, t);

        return next;
      }

      it("holds the replay and its last frame past the grace while the hold stands", () => {
        const held = replaySeekHeld(run([[replayTick(500), 0]]), holding(5_000), 10);
        const midSeek = seeking(held, 50, 4_950);

        expect(midSeek).toMatchObject({ inReplay: true, frame: 500, replaySeenAt: 0 });
        expect(replayStateAt(midSeek, 4_999)).toMatchObject({ inReplay: true, frame: 500 });
      });

      it("restarts the grace from the hold's end when it lapses", () => {
        const midSeek = seeking(replaySeekHeld(run([[replayTick(500), 0]]), holding(5_000), 10), 50, 5_950);
        const left = nextReplayState(midSeek, liveTick(901), LIVE_SESSION, 6_000);

        expect(midSeek).toMatchObject({ inReplay: true, frame: 500 });
        expect(replayStateAt(midSeek, 5_999)).toMatchObject({ inReplay: true, frame: 500 });
        expect(left).toMatchObject({ inReplay: false, frame: 901, replaySeenAt: null, seekHeldUntil: null });
      });

      it("never makes the car read as a replay: with no sighting it is inert", () => {
        const fromCar = replaySeekHeld(run([[liveTick(900), 0]]), holding(5_000), 10);
        const later = seeking(fromCar, 50, 2_000);

        expect(fromCar).toMatchObject({ inReplay: false, frame: 900 });
        expect(later).toMatchObject({ inReplay: false, frame: 900 });
      });

      it("extends the first replay tick of a jump sent from the car, which the hold outlived the live ticks for", () => {
        const fromCar = seeking(replaySeekHeld(run([[liveTick(900), 0]]), holding(5_000), 10), 50, 300);
        const entered = nextReplayState(fromCar, replayTick(500), LIVE_SESSION, 350);
        const midSeek = seeking(entered, 400, 3_000);

        expect(fromCar.seekHeldUntil).toBe(5_000);
        expect(midSeek).toMatchObject({ inReplay: true, frame: 500 });
      });

      it("records the replay ticks a spin shows in its windows, so the frame held is the latest", () => {
        const held = replaySeekHeld(run([[replayTick(500), 0]]), holding(60_000), 10);
        const spun = nextReplayState(seeking(held, 50, 2_000), replayTick(4_500), LIVE_SESSION, 2_050);
        const after = seeking(spun, 2_100, 4_000);

        expect(after).toMatchObject({ inReplay: true, frame: 4_500, replaySeenAt: 2_050 });
      });

      it.each([
        ["null", null],
        ["a time not after the call", 3_000],
      ])("releases a standing hold for %s, and the grace restarts from the release", (_label, untilMs) => {
        const midSeek = seeking(replaySeekHeld(run([[replayTick(500), 0]]), holding(60_000), 10), 50, 3_000);
        const released = replaySeekHeld(midSeek, untilMs === null ? null : holding(untilMs), 3_000);

        expect(released.seekHeldUntil).toBe(3_000);
        expect(replayStateAt(released, 3_999)).toMatchObject({ inReplay: true, frame: 500 });
        expect(nextReplayState(released, liveTick(901), LIVE_SESSION, 4_000)).toMatchObject({
          inReplay: false,
          frame: 901,
        });
      });

      it("hands over from the hold to the ticks: a landing read after the release is the replay at once", () => {
        const midSeek = seeking(replaySeekHeld(run([[replayTick(500), 0]]), holding(60_000), 10), 50, 3_000);
        const landed = nextReplayState(replaySeekHeld(midSeek, null, 3_010), replayTick(90_000), LIVE_SESSION, 3_050);

        expect(landed).toMatchObject({ inReplay: true, frame: 90_000, replaySeenAt: 3_050 });
      });

      it("moves a standing hold to a later time, and shortens it to an earlier one still to come", () => {
        const held = replaySeekHeld(
          run([
            [replayTick(500), 0],
            [liveTick(900), 50],
          ]),
          holding(3_000),
          10,
        );
        const longer = replaySeekHeld(held, holding(8_000), 100);
        const shorter = replaySeekHeld(longer, holding(2_000), 200);

        expect(longer.seekHeldUntil).toBe(8_000);
        expect(shorter.seekHeldUntil).toBe(2_000);
        expect(replayStateAt(shorter, 2_999).inReplay).toBe(true);
        expect(replayStateAt(shorter, 3_000).inReplay).toBe(false);
      });

      it("changes nothing on a release with no hold standing", () => {
        const state = run([
          [replayTick(500), 0],
          [liveTick(900), 300],
        ]);
        const lapsed = replaySeekHeld(
          run([
            [replayTick(500), 0],
            [liveTick(900), 50],
          ]),
          holding(1_000),
          10,
        );

        expect(replaySeekHeld(state, null, 400)).toBe(state);
        expect(replaySeekHeld(lapsed, null, 1_500).seekHeldUntil).toBe(1_000);
        expect(replayStateAt(replaySeekHeld(lapsed, null, 1_500), 2_000).inReplay).toBe(false);
      });

      it("leaves a saved replay in the replay throughout, holding its frame through the seek and the grace after", () => {
        const midSeek = seeking(
          replaySeekHeld(run([[replayTick(500), 0]], SAVED_REPLAY), holding(5_000), 10),
          50,
          4_950,
          SAVED_REPLAY,
        );
        const past = nextReplayState(
          midSeek,
          telemetry({ IsReplayPlaying: false, ReplayFrameNum: 777, ReplayFrameNumEnd: 100 }),
          SAVED_REPLAY,
          6_000,
        );

        expect(midSeek).toMatchObject({ inReplay: true, frame: 500 });
        expect(past).toMatchObject({ inReplay: true, frame: 777 });
      });

      describe("the cap past the last sighting", () => {
        it("ends the hold the cap past the last sighting however late it asks, and a full grace follows that end", () => {
          // The grace after the hold is not capped: it renews nothing, so the replay holds the cap plus the grace.
          const midSeek = seeking(replaySeekHeld(run([[replayTick(500), 0]]), holding(60_000, 3_000), 10), 50, 3_950);

          expect(midSeek).toMatchObject({ inReplay: true, frame: 500 });
          expect(replayStateAt(midSeek, 3_999).inReplay).toBe(true);
          expect(nextReplayState(midSeek, liveTick(901), LIVE_SESSION, 4_000)).toMatchObject({
            inReplay: false,
            frame: 901,
            seekHeldUntil: null,
            seekHoldMaxPastSightingMs: null,
          });
        });

        it("stops moves sent from the car from renewing it: a later hold over a stale sighting adds nothing", () => {
          // In the replay at 0, then the car; each second the held state lets another move out, whose hold asks for more.
          let state = replaySeekHeld(run([[replayTick(500), 0]]), holding(3_010, 3_000), 10);
          const taken: number[] = [];

          for (let t = 1_000; t <= 8_000; t += 1_000) {
            state = seeking(state, t - 950, t);

            if (state.inReplay) {
              taken.push(t);
              state = replaySeekHeld(state, holding(t + 3_000, 3_000), t);
            }
          }

          // Taken until the cap past the sighting at 0 and the grace after it, 4 s, and never again.
          expect(taken).toEqual([1_000, 2_000, 3_000]);
          expect(state).toMatchObject({ inReplay: false, replaySeenAt: null });
        });

        it("re-anchors on each new sighting, so a hold with replay ticks in it runs to its own end and its grace", () => {
          const held = replaySeekHeld(run([[replayTick(500), 0]]), holding(8_000, 3_000), 10);
          const spun = [2_000, 4_000, 6_000].reduce(
            (state, t) => nextReplayState(seeking(state, t - 1_950, t - 50), replayTick(t), LIVE_SESSION, t),
            held,
          );
          const after = seeking(spun, 6_050, 8_950);

          expect(after).toMatchObject({ inReplay: true, frame: 6_000 });
          expect(nextReplayState(after, liveTick(901), LIVE_SESSION, 9_000).inReplay).toBe(false);
        });

        it("a release after the capped end leaves nothing a later sighting could revive", () => {
          // Held to 60 s, capped at 3 s past the sighting at 0; released at 3 500, inside the grace after the cap.
          const released = replaySeekHeld(
            seeking(replaySeekHeld(run([[replayTick(500), 0]]), holding(60_000, 3_000), 10), 50, 3_450),
            null,
            3_500,
          );
          const landed = nextReplayState(released, replayTick(9_000), LIVE_SESSION, 3_550);

          // The landing tick re-anchors the cap; the hold must not stand again over it.
          expect(released.seekHeldUntil).toBe(3_500);
          expect(replayStateAt(landed, 4_549).inReplay).toBe(true);
          expect(nextReplayState(landed, liveTick(901), LIVE_SESSION, 4_550).inReplay).toBe(false);
        });

        it("caps a hold set from the car from the first sighting it extends", () => {
          const fromCar = seeking(replaySeekHeld(run([[liveTick(900), 0]]), holding(60_000, 3_000), 10), 50, 300);
          const entered = nextReplayState(fromCar, replayTick(500), LIVE_SESSION, 350);

          // Capped at 350 + 3 000, then the grace.
          expect(replayStateAt(seeking(entered, 400, 4_300), 4_349).inReplay).toBe(true);
          expect(nextReplayState(seeking(entered, 400, 4_300), liveTick(901), LIVE_SESSION, 4_350).inReplay).toBe(
            false,
          );
        });
      });
    });
  });
});

describe("the pause rule (#1759)", () => {
  const read = (sessionTick: number): TelemetryData => telemetry({ SessionTick: sessionTick });

  /**
   * Steps the rule over `reads`, each a `[read, nowMs]` pair read in the live
   * view, or `[read, nowMs, false]` for one read out of it, from the initial
   * state.
   */
  function stepAll(
    reads: Array<[TelemetryData | null, number, boolean?]>,
    from: PauseState = initialPauseState(),
  ): PauseState {
    return reads.reduce((state, [t, nowMs, live = true]) => nextPauseState(state, t, nowMs, live), from);
  }

  it("is half a second, beside the replay exit grace", () => {
    expect(SIM_PAUSE_THRESHOLD_MS).toBe(500);
  });

  it("starts running with nothing read", () => {
    expect(initialPauseState()).toEqual({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null });
  });

  it("an advance keeps it running, and stamps the advance", () => {
    const state = stepAll([
      [read(1), 0],
      [read(2), 400],
      [read(3), 800],
      [read(4), 1200],
    ]);

    expect(state).toEqual({ paused: false, sinceMs: null, lastTick: 4, lastAdvanceAt: 1200 });
  });

  it("no advance for 499 ms keeps it running, and 500 ms makes it paused", () => {
    const at499 = stepAll([
      [read(1), 1000],
      [read(1), 1499],
    ]);
    expect(at499.paused).toBe(false);

    const at500 = nextPauseState(at499, read(1), 1500, true);
    expect(at500).toEqual({ paused: true, sinceMs: 1500, lastTick: 1, lastAdvanceAt: 1000 });
  });

  it("counts null reads as no advance", () => {
    const state = stepAll([
      [read(1), 0],
      [null, 100],
      [null, 499],
    ]);
    expect(state.paused).toBe(false);

    expect(nextPauseState(state, null, 500, true)).toMatchObject({ paused: true, sinceMs: 500, lastAdvanceAt: 0 });
  });

  it("takes a SessionTick that goes backwards for an advance: a session change may restart the counter", () => {
    const state = stepAll([
      [read(5000), 0],
      [read(5000), 400],
      [read(3), 450],
      [read(3), 900],
    ]);

    expect(state).toMatchObject({ paused: false, lastTick: 3, lastAdvanceAt: 450 });
  });

  it("never pauses on reads without the field, null reads among them", () => {
    const noField = telemetry({ Speed: 10 });
    const state = stepAll([
      [noField, 0],
      [noField, 1000],
      [null, 2000],
      [noField, 5000],
    ]);

    expect(state).toEqual({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null });
  });

  it("takes a non-numeric SessionTick as no field", () => {
    const state = stepAll([
      [read(1), 0],
      [telemetry({ SessionTick: Number.NaN }), 100],
      [telemetry({ SessionTick: Number.NaN }), 1000],
    ]);

    expect(state).toMatchObject({ paused: false, lastTick: null, lastAdvanceAt: null });
  });

  it("a read without the field ends a pause, and the next read with it is an advance", () => {
    const paused = stepAll([
      [read(1), 0],
      [read(1), 600],
    ]);
    expect(paused.paused).toBe(true);

    const off = nextPauseState(paused, telemetry({ Speed: 10 }), 700, true);
    expect(off).toEqual({ paused: false, sinceMs: 700, lastTick: null, lastAdvanceAt: null });

    // The field back with the tick the pause read: an advance, since nothing was seen since.
    expect(nextPauseState(off, read(1), 800, true)).toMatchObject({ paused: false, lastTick: 1, lastAdvanceAt: 800 });
  });

  it("takes the first read after a connect for an advance, so a sim paused at the connect reads paused half a second later", () => {
    // A connect starts from the initial state (the reset), whatever tick the sim stands at.
    const first = nextPauseState(initialPauseState(), read(7777), 10_000, true);
    expect(first).toMatchObject({ paused: false, lastTick: 7777, lastAdvanceAt: 10_000 });

    expect(nextPauseState(first, read(7777), 10_499, true).paused).toBe(false);
    expect(nextPauseState(first, read(7777), 10_500, true).paused).toBe(true);
  });

  it("never pauses before a first read with the field, however long the null reads run", () => {
    expect(
      stepAll([
        [null, 0],
        [null, 5000],
      ]),
    ).toEqual(initialPauseState());
  });

  it("does not pause on a poll that comes 2 s late with an advanced read: a stall of the plugin's own thread", () => {
    const before = stepAll([
      [read(1), 0],
      [read(2), 10],
    ]);

    const late = nextPauseState(before, read(122), 2010, true);

    expect(late).toMatchObject({ paused: false, lastTick: 122, lastAdvanceAt: 2010 });
  });

  it("resumes on the first advance, stamped with that poll", () => {
    const paused = stepAll([
      [read(1), 0],
      [read(1), 600],
      [null, 5000],
    ]);
    expect(paused).toMatchObject({ paused: true, sinceMs: 600 });

    expect(nextPauseState(paused, read(2), 5010, true)).toEqual({
      paused: false,
      sinceMs: 5010,
      lastTick: 2,
      lastAdvanceAt: 5010,
    });
  });

  it("returns the same object when nothing changed", () => {
    const state = stepAll([[read(1), 0]]);

    expect(nextPauseState(state, read(1), 100, true)).toBe(state);
    expect(nextPauseState(state, null, 100, true)).toBe(state);
  });

  // Amended 2026-11-30: a load stall in the garage view read as a pause and
  // cut a fresh connect's radio check. The rule decides only in the live view.
  describe("out of the live view", () => {
    /** One read every 100 ms from `fromMs` up to and including `toMs`, all of `t`. */
    const every100 = (t: TelemetryData | null, fromMs: number, toMs: number, live: boolean) =>
      Array.from({ length: (toMs - fromMs) / 100 + 1 }, (_, i): [TelemetryData | null, number, boolean] => [
        t,
        fromMs + i * 100,
        live,
      ]);

    it("never pauses, however long SessionTick stands still", () => {
      const state = stepAll([[read(1), 0], ...every100(read(1), 100, 5000, false)]);

      expect(state.paused).toBe(false);
    });

    it("never pauses on null reads either", () => {
      const state = stepAll([[read(1), 0, false], ...every100(null, 100, 5000, false)]);

      expect(state.paused).toBe(false);
    });

    it("turns the rule off, as before a connect's first read: nothing read, nothing to measure from", () => {
      const state = stepAll([
        [read(1), 0],
        [read(1), 300, false],
      ]);

      expect(state).toEqual({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null });
    });

    it("counts a stall begun outside and still running after the return from the return: paused only 500 ms after it", () => {
      // Out of the car at tick 1 from 0 ms, the clock frozen throughout; back in the live view at 1000 ms.
      const back = stepAll([[read(1), 0], ...every100(read(1), 100, 900, false), [read(1), 1000]]);
      expect(back).toEqual({ paused: false, sinceMs: null, lastTick: 1, lastAdvanceAt: 1000 });

      expect(nextPauseState(back, read(1), 1499, true).paused).toBe(false);
      expect(nextPauseState(back, read(1), 1500, true)).toEqual({
        paused: true,
        sinceMs: 1500,
        lastTick: 1,
        lastAdvanceAt: 1000,
      });
    });

    it("needs a read with the field after the return, as after a connect: null reads alone never pause", () => {
      const state = stepAll([[read(1), 0, false], ...every100(null, 100, 5000, true)]);

      expect(state.paused).toBe(false);
    });

    it("ends a pause on the first poll out of the live view, stamped with that poll", () => {
      const paused = stepAll([
        [read(1), 0],
        [read(1), 600],
      ]);
      expect(paused.paused).toBe(true);

      expect(nextPauseState(paused, read(1), 700, false)).toEqual({
        paused: false,
        sinceMs: 700,
        lastTick: null,
        lastAdvanceAt: null,
      });
    });

    it("ends a pause on a null read out of the live view too", () => {
      const paused = stepAll([
        [read(1), 0],
        [read(1), 600],
      ]);

      expect(nextPauseState(paused, null, 700, false)).toMatchObject({ paused: false, sinceMs: 700 });
    });

    it("returns the same object for every poll out of the live view after the first", () => {
      const off = stepAll([
        [read(1), 0],
        [read(1), 100, false],
      ]);

      expect(nextPauseState(off, read(1), 200, false)).toBe(off);
      expect(nextPauseState(off, null, 300, false)).toBe(off);
    });
  });

  describe("pauseReadNoted, a read made off the poll", () => {
    it("records an advance without deciding anything, so the next poll measures from it", () => {
      const running = stepAll([[read(1), 0]]);
      const noted = pauseReadNoted(running, read(2), 450, true);

      expect(noted).toEqual({ paused: false, sinceMs: null, lastTick: 2, lastAdvanceAt: 450 });
      // The poll reads null (the buffer went to the off-poll read): no pause at 500 ms from the first tick.
      expect(nextPauseState(noted, null, 600, true).paused).toBe(false);
    });

    it("leaves a pause standing, for the next poll to end and tell", () => {
      const paused = stepAll([
        [read(1), 0],
        [read(1), 600],
      ]);
      const noted = pauseReadNoted(paused, read(2), 700, true);

      expect(noted).toMatchObject({ paused: true, sinceMs: 600, lastTick: 2, lastAdvanceAt: 700 });
      expect(nextPauseState(noted, null, 710, true)).toMatchObject({ paused: false, sinceMs: 710 });
    });

    it("changes nothing for a null read or a repeated tick", () => {
      const state = stepAll([[read(1), 0]]);

      expect(pauseReadNoted(state, null, 100, true)).toBe(state);
      expect(pauseReadNoted(state, null, 100, false)).toBe(state);
      expect(pauseReadNoted(state, read(1), 100, true)).toBe(state);
    });

    it("turns the rule off for a read out of the live view, so null polls in a view still live decide no pause", () => {
      // The garage's first read went to the off-poll read; the load stalls the clock.
      const running = stepAll([[read(1), 0]]);
      const noted = pauseReadNoted(running, read(2), 100, false);

      expect(noted).toEqual({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null });
      expect(nextPauseState(noted, null, 1000, true).paused).toBe(false);
      // The next live advance turns it back on.
      expect(nextPauseState(nextPauseState(noted, read(3), 1100, true), read(3), 1600, true).paused).toBe(true);
    });

    it("leaves a standing pause to the next poll when a read out of the live view turns the rule off", () => {
      const paused = stepAll([
        [read(1), 0],
        [read(1), 600],
      ]);
      const noted = pauseReadNoted(paused, read(1), 700, false);

      expect(noted).toEqual({ paused: true, sinceMs: 600, lastTick: null, lastAdvanceAt: null });
      expect(nextPauseState(noted, null, 710, true)).toMatchObject({ paused: false, sinceMs: 710 });
    });

    it("returns the same object for a read out of the live view while the rule is already off", () => {
      const off = initialPauseState();

      expect(pauseReadNoted(off, read(5), 100, false)).toBe(off);
    });

    it("turns the rule off for a read without the field", () => {
      const state = stepAll([[read(1), 0]]);

      expect(pauseReadNoted(state, telemetry({ Speed: 1 }), 100, true)).toMatchObject({
        lastTick: null,
        lastAdvanceAt: null,
      });
    });
  });
});
