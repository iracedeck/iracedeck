import { dataUriToSvg } from "@iracedeck/deck-core";
import { _resetGlobalSettings } from "@iracedeck/settings";
import { simState } from "@iracedeck/sim-contract/testing";
import { afterEach, describe, expect, it } from "vitest";

import {
  compoundLabel,
  drawTireServiceKey,
  generateTireIcon,
  generateToggleTiresIconContent,
  getCompoundColor,
  showTireServiceKey,
} from "./tire-service-key.js";
import { TireServiceSettings } from "./tire-service-settings.js";

const HARD_WET = ["Hard", "Wet"];
const THREE = ["Soft", "Medium", "Hard"];

describe("compoundLabel", () => {
  it.each([
    [HARD_WET, "Hard", "DRY"],
    [HARD_WET, "Wet", "WET"],
    [HARD_WET, null, "DRY"],
    [["Soft"], "Soft", "SOFT"],
    [THREE, "Medium", "Medium"],
    [THREE, null, "Dry"],
    [["Soft", "Hard"], "Soft", "Soft"],
    [[], null, "DRY"],
  ])("of %j, %j is shown as %s", (tireCompounds, tireCompound, label) => {
    expect(compoundLabel({ tireCompounds, tireCompound })).toBe(label);
  });
});

describe("getCompoundColor", () => {
  it("should return white for Hard", () => {
    expect(getCompoundColor("Hard")).toBe("#ffffff");
  });

  it("should return yellow for Medium", () => {
    expect(getCompoundColor("Medium")).toBe("#f1c40f");
  });

  it("should return red for Soft", () => {
    expect(getCompoundColor("Soft")).toBe("#e74c3c");
  });

  it("should return green for Intermediate", () => {
    expect(getCompoundColor("Intermediate")).toBe("#2ecc71");
  });

  it("should return blue for Wet", () => {
    expect(getCompoundColor("Wet")).toBe("#3498db");
  });

  it("should be case-insensitive", () => {
    expect(getCompoundColor("HARD")).toBe("#ffffff");
    expect(getCompoundColor("wet")).toBe("#3498db");
  });

  it("should return gray for unknown types", () => {
    expect(getCompoundColor("Unknown")).toBe("#888888");
  });
});

describe("generateTireIcon", () => {
  it("should include compound color in SVG", () => {
    const icon = generateTireIcon("Hard");
    expect(icon).toContain("#ffffff");
  });

  it("should use blue for Wet compound", () => {
    const icon = generateTireIcon("Wet");
    expect(icon).toContain("#3498db");
  });

  it("should use gray for unknown compound", () => {
    const icon = generateTireIcon("Unknown");
    expect(icon).toContain("#888888");
  });

  it("should render the compound initial letter inside the badge", () => {
    expect(generateTireIcon("Soft")).toContain(">S</text>");
    expect(generateTireIcon("Wet")).toContain(">W</text>");
    expect(generateTireIcon("Dry")).toContain(">D</text>");
  });
});

describe("generateToggleTiresIconContent", () => {
  it("should return SVG with 4 tire indicator rects", () => {
    const result = generateToggleTiresIconContent(
      TireServiceSettings.parse({ mode: "toggle-tires", tires: ["lf", "rf", "lr", "rr"] }),
      { lf: false, rf: false, lr: false, rr: false },
    );
    const rects = result.match(/<rect[^>]+>/g) ?? [];
    expect(rects).toHaveLength(4);
  });

  it("should use correct colors per tire position", () => {
    const result = generateToggleTiresIconContent(
      TireServiceSettings.parse({ mode: "toggle-tires", tires: ["lf", "lr"] }),
      { lf: true, rf: false, lr: false, rr: false },
    );
    // LF: configured + on = green
    // RF: not configured = black
    // LR: configured + off = red
    // RR: not configured = black

    const rects = result.match(/<rect[^>]+>/g) ?? [];
    expect(rects).toHaveLength(4);

    // LF tire (first rect): green
    expect(rects[0]).toContain('fill="#44FF44"');
    // RF tire (second rect): black
    expect(rects[1]).toContain('fill="#000000ff"');
    // LR tire (third rect): red
    expect(rects[2]).toContain('fill="#FF4444"');
    // RR tire (fourth rect): black
    expect(rects[3]).toContain('fill="#000000ff"');
  });

  it("should show all green when all configured and active", () => {
    const result = generateToggleTiresIconContent(
      TireServiceSettings.parse({ mode: "toggle-tires", tires: ["lf", "rf", "lr", "rr"] }),
      { lf: true, rf: true, lr: true, rr: true },
    );
    const rects = result.match(/<rect[^>]+>/g) ?? [];
    expect(rects).toHaveLength(4);

    for (const rect of rects) {
      expect(rect).toContain('fill="#44FF44"');
    }
  });

  it("should show all red when all configured but inactive", () => {
    const result = generateToggleTiresIconContent(
      TireServiceSettings.parse({ mode: "toggle-tires", tires: ["lf", "rf", "lr", "rr"] }),
      { lf: false, rf: false, lr: false, rr: false },
    );
    const rects = result.match(/<rect[^>]+>/g) ?? [];
    expect(rects).toHaveLength(4);

    for (const rect of rects) {
      expect(rect).toContain('fill="#FF4444"');
    }
  });

  it("draws the coerced set as configured on an all-four car", () => {
    const result = generateToggleTiresIconContent(
      TireServiceSettings.parse({ mode: "toggle-tires", tires: ["lf"] }),
      { lf: false, rf: false, lr: false, rr: false },
      "all",
    );
    const rects = result.match(/<rect[^>]+>/g) ?? [];
    expect(rects).toHaveLength(4);

    for (const rect of rects) expect(rect).toContain('fill="#FF4444"');
  });

  it("draws the side pair as configured on a per-side car", () => {
    const result = generateToggleTiresIconContent(
      TireServiceSettings.parse({ mode: "toggle-tires", tires: ["rf"] }),
      { lf: false, rf: true, lr: false, rr: true },
      "side",
    );
    const rects = result.match(/<rect[^>]+>/g) ?? [];
    expect(rects[0]).toContain('fill="#000000ff"');
    expect(rects[1]).toContain('fill="#44FF44"');
    expect(rects[2]).toContain('fill="#000000ff"');
    expect(rects[3]).toContain('fill="#44FF44"');
  });

  it("draws the configured set unchanged when granularity is unknown", () => {
    const result = generateToggleTiresIconContent(
      TireServiceSettings.parse({ mode: "toggle-tires", tires: ["lf"] }),
      { lf: false, rf: false, lr: false, rr: false },
      null,
    );
    const rects = result.match(/<rect[^>]+>/g) ?? [];
    expect(rects[0]).toContain('fill="#FF4444"');
    expect(rects[1]).toContain('fill="#000000ff"');
    expect(rects[2]).toContain('fill="#000000ff"');
    expect(rects[3]).toContain('fill="#000000ff"');
  });
});

describe("what a key shows", () => {
  const show = (mode: string, state: Parameters<typeof simState>[0] | null) =>
    showTireServiceKey(state ? simState(state) : null, TireServiceSettings.parse({ mode }));

  it.each(["change-all-tires", "clear-tires"])("%s shows nothing of the next stop", (mode) => {
    expect(show(mode, { pit: { leftFrontTireRequested: true, tireCompound: "Wet" } })).toEqual({ mode });
  });

  it("toggle-tires shows the tires asked for and what the car can change alone", () => {
    const mode = "toggle-tires";

    expect(show(mode, { pit: { leftFrontTireRequested: true, tireChangeGranularity: "side" } })).toEqual({
      mode,
      requested: { lf: true, rf: false, lr: false, rr: false },
      granularity: "side",
    });
    expect(show(mode, null)).toEqual({
      mode,
      requested: { lf: false, rf: false, lr: false, rr: false },
      granularity: null,
    });
  });

  it.each([
    ["Hard", "Hard", "DRY", false],
    ["Hard", "Wet", "WET", true],
    ["Wet", "Wet", "WET", false],
    ["Wet", "Hard", "DRY", true],
  ])("change-compound on %s with %s asked for shows %s, changing: %s", (fitted, tireCompound, compound, isChanging) => {
    expect(
      show("change-compound", { car: { tireCompound: fitted }, pit: { tireCompound, tireCompounds: HARD_WET } }),
    ).toEqual({ mode: "change-compound", compound, isChanging });
  });

  it("change-compound stays on DRY without the sim", () => {
    expect(show("change-compound", null)).toEqual({ mode: "change-compound", compound: "DRY", isChanging: false });
  });
});

describe("drawTireServiceKey", () => {
  /** A key whose appearance nobody changed. */
  const NO_LOOK = {} as Parameters<typeof drawTireServiceKey>[2];

  afterEach(() => _resetGlobalSettings());

  const draw = (shown: Parameters<typeof drawTireServiceKey>[0]) => {
    const settings = TireServiceSettings.parse({ mode: shown.mode });

    return dataUriToSvg(drawTireServiceKey(shown, settings, NO_LOOK));
  };

  it.each([
    ["change-all-tires", ["ALL TIRES", "CHANGE"]],
    ["clear-tires", ["TIRES", "CLEAR"]],
  ] as const)("titles %s", (mode, words) => {
    const svg = draw({ mode });

    for (const word of words) expect(svg).toContain(word);
  });

  it("titles the toggle key and colors its tires", () => {
    const svg = draw({
      mode: "toggle-tires",
      requested: { lf: true, rf: true, lr: false, rr: false },
      granularity: null,
    });

    expect(svg).toContain("TIRES");
    expect(svg.match(/fill="#44FF44"/g)).toHaveLength(2);
    expect(svg.match(/fill="#FF4444"/g)).toHaveLength(2);
  });

  it("dims the badge and adds a green confirm mark only when staying on the same compound", () => {
    const staying = draw({ mode: "change-compound", compound: "WET", isChanging: false });
    const changing = draw({ mode: "change-compound", compound: "WET", isChanging: true });

    expect(staying).toContain("STAYING ON");
    expect(staying).toContain('opacity="0.55"');
    expect(staying).toContain("#2ecc71");
    expect(changing).toContain("CHANGE TO");
    expect(changing).not.toContain('opacity="0.55"');
    expect(changing).toContain("#3498db");
  });
});
