import { describe, expect, it } from "vitest";

import { DELETE_WINDOW_DEFAULT, ReplayMarkersDialSettings, ReplayMarkersSettings } from "./replay-markers-settings.js";

describe("settings", () => {
  it("defaults to Add with 5 seconds back", () => {
    expect(ReplayMarkersSettings.parse({})).toMatchObject({ mode: "add", secondsBack: 5 });
  });

  it.each([
    ["7", 7],
    [0, 0],
    [90, 60],
    [-3, 0],
    [2.6, 3],
    ["abc", 5],
    ["", 5],
    [" ", 5],
    [null, 5],
  ])("secondsBack %j reads as %j", (input, expected) => {
    expect(ReplayMarkersSettings.parse({ secondsBack: input }).secondsBack).toBe(expected);
  });

  it("an unreadable secondsBack does not reset the mode", () => {
    expect(ReplayMarkersSettings.parse({ mode: "next", secondsBack: "x" }).mode).toBe("next");
  });

  it("a keypad instance's stored settings parse exactly as before the dial (#1230)", () => {
    const stored = { mode: "previous", secondsBack: "12", colorOverrides: { backgroundColor: "#123456" } };
    const { dial, ...keypad } = ReplayMarkersSettings.parse(stored);

    expect(keypad).toMatchObject({
      mode: "previous",
      secondsBack: 12,
      deleteWindow: 10,
      colorOverrides: { backgroundColor: "#123456" },
    });
    expect(dial).toEqual(ReplayMarkersDialSettings.parse({}));
  });

  it("an empty dial fills every default", () => {
    expect(ReplayMarkersSettings.parse({ dial: {} }).dial).toEqual({
      secondsBack: 5,
      deleteWindow: 10,
      pressAction: "add",
      longPressAction: "delete",
      tapAction: "none",
      longTouchAction: "none",
      colors: { borderColor: "", labelColor: "", valueColor: "", backgroundColor: "" },
    });
  });

  it.each([
    ["7", 7],
    [90, 60],
    [-3, 0],
    ["abc", 5],
    ["", 5],
    [null, 5],
  ])("dial.secondsBack %j reads as %j, as the keypad's does", (input, expected) => {
    expect(ReplayMarkersSettings.parse({ dial: { secondsBack: input } }).dial.secondsBack).toBe(expected);
    expect(ReplayMarkersSettings.parse({ secondsBack: input }).secondsBack).toBe(expected);
  });

  it("an unknown gesture reads as that slot's default without resetting the others", () => {
    const { dial } = ReplayMarkersSettings.parse({
      dial: { pressAction: "warp", longPressAction: "add", tapAction: 3, secondsBack: 9 },
    });

    expect(dial).toMatchObject({ pressAction: "add", longPressAction: "add", tapAction: "none", secondsBack: 9 });
  });

  it("a non-object dial degrades to the dial defaults and keeps the keypad's mode", () => {
    const parsed = ReplayMarkersSettings.parse({ mode: "delete", dial: "garbage" });

    expect(parsed.mode).toBe("delete");
    expect(parsed.dial).toEqual(ReplayMarkersDialSettings.parse({}));
  });

  describe("Delete Window (#1454)", () => {
    it("defaults to the store's 10 s window", () => {
      expect(DELETE_WINDOW_DEFAULT).toBe(10);
    });

    it.each([
      [undefined, 10],
      ["", 10],
      [" ", 10],
      [null, 10],
      ["0", 1],
      [0, 1],
      [-4, 1],
      [61, 60],
      [7.4, 7],
      ["3", 3],
      ["abc", 10],
    ])("deleteWindow %j reads as %j, on the keypad and the dial alike", (input, expected) => {
      expect(ReplayMarkersSettings.parse({ deleteWindow: input }).deleteWindow).toBe(expected);
      expect(ReplayMarkersSettings.parse({ dial: { deleteWindow: input } }).dial.deleteWindow).toBe(expected);
    });

    it("a bad window leaves the mode and Seconds Back intact", () => {
      expect(ReplayMarkersSettings.parse({ mode: "add-delete", secondsBack: 8, deleteWindow: {} })).toMatchObject({
        mode: "add-delete",
        secondsBack: 8,
        deleteWindow: 10,
      });
    });

    it("a dial without the field keeps 10 s and its other settings", () => {
      expect(ReplayMarkersSettings.parse({ dial: { secondsBack: 9 } }).dial).toMatchObject({
        secondsBack: 9,
        deleteWindow: 10,
      });
    });
  });

  it("an unknown mode resets only the mode, keeping the key's overrides (#1454)", () => {
    const parsed = ReplayMarkersSettings.parse({
      mode: "a-future-mode",
      secondsBack: 12,
      colorOverrides: { backgroundColor: "#123456" },
    });

    expect(parsed).toMatchObject({ mode: "add", secondsBack: 12, colorOverrides: { backgroundColor: "#123456" } });
  });
});
