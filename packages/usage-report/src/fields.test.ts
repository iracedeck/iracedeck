import { describe, expect, it } from "vitest";

import { truncateUncontrolled, UncontrolledStringSchema } from "./fields.js";
import { MAX_UNCONTROLLED_STRING_LENGTH } from "./vocabulary.js";

const CAR = "\u{1F3CE}";

describe("truncateUncontrolled", () => {
  it("leaves a string within the cap as it is", () => {
    expect(truncateUncontrolled("Spa-Francorchamps")).toBe("Spa-Francorchamps");
    expect(truncateUncontrolled("x".repeat(MAX_UNCONTROLLED_STRING_LENGTH))).toHaveLength(
      MAX_UNCONTROLLED_STRING_LENGTH,
    );
  });

  it("cuts to the cap by default", () => {
    expect(truncateUncontrolled("x".repeat(250))).toBe("x".repeat(MAX_UNCONTROLLED_STRING_LENGTH));
  });

  it("cuts by code point, never between the halves of a pair", () => {
    const cut = truncateUncontrolled(`ab${CAR}${CAR}`, 3);

    expect(cut).toBe(`ab${CAR}`);
    expect(cut.isWellFormed()).toBe(true);
    // Control: a UTF-16 slice at the same length would split the pair.
    expect(`ab${CAR}${CAR}`.slice(0, 3).isWellFormed()).toBe(false);
  });

  it("replaces a lone surrogate already in the input", () => {
    expect(truncateUncontrolled("GT\ud8003")).toBe("GT\ufffd3");
    expect(truncateUncontrolled("x\udc00", 1)).toBe("x");
  });

  it("gives what the wire accepts for any input of free text", () => {
    const inputs = [CAR.repeat(150), `${"y".repeat(99)}${CAR}${CAR}`, "\ud83d".repeat(120), "Nürburgring ".repeat(20)];

    for (const input of inputs) {
      const cut = truncateUncontrolled(input);

      // Control: the raw input is refused, so the acceptance below is the helper's doing.
      expect(UncontrolledStringSchema.safeParse(input).success).toBe(false);
      expect(UncontrolledStringSchema.safeParse(cut).success).toBe(true);
    }
  });

  it("cuts to nothing at a cap of zero", () => {
    expect(truncateUncontrolled("abc", 0)).toBe("");
  });

  it.each([-1, 1.5, Number.NaN])("refuses the cap %s", (max) => {
    expect(() => truncateUncontrolled("abc", max)).toThrow(RangeError);
  });
});
