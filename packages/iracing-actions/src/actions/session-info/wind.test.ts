import { simState } from "@iracedeck/sim-contract/testing";
import { describe, expect, it } from "vitest";

import { generateWindGraphic, resolveWindDisplay, WIND_ARROW_STEP_DEG } from "./wind.js";

interface Wind {
  speed?: number | null;
  bearing?: number | null;
  heading?: number | null;
}

/** A north wind of 3 m/s on a car heading north, but for what is given. */
const windy = ({ speed = 3, bearing = 0, heading = 0 }: Wind = {}) =>
  simState({ session: { windSpeed: speed, windBearing: bearing }, car: { heading } });

const RELATIVE = { windDirectionMode: "relative", windSpeedUnit: "kmh" } as const;
const ABSOLUTE = { windDirectionMode: "absolute", windSpeedUnit: "kmh" } as const;

describe("resolveWindDisplay", () => {
  it("points where the wind pushes the car", () => {
    // Heading north into a north wind: the arrow points back at the driver.
    expect(resolveWindDisplay(windy(), RELATIVE)).toEqual({ arrowDeg: 180, label: "11 km/h" });
    expect(resolveWindDisplay(windy({ heading: 180 }), RELATIVE)?.arrowDeg).toBe(0);
  });

  it("has none in relative mode while the driver isn't out in the car, and still has in absolute mode", () => {
    expect(resolveWindDisplay(windy({ heading: null }), RELATIVE)).toBeNull();
    expect(resolveWindDisplay(windy({ heading: null }), ABSOLUTE)?.label).toBe("N 11 km/h");
  });

  it("names where the wind comes from and points where it goes in absolute mode", () => {
    expect(resolveWindDisplay(windy({ bearing: 90 }), ABSOLUTE)).toEqual({ arrowDeg: 270, label: "E 11 km/h" });
  });

  it("is in the key's own unit", () => {
    const inUnit = (windSpeedUnit: "ms" | "kmh" | "mph") =>
      resolveWindDisplay(windy(), { ...RELATIVE, windSpeedUnit })?.label;

    expect([inUnit("ms"), inUnit("kmh"), inUnit("mph")]).toEqual(["3.0 m/s", "11 km/h", "7 mph"]);
  });

  it("has nothing new to show while the car turns by less than the arrow's step", () => {
    expect(resolveWindDisplay(windy({ heading: WIND_ARROW_STEP_DEG / 3 }), RELATIVE)).toEqual(
      resolveWindDisplay(windy(), RELATIVE),
    );
  });

  it("always has an arrow angle within [0, 360)", () => {
    for (let bearing = 0; bearing < 360; bearing += 11) {
      const { arrowDeg } = resolveWindDisplay(windy({ bearing }), RELATIVE)!;

      expect(arrowDeg).toBeGreaterThanOrEqual(0);
      expect(arrowDeg).toBeLessThan(360);
    }
  });

  it("drops the arrow and the compass name but keeps the reading when it is calm", () => {
    expect(resolveWindDisplay(windy({ speed: 0 }), RELATIVE)).toEqual({ arrowDeg: null, label: "0 km/h" });
    expect(resolveWindDisplay(windy({ speed: 0 }), ABSOLUTE)).toEqual({ arrowDeg: null, label: "0 km/h" });
    expect(resolveWindDisplay(windy({ speed: 0.3 }), { ...RELATIVE, windSpeedUnit: "ms" })).toEqual({
      arrowDeg: 180,
      label: "0.3 m/s",
    });
  });

  it("is nothing with no sim, no speed or no direction", () => {
    for (const mode of [RELATIVE, ABSOLUTE]) {
      expect(resolveWindDisplay(null, mode)).toBeNull();
      expect(resolveWindDisplay(windy({ speed: null }), mode)).toBeNull();
      expect(resolveWindDisplay(windy({ bearing: null }), mode)).toBeNull();
    }
  });
});

describe("generateWindGraphic", () => {
  it("draws a rotated arrow and the label", () => {
    const svg = generateWindGraphic({ arrowDeg: 135, label: "11 km/h" }, 28, "#ffffff");

    expect(svg).toContain("<polygon");
    expect(svg).toMatch(/rotate\(135 72 [\d.]+\)/);
    expect(svg).toContain(">11 km/h</text>");
  });

  it("rotates to any angle rather than snapping to fixed states", () => {
    const angles = [0, 5, 95, 180, 355];
    const rendered = angles.map((deg) => generateWindGraphic({ arrowDeg: deg, label: "5 m/s" }, 28, "#fff"));

    expect(new Set(rendered).size).toBe(angles.length);

    for (const deg of angles) {
      expect(generateWindGraphic({ arrowDeg: deg, label: "5 m/s" }, 28, "#fff")).toContain(`rotate(${deg} `);
    }
  });

  it("shrinks the label so a long absolute-mode reading still fits", () => {
    const short = generateWindGraphic({ arrowDeg: 0, label: "9 mph" }, 28, "#fff");
    const long = generateWindGraphic({ arrowDeg: 0, label: "NNE 11 km/h" }, 28, "#fff");
    const sizeOf = (svg: string) => Number(/font-size="(\d+)"/.exec(svg)![1]);

    expect(sizeOf(long)).toBeLessThan(sizeOf(short));
  });

  it("renders a placeholder and no arrow when wind data is unavailable", () => {
    const svg = generateWindGraphic(null, 28, "#ffffff");

    expect(svg).not.toContain("<polygon");
    expect(svg).toContain(">--</text>");
  });

  it("uses the resolved text color for both the arrow and the label", () => {
    const svg = generateWindGraphic({ arrowDeg: 0, label: "11 km/h" }, 28, "#ff0000");

    expect((svg.match(/#ff0000/g) ?? []).length).toBe(2);
  });

  it("draws no arrow when the wind is calm, but still shows the reading", () => {
    const svg = generateWindGraphic({ arrowDeg: null, label: "0 km/h" }, 28, "#ffffff");

    expect(svg).not.toContain("<polygon");
    expect(svg).toContain(">0 km/h</text>");
  });

  it("honors the Font Size setting across its whole documented range", () => {
    const sizeOf = (svg: string) => Number(/font-size="(\d+)"/.exec(svg)![1]);
    const at = (fontSize: number) => sizeOf(generateWindGraphic({ arrowDeg: 0, label: "7 mph" }, fontSize * 2, "#fff"));

    // A short label is width-limited only at the very top of the range, so
    // the slider must keep having an effect well past its midpoint.
    expect(at(20)).toBeGreaterThan(at(15));
    expect(at(30)).toBeGreaterThan(at(20));
  });

  it("sizes the placeholder by the same rule as a label so text doesn't jump", () => {
    const sizeOf = (svg: string) => Number(/font-size="(\d+)"/.exec(svg)![1]);
    const placeholder = sizeOf(generateWindGraphic(null, 72, "#fff"));
    const label = sizeOf(generateWindGraphic({ arrowDeg: 0, label: "7 mph" }, 72, "#fff"));

    // Both are width-fitted from the same configured size; the placeholder is
    // the shorter string so it may be larger. What matters is that neither is
    // clamped to a fixed cap — only each string's own width limits it.
    expect(placeholder).toBeGreaterThanOrEqual(label);
    expect(label).toBeGreaterThan(30);
  });

  it("shrinks the arrow instead of overlapping a large label", () => {
    const yOf = (svg: string) => Number(/rotate\(0 72 ([\d.]+)\)/.exec(svg)![1]);

    expect(yOf(generateWindGraphic({ arrowDeg: 0, label: "7 mph" }, 72, "#fff"))).toBeLessThan(
      yOf(generateWindGraphic({ arrowDeg: 0, label: "7 mph" }, 20, "#fff")),
    );
  });
});
