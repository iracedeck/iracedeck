/**
 * Every drawing of Camera Controls' keys (#803), from the settings and what
 * the key shows alone. What a key shows of the sim is `camera-controls.test.ts`'s.
 */
import * as deckCore from "@iracedeck/deck-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { borderColorForState, statusBarNA, statusBarOff, statusBarOn } from "../../icons/status-bar.js";
import {
  AUTO_GROUP_TITLE,
  autoGroupKeyState,
  CAMERA_GROUP_MAP,
  computeGridPositions,
  extractIconArtwork,
  generateAutoGroupKeySvg,
  generateCameraControlsSvg,
  generateCameraSelectSvg,
  generateCycleCameraGridSvg,
  resolveGroupGlyph,
} from "./camera-controls-icons.js";

// Cycle icon mocks
vi.mock("@iracedeck/icons/camera-cycle/camera-next.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">camera-next {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/camera-cycle/camera-previous.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">camera-previous {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/camera-cycle/sub-camera-next.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">sub-camera-next {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/camera-cycle/sub-camera-previous.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">sub-camera-previous {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/camera-cycle/car-next.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">car-next {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/camera-cycle/car-previous.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">car-previous {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/camera-cycle/driving-next.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">driving-next {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/camera-cycle/driving-previous.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">driving-previous {{mainLabel}} {{subLabel}}</svg>',
}));

// Camera select icon mocks — structured SVGs for artwork extraction
function mockCameraSelectSvg(name: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144"><desc>{"colors":{"backgroundColor":"#2a4a5a","textColor":"#ffffff","graphic1Color":"#ffffff"}}</desc><g filter="url(#activity-state)"><rect x="0" y="0" width="144" height="144" fill="{{backgroundColor}}"/><g class="${name}-artwork"><path d="M0 0" fill="{{graphic1Color}}"/></g><text x="72" y="116" text-anchor="middle" fill="{{textColor}}">{{subLabel}}</text><text x="72" y="138" text-anchor="middle" fill="{{textColor}}">{{mainLabel}}</text></g></svg>`;
}

vi.mock("@iracedeck/icons/camera-select/blimp.svg", () => ({ default: mockCameraSelectSvg("blimp") }));
vi.mock("@iracedeck/icons/camera-select/chase.svg", () => ({ default: mockCameraSelectSvg("chase") }));
vi.mock("@iracedeck/icons/camera-select/chopper.svg", () => ({ default: mockCameraSelectSvg("chopper") }));
vi.mock("@iracedeck/icons/camera-select/cockpit.svg", () => ({ default: mockCameraSelectSvg("cockpit") }));
vi.mock("@iracedeck/icons/camera-select/custom.svg", () => ({ default: mockCameraSelectSvg("custom") }));
vi.mock("@iracedeck/icons/camera-select/far-chase.svg", () => ({ default: mockCameraSelectSvg("far-chase") }));
vi.mock("@iracedeck/icons/camera-select/gearbox.svg", () => ({ default: mockCameraSelectSvg("gearbox") }));
vi.mock("@iracedeck/icons/camera-select/gyro.svg", () => ({ default: mockCameraSelectSvg("gyro") }));
vi.mock("@iracedeck/icons/camera-select/lf-susp.svg", () => ({ default: mockCameraSelectSvg("lf-susp") }));
vi.mock("@iracedeck/icons/camera-select/lr-susp.svg", () => ({ default: mockCameraSelectSvg("lr-susp") }));
vi.mock("@iracedeck/icons/camera-select/nose.svg", () => ({ default: mockCameraSelectSvg("nose") }));
vi.mock("@iracedeck/icons/camera-select/pit-lane-2.svg", () => ({ default: mockCameraSelectSvg("pit-lane-2") }));
vi.mock("@iracedeck/icons/camera-select/pit-lane.svg", () => ({ default: mockCameraSelectSvg("pit-lane") }));
vi.mock("@iracedeck/icons/camera-select/rear-chase.svg", () => ({ default: mockCameraSelectSvg("rear-chase") }));
vi.mock("@iracedeck/icons/camera-select/rf-susp.svg", () => ({ default: mockCameraSelectSvg("rf-susp") }));
vi.mock("@iracedeck/icons/camera-select/roll-bar.svg", () => ({ default: mockCameraSelectSvg("roll-bar") }));
vi.mock("@iracedeck/icons/camera-select/rr-susp.svg", () => ({ default: mockCameraSelectSvg("rr-susp") }));
vi.mock("@iracedeck/icons/camera-select/scenic.svg", () => ({ default: mockCameraSelectSvg("scenic") }));
vi.mock("@iracedeck/icons/camera-select/tv1.svg", () => ({ default: mockCameraSelectSvg("tv1") }));
vi.mock("@iracedeck/icons/camera-select/tv2.svg", () => ({ default: mockCameraSelectSvg("tv2") }));
vi.mock("@iracedeck/icons/camera-select/tv3.svg", () => ({ default: mockCameraSelectSvg("tv3") }));
vi.mock("@iracedeck/icons/camera-select/tv4.svg", () => ({ default: mockCameraSelectSvg("tv4") }));
vi.mock("@iracedeck/icons/camera-select/tv-static.svg", () => ({ default: mockCameraSelectSvg("tv-static") }));
vi.mock("@iracedeck/icons/camera-select/tv-mixed.svg", () => ({ default: mockCameraSelectSvg("tv-mixed") }));
vi.mock("@iracedeck/icons/camera-select/spotter.svg", () => ({ default: mockCameraSelectSvg("spotter") }));
vi.mock("@iracedeck/icons/camera-select/spectator.svg", () => ({ default: mockCameraSelectSvg("spectator") }));

// Focus icon mocks
vi.mock("@iracedeck/icons/camera-focus/focus-your-car.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">focus-your-car {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/camera-focus/focus-on-leader.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">focus-on-leader {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/camera-focus/focus-on-incident.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">focus-on-incident {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/camera-focus/focus-on-most-exciting.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">focus-on-most-exciting {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/camera-focus/switch-by-position.svg", () => ({
  default:
    '<svg xmlns="http://www.w3.org/2000/svg">switch-by-position <text y="{{valueY}}" font-size="{{valueFontSize}}">{{value}}</text></svg>',
}));
vi.mock("@iracedeck/icons/camera-focus/switch-by-car-number.svg", () => ({
  default:
    '<svg xmlns="http://www.w3.org/2000/svg">switch-by-car-number <text y="{{valueY}}" font-size="{{valueFontSize}}">{{value}}</text></svg>',
}));
vi.mock("@iracedeck/icons/camera-focus/set-camera-state.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">set-camera-state {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/camera-focus/focus-select-car.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">focus-select-car {{mainLabel}} {{subLabel}}</svg>',
}));
// Auto Group (#1656): its standalone artwork snippet and the tri-state chrome template.
vi.mock("@iracedeck/icons/camera-focus/auto-group.svg", () => ({
  default:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 84 75"><desc>{}</desc><path data-art="auto-group" fill="{{graphic1Color}}"/></svg>',
}));
vi.mock("../../../icons/camera-controls-auto-group.svg", () => ({
  default:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144" data-template="auto-group">{{borderDefs}}<rect width="144" height="144" fill="{{backgroundColor}}"/>{{borderContent}}{{iconContent}}</svg>',
}));

vi.mock("@iracedeck/deck-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-core")>()),
  // The real value: a hand-assembled grid fades its content by it (#1653).
  DIMMED_OPACITY: 0.35,
  generateBorderParts: vi.fn(() => ({ defs: "", rects: "" })),
  // The Auto Group key's tri-state layout (#1656): the full key area, and a
  // transform that records the area the artwork was fitted into.
  computeGraphicArea: vi.fn(() => ({ x: 8, y: 8, width: 128, height: 128 })),
  applyGraphicTransform: vi.fn(
    (content: string, _bounds: unknown, area: { y: number; height: number }) =>
      `<g data-area="${area.y},${area.height}">${content}</g>`,
  ),
  getGlobalBorderSettings: vi.fn(() => ({})),
  getGlobalGraphicSettings: vi.fn(() => ({})),
  LogLevel: { Info: 2 },
  getGlobalTitleSettings: vi.fn(() => ({})),
  resolveBorderSettings: vi.fn((_svg: unknown, _global: unknown, _overrides?: unknown, _stateColor?: string) => ({
    enabled: false,
    borderWidth: 7,
    borderColor: "#00aaff",
    glowEnabled: true,
    glowWidth: 18,
  })),
  resolveGraphicSettings: vi.fn(() => ({ scale: 1 })),
  resolveTitleSettings: vi.fn(
    (
      _svg: unknown,
      _global: unknown,
      overrides: { titleText?: string; showTitle?: boolean } | undefined,
      defaultTitle?: string,
    ) => ({
      showTitle: overrides?.showTitle ?? true,
      showGraphics: true,
      titleText: overrides?.titleText || defaultTitle || "",
      bold: true,
      fontSize: 18,
      position: "bottom" as const,
      customPosition: 0,
    }),
  ),
  assembleIcon: vi.fn(
    ({
      graphicSvg,
      title,
      templateValues,
    }: {
      graphicSvg: string;
      colors: unknown;
      title: { titleText: string };
      templateValues?: Record<string, string>;
    }) => {
      // Like the real one, fill the graphic's value placeholders (#1352).
      let graphic = graphicSvg;

      for (const [key, value] of Object.entries(templateValues ?? {})) {
        graphic = graphic.split(`{{${key}}}`).join(value);
      }

      const encoded = encodeURIComponent(`<svg>${graphic}${title?.titleText ?? ""}</svg>`);

      return `data:image/svg+xml,${encoded}`;
    },
  ),
  extractGraphicContent: vi.fn((svg: string) =>
    svg
      .replace(/<svg[^>]*>/, "")
      .replace(/<\/svg>\s*$/, "")
      .replace(/<desc>[\s\S]*?<\/desc>/, "")
      .trim(),
  ),
  generateTitleText: vi.fn((opts: { text?: string }) => (opts?.text ? `<text>${opts.text}</text>` : "")),
  ICON_BASE_TEMPLATE: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144"><rect x="0" y="0" width="144" height="144" fill="{{backgroundColor}}"/>{{graphicContent}}{{titleContent}}</svg>`,
  parseSvgViewBox: vi.fn((svg: string) => {
    const match = svg.match(/<svg[^>]*viewBox="([^"]+)"/);

    if (!match) return undefined;

    const [x, y, width, height] = match[1]
      .trim()
      .split(/[\s,]+/)
      .map(Number);

    return { x, y, width, height };
  }),
  resolveIconColors: vi.fn((_svg: string, _global: unknown, _overrides: unknown) => ({})),
  renderIconTemplate: vi.fn((template: string, data: Record<string, string>) => {
    let result = template;

    for (const [key, value] of Object.entries(data)) {
      result = result.replace(new RegExp(`\\{\\{${key}\\}\\}`, "g"), value);
    }

    return result;
  }),
  svgToDataUri: vi.fn((svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`),
}));

vi.mock("@iracedeck/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/settings")>()),
  getGlobalColors: vi.fn(() => ({})),
  getGlobalSettings: vi.fn(() => ({})),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

/** The options of the last `assembleIcon` call. */
function lastIconOptions(): { dimmed?: boolean; border?: { borderColor: string } } {
  return vi.mocked(deckCore.assembleIcon).mock.calls.at(-1)?.[0] as unknown as {
    dimmed?: boolean;
    border?: { borderColor: string };
  };
}

describe("generateCameraControlsSvg", () => {
  describe("cycle targets", () => {
    const CYCLE_COMBINATIONS = [
      { target: "cycle-sub-camera", direction: "next" },
      { target: "cycle-sub-camera", direction: "previous" },
      { target: "cycle-car", direction: "next" },
      { target: "cycle-car", direction: "previous" },
      { target: "cycle-track-order", direction: "next" },
      { target: "cycle-track-order", direction: "previous" },
      { target: "cycle-driving", direction: "next" },
      { target: "cycle-driving", direction: "previous" },
    ] as const;

    it.each(CYCLE_COMBINATIONS)(
      "should generate a valid data URI for $target / $direction",
      ({ target, direction }) => {
        const result = generateCameraControlsSvg({ target, direction });
        expect(result).toContain("data:image/svg+xml");
      },
    );

    it("should title the track-order icons by their destination, not by list order (#960)", () => {
      expect(
        decodeURIComponent(generateCameraControlsSvg({ target: "cycle-track-order", direction: "next" })),
      ).toContain("AHEAD");
      expect(
        decodeURIComponent(generateCameraControlsSvg({ target: "cycle-track-order", direction: "previous" })),
      ).toContain("BEHIND");
    });

    it("should produce different icons for all 8 non-camera cycle combinations", () => {
      const results = CYCLE_COMBINATIONS.map(({ target, direction }) =>
        generateCameraControlsSvg({ target, direction }),
      );
      const uniqueResults = new Set(results);
      expect(uniqueResults.size).toBe(CYCLE_COMBINATIONS.length);
    });

    it("should generate grid icon for cycle-camera/next with default groups", () => {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "cycle-camera", direction: "next" }));
      expect(decoded).toContain("CYCLE CAM");
      // Grid contains camera-select artwork (from default enabled groups)
      expect(decoded).toContain("nose-artwork");
      expect(decoded).toContain("cockpit-artwork");
    });

    it("should generate grid icon for cycle-camera/previous with default groups", () => {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "cycle-camera", direction: "previous" }));
      expect(decoded).toContain("CYCLE CAM");
    });

    it("should respect cameraGroupSubset in cycle-camera grid", () => {
      const subset = JSON.stringify({ groups: { Nose: true, TV1: true } });
      const decoded = decodeURIComponent(
        generateCameraControlsSvg({ target: "cycle-camera", direction: "next", cameraGroupSubset: subset }),
      );
      expect(decoded).toContain("nose-artwork");
      expect(decoded).toContain("tv1-artwork");
      expect(decoded).not.toContain("cockpit-artwork");
    });

    it("should include correct icon template for driving/previous", () => {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "cycle-driving", direction: "previous" }));
      expect(decoded).toContain("driving-previous");
    });

    it("should thread titleOverrides into the cycle-camera grid label", () => {
      const decoded = decodeURIComponent(
        generateCameraControlsSvg({
          target: "cycle-camera",
          direction: "next",
          titleOverrides: { titleText: "CUSTOM CAM" },
        }),
      );
      expect(decoded).toContain("CUSTOM CAM");
      expect(decoded).not.toContain("CYCLE CAM");
    });
  });

  describe("change-camera target", () => {
    it("should generate a valid data URI for change-camera with default group", () => {
      const result = generateCameraControlsSvg({ target: "change-camera" });
      expect(result).toContain("data:image/svg+xml");
    });

    it("should use Cockpit icon for default cameraGroup (9)", () => {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "change-camera", cameraGroup: 9 }));
      expect(decoded).toContain("cockpit");
      expect(decoded).toContain("COCKPIT");
    });

    it("should use Nose icon for cameraGroup 1", () => {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "change-camera", cameraGroup: 1 }));
      expect(decoded).toContain("nose");
      expect(decoded).toContain("NOSE");
    });

    it("should use TV1 icon for cameraGroup 17", () => {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "change-camera", cameraGroup: 17 }));
      expect(decoded).toContain("tv1");
      expect(decoded).toContain("TV1");
    });

    it("should include CAMERA sublabel", () => {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "change-camera", cameraGroup: 1 }));
      expect(decoded).toContain("CAMERA");
    });

    it("should fall back to Cockpit for invalid cameraGroup", () => {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "change-camera", cameraGroup: 99 }));
      expect(decoded).toContain("cockpit");
    });

    it.each([
      [21, "tv-static", "TV STATIC"],
      [22, "tv-mixed", "TV MIXED"],
      [23, "tv4", "TV4"],
      [24, "spotter", "SPOTTER"],
      [25, "spectator", "SPECTATOR"],
    ])("uses the %s group's own icon and title (#958)", (cameraGroup, artwork, title) => {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "change-camera", cameraGroup }));
      expect(decoded).toContain(`${artwork}-artwork`);
      expect(decoded).toContain(`CAMERA\n${title}`);
    });

    it("should produce different icons for different camera groups", () => {
      const groups = [1, 9, 12, 17];
      const results = groups.map((g) => generateCameraControlsSvg({ target: "change-camera", cameraGroup: g }));
      const uniqueResults = new Set(results);
      expect(uniqueResults.size).toBe(groups.length);
    });
  });

  describe("focus targets", () => {
    const FOCUS_TARGETS = [
      "focus-your-car",
      "focus-on-leader",
      "focus-on-incident",
      "focus-on-most-exciting",
      "switch-by-position",
      "switch-by-car-number",
      "set-camera-state",
    ] as const;

    it.each(FOCUS_TARGETS)("should generate a valid data URI for %s", (target) => {
      const result = generateCameraControlsSvg({ target });
      expect(result).toContain("data:image/svg+xml");
    });

    it("should produce different icons for all 7 focus targets", () => {
      const results = FOCUS_TARGETS.map((target) => generateCameraControlsSvg({ target }));
      const uniqueResults = new Set(results);
      expect(uniqueResults.size).toBe(FOCUS_TARGETS.length);
    });

    it("should include YOUR CAR and FOCUS labels for focus-your-car", () => {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "focus-your-car" }));
      expect(decoded).toContain("YOUR CAR");
      expect(decoded).toContain("FOCUS");
    });

    it("should include LEADER and FOCUS labels for focus-on-leader", () => {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "focus-on-leader" }));
      expect(decoded).toContain("LEADER");
      expect(decoded).toContain("FOCUS");
    });

    it("should include CAM STATE and SET labels for set-camera-state", () => {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "set-camera-state" }));
      expect(decoded).toContain("CAM STATE");
      expect(decoded).toContain("SET");
    });

    it("should include MOST and EXCITING labels for focus-on-most-exciting", () => {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "focus-on-most-exciting" }));
      expect(decoded).toContain("MOST");
      expect(decoded).toContain("EXCITING");
    });
  });

  // The two switch keys draw their own setting in the artwork, so a row of
  // them can be told apart (#1352). The value and its geometry are
  // switch-target-value.ts's, tested there against the real icons.
  describe("switch keys draw the car they switch to (#1352)", () => {
    const decode = (settings: Parameters<typeof generateCameraControlsSvg>[0]): string =>
      decodeURIComponent(generateCameraControlsSvg(settings));
    const fontSizeOf = (svg: string): number => Number(svg.match(/font-size="([^"]+)"/)?.[1]);

    it.each([
      [7, ">7<"],
      [42, ">42<"],
      [199, ">199<"],
      // A digit string, as the setting is stored once leading zeros are kept (#1353).
      ["007", ">007<"],
    ])("should draw car number %s on a Switch by Car Number key", (carNumber, drawn) => {
      expect(decode({ target: "switch-by-car-number", carNumber })).toContain(drawn);
    });

    it("should draw 0 on a Switch by Car Number key that has no car number yet", () => {
      expect(decode({ target: "switch-by-car-number" })).toContain(">0<");
    });

    it.each([
      [1, ">P1<"],
      [3, ">P3<"],
      [12, ">P12<"],
    ])("should draw position %s as P<n> on a Switch by Position key", (position, drawn) => {
      expect(decode({ target: "switch-by-position", position })).toContain(drawn);
    });

    it("should draw P1 on a Switch by Position key that has no position yet", () => {
      expect(decode({ target: "switch-by-position" })).toContain(">P1<");
    });

    it("should leave no value placeholder in either key", () => {
      expect(decode({ target: "switch-by-car-number", carNumber: 42 })).not.toContain("{{");
      expect(decode({ target: "switch-by-position", position: 3 })).not.toContain("{{");
    });

    it("should draw each key's own setting, not the other key's", () => {
      const settings = { carNumber: 42, position: 3 };

      expect(decode({ target: "switch-by-car-number", ...settings })).not.toContain("P3");
      expect(decode({ target: "switch-by-position", ...settings })).not.toContain(">42<");
    });

    it("should draw a number longer than three digits smaller, so it stays in its box", () => {
      const threeDigits = fontSizeOf(decode({ target: "switch-by-car-number", carNumber: 199 }));
      const fiveDigits = fontSizeOf(decode({ target: "switch-by-car-number", carNumber: 12345 }));

      expect(fiveDigits).toBeLessThan(threeDigits);
    });

    it("should redraw with the new number when the setting changes", () => {
      expect(decode({ target: "switch-by-car-number", carNumber: 7 })).not.toBe(
        decode({ target: "switch-by-car-number", carNumber: 8 }),
      );
    });

    it("should pass no template values for a mode that draws no setting", () => {
      const assembleIcon = vi.mocked(deckCore.assembleIcon);

      generateCameraControlsSvg({ target: "focus-on-leader", carNumber: 42, position: 3 });
      expect(assembleIcon).toHaveBeenLastCalledWith(expect.objectContaining({ templateValues: undefined }));
    });
  });
});

describe("extractIconArtwork", () => {
  it("should strip svg wrapper, desc, background rect, filter group, and label text", () => {
    const input = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">
<desc>{"colors":{"backgroundColor":"#2a4a5a"}}</desc>
<g filter="url(#activity-state)">
  <rect x="0" y="0" width="144" height="144" fill="#2a4a5a"/>
  <g transform="translate(40, 27)"><path d="M10 10" fill="#fff"/></g>
  <text x="72" y="138" text-anchor="middle" fill="#fff">NOSE</text>
</g>
</svg>`;
    const result = extractIconArtwork(input);
    expect(result).toContain('<g transform="translate(40, 27)">');
    expect(result).toContain('<path d="M10 10" fill="#fff"/>');
    expect(result).not.toContain("<svg");
    expect(result).not.toContain("<desc>");
    expect(result).not.toContain("<rect");
    // Label text at y=138 should be stripped
    expect(result).not.toContain('y="138"');
    expect(result).not.toContain("activity-state");
  });

  it("should preserve artwork text elements that are not labels", () => {
    const input = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">
<desc>{"colors":{}}</desc>
<g filter="url(#activity-state)">
  <rect x="0" y="0" width="144" height="144" fill="#2a4a5a"/>
  <rect x="36" y="19" width="72" height="52" fill="#333"/>
  <text x="72" y="67" text-anchor="middle" fill="#2a4a5a" font-size="28" font-weight="bold">TV1</text>
  <text x="72" y="138" text-anchor="middle" fill="#fff">{{mainLabel}}</text>
</g>
</svg>`;
    const result = extractIconArtwork(input);
    expect(result).toContain("TV1");
    expect(result).toContain('y="67"');
    expect(result).not.toContain('y="138"');
  });

  it("should handle multiple artwork groups", () => {
    const input = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">
<desc>{"colors":{}}</desc>
<g filter="url(#activity-state)">
  <rect x="0" y="0" width="144" height="144" fill="#2a4a5a"/>
  <g transform="translate(27, 36)"><path d="M1 1" fill="#fff"/></g>
  <g transform="translate(116, 66)"><path d="M2 2" fill="#fff"/></g>
  <text x="72" y="138" text-anchor="middle" fill="#fff">LABEL</text>
</g>
</svg>`;
    const result = extractIconArtwork(input);
    expect(result).toContain("M1 1");
    expect(result).toContain("M2 2");
  });

  it("should return empty string for minimal SVG with no artwork", () => {
    const input = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">
<desc>{"colors":{}}</desc>
<g filter="url(#activity-state)">
  <rect x="0" y="0" width="144" height="144" fill="#2a4a5a"/>
  <text x="72" y="138" fill="#fff">LABEL</text>
</g>
</svg>`;
    const result = extractIconArtwork(input);
    expect(result.trim()).toBe("");
  });
});

describe("computeGridPositions", () => {
  it("should return 1 position at full size for count 1", () => {
    const positions = computeGridPositions(1);
    expect(positions).toHaveLength(1);
    expect(positions[0].size).toBe(144);
    expect(positions[0].x).toBe(0);
    expect(positions[0].y).toBe(0);
  });

  it("should return 2 positions for count 2", () => {
    const positions = computeGridPositions(2);
    expect(positions).toHaveLength(2);
    // Side by side: different x, same y
    expect(positions[0].y).toBe(positions[1].y);
    expect(positions[0].x).not.toBe(positions[1].x);
  });

  it("should return 3 positions in pyramid layout for count 3", () => {
    const positions = computeGridPositions(3);
    expect(positions).toHaveLength(3);
    // 1 on top row, 2 on bottom row
    expect(positions[0].y).toBeLessThan(positions[1].y);
    expect(positions[1].y).toBe(positions[2].y);
  });

  it("should return 4 positions in 2x2 grid for count 4", () => {
    const positions = computeGridPositions(4);
    expect(positions).toHaveLength(4);
    // 2 on top, 2 on bottom
    expect(positions[0].y).toBe(positions[1].y);
    expect(positions[2].y).toBe(positions[3].y);
    expect(positions[0].y).toBeLessThan(positions[2].y);
  });

  it("should return 5 positions in 2+3 layout for count 5", () => {
    const positions = computeGridPositions(5);
    expect(positions).toHaveLength(5);
    // 2 on top row, 3 on bottom row
    expect(positions[0].y).toBe(positions[1].y);
    expect(positions[2].y).toBe(positions[3].y);
    expect(positions[3].y).toBe(positions[4].y);
    expect(positions[0].y).toBeLessThan(positions[2].y);
  });

  it("should return 6 positions in 3+3 layout for count 6", () => {
    const positions = computeGridPositions(6);
    expect(positions).toHaveLength(6);
    // 3 on top row, 3 on bottom row
    expect(positions[0].y).toBe(positions[1].y);
    expect(positions[1].y).toBe(positions[2].y);
    expect(positions[3].y).toBe(positions[4].y);
    expect(positions[4].y).toBe(positions[5].y);
    expect(positions[0].y).toBeLessThan(positions[3].y);
  });

  it("should cap at 6 positions for counts above 6", () => {
    expect(computeGridPositions(7)).toHaveLength(6);
    expect(computeGridPositions(10)).toHaveLength(6);
    expect(computeGridPositions(20)).toHaveLength(6);
  });

  it("should produce consistent sizes within each count", () => {
    for (let count = 2; count <= 7; count++) {
      const positions = computeGridPositions(count);
      const sizes = new Set(positions.map((p) => p.size));
      expect(sizes.size).toBe(1);
    }
  });

  it("should produce larger icons for fewer items", () => {
    const size2 = computeGridPositions(2)[0].size;
    const size4 = computeGridPositions(4)[0].size;
    const size6 = computeGridPositions(6)[0].size;
    expect(size2).toBeGreaterThan(size4);
    expect(size4).toBeGreaterThan(size6);
  });
});

describe("generateCycleCameraGridSvg", () => {
  it("should produce a valid data URI", () => {
    const result = generateCycleCameraGridSvg(["Nose", "Cockpit", "Chase"], "next");
    expect(result).toContain("data:image/svg+xml");
  });

  it("should include nested SVGs for each selected group", () => {
    const groups = ["Nose", "Cockpit", "Chase"];
    const decoded = decodeURIComponent(generateCycleCameraGridSvg(groups, "next"));

    // Each group gets a <g transform> thumbnail
    for (const name of groups) {
      expect(decoded).toContain(`${name.toLowerCase().replaceAll(" ", "-")}-artwork`);
    }
  });

  it("should include CYCLE CAM label", () => {
    const decoded = decodeURIComponent(generateCycleCameraGridSvg(["Nose"], "next"));
    expect(decoded).toContain("CYCLE CAM");
  });

  it("should include CYCLE CAM label for previous direction", () => {
    const decoded = decodeURIComponent(generateCycleCameraGridSvg(["Nose"], "previous"));
    expect(decoded).toContain("CYCLE CAM");
    expect(decoded).toContain("nose-artwork");
  });

  it("should not show +N indicator when more than 6 groups", () => {
    const groups = ["Nose", "Cockpit", "Chase", "TV1", "TV2", "TV3", "Blimp"];
    const decoded = decodeURIComponent(generateCycleCameraGridSvg(groups, "next"));
    expect(decoded).not.toContain("+1");
  });

  it("should only include first 6 groups artwork when more than 6", () => {
    const groups = ["Nose", "Cockpit", "Chase", "TV1", "TV2", "TV3", "Blimp"];
    const decoded = decodeURIComponent(generateCycleCameraGridSvg(groups, "next"));
    expect(decoded).toContain("nose-artwork");
    expect(decoded).toContain("tv3-artwork");
    expect(decoded).not.toContain("blimp-artwork");
  });

  it("draws a custom group's thumbnail with the generic icon rather than dropping it (#1653)", () => {
    const decoded = decodeURIComponent(generateCycleCameraGridSvg(["DynamicTV"], "next"));

    expect(decoded).toContain("custom-artwork");
    expect(decoded).toContain("CYCLE CAM");
    expect(decoded).not.toContain("NEXT");
  });

  it("draws custom and standard groups side by side, in the subset's order (#1653)", () => {
    const decoded = decodeURIComponent(generateCycleCameraGridSvg(["DynamicTV", "TV1", "Grid_Pole"], "next"));

    expect(decoded.match(/custom-artwork/g)).toHaveLength(2);
    expect(decoded).toContain("tv1-artwork");
    // custom, standard, custom: TV1 sits between the two custom thumbnails.
    expect(decoded.indexOf("custom-artwork")).toBeLessThan(decoded.indexOf("tv1-artwork"));
    expect(decoded.lastIndexOf("custom-artwork")).toBeGreaterThan(decoded.indexOf("tv1-artwork"));
  });

  it("should fall back to static cycle icon for empty group list", () => {
    const result = generateCycleCameraGridSvg([], "next");
    const decoded = decodeURIComponent(result);
    expect(decoded).toContain("data:image/svg+xml");
    expect(decoded).toContain("NEXT");
    // Should NOT contain grid thumbnails
    expect(decoded).not.toContain("-artwork");
  });

  it("should produce different results for different group selections", () => {
    const result1 = generateCycleCameraGridSvg(["Nose", "Cockpit"], "next");
    const result2 = generateCycleCameraGridSvg(["Chase", "TV1"], "next");
    expect(result1).not.toBe(result2);
  });

  it("should render custom Title Text from titleOverrides in the grid label", () => {
    const decoded = decodeURIComponent(
      generateCycleCameraGridSvg(["Nose", "Cockpit"], "next", undefined, { titleText: "MY CAM" }),
    );
    expect(decoded).toContain("MY CAM");
    expect(decoded).not.toContain("CYCLE CAM");
  });

  it("should omit the grid label when titleOverrides hides the title", () => {
    const decoded = decodeURIComponent(
      generateCycleCameraGridSvg(["Nose", "Cockpit"], "next", undefined, { showTitle: false }),
    );
    expect(decoded).not.toContain("CYCLE CAM");
  });

  it("should apply titleOverrides on the static fallback icon (no group enabled)", () => {
    const decoded = decodeURIComponent(generateCycleCameraGridSvg([], "next", undefined, { titleText: "FALLBACK" }));
    expect(decoded).toContain("FALLBACK");
  });
});

describe("generateCameraSelectSvg (#959)", () => {
  it("draws a group's own icon with the key's title override", () => {
    const decoded = decodeURIComponent(
      generateCameraSelectSvg("TV Static", { titleOverrides: { titleText: "MY CAM" } }),
    );

    expect(decoded).toContain("tv-static-artwork");
    expect(decoded).toContain("MY CAM");
  });

  it("draws a group without an icon of its own with the generic icon and its name (#1653)", () => {
    const decoded = decodeURIComponent(
      generateCameraSelectSvg("Something New", {
        direction: "previous",
        cameraGroupSubset: JSON.stringify({ groups: { TV4: true } }),
      }),
    );

    expect(decoded).toContain("custom-artwork");
    expect(decoded).toContain("CAMERA\nSOMETHING NEW");
    expect(decoded).not.toContain("tv4-artwork");
  });

  it("honours the key's title override on a custom group's icon", () => {
    const decoded = decodeURIComponent(
      generateCameraSelectSvg("Something New", { titleOverrides: { titleText: "MY CAM" } }),
    );

    expect(decoded).toContain("custom-artwork");
    expect(decoded).toContain("MY CAM");
  });

  it("falls back to the key's grid, honouring its title override, only for an empty name", () => {
    const decoded = decodeURIComponent(
      generateCameraSelectSvg("", {
        direction: "previous",
        cameraGroupSubset: JSON.stringify({ groups: { TV4: true } }),
        titleOverrides: { titleText: "MY CAM" },
      }),
    );

    expect(decoded).toContain("tv4-artwork");
    expect(decoded).toContain("MY CAM");
  });

  describe("the grid placeholder in the unavailable look (#1653 review)", () => {
    const COLORS = { backgroundColor: "#123456", textColor: "#ff0000", graphic1Color: "#00cc00" };

    beforeEach(() => {
      vi.clearAllMocks();
      vi.mocked(deckCore.resolveIconColors).mockReturnValue(COLORS);
    });

    afterEach(() => {
      vi.mocked(deckCore.resolveIconColors).mockImplementation(() => ({}));
    });

    const subset = { cameraGroupSubset: JSON.stringify({ groups: { TV4: true, Drone: true } }) };

    it("greys and fades the grid, keeping its background, when unavailable", () => {
      const decoded = decodeURIComponent(generateCameraSelectSvg("", subset, true));

      expect(decoded).toContain("tv4-artwork");
      expect(decoded).toContain('fill="#123456"');
      expect(decoded).not.toContain("#00cc00");
      expect(decoded).toContain('<g opacity="0.35">');
    });

    it("draws the normal grid otherwise", () => {
      const decoded = decodeURIComponent(generateCameraSelectSvg("", subset));

      expect(decoded).toContain("#00cc00");
      expect(decoded).not.toContain("opacity=");
    });

    it("draws the static cycle icon, the grid's own fallback, in the unavailable look too", () => {
      const empty = { cameraGroupSubset: JSON.stringify({ groups: {} }) };

      generateCameraSelectSvg("", empty, true);
      expect(lastIconOptions().dimmed).toBe(true);

      generateCameraSelectSvg("", empty);
      expect(lastIconOptions().dimmed).toBeUndefined();
    });
  });
});

describe("a Change Camera key's group name (#1653)", () => {
  it("draws the named group's icon and upper-cased title, not the number's", () => {
    const decoded = decodeURIComponent(
      generateCameraControlsSvg({ target: "change-camera", cameraGroup: 9, cameraGroupName: "TV1" }),
    );

    expect(decoded).toContain("tv1-artwork");
    expect(decoded).toContain("CAMERA\nTV1");
    expect(decoded).not.toContain("cockpit-artwork");
  });

  it("draws a stored Pit Lane2 as Pit Lane 2", () => {
    const decoded = decodeURIComponent(
      generateCameraControlsSvg({ target: "change-camera", cameraGroupName: "Pit Lane2" }),
    );

    expect(decoded).toContain("pit-lane-2-artwork");
    expect(decoded).toContain("CAMERA\nPIT LANE 2");
  });

  it("titles a custom group with its upper-cased name, and honours a title override", () => {
    const decoded = decodeURIComponent(
      generateCameraControlsSvg({ target: "change-camera", cameraGroup: 9, cameraGroupName: "DynamicTV" }),
    );

    expect(decoded).toContain("custom-artwork");
    expect(decoded).toContain("CAMERA\nDYNAMICTV");
    expect(decoded).not.toContain("cockpit-artwork");

    const overridden = decodeURIComponent(
      generateCameraControlsSvg({
        target: "change-camera",
        cameraGroupName: "DynamicTV",
        titleOverrides: { titleText: "DRONE" },
      }),
    );

    expect(overridden).toContain("DRONE");
    expect(overridden).not.toContain("DYNAMICTV");
  });

  it("draws a group named like an object property as an ordinary custom group", () => {
    for (const name of ["constructor", "toString", "__proto__"]) {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "change-camera", cameraGroupName: name }));

      expect(decoded).toContain(`CAMERA\n${name.toUpperCase()}`);
    }

    expect(decodeURIComponent(generateCameraSelectSvg("toString", {}))).toContain("custom-artwork");
  });

  it("draws the unavailable look only when asked to", () => {
    generateCameraControlsSvg({ target: "change-camera", cameraGroupName: "DynamicTV" }, false, true);
    expect(lastIconOptions().dimmed).toBe(true);
    expect(lastIconOptions().border?.borderColor).not.toBe("#00aaff");

    generateCameraControlsSvg({ target: "change-camera", cameraGroupName: "DynamicTV" });
    expect(lastIconOptions().dimmed).toBeUndefined();
    expect(lastIconOptions().border?.borderColor).toBe("#00aaff");
  });
});

describe("one generic icon for every custom camera group (#1653)", () => {
  it("draws a Change Camera key on a custom group with the generic icon and the upper-cased name", () => {
    const decoded = decodeURIComponent(
      generateCameraControlsSvg({ target: "change-camera", cameraGroupName: "Grid_Pole" }),
    );

    expect(decoded).toContain("custom-artwork");
    expect(decoded).toContain("CAMERA\nGRID_POLE");
  });

  it("keeps a standard group's own icon", () => {
    const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "change-camera", cameraGroupName: "tv1" }));

    expect(decoded).toContain("tv1-artwork");
    expect(decoded).not.toContain("custom-artwork");
  });

  it("keeps a standard group's own icon for a name typed in another case or spelling", () => {
    for (const [name, artwork] of [
      ["pit lane2", "pit-lane-2-artwork"],
      ["TV STATIC", "tv-static-artwork"],
      ["far chase", "far-chase-artwork"],
    ]) {
      const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "change-camera", cameraGroupName: name }));

      expect(decoded).toContain(artwork);
      expect(decoded).not.toContain("custom-artwork");
    }
  });

  it("greys the generic icon on a key whose custom group the session lacks", () => {
    const decoded = decodeURIComponent(
      generateCameraControlsSvg({ target: "change-camera", cameraGroupName: "Drone" }, false, true),
    );

    expect(decoded).toContain("custom-artwork");
    expect(lastIconOptions().dimmed).toBe(true);
  });

  it("shows the generic icon in the Cycle Camera grid preview for a ticked custom group", () => {
    const decoded = decodeURIComponent(
      generateCameraControlsSvg({
        target: "cycle-camera",
        direction: "next",
        cameraGroupSubset: JSON.stringify({ groups: { DynamicTV: true, TV1: true } }),
      }),
    );

    expect(decoded).toContain("custom-artwork");
    expect(decoded).toContain("tv1-artwork");
  });

  it("draws the generic glyph for a custom group on the dial", () => {
    expect(JSON.stringify(resolveGroupGlyph("DynamicTV"))).toContain("custom-artwork");
    expect(JSON.stringify(resolveGroupGlyph("TV1"))).toContain("tv1-artwork");
    expect(resolveGroupGlyph("")).toBeNull();
  });
});

describe("the Auto Group key (#1656)", () => {
  describe("autoGroupKeyState", () => {
    it("is on for the owner and off for any other key while a candidate exists", () => {
      expect(autoGroupKeyState(true, false)).toBe("on");
      expect(autoGroupKeyState(false, false)).toBe("off");
    });

    it("is N/A with no candidate, the owner's included", () => {
      expect(autoGroupKeyState(false, true)).toBe("na");
      expect(autoGroupKeyState(true, true)).toBe("na");
    });
  });

  describe("the tri-state key (Pit Crew toggle layout)", () => {
    const lastBorderState = (): unknown => vi.mocked(deckCore.resolveBorderSettings).mock.calls.at(-1)?.[3];

    it.each([
      ["on", statusBarOn(), "#2ecc71"],
      ["off", statusBarOff(), "#e74c3c"],
      ["na", statusBarNA(), "#888888"],
    ] as const)("draws %s with its status bar and the same state colour on the border", (state, bar, colour) => {
      const svg = decodeURIComponent(generateAutoGroupKeySvg({}, state));

      expect(svg).toContain('data-template="auto-group"');
      expect(svg).toContain(bar);
      expect(lastBorderState()).toBe(borderColorForState(state));
      expect(borderColorForState(state)).toBe(colour);
    });

    it("draws the artwork, coloured, above the status bar", () => {
      vi.mocked(deckCore.resolveIconColors).mockReturnValueOnce({ graphic1Color: "#abcdef" });

      const svg = decodeURIComponent(generateAutoGroupKeySvg({}, "on"));

      expect(svg).toContain('data-art="auto-group" fill="#abcdef"');
      // Fitted into y 8..92: the bar starts at 100, with the Pit Crew toggles' 8-unit gap.
      expect(svg).toContain('data-area="8,84"');
      expect(svg.indexOf('data-art="auto-group"')).toBeLessThan(svg.indexOf(statusBarOn()));
      expect(vi.mocked(deckCore.applyGraphicTransform).mock.calls.at(-1)?.[1]).toEqual({
        x: 0,
        y: 0,
        width: 84,
        height: 75,
      });
    });

    it("hides the title by its template, with AUTO GROUP as the default text a per-key override shows", () => {
      vi.mocked(deckCore.resolveTitleSettings).mockReturnValueOnce({
        showTitle: false,
        showGraphics: true,
        titleText: AUTO_GROUP_TITLE,
        bold: true,
        fontSize: 9,
        position: "top",
        customPosition: 0,
      });

      const hidden = decodeURIComponent(generateAutoGroupKeySvg({}, "off"));

      expect(AUTO_GROUP_TITLE).toBe("AUTO\nGROUP");
      expect(vi.mocked(deckCore.resolveTitleSettings).mock.calls.at(-1)?.[3]).toBe(AUTO_GROUP_TITLE);
      expect(hidden).not.toContain(AUTO_GROUP_TITLE);

      const shown = decodeURIComponent(generateAutoGroupKeySvg({ titleOverrides: { showTitle: true } }, "off"));

      expect(shown).toContain(`<text>${AUTO_GROUP_TITLE}</text>`);
    });

    it("draws no artwork when the graphic is hidden, keeping the status bar", () => {
      vi.mocked(deckCore.resolveTitleSettings).mockReturnValueOnce({
        showTitle: false,
        showGraphics: false,
        titleText: AUTO_GROUP_TITLE,
        bold: true,
        fontSize: 9,
        position: "top",
        customPosition: 0,
      });

      const svg = decodeURIComponent(generateAutoGroupKeySvg({}, "on"));

      expect(svg).not.toContain('data-art="auto-group"');
      expect(svg).toContain(statusBarOn());
    });

    it("is what generateCameraControlsSvg draws for the mode, never through the unavailable look", () => {
      const svg = decodeURIComponent(generateCameraControlsSvg({ target: "auto-group" }, false, true, "na"));

      expect(svg).toContain(statusBarNA());
      expect(vi.mocked(deckCore.assembleIcon)).not.toHaveBeenCalled();
    });

    it("defaults to off through generateCameraControlsSvg", () => {
      const svg = decodeURIComponent(generateCameraControlsSvg({ target: "auto-group" }));

      expect(svg).toContain(statusBarOff());
      expect(lastBorderState()).toBe(borderColorForState("off"));
    });

    it("passes no state border for any other mode", () => {
      generateCameraControlsSvg({ target: "focus-your-car" }, false, false, "on");

      expect(lastBorderState()).toBeUndefined();
    });
  });
});

it("uses the focus-select-car icon, not the focus-your-car fallback", () => {
  const decoded = decodeURIComponent(generateCameraControlsSvg({ target: "focus-select-car" }));

  // Distinctive content from the mocked focus-select-car.svg module (see
  // the vi.mock near the top of this file) — proves the mode is actually
  // wired into FOCUS_ICONS/FOCUS_TITLES rather than silently falling back.
  expect(decoded).toContain("focus-select-car");
  expect(decoded).toContain("PICK CAR");
  expect(decoded).toContain("FOCUS");
  // Must NOT contain the focus-your-car fallback's distinctive content.
  expect(decoded).not.toContain("focus-your-car");
  expect(decoded).not.toContain("YOUR CAR");
});

it("should have icon SVGs for all groups", () => {
  for (const [, group] of Object.entries(CAMERA_GROUP_MAP)) {
    expect(group.icon).toBeTruthy();
  }
});
