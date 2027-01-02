/** The drawings of a Camera Controls dial, for the values they are given; what a dial shows is `camera-dial-surface.test.ts`'s. */
import { describe, expect, it, vi } from "vitest";

import { resolveDialBoxColors } from "../../shared/dial-box.js";
import {
  renderCameraCarousel,
  renderCarCarousel,
  renderKnobCarousel,
  renderRacePositionCarousel,
  renderSubCameraCarousel,
} from "./camera-dial-render.js";

vi.mock("@iracedeck/deck-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-core")>()),
  applyBindingWarning: vi.fn((content: string) => `${content}<binding-warning/>`),
}));

/**
 * Matches a strip text element at one of the renderers' side slots. The x
 * coordinate is computed the SAME way production does (`width * factor`), so
 * the assertion pins WHICH side a preview is drawn on — the left side is the
 * counter-clockwise detent's target, the right side the clockwise one (#884).
 */
function sideText(xFactor: number, content: string): RegExp {
  return new RegExp(`<text x="${200 * xFactor}"[^>]*>${content}<`);
}

describe("renderCameraCarousel", () => {
  const colors = { border: "#111", label: "#222", value: "#333", background: "#0d0d0d" };

  it("draws the mode-name title, the centre group name, and the side glyphs", () => {
    const svg = renderCameraCarousel({
      width: 200,
      height: 100,
      colors,
      title: "CAMERA",
      identityLabel: "CAMERA",
      current: { name: "Cockpit", glyph: { width: 68, height: 68, artwork: '<path data-g="Cockpit"/>' } },
      left: { name: "Nose", glyph: { width: 68, height: 68, artwork: '<path data-g="Nose"/>' } },
      right: { name: "Chase", glyph: { width: 68, height: 68, artwork: '<path data-g="Chase"/>' } },
    });

    expect(svg).toContain(">CAMERA<"); // mode-name title (top line)
    expect(svg).toContain(">COCKPIT<");
    expect(svg).toContain('data-g="Cockpit"');
    expect(svg).toContain('data-g="Nose"');
    expect(svg).toContain('data-g="Chase"');
  });

  it("renders a side name when a group has no glyph", () => {
    const svg = renderCameraCarousel({
      width: 200,
      height: 100,
      colors,
      title: "CAMERA",
      identityLabel: "CAMERA",
      current: { name: "Cockpit", glyph: null },
      left: { name: "Scenic", glyph: null },
      right: null,
    });

    expect(svg).toContain(">SCENIC<");
    expect(svg).toContain(">COCKPIT<");
  });

  it("renders current only (no side glyphs) when left/right are null — the driving mode shape", () => {
    const svg = renderCameraCarousel({
      width: 200,
      height: 100,
      colors,
      title: "DRIVING CAM",
      identityLabel: "DRIVING",
      current: { name: "Cockpit", glyph: { width: 68, height: 68, artwork: '<path data-g="Cockpit"/>' } },
      left: null,
      right: null,
    });

    expect(svg).toContain(">DRIVING CAM<");
    expect(svg).toContain(">COCKPIT<");
    expect(svg).toContain('data-g="Cockpit"');
  });

  it("falls back to the identity label with no current group", () => {
    const svg = renderCameraCarousel({
      width: 200,
      height: 100,
      colors,
      title: "CAMERA",
      identityLabel: "CAMERA",
      current: null,
      left: null,
      right: null,
    });

    expect(svg).toContain(">CAMERA<");
  });
});

describe("renderSubCameraCarousel", () => {
  const colors = { border: "#111", label: "#222", value: "#333", background: "#0d0d0d" };

  it("draws the mode-name title, the centre camera name, and the side camera names", () => {
    const svg = renderSubCameraCarousel({
      width: 200,
      height: 100,
      colors,
      title: "SUB-CAMERA",
      identityLabel: "SUB CAM",
      current: "Roll Bar",
      left: "Cockpit",
      right: "Gyro",
    });

    expect(svg).toContain(">SUB-CAMERA<"); // mode-name title
    expect(svg).toContain(">ROLL BAR<"); // current camera (uppercased)
    expect(svg).toContain(">COCKPIT<"); // left-side camera
    expect(svg).toContain(">GYRO<"); // right-side camera
  });

  it("falls back to the identity label with no current camera", () => {
    const svg = renderSubCameraCarousel({
      width: 200,
      height: 100,
      colors,
      title: "SUB-CAMERA",
      identityLabel: "SUB CAM",
      current: null,
      left: null,
      right: null,
    });

    expect(svg).toContain(">SUB CAM<");
  });
});

describe("renderCarCarousel", () => {
  const colors = { border: "#111", label: "#222", value: "#333", background: "#0d0d0d" };

  it("draws the mode-name title, the centre car number, and the side numbers", () => {
    const svg = renderCarCarousel({
      width: 200,
      height: 100,
      colors,
      title: "CAR #",
      identityLabel: "CAR #",
      center: "42",
      left: "3",
      right: "99",
    });

    expect(svg).toContain(">CAR #<"); // mode-name title
    expect(svg).toContain(">#42<");
    expect(svg).toContain(">#3<");
    expect(svg).toContain(">#99<");
    expect(svg).not.toMatch(/>P\d/); // never a position badge — car-number mode is number-primary
  });

  it("draws only the centre number when no sides are given (track-order, #1277)", () => {
    const svg = renderCarCarousel({
      width: 200,
      height: 100,
      colors,
      title: "TRACK ORDER",
      identityLabel: "TRACK ORDER",
      center: "42",
      left: null,
      right: null,
    });

    expect(svg).toContain(">TRACK ORDER<");
    expect(svg).toContain(">#42<");
    expect(svg.match(/>#\d+</g)).toEqual([">#42<"]);
  });

  it("draws the #612 warning instead of the readout when the binding is missing", () => {
    const svg = renderCarCarousel({
      width: 200,
      height: 100,
      colors,
      title: "TRACK ORDER",
      identityLabel: "TRACK ORDER",
      center: "42",
      left: null,
      right: null,
      bindingMissing: true,
    });

    expect(svg).toContain("binding-warning");
    expect(svg).toContain(">TRACK ORDER<");
    expect(svg).not.toContain(">#42<");
  });

  it("lets a pending hold preview outrank the missing-binding warning (#1120)", () => {
    const svg = renderCarCarousel({
      width: 200,
      height: 100,
      colors,
      title: "TRACK ORDER",
      identityLabel: "TRACK ORDER",
      center: "42",
      left: null,
      right: null,
      bindingMissing: true,
      pending: { text: "#7", color: "#fff" },
    });

    expect(svg).not.toContain("binding-warning");
    expect(svg).toContain(">#7<");
  });

  it("falls back to the identity label with no focused car", () => {
    const svg = renderCarCarousel({
      width: 200,
      height: 100,
      colors,
      title: "CAR #",
      identityLabel: "CAR #",
      center: null,
      left: null,
      right: null,
    });

    expect(svg).toContain(">CAR #<");
  });
});

describe("renderRacePositionCarousel", () => {
  const colors = { border: "#111", label: "#222", value: "#333", background: "#0d0d0d" };

  it("draws the mode-name title, the centre POSITION as primary, and the car number as secondary", () => {
    const svg = renderRacePositionCarousel({
      width: 200,
      height: 100,
      colors,
      title: "POSITION",
      identityLabel: "POSITION",
      centerPosition: 4,
      centerCarNumber: "42",
      leftPosition: 3,
      rightPosition: 5,
    });

    expect(svg).toContain(">POSITION<"); // mode-name title
    expect(svg).toContain(">P4<"); // primary: the focused car's position
    expect(svg).toContain(">#42<"); // secondary: the focused car's number
    expect(svg).toContain(">P3<"); // dimmed left-side preview
    expect(svg).toContain(">P5<"); // dimmed right-side preview
    expect(svg).not.toMatch(/>#3<|>#5</); // side previews are positions, never car numbers
  });

  it("falls back to a number-only centre when the focused car has no classified position", () => {
    const svg = renderRacePositionCarousel({
      width: 200,
      height: 100,
      colors,
      title: "POSITION",
      identityLabel: "POSITION",
      centerPosition: null,
      centerCarNumber: "0",
      leftPosition: 3,
      rightPosition: 1,
    });

    expect(svg).toContain(">#0<"); // number-only centre, no lying P badge for the unclassified car
    // The side previews still recover to a real position and show it dimmed.
    expect(svg).toContain(">P3<");
    expect(svg).toContain(">P1<");
  });

  it("falls back to the identity label with no focused car", () => {
    const svg = renderRacePositionCarousel({
      width: 200,
      height: 100,
      colors,
      title: "POSITION",
      identityLabel: "POSITION",
      centerPosition: null,
      centerCarNumber: null,
      leftPosition: null,
      rightPosition: null,
    });

    expect(svg).toContain(">POSITION<");
  });
});

describe("hold preview centre (#1120)", () => {
  const colors = { border: "#2ecc71", label: "#2ecc71", value: "#2ecc71", background: "#000" };
  const base = { width: 200, height: 100, colors, title: "CAR #", identityLabel: "CAR #" };
  const pending = { text: "#99", color: "#2ecc71" };

  it("swaps the car carousel's centre for the pending number + bar and leaves the sides alone", () => {
    const svg = renderCarCarousel({ ...base, center: "42", left: "99", right: "3", pending });

    expect(svg).toContain(">#99<");
    expect(svg).toContain('data-pending-bar="true"');
    expect(svg).not.toContain(">#42<"); // the current centre is replaced, not overdrawn
    expect(svg).toMatch(sideText(0.16, "#99"));
    expect(svg).toMatch(sideText(0.84, "#3"));
  });

  it("keeps the pending bar inside the panel frame", () => {
    const svg = renderCarCarousel({ ...base, center: "42", left: null, right: null, pending });
    const bar = /<rect data-pending-bar="true" x="\d+" y="(\d+)" width="\d+" height="(\d+)"/.exec(svg);

    expect(bar).not.toBeNull();
    // Panel inner edge at 200×100: inset 5 + half the 5px stroke → 92.
    expect(Number(bar?.[1]) + Number(bar?.[2])).toBeLessThanOrEqual(92);
  });

  it("shows the preview on the sub-camera strip even when its rotation bindings are unset", () => {
    // The #852 warning is about ROTATION; the previewed press works regardless,
    // so swallowing the preview here would draw nothing and still revert.
    const svg = renderSubCameraCarousel({
      ...base,
      current: "Roll Bar",
      left: "Nose",
      right: "Gyro",
      bindingMissing: true,
      pending,
    });

    expect(svg).toContain(">#99<");
    expect(svg).toContain('data-pending-bar="true"');
  });

  it("restores the sub-camera binding warning once nothing is pending", () => {
    const svg = renderSubCameraCarousel({
      ...base,
      current: "Roll Bar",
      left: "Nose",
      right: "Gyro",
      bindingMissing: true,
      pending: null,
    });

    expect(svg).toContain("binding-warning");
    expect(svg).not.toContain("data-pending-bar");
    expect(svg).not.toContain(">#99<");
  });

  it("draws the pending centre on the race-position, sub-camera and camera carousels the same way", () => {
    const race = renderRacePositionCarousel({
      ...base,
      centerPosition: 2,
      centerCarNumber: "42",
      leftPosition: 3,
      rightPosition: 1,
      pending,
    });
    const sub = renderSubCameraCarousel({ ...base, current: "Roll Bar", left: "Nose", right: "Gyro", pending });
    const cam = renderCameraCarousel({
      ...base,
      current: { name: "Cockpit", glyph: null },
      left: { name: "Nose", glyph: null },
      right: { name: "Chase", glyph: null },
      pending,
    });

    for (const svg of [race, sub, cam]) {
      expect(svg).toContain(">#99<");
      expect(svg).toContain('data-pending-bar="true"');
    }

    expect(race).not.toContain(">P2<");
    expect(race).toMatch(sideText(0.84, "P1")); // sides untouched
    expect(sub).not.toContain(">ROLL BAR<");
    expect(sub).toMatch(sideText(0.85, "GYRO"));
    expect(cam).not.toContain(">COCKPIT<");
    expect(cam).toMatch(sideText(0.82, "CHASE"));
  });

  it("renders the pending centre even where the strip would otherwise be identity-only", () => {
    const svg = renderCarCarousel({ ...base, center: null, left: null, right: null, pending });

    expect(svg).toContain(">#99<");
    expect(svg).toContain('data-pending-bar="true"');
    expect(svg).toContain(">CAR #<"); // the mode title line, not the identity box
  });

  it("changes nothing without a pending preview", () => {
    const plain = renderCarCarousel({ ...base, center: "42", left: "99", right: "3" });

    expect(plain).toBe(renderCarCarousel({ ...base, center: "42", left: "99", right: "3", pending: null }));
    expect(plain).not.toContain("data-pending-bar");
  });

  describe("fitted between the side slots (#1656)", () => {
    const autoOff = { text: "AUTO OFF", color: "#2ecc71" };

    /** Bold Arial advance widths (em) of the characters these strips draw, kept apart from the renderer's table. */
    const ADVANCE: Record<string, number> = {
      " ": 0.278,
      "#": 0.556,
      ...Object.fromEntries([..."0123456789"].map((digit) => [digit, 0.556])),
      A: 0.722,
      E: 0.667,
      F: 0.611,
      G: 0.778,
      N: 0.722,
      O: 0.778,
      P: 0.667,
      R: 0.722,
      S: 0.667,
      T: 0.611,
      U: 0.722,
      Y: 0.667,
    };

    const width = (text: string, size: number): number =>
      [...text].reduce((em, char) => em + (ADVANCE[char] ?? Number.NaN), 0) * size;

    /** The centre preview's font size, read from the strip. */
    function centreSize(svg: string, text: string): number {
      return Number(new RegExp(`<text x="100"[^>]*font-size="(\\d+)"[^>]*>${text}<`).exec(svg)?.[1]);
    }

    /** The dimmed side labels: each one's x, font size and text. */
    function sides(svg: string): { x: number; size: number; text: string }[] {
      return [...svg.matchAll(/<text x="([\d.]+)"[^>]*font-size="(\d+)"[^>]*opacity="0\.4\d?">([^<]+)</g)].map((m) => ({
        x: Number(m[1]),
        size: Number(m[2]),
        text: m[3],
      }));
    }

    /** Asserts the centre text stays clear of every side label, horizontally. */
    function expectClearOfSides(svg: string, text: string): void {
      const size = centreSize(svg, text);
      const half = width(text, size) / 2;
      const drawn = sides(svg);

      expect(size).toBeGreaterThan(0);
      expect(drawn).toHaveLength(2);

      for (const side of drawn) {
        const sideHalf = width(side.text, side.size) / 2;

        if (side.x < 100) expect(100 - half).toBeGreaterThanOrEqual(side.x + sideHalf);
        else expect(100 + half).toBeLessThanOrEqual(side.x - sideHalf);
      }
    }

    it("keeps AUTO OFF clear of both side badges on the car-number strip", () => {
      for (const [left, right] of [
        ["99", "3"],
        ["122", "124"],
      ]) {
        const svg = renderCarCarousel({ ...base, center: "123", left, right, pending: autoOff });

        expectClearOfSides(svg, "AUTO OFF");
      }
    });

    it("keeps AUTO OFF clear of the sides on the race-position, sub-camera and camera strips", () => {
      const race = renderRacePositionCarousel({
        ...base,
        centerPosition: 11,
        centerCarNumber: "42",
        leftPosition: 12,
        rightPosition: 10,
        pending: autoOff,
      });
      const sub = renderSubCameraCarousel({
        ...base,
        current: "Roll Bar",
        left: "Nose",
        right: "Gyro",
        pending: autoOff,
      });
      const cam = renderCameraCarousel({
        ...base,
        current: { name: "Cockpit", glyph: null },
        left: { name: "Nose", glyph: null },
        right: { name: "Gear", glyph: null },
        pending: autoOff,
      });

      for (const svg of [race, sub, cam]) expectClearOfSides(svg, "AUTO OFF");
    });

    it("keeps a car-number preview at the full 40 px between the side badges", () => {
      const twoDigit = renderCarCarousel({ ...base, center: "42", left: "99", right: "3", pending });
      const threeDigit = renderCarCarousel({
        ...base,
        center: "42",
        left: "122",
        right: "124",
        pending: { text: "#123", color: "#2ecc71" },
      });

      expect(centreSize(twoDigit, "#99")).toBe(40);
      expect(centreSize(threeDigit, "#123")).toBe(40);
      expectClearOfSides(threeDigit, "#123");
    });

    it("uses the whole panel when no side is drawn", () => {
      const withSides = renderCarCarousel({ ...base, center: "42", left: "99", right: "3", pending: autoOff });
      const alone = renderCarCarousel({ ...base, center: "42", left: null, right: null, pending: autoOff });

      expect(centreSize(alone, "AUTO OFF")).toBeGreaterThan(centreSize(withSides, "AUTO OFF"));
      // Panel interior at 200×100: 200 - 2 × (inset 5 + stroke 5 + 8) = 164.
      expect(width("AUTO OFF", centreSize(alone, "AUTO OFF"))).toBeLessThanOrEqual(164);
    });
  });
});

describe("renderKnobCarousel (#1013)", () => {
  it("shows the hold preview in the centre of the knob carousel", () => {
    const svg = renderKnobCarousel({
      colors: resolveDialBoxColors(undefined, "#3498db"),
      title: "CAR #",
      identityLabel: "CAR",
      centre: { text: "#12" },
      left: { text: "#9" },
      right: { text: "#14" },
      pending: { text: "#77", color: "#f1c40f" },
    });

    expect(svg).toContain(">#77</text>");
    expect(svg).not.toContain(">#12</text>");
    expect(svg).toContain('data-pending-bar="true"');
  });

  it("draws the corner numbers at 16 px, anchored to the edges, and fits them so three digits stay clear", () => {
    const colors = resolveDialBoxColors(undefined, "#1abc9c");
    const short = renderKnobCarousel({
      colors,
      title: "CAR #",
      identityLabel: "CAR",
      centre: { text: "#12" },
      left: { text: "#9" },
      right: { text: "#14" },
    });
    const long = renderKnobCarousel({
      colors,
      title: "CAR #",
      identityLabel: "CAR",
      centre: { text: "#123" },
      left: { text: "#12345" },
      right: { text: "#404" },
    });

    expect(short).toMatch(/text-anchor="start"[^>]*font-size="16"[^>]*>#9</);
    expect(short).toMatch(/text-anchor="end"[^>]*font-size="16"[^>]*>#14</);
    expect(long).toMatch(/text-anchor="end"[^>]*font-size="16"[^>]*>#404</);
    // Wider than a corner owns: shrunk to fit rather than run into the centre.
    const fitted = Number(/text-anchor="start"[^>]*font-size="(\d+)"[^>]*>#12345</.exec(long)?.[1]);

    expect(fitted).toBeGreaterThan(0);
    expect(fitted).toBeLessThan(16);
  });

  it("lets a pending preview outrank the sub-camera binding warning, as on the strip", () => {
    const view = {
      colors: resolveDialBoxColors(undefined, "#9b59b6"),
      title: "SUB-CAMERA",
      identityLabel: "SUB CAM",
      centre: { text: "CAM ONE" },
      left: null,
      right: null,
      bindingMissing: true,
    };

    expect(renderKnobCarousel(view)).toContain("<binding-warning/>");
    expect(renderKnobCarousel({ ...view, pending: { text: "#77", color: "#f1c40f" } })).not.toContain(
      "<binding-warning/>",
    );
  });
});
