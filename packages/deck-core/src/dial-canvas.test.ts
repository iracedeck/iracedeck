import { describe, expect, it } from "vitest";

import {
  CORNER_BADGE_SCALE,
  DIAL_CANVAS_KEY,
  DIAL_NAME_CARD,
  SD_PLUS_STRIP_CANVAS,
  STREAM_DOCK_KNOB_CANVAS,
} from "./dial-canvas.js";

describe("dial canvas profiles (#1013)", () => {
  it("describes the Stream Deck+ strip slot at 200×100", () => {
    expect(SD_PLUS_STRIP_CANVAS).toEqual({ id: "sd-plus-strip", width: 200, height: 100 });
  });

  it("describes the Stream Dock knob screen at 176×112", () => {
    expect(STREAM_DOCK_KNOB_CANVAS).toEqual({ id: "stream-dock-knob", width: 176, height: 112 });
  });

  it("is the `box` key every Elgato dial layout already uses", () => {
    expect(DIAL_CANVAS_KEY).toBe("box");
  });

  it("is frozen, so a renderer cannot mutate the hardware description", () => {
    expect(Object.isFrozen(SD_PLUS_STRIP_CANVAS)).toBe(true);
    expect(Object.isFrozen(STREAM_DOCK_KNOB_CANVAS)).toBe(true);
  });
});

describe("DIAL_NAME_CARD (#1670)", () => {
  it("gives the Stream Deck+ strip a name card and the Stream Dock knob none", () => {
    // Exact equality also pins that no other profile is listed; the
    // `Record<DialCanvasId, boolean>` type makes a new profile name itself.
    expect(DIAL_NAME_CARD).toEqual({ "sd-plus-strip": true, "stream-dock-knob": false });
  });

  it("answers for every profile the adapters hand out", () => {
    expect(DIAL_NAME_CARD[SD_PLUS_STRIP_CANVAS.id]).toBe(true);
    expect(DIAL_NAME_CARD[STREAM_DOCK_KNOB_CANVAS.id]).toBe(false);
  });

  it("is frozen, so no caller can switch a name card on or off", () => {
    expect(Object.isFrozen(DIAL_NAME_CARD)).toBe(true);
  });
});

describe("CORNER_BADGE_SCALE (#1813)", () => {
  it("holds the starting total scales for every profile", () => {
    // Exact equality pins that no other profile is listed; the
    // `Record<DialCanvasId, number>` type makes a new profile name itself.
    expect(CORNER_BADGE_SCALE).toEqual({ "sd-plus-strip": 0.694, "stream-dock-knob": 0.58 });
  });

  it("holds totals below a key's own, so a dial badge is never larger than a key badge", () => {
    for (const scale of Object.values(CORNER_BADGE_SCALE)) {
      expect(scale).toBeGreaterThan(0);
      expect(scale).toBeLessThan(1);
    }
  });

  it("is frozen, so no caller can resize a badge", () => {
    expect(Object.isFrozen(CORNER_BADGE_SCALE)).toBe(true);
  });
});
