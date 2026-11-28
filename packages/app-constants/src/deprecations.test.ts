import { describe, expect, it } from "vitest";

import { type Deprecation, DEPRECATIONS, matchDeprecations } from "./deprecations.js";

const REPLACEMENT = { actionUuid: "com.example.replacement", actionName: "Replacement" } as const;

/** A whole-action rule: no `setting`. */
const WHOLE: Deprecation = {
  id: "whole",
  actionUuids: ["com.example.old"],
  deprecatedIn: "3.10.0",
  replacement: REPLACEMENT,
};

/** A key rule at `mode`, whose schema default is `alpha`, matching `beta` and its legacy alias `b`. */
const KEY_BETA: Deprecation = {
  id: "key-beta",
  actionUuids: ["com.example.old"],
  deprecatedIn: "3.10.0",
  setting: { surface: "key", paths: ["mode"], unsetValue: "alpha", values: ["beta", "b"] },
  replacement: { ...REPLACEMENT, choice: { field: "Mode", value: "beta", label: "Beta" } },
};

/** A key rule matching the schema default `alpha`, so an unset `mode` matches it. */
const KEY_ALPHA: Deprecation = {
  id: "key-alpha",
  actionUuids: ["com.example.old"],
  deprecatedIn: "3.10.0",
  setting: { surface: "key", paths: ["mode"], unsetValue: "alpha", values: ["alpha"] },
  replacement: REPLACEMENT,
};

/** A dial rule at a dotted path, or at any of the gesture slots. */
const DIAL_GAMMA: Deprecation = {
  id: "dial-gamma",
  actionUuids: ["com.example.old"],
  deprecatedIn: "3.10.0",
  setting: {
    surface: "dial",
    paths: ["dial.mode", "dial.pressAction", "dial.tapAction"],
    unsetValue: "none",
    values: ["gamma"],
  },
  replacement: { ...REPLACEMENT, choice: { field: "Gesture", value: "gamma", label: "Gamma" } },
};

const ids = (matches: readonly Deprecation[]): string[] => matches.map((rule) => rule.id);

describe("matchDeprecations (#1813)", () => {
  describe("whole-action rules", () => {
    it("match on every surface, whatever the settings", () => {
      for (const surface of ["key", "dial"] as const) {
        for (const settings of [{}, { mode: "beta" }, undefined, null, "text", 42, []]) {
          expect(ids(matchDeprecations([WHOLE], surface, settings))).toEqual(["whole"]);
        }
      }
    });
  });

  describe("setting rules", () => {
    it("match the stored value", () => {
      expect(ids(matchDeprecations([KEY_BETA], "key", { mode: "beta" }))).toEqual(["key-beta"]);
    });

    it("do not match another stored value", () => {
      expect(matchDeprecations([KEY_BETA], "key", { mode: "alpha" })).toEqual([]);
      expect(matchDeprecations([KEY_BETA], "key", { mode: "BETA" })).toEqual([]);
    });

    it("match a legacy alias listed in values", () => {
      expect(ids(matchDeprecations([KEY_BETA], "key", { mode: "b" }))).toEqual(["key-beta"]);
    });

    it("read an unset path as unsetValue", () => {
      expect(ids(matchDeprecations([KEY_ALPHA, KEY_BETA], "key", {}))).toEqual(["key-alpha"]);
      expect(ids(matchDeprecations([KEY_ALPHA], "key", { mode: undefined }))).toEqual(["key-alpha"]);
    });

    it("read a missing intermediate object as unset", () => {
      const unsetIsGamma: Deprecation = {
        ...DIAL_GAMMA,
        setting: { surface: "dial", paths: ["dial.mode"], unsetValue: "gamma", values: ["gamma"] },
      };

      expect(ids(matchDeprecations([unsetIsGamma], "dial", {}))).toEqual(["dial-gamma"]);
      expect(ids(matchDeprecations([unsetIsGamma], "dial", { dial: {} }))).toEqual(["dial-gamma"]);
    });

    it("read a dotted path", () => {
      expect(ids(matchDeprecations([DIAL_GAMMA], "dial", { dial: { mode: "gamma" } }))).toEqual(["dial-gamma"]);
      expect(matchDeprecations([DIAL_GAMMA], "dial", { dial: { mode: "delta" } })).toEqual([]);
      // The dotted path is a path, not a key with a dot in it.
      expect(matchDeprecations([DIAL_GAMMA], "dial", { "dial.mode": "gamma" })).toEqual([]);
    });

    it("match when any one of several paths holds a value", () => {
      expect(ids(matchDeprecations([DIAL_GAMMA], "dial", { dial: { tapAction: "gamma" } }))).toEqual(["dial-gamma"]);
      expect(
        ids(matchDeprecations([DIAL_GAMMA], "dial", { dial: { mode: "speed", pressAction: "gamma", tapAction: "x" } })),
      ).toEqual(["dial-gamma"]);
      expect(matchDeprecations([DIAL_GAMMA], "dial", { dial: { mode: "speed", tapAction: "none" } })).toEqual([]);
    });

    it("match only on their own surface", () => {
      expect(matchDeprecations([KEY_BETA], "dial", { mode: "beta" })).toEqual([]);
      expect(matchDeprecations([DIAL_GAMMA], "key", { dial: { mode: "gamma" } })).toEqual([]);
    });

    it.each([
      ["undefined", undefined],
      ["null", null],
      ["a string", "beta"],
      ["a number", 7],
      ["an array", ["beta"]],
    ])("never match %s settings, not even through unsetValue", (_name, settings) => {
      expect(matchDeprecations([KEY_ALPHA, KEY_BETA, DIAL_GAMMA], "key", settings)).toEqual([]);
      expect(matchDeprecations([KEY_ALPHA, KEY_BETA, DIAL_GAMMA], "dial", settings)).toEqual([]);
    });

    it.each([
      ["a number", 1],
      ["a boolean", true],
      ["null", null],
      ["an object", { value: "beta" }],
      ["an array", ["beta"]],
    ])("never match %s at the path, and do not read it as unset", (_name, value) => {
      expect(matchDeprecations([KEY_ALPHA, KEY_BETA], "key", { mode: value })).toEqual([]);
    });

    it("never match through a present intermediate that is not an object", () => {
      const unsetIsGamma: Deprecation = {
        ...DIAL_GAMMA,
        setting: { surface: "dial", paths: ["dial.mode"], unsetValue: "gamma", values: ["gamma"] },
      };

      for (const dial of ["gamma", 3, null, ["gamma"]]) {
        expect(matchDeprecations([unsetIsGamma], "dial", { dial })).toEqual([]);
      }
    });

    it("never reach Object.prototype through a path", () => {
      const protoRule: Deprecation = {
        ...KEY_BETA,
        setting: { surface: "key", paths: ["constructor.name"], unsetValue: "none", values: ["Object"] },
      };

      expect(matchDeprecations([protoRule], "key", {})).toEqual([]);
    });

    it("treat a throwing getter as no match, and still try the other paths and rules", () => {
      const throwing = {
        get mode(): string {
          throw new Error("getter throws");
        },
      };

      expect(matchDeprecations([KEY_ALPHA, KEY_BETA], "key", throwing)).toEqual([]);
      expect(ids(matchDeprecations([KEY_BETA, WHOLE], "key", throwing))).toEqual(["whole"]);

      const dial = {
        get mode(): string {
          throw new Error("getter throws");
        },
        tapAction: "gamma",
      };

      expect(ids(matchDeprecations([DIAL_GAMMA], "dial", { dial }))).toEqual(["dial-gamma"]);
    });

    it("treat a proxy whose traps throw as no match", () => {
      const hostile = new Proxy(
        {},
        {
          get: () => {
            throw new Error("get trap");
          },
          getOwnPropertyDescriptor: () => {
            throw new Error("descriptor trap");
          },
          has: () => {
            throw new Error("has trap");
          },
        },
      );

      expect(() => matchDeprecations([KEY_ALPHA, KEY_BETA, WHOLE], "key", hostile)).not.toThrow();
      expect(ids(matchDeprecations([KEY_ALPHA, KEY_BETA, WHOLE], "key", hostile))).toEqual(["whole"]);
    });
  });

  describe("order", () => {
    it("returns setting rules before whole-action rules, otherwise in registry order", () => {
      const secondWhole: Deprecation = { ...WHOLE, id: "whole-2" };
      const secondBeta: Deprecation = { ...KEY_BETA, id: "key-beta-2" };

      expect(ids(matchDeprecations([WHOLE, KEY_BETA, secondWhole, secondBeta], "key", { mode: "beta" }))).toEqual([
        "key-beta",
        "key-beta-2",
        "whole",
        "whole-2",
      ]);
    });

    it("returns only the whole-action rule when no setting rule matches", () => {
      expect(ids(matchDeprecations([WHOLE, KEY_BETA], "key", { mode: "alpha" }))).toEqual(["whole"]);
    });

    it("returns nothing for no rules", () => {
      expect(matchDeprecations([], "key", { mode: "beta" })).toEqual([]);
    });
  });

  it("does not mutate the settings it reads", () => {
    const settings = { mode: "beta", dial: { mode: "gamma" } };
    const before = JSON.stringify(settings);

    matchDeprecations([KEY_BETA, DIAL_GAMMA, WHOLE], "key", settings);
    matchDeprecations([KEY_BETA, DIAL_GAMMA, WHOLE], "dial", settings);

    expect(JSON.stringify(settings)).toBe(before);
  });
});

describe("DEPRECATIONS (#1813)", () => {
  it("is not empty", () => {
    // The schema, template and manifest checks over the entries live in
    // iracing-actions and plugin-runtime, which can see the actions; an empty
    // registry would pass every one of them vacuously.
    expect(DEPRECATIONS.length).toBeGreaterThan(0);
  });

  it("matches the real registry the way the funnel will", () => {
    const replayNavigation = DEPRECATIONS.filter((rule) =>
      rule.actionUuids.includes("com.iracedeck.sd.core.replay-navigation"),
    );

    expect(ids(matchDeprecations(replayNavigation, "key", { navigation: "next-lap" }))).toEqual([
      "replay-navigation-next-lap",
    ]);
    // Unset reads the schema default, Next Session.
    expect(ids(matchDeprecations(replayNavigation, "key", {}))).toEqual(["replay-navigation-next-session"]);
    // A mode Replay Control does not cover gets no badge.
    expect(matchDeprecations(replayNavigation, "key", { navigation: "erase-tape" })).toEqual([]);

    const cameraCycle = DEPRECATIONS.filter((rule) => rule.actionUuids.includes("com.iracedeck.sd.core.camera-cycle"));

    expect(ids(matchDeprecations(cameraCycle, "key", { target: "cycle-camera" }))).toEqual(["camera-cycle-legacy"]);
  });
});
