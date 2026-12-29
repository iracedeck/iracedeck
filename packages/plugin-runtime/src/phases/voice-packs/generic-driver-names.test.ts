import { GENERIC_DRIVER_NAMES } from "@iracedeck/app-constants";
import manifest from "@iracedeck/audio-assets/manifest.json" with { type: "json" };
import { describe, expect, it } from "vitest";

// The Your Name list sorts a name under its generic heading by this constant
// alone (#2181), so a misspelled entry would do nothing and nothing would say
// so. Held here because this package sees both the constant and the clips.

describe("GENERIC_DRIVER_NAMES against the first-party voices", () => {
  const clips = new Set(manifest.clips);
  const voices = [...new Set(manifest.clips.filter((c) => c.startsWith("voice/")).map((c) => c.split("/")[1]))];

  it("has voices to check", () => {
    expect(voices.length).toBeGreaterThan(0);
  });

  it.each(voices)("%s records every generic name", (voice) => {
    expect(GENERIC_DRIVER_NAMES.filter((name) => !clips.has(`voice/${voice}/names/${name}.mp3`))).toEqual([]);
  });
});
