import { describe, expect, it } from "vitest";

import { carNumberRef } from "./car-number-clip.js";

describe("carNumberRef", () => {
  it("addresses the number as the session spells it, leading zeros kept", () => {
    expect(carNumberRef("42")).toBe("pool:car-number/42");
    expect(carNumberRef("9")).toBe("pool:car-number/9");
    expect(carNumberRef("09")).toBe("pool:car-number/09");
    expect(carNumberRef("0")).toBe("pool:car-number/0");
  });

  it("has nothing for a number that is absent or blank", () => {
    expect(carNumberRef(null)).toBeNull();
    expect(carNumberRef(undefined)).toBeNull();
    expect(carNumberRef("")).toBeNull();
  });
});
