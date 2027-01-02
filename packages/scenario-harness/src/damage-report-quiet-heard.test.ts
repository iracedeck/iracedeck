/**
 * What is HEARD around a Damage Report key press (issue #1996), through the
 * harness's whole stack (`heard-rig.test-util.ts`): only the spotter's car
 * calls for five seconds, and then what waited.
 */
import { SPOTTER_REPORT_QUIET_MS } from "@iracedeck/audio-scenarios";
import { AudioChannel } from "@iracedeck/audio-service";
import { CarLeftRight, TrkLoc } from "@iracedeck/iracing-sdk";
import { describe, expect, it, vi } from "vitest";

import { type ClipDurations, useHeardRig } from "./heard-rig.test-util.js";
import { SCENARIO_SHORTCUTS, type ScenarioShortcut } from "./scenario-shortcuts.js";

const CLIP_MS: ClipDurations = [
  [/\/opponent-pit\//, 1500],
  [/\/flags\//, 1500],
  [/\/damage\//, 1500],
  [/\/spotter\//, 600],
];

const YELLOW = "flags/yellow-local";

const radar = (carLeftRight: CarLeftRight) => ({
  patch: {
    IsOnTrack: true,
    OnPitRoad: false,
    PlayerTrackSurface: TrkLoc.OnTrack,
    Speed: 40,
    CarLeftRight: carLeftRight,
  },
  tick: true,
});

const shortcutById = (id: string): ScenarioShortcut => SCENARIO_SHORTCUTS.find((s) => s.id === id)!;

describe("the engineer during a Damage Report (issue #1996)", () => {
  const { apply, boot, heard, heardAndCleared, openQuietWindow, playingOn, press, publish } = useHeardRig(CLIP_MS);

  it("a flag raised meanwhile waits, and a car alongside is called at once", () => {
    boot("race");
    openQuietWindow();
    publish("flag.yellow.raised", { scope: "local" });
    apply([radar(CarLeftRight.CarLeft)]);
    vi.advanceTimersByTime(1000);
    expect(heard()).toEqual(["spotter/car-left"]);

    apply([radar(CarLeftRight.Clear)]);
    vi.advanceTimersByTime(SPOTTER_REPORT_QUIET_MS - 1000 - 1);
    expect(heard()).not.toContain(YELLOW);

    vi.advanceTimersByTime(3000);
    expect(heardAndCleared().filter((clip) => clip === YELLOW)).toHaveLength(1);
  });

  it("stops the line being said at once, and says it again afterwards", () => {
    boot("race");
    publish("flag.yellow.raised", { scope: "local" });
    vi.advanceTimersByTime(700);
    expect(playingOn(AudioChannel.Voice)).toBe(true);

    openQuietWindow();
    expect(playingOn(AudioChannel.Voice)).toBe(false);
    vi.advanceTimersByTime(SPOTTER_REPORT_QUIET_MS - 1);
    expect(heard()).toEqual([YELLOW]);

    vi.advanceTimersByTime(3000);
    expect(heardAndCleared()).toEqual([YELLOW, YELLOW]);
  });

  it("the engineer's own damage line is over with the press, said halfway or still waiting", () => {
    boot("race");
    // The repair light first, which the line checks before it speaks.
    apply(shortcutById("damage-repair-needed").telemetrySequence);
    publish("damage.repairNeeded.raised", {});
    vi.advanceTimersByTime(700);
    openQuietWindow();
    vi.advanceTimersByTime(SPOTTER_REPORT_QUIET_MS + 3000);
    expect(heardAndCleared()).toEqual(["damage/repair-needed"]);

    publish("flag.yellow.raised", { scope: "local" });
    publish("damage.repairNeeded.raised", {});
    vi.advanceTimersByTime(700);
    openQuietWindow();
    vi.advanceTimersByTime(SPOTTER_REPORT_QUIET_MS + 3000);
    expect(heardAndCleared()).toEqual([YELLOW, YELLOW]);
  });

  it("the harness button does the same", () => {
    boot("race");
    publish("flag.yellow.raised", { scope: "local" });
    vi.advanceTimersByTime(700);
    press("damage-report-quiet");

    expect(heardAndCleared()).toEqual([YELLOW, YELLOW]);
  });
});
