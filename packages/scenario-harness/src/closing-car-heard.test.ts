/**
 * When the driver of a car that stays around is HEARD to be introduced (issue
 * #2164): the car's distance goes through the real translator, engine and
 * voice (`heard-rig.test-util.ts`), so the two distances are checked where
 * the driver meets them and not only in the measurement and the offer.
 */
import { SessionState, TrkLoc } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { useHeardRig } from "./heard-rig.test-util.js";

/** The `race` session preset's player and the car the test moves: a B license, 4.10. */
const PLAYER = 7;
const RIVAL = 5;

const LAP_S = 100;
const STEP_S = 0.25;

/** The clip every introduction starts its rating with, whichever side the car is on. */
const INTRODUCTION = "safety-rating/41";

describe("how often a closing car is introduced (issue #2164)", () => {
  const { boot, apply, heardAndCleared } = useHeardRig([]);

  /** Moves the rival from its gap behind the player to each next one, at half a second a second. */
  function drive() {
    let time = 100;
    let gap = 10;

    const tick = (): void => {
      const player = 5.5 + time / LAP_S;
      const pos: number[] = Array.from({ length: PLAYER + 1 }, () => -1);

      pos[PLAYER] = player;
      pos[RIVAL] = player - gap / LAP_S;

      apply([
        {
          patch: {
            SessionTime: time,
            SessionNum: 0,
            SessionState: SessionState.Racing,
            SessionFlags: 0,
            SessionLapsRemainEx: 20,
            SessionTimeRemain: 1800,
            IsOnTrack: true,
            OnPitRoad: false,
            PlayerCarInPitStall: false,
            PlayerTrackSurface: TrkLoc.OnTrack,
            Speed: 50,
            Lap: Math.floor(player) + 1,
            LapCompleted: Math.floor(player),
            LapDistPct: player % 1,
            CarIdxLapCompleted: pos.map((p) => Math.floor(p)),
            CarIdxLapDistPct: pos.map((p) => (p < 0 ? -1 : p % 1)),
            CarIdxTrackSurface: pos.map((p) => (p < 0 ? TrkLoc.NotInWorld : TrkLoc.OnTrack)),
            CarIdxOnPitRoad: pos.map(() => false),
            CarIdxClass: pos.map(() => 0),
          },
          tick: true,
          holdMs: STEP_S * 1000,
        },
      ]);
      time += STEP_S;
    };

    /** The introductions heard while the gap goes to `to` and stays there for `holdS`. */
    return (to: number, holdS = 0): number => {
      while (gap !== to) {
        gap += Math.sign(to - gap) * Math.min(STEP_S / 2, Math.abs(to - gap));
        tick();
      }

      for (let s = 0; s < holdS; s += STEP_S) tick();

      return heardAndCleared().filter((clip) => clip === INTRODUCTION).length;
    };
  }

  it("is once while the car stays within thirty seconds, and again at four seconds after that", () => {
    boot("race", { ticking: false });

    const introductionsUntil = drive();

    // The car is also the next one in class, so the briefing (#1117) tells its
    // ratings first, and the closing car call leaves them out.
    expect(introductionsUntil(4.5, 20)).toBe(1);
    expect(introductionsUntil(3.5, 20)).toBe(0);
    expect(introductionsUntil(28, 10)).toBe(0);
    expect(introductionsUntil(1.5, 40)).toBe(0);
    expect(introductionsUntil(33, 10)).toBe(0);
    expect(introductionsUntil(4.5, 20)).toBe(0);
    expect(introductionsUntil(3.5, 20)).toBe(1);
  });
});
