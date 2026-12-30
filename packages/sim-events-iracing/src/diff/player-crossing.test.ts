/**
 * Unit tests for the player's crossing under the checkered flag (issue #2122):
 * the flag is judged on the tick the car crosses, whichever tick
 * `LapCompleted` steps on.
 */
import { Flags, type TelemetryData } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { createPlayerCrossingState } from "../state.js";
import { stepPlayerCrossing } from "./player-crossing.js";

/** One tick: the player's line reading, the lap count, and whether the checkered flies. */
type Step = readonly [progress: number | null, lapCompleted: number, checkered: boolean];

/** Run the ticks and return the last one's answer. */
function run(...steps: readonly Step[]): boolean {
  const slice = createPlayerCrossingState();
  let answer = false;

  for (const [progress, lapCompleted, checkered] of steps) {
    answer = stepPlayerCrossing(
      slice,
      { LapCompleted: lapCompleted, SessionFlags: checkered ? Flags.Checkered : 0 } as unknown as TelemetryData,
      progress,
    );
  }

  return answer;
}

describe("stepPlayerCrossing (issue #2122)", () => {
  it("is not under a flag that comes out on the crossing tick, though the count steps a tick later", () => {
    expect(run([4.999, 4, false], [5.0005, 4, true], [5.001, 5, true])).toBe(false);
  });

  it("is not under a flag that comes out between the crossing and a late count", () => {
    expect(run([4.999, 4, false], [5.0005, 4, false], [5.001, 4, true], [5.0015, 5, true])).toBe(false);
  });

  it("is under a flag that flew on the tick before the crossing, with a late count", () => {
    expect(run([4.998, 4, false], [4.999, 4, true], [5.0005, 4, true], [5.001, 5, true])).toBe(true);
  });

  it("judges the count's own tick when it steps with the crossing", () => {
    expect(run([4.999, 4, false], [5.0005, 5, true])).toBe(false);
    expect(run([4.998, 4, false], [4.999, 4, true], [5.0005, 5, true])).toBe(true);
  });

  it("judges the count's own tick when it steps ahead of the crossing", () => {
    expect(run([4.998, 4, false], [4.999, 5, true])).toBe(false);
    expect(run([4.997, 4, false], [4.998, 4, true], [4.999, 5, true])).toBe(true);
  });

  it("judges the count's own tick without a line reading", () => {
    expect(run([null, 4, false], [null, 5, true])).toBe(false);
    expect(run([null, 4, false], [null, 4, true], [null, 5, true])).toBe(true);
  });

  it("takes a first reading as no crossing", () => {
    // Connected on lap 5: the next crossing is judged on its own.
    expect(run([5.4, 5, false], [5.999, 5, true], [6.0005, 5, true], [6.001, 6, true])).toBe(true);
    // Connected between a crossing and its count: the count's own tick is judged.
    expect(run([5.4, 4, false], [5.5, 4, true], [5.6, 5, true])).toBe(true);
  });
});
