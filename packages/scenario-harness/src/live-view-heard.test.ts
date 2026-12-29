/**
 * What the two "Live View" buttons are HEARD to do (issue #1759).
 *
 * Leaving the live view (a replay opened, the driver out of the car) empties
 * the Voice bus of what was waiting, except a finished result. Both buttons
 * play a best lap with a second line queued behind it, then leave the live
 * view while the lap time plays. What reaches the bus is the same shape for
 * both, and the drop is the scenario engine's decision on the translator's
 * `sim.liveViewChanged`, so this runs the harness's whole stack
 * (`heard-rig.test-util.ts`) and asserts the clips handed to the device.
 */
import { selectableDriverNames } from "@iracedeck/audio-scenarios";
import { describe, expect, it } from "vitest";

import { getAudioAssetsManifest } from "./bootstrap-settings.js";
import { type ClipDurations, shortcutOf, useHeardRig } from "./heard-rig.test-util.js";
import { LIVE_VIEW_LISTEN_MS } from "./scenario-shortcuts.js";

const DROPS_QUEUED = "live-view-exit-drops-queued";
const KEEPS_RESULT = "live-view-exit-keeps-race-result";

/**
 * Each pool held for about the longest take in it, so the queued line is still
 * waiting when the button leaves the live view, and the listen covers both
 * lines. The best-lap readout is several clips (an intro and the time's
 * parts); the queued lines are one or two.
 */
const CLIP_MS: ClipDurations = [
  [/\/lap-time-/, 900],
  [/\/opponent-pit\//, 1600],
  [/\/race-end/, 2500],
  [/\/names\//, 700],
  [/\/position-number\//, 700],
];

/** The best lap both buttons play first: "That was your best lap yet. One twenty three point four five six." */
const LAP_TIME = ["lap-time-intro/best-lap-yet", "lap-time-clock/1m23", "lap-time-thousandths/456"];

describe('what the "Live View" buttons are heard to do (issue #1759)', () => {
  const { boot, apply, press, publish, heard } = useHeardRig(CLIP_MS);

  it("Queued line dropped on leaving the car: the lap time plays whole, and the pit call queued behind it never plays", () => {
    boot("race");
    press(DROPS_QUEUED);

    expect(heard()).toEqual(LAP_TIME);
  });

  it("control: the same two lines with the live view kept play one after the other — the exit is what drops the second", () => {
    const shortcut = shortcutOf(DROPS_QUEUED);

    boot("race");
    apply(shortcut.telemetrySequence);

    for (const preceding of shortcut.precedingEvents ?? []) publish(preceding.event, preceding.data);

    if (shortcut.event !== undefined) publish(shortcut.event, shortcut.data);

    // The button's own listen, with the live view kept.
    apply([{ patch: {}, holdMs: LIVE_VIEW_LISTEN_MS }]);

    expect(heard()).toEqual([...LAP_TIME, "opponent-pit/ahead"]);
  });

  it("Race result kept on leaving the car: the lap time plays, then the race result after it", () => {
    boot("race");
    press(KEEPS_RESULT);

    // The greeting names the seeded driver name, whichever the manifest lists first.
    expect(heard()).toEqual([
      ...LAP_TIME,
      `names/${selectableDriverNames(getAudioAssetsManifest())[0]}`,
      "race-end/second-place",
    ]);
  });

  it("both buttons leave the live view while the first line is still playing, so the second is still waiting at the exit", () => {
    // The teardown's first step is the exit, posted right after the publish:
    // no hold sits between them, so the first line cannot have finished.
    for (const id of [DROPS_QUEUED, KEEPS_RESULT]) {
      const [exit] = shortcutOf(id).teardownSequence ?? [];

      expect(exit, id).toMatchObject({ patch: { IsReplayPlaying: true }, tick: true });
    }
  });
});
