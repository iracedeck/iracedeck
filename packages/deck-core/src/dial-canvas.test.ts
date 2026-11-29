import { describe, expect, it } from "vitest";

import { DIAL_CANVAS_KEY, DIAL_NAME_CARD, SD_PLUS_STRIP_CANVAS, STREAM_DOCK_KNOB_CANVAS } from "./dial-canvas.js";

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
