import { describe, expect, it } from "vitest";

import { RACE_FLAG_LOOKS } from "./race-flags.js";

describe("RACE_FLAG_LOOKS", () => {
  it("pulses only the flags that call the driver in", () => {
    const pulsing = Object.entries(RACE_FLAG_LOOKS).filter(([, look]) => look.pulse);

    expect(pulsing.map(([flag]) => flag)).toEqual(["black", "repair"]);
  });

  it("labels every flag differently and draws its text in another color than the flag", () => {
    const looks = Object.values(RACE_FLAG_LOOKS);

    expect(new Set(looks.map((look) => look.label)).size).toBe(looks.length);
    expect(looks.filter((look) => look.color === look.textColor)).toEqual([]);
  });
});
