import { describe, expect, it } from "vitest";

import {
  CAMERA_DIAL_DEFAULT_SINCE,
  defaultDialMode,
  dialModeUpdate,
  isDialModeUnset,
  readDialMode,
  resolvedDialMode,
  storedDialMode,
  withDialMode,
} from "./camera-dial-default.js";

describe("CAMERA_DIAL_DEFAULT_SINCE", () => {
  it("is the release whose new Camera Controls dials start on Cycle Camera (#1806)", () => {
    expect(CAMERA_DIAL_DEFAULT_SINCE).toBe("3.10.0");
  });
});

describe("defaultDialMode (#1806, spec decision 5)", () => {
  it.each([
    ["nothing at all (a dial at its first appearance)", {}],
    ["no settings object", undefined],
    ["a stamp of the release", { addedWithVersion: "3.10.0" }],
    ["a stamp after the release", { addedWithVersion: "3.10.1", dial: { reverseRotation: true } }],
    ["a pre-release stamp of a later release", { addedWithVersion: "3.11.0-dev.1" }],
  ])("reads a new dial from %s, which starts on Cycle Camera", (_case, settings) => {
    expect(defaultDialMode(settings)).toBe("camera");
  });

  it.each([
    ["a stamp before the release", { addedWithVersion: "3.9.2" }],
    ["a much older stamp", { addedWithVersion: "1.2.0", dial: { pressAction: "focus-my-car" } }],
    // A development build stamps its own pre-release, which orders before the
    // release: a dev dial that stored no Mode keeps Car # (see the module doc).
    ["a development build's stamp of the release", { addedWithVersion: "3.10.0-dev.1" }],
    ["no stamp but other stored keys (placed before stamps existed)", { dial: { reverseRotation: true } }],
    ["no stamp and a key's own fields", { target: "cycle-car" }],
    ["an empty stamp beside other keys", { addedWithVersion: "", title: "x" }],
    ["a stamp that is not a version", { addedWithVersion: "not-a-version" }],
    ["a stamp that is not a string", { addedWithVersion: 310 }],
  ])("reads an old dial from %s, which keeps Cycle by Car #", (_case, settings) => {
    expect(defaultDialMode(settings)).toBe("car-number");
  });
});

describe("resolvedDialMode (#1806)", () => {
  it.each([
    ["Track Order on an old dial", { dial: { mode: "track-order" } }, "track-order"],
    ["Position on a new dial", { addedWithVersion: "3.10.0", dial: { mode: "race-position" } }, "race-position"],
    ["Cycle by Car # on a new dial", { addedWithVersion: "3.10.0", dial: { mode: "car-number" } }, "car-number"],
    ["the legacy car spelling, as Cycle by Car #", { dial: { mode: "car" } }, "car-number"],
    ["a value this build does not know, as the schema's default", { dial: { mode: "future-mode" } }, "car-number"],
    [
      "a dial that is not an object, as the schema's default",
      { addedWithVersion: "3.10.0", dial: "junk" },
      "car-number",
    ],
    [
      "a Mode beside a gesture this build refuses, as the Mode it stores",
      { addedWithVersion: "3.10.0", dial: { mode: "track-order", longPressAction: "future-gesture" } },
      "track-order",
    ],
  ])("reads a stored Mode as the schema does: %s", (_case, settings, mode) => {
    expect(resolvedDialMode(settings)).toBe(mode);
  });

  it.each([
    ["a new dial", { addedWithVersion: "3.10.0" }, "camera"],
    ["a dial placed just now", {}, "camera"],
    ["an old dial", { dial: { reverseRotation: true } }, "car-number"],
  ])("falls back to the default when the settings store no Mode: %s", (_case, settings, mode) => {
    expect(resolvedDialMode(settings)).toBe(mode);
  });
});

describe("storedDialMode (#1806)", () => {
  it.each([
    ["a Mode this build knows", { dial: { mode: "driving" } }, "driving"],
    ["the legacy car, as Cycle by Car #", { dial: { mode: "car" } }, "car-number"],
    ["a Mode beside a sibling the schema refuses", { dial: { mode: "sub-camera", tapAction: 42 } }, "sub-camera"],
    ["a Mode this build does not know", { dial: { mode: "future-mode" } }, undefined],
    ["no Mode", { dial: { reverseRotation: true } }, undefined],
    ["an empty Mode", { dial: { mode: "" } }, undefined],
    ["a dial that is not an object", { dial: "junk" }, undefined],
    ["no dial", {}, undefined],
    ["no settings", undefined, undefined],
    ["a Mode named like an Object member", { dial: { mode: "constructor" } }, undefined],
  ])("reads %s", (_case, settings, mode) => {
    expect(storedDialMode(settings)).toBe(mode);
  });
});

describe("readDialMode (#1806)", () => {
  // A gesture a newer build added: the `dial` schema refuses the whole object
  // and its catch answers with every default, Cycle by Car # among them.
  const UNKNOWN_GESTURE = { longPressAction: "future-gesture" };

  it.each([
    ["a stored Mode", { addedWithVersion: "3.10.0", dial: { mode: "track-order", ...UNKNOWN_GESTURE } }, "track-order"],
    ["the legacy car spelling", { dial: { mode: "car", ...UNKNOWN_GESTURE } }, "car-number"],
  ])("reads %s beside a gesture this build refuses, over what the dial resolved to before", (_case, settings, mode) => {
    expect(readDialMode(settings, "driving")).toBe(mode);
  });

  it.each([
    ["a new dial (a 3.10.0 stamp)", { addedWithVersion: "3.10.0", dial: UNKNOWN_GESTURE }, "camera"],
    ["an old dial (a 3.9.2 stamp)", { addedWithVersion: "3.9.2", dial: UNKNOWN_GESTURE }, "car-number"],
  ])("reads %s storing no Mode beside a gesture this build refuses as its default", (_case, settings, mode) => {
    expect(readDialMode(settings, undefined)).toBe(mode);
  });

  it("reads the Mode the dial resolved to for settings that store none, over the default", () => {
    expect(readDialMode({ addedWithVersion: "3.9.2", dial: UNKNOWN_GESTURE }, "camera")).toBe("camera");
    expect(readDialMode({ addedWithVersion: "3.10.0" }, "track-order")).toBe("track-order");
  });

  it("reads a Mode this build does not know as the one the dial had, else as the schema's default", () => {
    expect(readDialMode({ addedWithVersion: "3.10.0", dial: { mode: "future-mode" } }, "track-order")).toBe(
      "track-order",
    );
    expect(readDialMode({ addedWithVersion: "3.10.0", dial: { mode: "future-mode" } }, undefined)).toBe("car-number");
  });
});

describe("isDialModeUnset", () => {
  it.each([
    ["no settings", undefined],
    ["no dial", { addedWithVersion: "3.10.0" }],
    ["a dial without a mode", { dial: { reverseRotation: true } }],
    ["a null mode", { dial: { mode: null } }],
    ["an empty mode", { dial: { mode: "" } }],
  ])("is true for %s", (_case, settings) => {
    expect(isDialModeUnset(settings)).toBe(true);
  });

  it.each([
    ["a stored mode", { dial: { mode: "car-number" } }],
    ["the legacy spelling", { dial: { mode: "car" } }],
    ["a value this build does not know", { dial: { mode: "future-mode" } }],
    ["a dial that is not an object", { dial: "junk" }],
  ])("is false for %s, which nothing here rewrites", (_case, settings) => {
    expect(isDialModeUnset(settings)).toBe(false);
  });
});

describe("withDialMode", () => {
  it("adds the Mode to a dial that stores none, keeping its other keys", () => {
    expect(withDialMode({ title: "x", dial: { reverseRotation: true } }, "camera")).toEqual({
      title: "x",
      dial: { reverseRotation: true, mode: "camera" },
    });
  });

  it("adds a dial to settings that have none", () => {
    expect(withDialMode({}, "car-number")).toEqual({ dial: { mode: "car-number" } });
    expect(withDialMode(undefined, "camera")).toEqual({ dial: { mode: "camera" } });
  });

  it("returns settings that store a Mode as they are", () => {
    const stored = { dial: { mode: "track-order" } };

    expect(withDialMode(stored, "camera")).toBe(stored);
  });

  it("never mutates what it is given", () => {
    const settings = { dial: { reverseRotation: true } };

    withDialMode(settings, "camera");

    expect(settings).toEqual({ dial: { reverseRotation: true } });
  });
});

describe("dialModeUpdate", () => {
  it("writes the Mode into settings that store none, merged onto what they hold", () => {
    expect(dialModeUpdate("camera")({ addedWithVersion: "3.10.0" })).toEqual({
      addedWithVersion: "3.10.0",
      dial: { mode: "camera" },
    });
  });

  it("writes nothing over a stored Mode, the user's or its own echoed back", () => {
    expect(dialModeUpdate("camera")({ dial: { mode: "car-number" } })).toBeUndefined();
    expect(dialModeUpdate("camera")({ dial: { mode: "camera" } })).toBeUndefined();
  });

  it("writes nothing over a junk dial", () => {
    expect(dialModeUpdate("camera")({ dial: "junk" })).toBeUndefined();
  });

  it("writes back a Mode the dial stored, into settings that dropped it", () => {
    expect(dialModeUpdate("track-order")({ dial: { reverseRotation: true } })).toEqual({
      dial: { reverseRotation: true, mode: "track-order" },
    });
  });

  it("writes the Mode it was given, whatever the settings it re-runs on are stamped with", () => {
    // Re-run on newer settings after the base's stamp: the stamp would read
    // a dev dial as old, but the Mode was decided at the appearance.
    expect(dialModeUpdate("camera")({ addedWithVersion: "3.10.0-dev.1", dial: {} })).toEqual({
      addedWithVersion: "3.10.0-dev.1",
      dial: { mode: "camera" },
    });
  });
});
