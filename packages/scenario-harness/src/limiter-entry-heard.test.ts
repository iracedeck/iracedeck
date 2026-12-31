/**
 * What a pit entry with the limiter off is HEARD to say while other cars pit
 * (issue #2157): the reminder first, whatever the radio was busy with short of
 * a flag. Through the harness's whole stack (`heard-rig.test-util.ts`), with
 * each clip as long as its longest take in the `default` voice, since who cuts
 * whom depends on what is still playing.
 */
import { AudioChannel } from "@iracedeck/audio-service";
import { describe, expect, it } from "vitest";

import { type ClipDurations, useHeardRig } from "./heard-rig.test-util.js";

const CLIP_MS: ClipDurations = [
  [/\/pit-readback\/opener-entry-limiter/, 1750],
  [/\/pit-readback\/empty-fallback/, 3100],
  [/\/opponent-pit\//, 1500],
  [/\/flags\/blue/, 1500],
];

const REMINDER = "pit-readback/opener-entry-limiter";
const READBACK = "pit-readback/empty-fallback";

describe("the limiter reminder beside another car's pit call (issue #2157)", () => {
  const { apply, boot, press, heardAndCleared, stopped } = useHeardRig(CLIP_MS);
  const voiceCuts = (): number => stopped().filter((channel) => channel === AudioChannel.Voice).length;

  it("the call playing: it is cut, the reminder and the readback follow, and it is not said again", () => {
    boot("race");
    press("limiter-entry-cuts-pit-call");

    expect(heardAndCleared()).toEqual(["opponent-pit/ahead", REMINDER, READBACK]);
    expect(voiceCuts()).toBeGreaterThan(0);
  });

  it("the call waiting: the reminder goes ahead of it, and the readback comes last", () => {
    boot("race");
    press("limiter-entry-pit-call-waiting");

    expect(heardAndCleared()).toEqual(["flags/blue", REMINDER, "opponent-pit/ahead", READBACK]);
  });

  it.each(["limiter-entry-cuts-pit-call", "limiter-entry-pit-call-waiting"])("%s sounds the same twice", (id) => {
    boot("race");
    press(id);
    // Until the readback, the longest of them, is over.
    apply([{ patch: {}, holdMs: 5000 }]);
    const first = heardAndCleared();

    press(id);

    expect(heardAndCleared()).toEqual(first);
  });

  it("the call waiting, pressed with the car on pit road: no pit exit readback joins in", () => {
    boot("race");
    apply([{ patch: { OnPitRoad: true }, tick: true, holdMs: 10_000 }]);
    heardAndCleared();
    press("limiter-entry-pit-call-waiting");
    apply([{ patch: {}, holdMs: 10_000 }]);

    expect(heardAndCleared()).toEqual(["flags/blue", REMINDER, "opponent-pit/ahead", READBACK]);
  });

  it("the limiter-dropped button is heard, also after the limiter was left on", () => {
    boot("race");
    press("limiter-on-track");
    heardAndCleared();
    press("limiter-dropped");

    expect(heardAndCleared()).toEqual(["pit-limiter/dropped"]);
  });
});
