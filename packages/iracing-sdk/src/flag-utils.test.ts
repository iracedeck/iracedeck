import { Flags } from "@iracedeck/iracing-native";
import { describe, expect, it } from "vitest";

import { resolveActiveFlag, resolveAllActiveFlags } from "./flag-utils.js";

describe("flag-utils", () => {
  describe("resolveActiveFlag", () => {
    it.each([
      ["no reading", undefined],
      ["no flag", 0],
    ])("is null for %s", (_label, flags) => {
      expect(resolveActiveFlag(flags)).toBeNull();
    });

    it.each([
      ["Red", Flags.Red, "red"],
      ["Black", Flags.Black, "black"],
      ["Disqualify", Flags.Disqualify, "black"],
      ["Repair", Flags.Repair, "repair"],
      ["Yellow", Flags.Yellow, "yellow"],
      ["YellowWaving", Flags.YellowWaving, "yellow"],
      ["Caution", Flags.Caution, "yellow"],
      ["CautionWaving", Flags.CautionWaving, "yellow"],
      ["Blue", Flags.Blue, "blue"],
      ["White", Flags.White, "white"],
      ["Checkered", Flags.Checkered, "checkered"],
      ["Green", Flags.Green, "green"],
    ] as const)("reads %s", (_label, bit, expected) => {
      expect(resolveActiveFlag(bit)).toBe(expected);
    });

    it.each([
      ["red over yellow", Flags.Red | Flags.Yellow, "red"],
      ["black over yellow", Flags.Black | Flags.Yellow, "black"],
      ["yellow over blue", Flags.Yellow | Flags.Blue, "yellow"],
      ["green, not the blue iRacing sets with it at a start", Flags.Green | Flags.Blue, "green"],
      ["yellow over green", Flags.Yellow | Flags.Green, "yellow"],
    ] as const)("puts %s", (_label, flags, expected) => {
      expect(resolveActiveFlag(flags)).toBe(expected);
    });
  });

  describe("resolveAllActiveFlags", () => {
    it("should return empty array for undefined", () => {
      expect(resolveAllActiveFlags(undefined)).toEqual([]);
    });

    it("should return empty array for no flags", () => {
      expect(resolveAllActiveFlags(0)).toEqual([]);
    });

    it("should return single flag", () => {
      const result = resolveAllActiveFlags(Flags.Yellow);
      expect(result).toHaveLength(1);
      expect(result[0].label).toBe("YELLOW");
    });

    it("should return multiple flags when active", () => {
      const result = resolveAllActiveFlags(Flags.Yellow | Flags.Blue);
      expect(result).toHaveLength(2);
      const labels = result.map((f) => f.label);
      expect(labels).toContain("YELLOW");
      expect(labels).toContain("BLUE");
    });

    it("should suppress blue when green is also active (race start)", () => {
      const result = resolveAllActiveFlags(Flags.Green | Flags.Blue);
      expect(result).toHaveLength(1);
      expect(result[0].label).toBe("GREEN");
    });

    it("should return green for green-only", () => {
      const result = resolveAllActiveFlags(Flags.Green);
      expect(result).toHaveLength(1);
      expect(result[0].label).toBe("GREEN");
    });

    it("should include white flag", () => {
      const result = resolveAllActiveFlags(Flags.White | Flags.Blue);
      expect(result).toHaveLength(2);
      const labels = result.map((f) => f.label);
      expect(labels).toContain("WHITE");
      expect(labels).toContain("BLUE");
    });

    it("should include checkered flag", () => {
      const result = resolveAllActiveFlags(Flags.Checkered | Flags.Yellow);
      expect(result).toHaveLength(2);
      const labels = result.map((f) => f.label);
      expect(labels).toContain("FINISH");
      expect(labels).toContain("YELLOW");
    });

    it("should show both green and yellow when active together", () => {
      const result = resolveAllActiveFlags(Flags.Green | Flags.Yellow);
      expect(result).toHaveLength(2);
      const labels = result.map((f) => f.label);
      expect(labels).toContain("GREEN");
      expect(labels).toContain("YELLOW");
    });

    it("should include all non-blue flag types together", () => {
      const result = resolveAllActiveFlags(Flags.Green | Flags.White | Flags.Checkered);
      expect(result).toHaveLength(3);
      const labels = result.map((f) => f.label);
      expect(labels).toContain("GREEN");
      expect(labels).toContain("WHITE");
      expect(labels).toContain("FINISH");
    });

    it("should detect yellow waving flag", () => {
      const result = resolveAllActiveFlags(Flags.YellowWaving);
      expect(result).toHaveLength(1);
      expect(result[0].label).toBe("YELLOW");
    });

    it("should maintain priority order", () => {
      const result = resolveAllActiveFlags(Flags.Blue | Flags.Yellow | Flags.Red);
      expect(result[0].label).toBe("RED");
      expect(result[1].label).toBe("YELLOW");
      expect(result[2].label).toBe("BLUE");
    });
  });
});
