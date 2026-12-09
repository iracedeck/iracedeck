import { migrateLegacyActionToMode, migrationUpdate } from "@iracedeck/deck-core";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContextSettingsActionBase } from "../../shared/context-settings-action.test-support.js";
import { passThroughDialFunnel } from "../../shared/dial-funnel.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import {
  areAllTiresOn,
  areLeftTiresOn,
  areRightTiresOn,
  buildTireToggleMacro,
  coerceTireRequest,
  doCurrentTiresMatch,
  generateTireIcon,
  generateTireServiceSvg,
  generateToggleTiresIconContent,
  getCompoundColor,
  getCompoundName,
  getDriverTires,
  isTireSelected,
  migrateTireSettings,
  resolveToggleMode,
  tireDefaultsSeed,
  TireService,
  TireServiceSettings,
  tireToggleModeFields,
} from "./tire-service.js";

const {
  mockSendMessage,
  mockPitTireCompound,
  mockPitClearTires,
  mockGetCommands,
  mockGetConnectionStatus,
  mockGetCurrentTelemetry,
  mockGetSessionInfo,
  mockGetTireChangeGranularity,
} = vi.hoisted(() => ({
  mockSendMessage: vi.fn(async () => true),
  mockPitTireCompound: vi.fn(() => true),
  mockPitClearTires: vi.fn(() => true),
  mockGetCommands: vi.fn(() => ({
    chat: {
      sendMessage: mockSendMessage,
    },
    pit: {
      tireCompound: mockPitTireCompound,
      clearTires: mockPitClearTires,
    },
  })),
  mockGetConnectionStatus: vi.fn(() => true),
  mockGetCurrentTelemetry: vi.fn(() => ({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 0 })),
  mockGetSessionInfo: vi.fn((): Record<string, unknown> | null => null),
  mockGetTireChangeGranularity: vi.fn((_telemetry: unknown): "corner" | "side" | "all" | null => null),
}));

vi.mock("@iracedeck/icons/tire-service/change-all-tires.svg", () => ({
  default: "<svg>change-all-tires-icon</svg>",
}));

vi.mock("@iracedeck/icons/tire-service/clear-tires.svg", () => ({
  default: "<svg>clear-tires-icon</svg>",
}));

vi.mock("@iracedeck/icons/tire-service/toggle-tires.svg", () => ({
  default:
    '<svg><desc>{"colors":{"backgroundColor":"#3a2a2a","textColor":"#ffffff","graphic1Color":"#888888"},"title":{"text":"TIRES"}}</desc><g>toggle-tires-car</g></svg>',
}));

vi.mock("@iracedeck/iracing-sdk", () => ({
  getTireChangeGranularity: mockGetTireChangeGranularity,
  hasFlag: vi.fn((value: number, flag: number) => (value & flag) !== 0),
  PitSvFlags: {
    LFTireChange: 0x0001,
    RFTireChange: 0x0002,
    LRTireChange: 0x0004,
    RRTireChange: 0x0008,
  },
}));

vi.mock("@iracedeck/deck-iracing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-iracing")>()),
  getCommands: mockGetCommands,
  getSDK: vi.fn(() => ({ sdk: { getSessionInfo: mockGetSessionInfo } })),
}));

vi.mock("@iracedeck/deck-core", async (importOriginal) => ({
  CommonSettings: {
    extend: () => {
      const defaults = { mode: "change-all-tires", tires: ["lf", "rf", "lr", "rr"], addedWithVersion: "0.0.0" };
      const schema = {
        parse: (data: Record<string, unknown>) => ({ ...defaults, ...data }),
        safeParse: (data: Record<string, unknown>) => ({ success: true, data: { ...defaults, ...data } }),
      };

      return schema;
    },
    parse: (data: Record<string, unknown>) => ({ ...data }),
    safeParse: (data: Record<string, unknown>) => ({ success: true, data: { ...data } }),
  },
  // The base's settings half is the REAL per-context record (#1761, #1928):
  // the rename and the defaults merge onto the newest settings.
  ConnectionStateAwareAction: class MockConnectionStateAwareAction
    extends (await import("../../shared/context-settings-action.test-support.js")).ContextSettingsActionBase
  {
    setDialImage = passThroughDialFunnel().setDialImage;
    setDialNameCard = passThroughDialFunnel().setDialNameCard;
    logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    sdkController = {
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
      getConnectionStatus: mockGetConnectionStatus,
      getCurrentTelemetry: mockGetCurrentTelemetry,
    };
    setKeyImage = vi.fn();
    setRegenerateCallback = vi.fn();
    updateKeyImage = vi.fn();
  },
  // The REAL migration and its gate (#1794), which the action's rename writes through.
  migrateLegacyActionToMode: (await importOriginal<typeof import("@iracedeck/deck-core")>()).migrateLegacyActionToMode,
  migrationUpdate: (await importOriginal<typeof import("@iracedeck/deck-core")>()).migrationUpdate,
  applyGraphicTransform: vi.fn((_content: string) => _content),
  computeGraphicArea: vi.fn(() => ({ x: 8, y: 8, width: 128, height: 128 })),
  extractGraphicContent: vi.fn((svg: string) =>
    svg
      .replace(/<\/?svg[^>]*>/g, "")
      .replace(/<desc>[\s\S]*?<\/desc>/, "")
      .trim(),
  ),
  generateBorderParts: vi.fn(() => ({ defs: "", rects: "" })),
  generateTitleText: vi.fn((opts: { text: string; fill: string }) =>
    opts.text ? `<text fill="${opts.fill}">${opts.text}</text>` : "",
  ),
  getGlobalBorderSettings: vi.fn(() => ({})),
  getGlobalGraphicSettings: vi.fn(() => ({})),
  ICON_BASE_TEMPLATE: "<svg>{{backgroundColor}}|{{borderContent}}|{{graphicContent}}|{{titleContent}}</svg>",
  LogLevel: { Info: 2 },
  // tire-service no longer reads SVG viewBox; toggle-tires.svg keeps 144x144 with hardcoded combined bounds.
  generateIconText: vi.fn(
    (opts: { text: string; fontSize: number; fill: string }) => `<text fill="${opts.fill}">${opts.text}</text>`,
  ),
  getGlobalTitleSettings: vi.fn(() => ({})),
  resolveBorderSettings: vi.fn((_svg: unknown, _global: unknown, _overrides?: unknown, _stateColor?: string) => ({
    enabled: false,
    borderWidth: 7,
    borderColor: "#00aaff",
    glowEnabled: true,
    glowWidth: 18,
  })),
  resolveGraphicSettings: vi.fn(() => ({ scale: 1 })),
  resolveTitleSettings: vi.fn((_svg: unknown, _global: unknown, _overrides: unknown, defaultTitle?: string) => ({
    showTitle: true,
    showGraphics: true,
    titleText: defaultTitle ?? "",
    bold: true,
    fontSize: 18,
    position: "bottom" as const,
    customPosition: 0,
  })),
  assembleIcon: vi.fn(
    ({ graphicSvg, title }: { graphicSvg: string; colors: unknown; title: { titleText: string } }) => {
      const encoded = encodeURIComponent(`<svg>${graphicSvg}${title?.titleText ?? ""}</svg>`);

      return `data:image/svg+xml,${encoded}`;
    },
  ),
  resolveIconColors: vi.fn((_svg, _global, _overrides) => ({})),
  renderIconTemplate: vi.fn((template: string, data: Record<string, string>) => {
    const knownKeys = ["iconContent", "textElement", "graphicContent", "titleContent", "mainLabel", "subLabel"];
    const parts = knownKeys.map((k) => data[k]).filter(Boolean);

    if (parts.length > 0) {
      return `<svg>${parts.join("|")}</svg>`;
    }

    // For colorization calls (no known keys), return template with mustache vars replaced
    let result = template;

    for (const [key, val] of Object.entries(data)) {
      result = result.replace(new RegExp(`\\{\\{${key}\\}\\}`, "g"), val);
    }

    return result;
  }),
  svgToDataUri: vi.fn((svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`),
}));

vi.mock("@iracedeck/settings", () => ({
  getGlobalColors: vi.fn(() => ({})),
}));

function fakeEvent(actionId: string, settings: Record<string, unknown> = {}) {
  return {
    action: {
      id: actionId,
      setTitle: vi.fn(),
      setImage: vi.fn(),
      setSettings: vi.fn().mockResolvedValue(undefined),
      isKey: () => true,
    },
    payload: { settings },
  };
}

describe("TireService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetConnectionStatus.mockReturnValue(true);
    mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 0 });
    mockGetTireChangeGranularity.mockReturnValue(null);
  });

  describe("getDriverTires", () => {
    it("should return tires from session info", () => {
      mockGetSessionInfo.mockReturnValue({
        DriverInfo: {
          DriverTires: [
            { TireIndex: 0, TireCompoundType: "Hard" },
            { TireIndex: 1, TireCompoundType: "Wet" },
          ],
        },
      });

      expect(getDriverTires()).toEqual([
        { TireIndex: 0, TireCompoundType: "Hard" },
        { TireIndex: 1, TireCompoundType: "Wet" },
      ]);
    });

    it("should return fallback when session info is null", () => {
      mockGetSessionInfo.mockReturnValue(null);

      expect(getDriverTires()).toEqual([{ TireIndex: 0, TireCompoundType: "Dry" }]);
    });

    it("should return fallback when DriverTires is missing", () => {
      mockGetSessionInfo.mockReturnValue({ DriverInfo: {} });

      expect(getDriverTires()).toEqual([{ TireIndex: 0, TireCompoundType: "Dry" }]);
    });

    it("should return fallback when DriverTires is empty", () => {
      mockGetSessionInfo.mockReturnValue({
        DriverInfo: { DriverTires: [] },
      });

      expect(getDriverTires()).toEqual([{ TireIndex: 0, TireCompoundType: "Dry" }]);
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

  describe("getCompoundName", () => {
    it("should return DRY/WET for 2 compounds when one is Wet", () => {
      mockGetSessionInfo.mockReturnValue({
        DriverInfo: {
          DriverTires: [
            { TireIndex: 0, TireCompoundType: "Hard" },
            { TireIndex: 1, TireCompoundType: "Wet" },
          ],
        },
      });

      expect(getCompoundName(0)).toBe("DRY");
      expect(getCompoundName(1)).toBe("WET");
    });

    it("should uppercase single compound name", () => {
      mockGetSessionInfo.mockReturnValue({
        DriverInfo: {
          DriverTires: [{ TireIndex: 0, TireCompoundType: "Soft" }],
        },
      });

      expect(getCompoundName(0)).toBe("SOFT");
    });

    it("should use actual names for 3+ compounds", () => {
      mockGetSessionInfo.mockReturnValue({
        DriverInfo: {
          DriverTires: [
            { TireIndex: 0, TireCompoundType: "Soft" },
            { TireIndex: 1, TireCompoundType: "Medium" },
            { TireIndex: 2, TireCompoundType: "Hard" },
          ],
        },
      });

      expect(getCompoundName(0)).toBe("Soft");
      expect(getCompoundName(1)).toBe("Medium");
      expect(getCompoundName(2)).toBe("Hard");
    });

    it("should return DRY when session info unavailable (single fallback)", () => {
      mockGetSessionInfo.mockReturnValue(null);

      expect(getCompoundName(0)).toBe("DRY");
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

  describe("areAllTiresOn", () => {
    it("should return true when all four tires are selected", () => {
      expect(areAllTiresOn({ tires: ["lf", "rf", "lr", "rr"] })).toBe(true);
    });

    it("should return false when any tire is missing", () => {
      expect(areAllTiresOn({ tires: ["lf", "rf", "lr"] })).toBe(false);
      expect(areAllTiresOn({ tires: ["rf", "lr", "rr"] })).toBe(false);
    });

    it("should return false when no tires are selected", () => {
      expect(areAllTiresOn({ tires: [] })).toBe(false);
    });

    it("should return false for duplicate entries that reach length 4", () => {
      expect(areAllTiresOn({ tires: ["lf", "lf", "lf", "lf"] as any })).toBe(false);
    });
  });

  describe("areLeftTiresOn", () => {
    it("should return true when exactly LF and LR are selected", () => {
      expect(areLeftTiresOn({ tires: ["lf", "lr"] })).toBe(true);
    });

    it("should return false when right-side tires are also selected", () => {
      expect(areLeftTiresOn({ tires: ["lf", "rf", "lr"] })).toBe(false);
      expect(areLeftTiresOn({ tires: ["lf", "lr", "rr"] })).toBe(false);
    });

    it("should return false when all tires are selected", () => {
      expect(areLeftTiresOn({ tires: ["lf", "rf", "lr", "rr"] })).toBe(false);
    });

    it("should return false when only one left tire is selected", () => {
      expect(areLeftTiresOn({ tires: ["lf"] })).toBe(false);
      expect(areLeftTiresOn({ tires: ["lr"] })).toBe(false);
    });

    it("should return false for duplicate entries", () => {
      expect(areLeftTiresOn({ tires: ["lf", "lf"] as any })).toBe(false);
      expect(areLeftTiresOn({ tires: ["lr", "lr"] as any })).toBe(false);
    });
  });

  describe("areRightTiresOn", () => {
    it("should return true when exactly RF and RR are selected", () => {
      expect(areRightTiresOn({ tires: ["rf", "rr"] })).toBe(true);
    });

    it("should return false when left-side tires are also selected", () => {
      expect(areRightTiresOn({ tires: ["lf", "rf", "rr"] })).toBe(false);
      expect(areRightTiresOn({ tires: ["rf", "lr", "rr"] })).toBe(false);
    });

    it("should return false when all tires are selected", () => {
      expect(areRightTiresOn({ tires: ["lf", "rf", "lr", "rr"] })).toBe(false);
    });

    it("should return false when only one right tire is selected", () => {
      expect(areRightTiresOn({ tires: ["rf"] })).toBe(false);
      expect(areRightTiresOn({ tires: ["rr"] })).toBe(false);
    });

    it("should return false for duplicate entries", () => {
      expect(areRightTiresOn({ tires: ["rf", "rf"] as any })).toBe(false);
      expect(areRightTiresOn({ tires: ["rr", "rr"] as any })).toBe(false);
    });
  });

  describe("buildTireToggleMacro", () => {
    it("should use shorthand #!t for all tires", () => {
      expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["lf", "rf", "lr", "rr"] } as any)).toBe("#!t");
    });

    it("should use shorthand #!l for left side only", () => {
      expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["lf", "lr"] } as any)).toBe("#!l");
    });

    it("should use shorthand #!r for right side only", () => {
      expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["rf", "rr"] } as any)).toBe("#!r");
    });

    it("should use per-tire macro for front tires only", () => {
      expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["lf", "rf"] } as any)).toBe("#!lf !rf");
    });

    it("should use per-tire macro for rear tires only", () => {
      expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["lr", "rr"] } as any)).toBe("#!lr !rr");
    });

    it("should use per-tire macro for diagonal tires", () => {
      expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["lf", "rr"] } as any)).toBe("#!lf !rr");
    });

    it("should build macro for single tire", () => {
      expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["rr"] } as any)).toBe("#!rr");
    });

    it("should return null when no tires configured", () => {
      expect(buildTireToggleMacro({ mode: "toggle-tires", tires: [] } as any)).toBeNull();
    });
  });

  describe("coerceTireRequest", () => {
    const ALL = ["lf", "rf", "lr", "rr"] as const;
    const singles = [["lf"], ["rf"], ["lr"], ["rr"]] as const;

    it.each([null, "corner"] as const)("leaves every set unchanged at %s granularity", (g) => {
      for (const set of [[], ["lf"], ["rr"], ["lf", "rf"], ["lf", "rr"], ["lf", "rf", "lr"], [...ALL]] as const) {
        expect(coerceTireRequest([...set], g)).toEqual([...set]);
      }
    });

    it("keeps the requested order at corner granularity", () => {
      expect(coerceTireRequest(["rr", "lf"], "corner")).toEqual(["rr", "lf"]);
    });

    it("expands a single corner to its side pair on per-side cars", () => {
      expect(coerceTireRequest(["lf"], "side")).toEqual(["lf", "lr"]);
      expect(coerceTireRequest(["lr"], "side")).toEqual(["lf", "lr"]);
      expect(coerceTireRequest(["rf"], "side")).toEqual(["rf", "rr"]);
      expect(coerceTireRequest(["rr"], "side")).toEqual(["rf", "rr"]);
    });

    it("expands corners on both sides to all four on per-side cars", () => {
      expect(coerceTireRequest(["lf", "rf"], "side")).toEqual([...ALL]);
      expect(coerceTireRequest(["lf", "rr"], "side")).toEqual([...ALL]);
      expect(coerceTireRequest(["lr", "rr"], "side")).toEqual([...ALL]);
    });

    it("keeps an already-whole side on per-side cars", () => {
      expect(coerceTireRequest(["lf", "lr"], "side")).toEqual(["lf", "lr"]);
      expect(coerceTireRequest(["rr", "rf"], "side")).toEqual(["rf", "rr"]);
    });

    it("expands any non-empty set to all four on all-four cars", () => {
      for (const set of [...singles, ["lf", "lr"], ["rf", "rr"], ["lf", "rr"], ["lf", "rf", "lr"], [...ALL]] as const) {
        expect(coerceTireRequest([...set], "all")).toEqual([...ALL]);
      }
    });

    it("keeps an empty set empty at every granularity", () => {
      for (const g of [null, "corner", "side", "all"] as const) {
        expect(coerceTireRequest([], g)).toEqual([]);
      }
    });

    it("only ever yields shorthand macros on coarse cars", () => {
      for (const g of ["side", "all"] as const) {
        for (const set of [...singles, ["lf", "rf"], ["lf", "rr"], ["lr", "rr"], ["lf", "rf", "lr"]] as const) {
          const tires = coerceTireRequest([...set], g);
          expect(["#!t", "#!l", "#!r"]).toContain(
            buildTireToggleMacro(TireServiceSettings.parse({ mode: "toggle-tires", tires })),
          );
        }
      }
    });
  });

  describe("doCurrentTiresMatch", () => {
    it("should return true when all tires configured and all on", () => {
      expect(doCurrentTiresMatch({ tires: ["lf", "rf", "lr", "rr"] }, { lf: true, rf: true, lr: true, rr: true })).toBe(
        true,
      );
    });

    it("should return true when right side configured and right side on", () => {
      expect(doCurrentTiresMatch({ tires: ["rf", "rr"] }, { lf: false, rf: true, lr: false, rr: true })).toBe(true);
    });

    it("should return true when left side configured and left side on", () => {
      expect(doCurrentTiresMatch({ tires: ["lf", "lr"] }, { lf: true, rf: false, lr: true, rr: false })).toBe(true);
    });

    it("should return false when all tires on but only right side configured", () => {
      expect(doCurrentTiresMatch({ tires: ["rf", "rr"] }, { lf: true, rf: true, lr: true, rr: true })).toBe(false);
    });

    it("should return false when no tires on but tires configured", () => {
      expect(
        doCurrentTiresMatch({ tires: ["lf", "rf", "lr", "rr"] }, { lf: false, rf: false, lr: false, rr: false }),
      ).toBe(false);
    });

    it("should return true when no tires configured and no tires on", () => {
      expect(doCurrentTiresMatch({ tires: [] }, { lf: false, rf: false, lr: false, rr: false })).toBe(true);
    });

    it("should return false when left side on but right side configured", () => {
      expect(doCurrentTiresMatch({ tires: ["rf", "rr"] }, { lf: true, rf: false, lr: true, rr: false })).toBe(false);
    });

    it("matches a coerced all-four set against all four checked (all-of reading)", () => {
      const tires = coerceTireRequest(["lf"], "all");
      expect(doCurrentTiresMatch({ tires }, { lf: true, rf: true, lr: true, rr: true })).toBe(true);
      expect(doCurrentTiresMatch({ tires }, { lf: true, rf: true, lr: true, rr: false })).toBe(false);
    });

    it("matches a coerced side set against that side checked", () => {
      const tires = coerceTireRequest(["rr"], "side");
      expect(doCurrentTiresMatch({ tires }, { lf: false, rf: true, lr: false, rr: true })).toBe(true);
    });
  });

  describe("resolveToggleMode", () => {
    it("should return explicit toggleMode when set to select", () => {
      expect(resolveToggleMode({ toggleMode: "select", addedWithVersion: "0.0.0" } as any)).toBe("select");
    });

    it("should return explicit toggleMode when set to toggle", () => {
      expect(resolveToggleMode({ toggleMode: "toggle", addedWithVersion: "1.13.0" } as any)).toBe("toggle");
    });

    it("should default to toggle for pre-existing instances (0.0.0)", () => {
      expect(resolveToggleMode({ addedWithVersion: "0.0.0" } as any)).toBe("toggle");
    });

    it("should default to toggle for instances added before 1.13.0", () => {
      expect(resolveToggleMode({ addedWithVersion: "1.12.0" } as any)).toBe("toggle");
    });

    it("should default to select for instances added at 1.13.0", () => {
      expect(resolveToggleMode({ addedWithVersion: "1.13.0" } as any)).toBe("select");
    });

    it("should default to select for instances added after 1.13.0", () => {
      expect(resolveToggleMode({ addedWithVersion: "2.0.0" } as any)).toBe("select");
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

  describe("generateTireServiceSvg", () => {
    const noTires = { lf: false, rf: false, lr: false, rr: false };
    const allTires = { lf: true, rf: true, lr: true, rr: true };

    describe("change-all-tires mode", () => {
      it("should generate a valid data URI", () => {
        const result = generateTireServiceSvg(
          TireServiceSettings.parse({ mode: "change-all-tires", tires: ["lf", "rf", "lr", "rr"] }),
          noTires,
        );
        expect(result).toContain("data:image/svg+xml");
      });

      it("should include CHANGE and ALL TIRES labels", () => {
        const result = generateTireServiceSvg(
          TireServiceSettings.parse({ mode: "change-all-tires", tires: ["lf", "rf", "lr", "rr"] }),
          noTires,
        );
        const decoded = decodeURIComponent(result);
        expect(decoded).toContain("CHANGE");
        expect(decoded).toContain("ALL TIRES");
      });
    });

    describe("toggle-tires mode", () => {
      it("should generate a valid data URI", () => {
        const result = generateTireServiceSvg(
          TireServiceSettings.parse({ mode: "toggle-tires", tires: ["lf", "rf", "lr", "rr"] }),
          noTires,
        );
        expect(result).toContain("data:image/svg+xml");
      });

      it("should show red for configured but inactive tires", () => {
        const result = generateTireServiceSvg(
          TireServiceSettings.parse({ mode: "toggle-tires", tires: ["lf", "rf", "lr", "rr"] }),
          noTires,
        );
        const decoded = decodeURIComponent(result);
        expect(decoded).toContain("#FF4444");
      });

      it("should show green for configured and active tires", () => {
        const result = generateTireServiceSvg(
          TireServiceSettings.parse({ mode: "toggle-tires", tires: ["lf", "rf", "lr", "rr"] }),
          allTires,
        );
        const decoded = decodeURIComponent(result);
        expect(decoded).toContain("#44FF44");
      });

      it("should show black for unconfigured tires", () => {
        const result = generateTireServiceSvg(TireServiceSettings.parse({ mode: "toggle-tires", tires: [] }), allTires);
        const decoded = decodeURIComponent(result);
        expect(decoded).toContain("#000000ff");
      });

      it("should include car content in output", () => {
        const result = generateTireServiceSvg(
          TireServiceSettings.parse({ mode: "toggle-tires", tires: ["lf", "rf", "lr", "rr"] }),
          noTires,
        );
        const decoded = decodeURIComponent(result);
        expect(decoded).toContain("toggle-tires-car");
      });

      it("should include title text", () => {
        const result = generateTireServiceSvg(
          TireServiceSettings.parse({ mode: "toggle-tires", tires: ["lf", "rf", "lr", "rr"] }),
          noTires,
        );
        const decoded = decodeURIComponent(result);
        expect(decoded).toContain("TIRES");
      });
    });

    describe("change-compound mode", () => {
      const compoundSettings = TireServiceSettings.parse({ mode: "change-compound", tires: ["lf", "rf", "lr", "rr"] });

      beforeEach(() => {
        mockGetSessionInfo.mockReturnValue({
          DriverInfo: {
            DriverTires: [
              { TireIndex: 0, TireCompoundType: "Hard" },
              { TireIndex: 1, TireCompoundType: "Wet" },
            ],
          },
        });
      });

      it("should generate a valid data URI", () => {
        const result = generateTireServiceSvg(compoundSettings, noTires, { player: 0, pitSv: 0 });
        expect(result).toContain("data:image/svg+xml");
      });

      it("should show Stay on DRY when player and pit service are both dry", () => {
        const result = generateTireServiceSvg(compoundSettings, noTires, { player: 0, pitSv: 0 });
        const decoded = decodeURIComponent(result);
        expect(decoded).toContain("STAYING ON");
        expect(decoded).toContain("DRY");
      });

      it("should show Change to WET when player is dry but pit service is wet", () => {
        const result = generateTireServiceSvg(compoundSettings, noTires, { player: 0, pitSv: 1 });
        const decoded = decodeURIComponent(result);
        expect(decoded).toContain("CHANGE TO");
        expect(decoded).toContain("WET");
      });

      it("dims the badge and adds a green confirm mark only when staying on the same compound", () => {
        const staying = decodeURIComponent(generateTireServiceSvg(compoundSettings, noTires, { player: 1, pitSv: 1 }));
        expect(staying).toContain('opacity="0.55"'); // badge dimmed when nothing will change
        expect(staying).toContain("#2ecc71"); // green confirm badge

        const changing = decodeURIComponent(generateTireServiceSvg(compoundSettings, noTires, { player: 0, pitSv: 1 }));
        expect(changing).not.toContain('opacity="0.55"'); // vivid when a change is pending
      });

      it("should show Stay on WET when player and pit service are both wet", () => {
        const result = generateTireServiceSvg(compoundSettings, noTires, { player: 1, pitSv: 1 });
        const decoded = decodeURIComponent(result);
        expect(decoded).toContain("STAYING ON");
        expect(decoded).toContain("WET");
      });

      it("should show Change to DRY when player is wet but pit service is dry", () => {
        const result = generateTireServiceSvg(compoundSettings, noTires, { player: 1, pitSv: 0 });
        const decoded = decodeURIComponent(result);
        expect(decoded).toContain("CHANGE TO");
        expect(decoded).toContain("DRY");
      });

      it("should default to Stay on DRY when compound is not provided", () => {
        const result = generateTireServiceSvg(compoundSettings, noTires);
        const decoded = decodeURIComponent(result);
        expect(decoded).toContain("STAYING ON");
        expect(decoded).toContain("DRY");
      });

      it("should use compound color in tire icon", () => {
        const result = generateTireServiceSvg(compoundSettings, noTires, { player: 0, pitSv: 1 });
        const decoded = decodeURIComponent(result);
        // Wet compound uses blue
        expect(decoded).toContain("#3498db");
      });
    });

    describe("clear-tires mode", () => {
      it("should generate a valid data URI", () => {
        const result = generateTireServiceSvg(
          TireServiceSettings.parse({ mode: "clear-tires", tires: ["lf", "rf", "lr", "rr"] }),
          noTires,
        );
        expect(result).toContain("data:image/svg+xml");
      });

      it("should include CLEAR and TIRES labels", () => {
        const result = generateTireServiceSvg(
          TireServiceSettings.parse({ mode: "clear-tires", tires: ["lf", "rf", "lr", "rr"] }),
          noTires,
        );
        const decoded = decodeURIComponent(result);
        expect(decoded).toContain("CLEAR");
        expect(decoded).toContain("TIRES");
      });
    });
  });

  describe("onWillAppear setSettings", () => {
    let action: TireService;

    /** The version the base stamps, in the tests whose default rides the stamp's write (#1928). */
    const STAMP = "9.9.9";

    beforeEach(() => {
      action = new TireService();
    });

    afterEach(() => {
      ContextSettingsActionBase.stampVersion = undefined;
    });

    it("should default new instance to select mode (empty raw settings)", async () => {
      ContextSettingsActionBase.stampVersion = STAMP;
      const ev = fakeEvent("a1", {});
      await action.onWillAppear(ev as any);

      // select rides the stamp's write; tires is a seed of its own.
      expect(ev.action.setSettings.mock.calls).toEqual([
        [{ addedWithVersion: STAMP, toggleMode: "select" }],
        [{ addedWithVersion: STAMP, toggleMode: "select", tires: ["lf", "rf", "lr", "rr"] }],
      ]);
    });

    it("should write no toggleMode for a new instance appearing without a stamp", async () => {
      // Production always stamps; the default rides the stamp's write, so a key the base does not stamp gets none.
      const ev = fakeEvent("a1", {});
      await action.onWillAppear(ev as any);

      expect(ev.action.setSettings.mock.calls).toEqual([[{ tires: ["lf", "rf", "lr", "rr"] }]]);
    });

    it("should not call setSettings when tires and toggleMode already exist", async () => {
      const ev = fakeEvent("a1", { mode: "toggle-tires", tires: ["lf", "rf"], toggleMode: "select" });
      await action.onWillAppear(ev as any);

      expect(ev.action.setSettings).not.toHaveBeenCalled();
    });

    it("should default pre-existing instance to toggle mode (has settings but no addedWithVersion)", async () => {
      ContextSettingsActionBase.stampVersion = STAMP;
      const ev = fakeEvent("a1", { mode: "toggle-tires", tires: ["lf", "rf"] });
      await action.onWillAppear(ev as any);

      // In the stamp's own write (#1928).
      expect(ev.action.setSettings.mock.calls).toEqual([
        [{ mode: "toggle-tires", tires: ["lf", "rf"], addedWithVersion: STAMP, toggleMode: "toggle" }],
      ]);
    });

    it("should default to select when addedWithVersion already exists", async () => {
      const ev = fakeEvent("a1", { mode: "toggle-tires", tires: ["lf", "rf"], addedWithVersion: "1.13.0" });
      await action.onWillAppear(ev as any);

      expect(ev.action.setSettings).toHaveBeenCalledOnce();
      expect(ev.action.setSettings).toHaveBeenCalledWith(expect.objectContaining({ toggleMode: "select" }));
    });

    it("should call setSettings for legacy boolean settings", async () => {
      const ev = fakeEvent("a1", { mode: "toggle-tires", lf: true, rf: true, lr: false, rr: false });
      await action.onWillAppear(ev as any);

      expect(ev.action.setSettings).toHaveBeenCalledOnce();
      expect(ev.action.setSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          lf: true,
          rf: true,
          lr: false,
          rr: false,
          tires: expect.any(Array),
        }),
      );
    });

    it("should not overwrite unrelated settings keys", async () => {
      const ev = fakeEvent("a1", { mode: "toggle-tires", customKey: "userValue" });
      await action.onWillAppear(ev as any);

      expect(ev.action.setSettings).toHaveBeenCalledOnce();
      const calledWith = (ev.action.setSettings as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(calledWith).toHaveProperty("customKey", "userValue");
    });

    it("should continue rendering if setSettings throws", async () => {
      const ev = fakeEvent("a1", {});
      (ev.action.setSettings as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("fail"));
      await action.onWillAppear(ev as any);

      // Should not throw — rendering continues (setKeyImage is on the base class mock)
      expect(action["setKeyImage"]).toHaveBeenCalled();
    });

    it("should persist action -> mode rename via setSettings for legacy instances", async () => {
      const ev = fakeEvent("a1", {
        action: "toggle-tires",
        tires: ["lf", "rf"],
        toggleMode: "select",
      });
      await action.onWillAppear(ev as any);

      expect(ev.action.setSettings).toHaveBeenCalledOnce();
      const calledWith = (ev.action.setSettings as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(calledWith).toMatchObject({ mode: "toggle-tires" });
      expect(calledWith).not.toHaveProperty("action");
    });
  });

  describe("key press behavior", () => {
    let action: TireService;

    beforeEach(() => {
      action = new TireService();
    });

    describe("change-all-tires mode", () => {
      it("should send #t macro", async () => {
        await action.onKeyDown(fakeEvent("a1", { mode: "change-all-tires" }) as any);

        expect(mockSendMessage).toHaveBeenCalledOnce();
        expect(mockSendMessage).toHaveBeenCalledWith("#t");
      });
    });

    describe("toggle-tires mode", () => {
      describe("select mode (clear-first)", () => {
        it("should clear first when current tires do not match configured", async () => {
          mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0x000f, PlayerTireCompound: 0, PitSvTireCompound: 0 });

          await action.onKeyDown(
            fakeEvent("a1", { mode: "toggle-tires", toggleMode: "select", tires: ["rf", "rr"] }) as any,
          );

          expect(mockPitClearTires).toHaveBeenCalledOnce();
          expect(mockSendMessage).toHaveBeenCalledWith("#!r");
        });

        it("should not clear when current tires match configured (toggles off)", async () => {
          mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0x000a, PlayerTireCompound: 0, PitSvTireCompound: 0 });

          await action.onKeyDown(
            fakeEvent("a1", { mode: "toggle-tires", toggleMode: "select", tires: ["rf", "rr"] }) as any,
          );

          expect(mockPitClearTires).not.toHaveBeenCalled();
          expect(mockSendMessage).toHaveBeenCalledWith("#!r");
        });

        it("should clear first when all configured but only some tires on", async () => {
          mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0x0003, PlayerTireCompound: 0, PitSvTireCompound: 0 });

          await action.onKeyDown(
            fakeEvent("a1", {
              mode: "toggle-tires",
              toggleMode: "select",
              tires: ["lf", "rf", "lr", "rr"],
            }) as any,
          );

          expect(mockPitClearTires).toHaveBeenCalledOnce();
          expect(mockSendMessage).toHaveBeenCalledWith("#!t");
        });

        it("should not clear when all configured and all tires on (toggles off)", async () => {
          mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0x000f, PlayerTireCompound: 0, PitSvTireCompound: 0 });

          await action.onKeyDown(
            fakeEvent("a1", {
              mode: "toggle-tires",
              toggleMode: "select",
              tires: ["lf", "rf", "lr", "rr"],
            }) as any,
          );

          expect(mockPitClearTires).not.toHaveBeenCalled();
          expect(mockSendMessage).toHaveBeenCalledWith("#!t");
        });
      });

      describe("toggle mode (legacy)", () => {
        it("should never clear tires regardless of state", async () => {
          mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0x000f, PlayerTireCompound: 0, PitSvTireCompound: 0 });

          await action.onKeyDown(
            fakeEvent("a1", { mode: "toggle-tires", toggleMode: "toggle", tires: ["rf", "rr"] }) as any,
          );

          expect(mockPitClearTires).not.toHaveBeenCalled();
          expect(mockSendMessage).toHaveBeenCalledWith("#!r");
        });

        it("should default to toggle mode for pre-existing instances", async () => {
          // addedWithVersion defaults to "0.0.0" → resolves to "toggle"
          mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0x000f, PlayerTireCompound: 0, PitSvTireCompound: 0 });

          await action.onKeyDown(fakeEvent("a1", { mode: "toggle-tires", tires: ["rf", "rr"] }) as any);

          expect(mockPitClearTires).not.toHaveBeenCalled();
          expect(mockSendMessage).toHaveBeenCalledWith("#!r");
        });
      });

      describe("tire-change granularity", () => {
        const EXPANDED_LOG = "Tire request expanded to the car's tire-change granularity";

        it("clears first and sends all four on an all-four car when nothing is checked", async () => {
          mockGetTireChangeGranularity.mockReturnValue("all");
          mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 0 });

          await action.onKeyDown(fakeEvent("a1", { mode: "toggle-tires", toggleMode: "select", tires: ["lf"] }) as any);

          expect(mockPitClearTires).toHaveBeenCalledOnce();
          expect(mockSendMessage).toHaveBeenCalledOnce();
          expect(mockSendMessage).toHaveBeenCalledWith("#!t");
          expect(action["logger"].info).toHaveBeenCalledWith(EXPANDED_LOG);
        });

        it("does not clear on an all-four car when all four are already checked", async () => {
          // Comparing the raw ["lf"] against four checked tires would clear on every press.
          mockGetTireChangeGranularity.mockReturnValue("all");
          mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0x000f, PlayerTireCompound: 0, PitSvTireCompound: 0 });

          await action.onKeyDown(fakeEvent("a1", { mode: "toggle-tires", toggleMode: "select", tires: ["lf"] }) as any);

          expect(mockPitClearTires).not.toHaveBeenCalled();
          expect(mockSendMessage).toHaveBeenCalledWith("#!t");
        });

        it("sends the side on a per-side car", async () => {
          mockGetTireChangeGranularity.mockReturnValue("side");
          mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 0 });

          await action.onKeyDown(fakeEvent("a1", { mode: "toggle-tires", toggleMode: "select", tires: ["rr"] }) as any);

          expect(mockPitClearTires).toHaveBeenCalledOnce();
          expect(mockSendMessage).toHaveBeenCalledWith("#!r");
        });

        it("sends the side in legacy toggle mode without clearing", async () => {
          mockGetTireChangeGranularity.mockReturnValue("side");
          mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 0 });

          await action.onKeyDown(fakeEvent("a1", { mode: "toggle-tires", toggleMode: "toggle", tires: ["lf"] }) as any);

          expect(mockPitClearTires).not.toHaveBeenCalled();
          expect(mockSendMessage).toHaveBeenCalledWith("#!l");
        });

        it("sends the single corner on a per-corner car and logs no expansion", async () => {
          mockGetTireChangeGranularity.mockReturnValue("corner");
          mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 0 });

          await action.onKeyDown(fakeEvent("a1", { mode: "toggle-tires", toggleMode: "select", tires: ["lf"] }) as any);

          expect(mockSendMessage).toHaveBeenCalledWith("#!lf");
          expect(action["logger"].info).not.toHaveBeenCalledWith(EXPANDED_LOG);
        });

        it("sends the configured set unchanged when the granularity is unknown", async () => {
          mockGetTireChangeGranularity.mockReturnValue(null);
          mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 0 });

          await action.onKeyDown(fakeEvent("a1", { mode: "toggle-tires", toggleMode: "select", tires: ["lf"] }) as any);

          expect(mockSendMessage).toHaveBeenCalledWith("#!lf");
          expect(action["logger"].info).not.toHaveBeenCalledWith(EXPANDED_LOG);
        });

        it("still warns and sends nothing when no tires are configured on an all-four car", async () => {
          mockGetTireChangeGranularity.mockReturnValue("all");

          await action.onKeyDown(fakeEvent("a1", { mode: "toggle-tires", toggleMode: "select", tires: [] }) as any);

          expect(action["logger"].warn).toHaveBeenCalledWith("No tires configured");
          expect(mockPitClearTires).not.toHaveBeenCalled();
          expect(mockSendMessage).not.toHaveBeenCalled();
        });

        it("reads the granularity from the telemetry snapshot", async () => {
          const telemetry = { PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 0 };
          mockGetCurrentTelemetry.mockReturnValue(telemetry);

          await action.onKeyDown(fakeEvent("a1", { mode: "toggle-tires", toggleMode: "select", tires: ["lf"] }) as any);

          expect(mockGetTireChangeGranularity).toHaveBeenCalledWith(telemetry);
          expect(mockGetTireChangeGranularity.mock.calls[0][0]).toBe(telemetry);
        });
      });

      it("should not clear or send message when no tires configured", async () => {
        await action.onKeyDown(fakeEvent("a1", { mode: "toggle-tires", tires: [] }) as any);

        expect(mockPitClearTires).not.toHaveBeenCalled();
        expect(mockSendMessage).not.toHaveBeenCalled();
      });

      it("should default to change-all-tires when settings are empty", async () => {
        await action.onKeyDown(fakeEvent("a1", {}) as any);

        expect(mockSendMessage).toHaveBeenCalledOnce();
        expect(mockSendMessage).toHaveBeenCalledWith("#t");
      });
    });

    describe("change-compound mode", () => {
      it("should cycle from 0 to 1 with 2 compounds", async () => {
        mockGetSessionInfo.mockReturnValue({
          DriverInfo: {
            DriverTires: [
              { TireIndex: 0, TireCompoundType: "Hard" },
              { TireIndex: 1, TireCompoundType: "Wet" },
            ],
          },
        });
        mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 0 });

        await action.onKeyDown(fakeEvent("a1", { mode: "change-compound" }) as any);

        expect(mockPitTireCompound).toHaveBeenCalledOnce();
        expect(mockPitTireCompound).toHaveBeenCalledWith(1);
        expect(mockSendMessage).not.toHaveBeenCalled();
      });

      it("should wrap from 1 to 0 with 2 compounds", async () => {
        mockGetSessionInfo.mockReturnValue({
          DriverInfo: {
            DriverTires: [
              { TireIndex: 0, TireCompoundType: "Hard" },
              { TireIndex: 1, TireCompoundType: "Wet" },
            ],
          },
        });
        mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 1 });

        await action.onKeyDown(fakeEvent("a1", { mode: "change-compound" }) as any);

        expect(mockPitTireCompound).toHaveBeenCalledOnce();
        expect(mockPitTireCompound).toHaveBeenCalledWith(0);
      });

      it("should cycle through 3+ compounds", async () => {
        mockGetSessionInfo.mockReturnValue({
          DriverInfo: {
            DriverTires: [
              { TireIndex: 0, TireCompoundType: "Soft" },
              { TireIndex: 1, TireCompoundType: "Medium" },
              { TireIndex: 2, TireCompoundType: "Hard" },
            ],
          },
        });
        mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 1 });

        await action.onKeyDown(fakeEvent("a1", { mode: "change-compound" }) as any);

        expect(mockPitTireCompound).toHaveBeenCalledOnce();
        expect(mockPitTireCompound).toHaveBeenCalledWith(2);
      });

      it("should wrap around with 3+ compounds", async () => {
        mockGetSessionInfo.mockReturnValue({
          DriverInfo: {
            DriverTires: [
              { TireIndex: 0, TireCompoundType: "Soft" },
              { TireIndex: 1, TireCompoundType: "Medium" },
              { TireIndex: 2, TireCompoundType: "Hard" },
            ],
          },
        });
        mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 2 });

        await action.onKeyDown(fakeEvent("a1", { mode: "change-compound" }) as any);

        expect(mockPitTireCompound).toHaveBeenCalledOnce();
        expect(mockPitTireCompound).toHaveBeenCalledWith(0);
      });

      it("should default to cycling with fallback when session info unavailable", async () => {
        mockGetSessionInfo.mockReturnValue(null);
        mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0 } as any);

        await action.onKeyDown(fakeEvent("a1", { mode: "change-compound" }) as any);

        expect(mockPitTireCompound).toHaveBeenCalledOnce();
        // Fallback has 1 compound (TireIndex 0), (0+1) % 1 = 0
        expect(mockPitTireCompound).toHaveBeenCalledWith(0);
      });
    });

    describe("clear-tires mode", () => {
      it("should call pit.clearTires", async () => {
        await action.onKeyDown(fakeEvent("a1", { mode: "clear-tires" }) as any);

        expect(mockPitClearTires).toHaveBeenCalledOnce();
        expect(mockSendMessage).not.toHaveBeenCalled();
      });
    });

    it("should not execute change-all-tires when not connected", async () => {
      mockGetConnectionStatus.mockReturnValue(false);

      await action.onKeyDown(fakeEvent("a1", { mode: "change-all-tires" }) as any);

      expect(mockSendMessage).not.toHaveBeenCalled();
      expect(mockPitTireCompound).not.toHaveBeenCalled();
      expect(mockPitClearTires).not.toHaveBeenCalled();
    });

    it("should not execute toggle-tires when not connected", async () => {
      mockGetConnectionStatus.mockReturnValue(false);

      await action.onKeyDown(fakeEvent("a1", { mode: "toggle-tires", tires: ["lf", "rf", "lr", "rr"] }) as any);

      expect(mockSendMessage).not.toHaveBeenCalled();
      expect(mockPitTireCompound).not.toHaveBeenCalled();
      expect(mockPitClearTires).not.toHaveBeenCalled();
    });
  });

  describe("encoder behavior", () => {
    let action: TireService;

    beforeEach(() => {
      action = new TireService();
    });

    it("should send #t macro on dial down for change-all-tires", async () => {
      await action.onDialDown(fakeEvent("a1", { mode: "change-all-tires" }) as any);

      expect(mockSendMessage).toHaveBeenCalledOnce();
      expect(mockSendMessage).toHaveBeenCalledWith("#t");
    });

    it("should clear first on dial down in select mode when tires don't match", async () => {
      mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 0 });

      await action.onDialDown(
        fakeEvent("a1", { mode: "toggle-tires", toggleMode: "select", tires: ["lf", "rf", "lr", "rr"] }) as any,
      );

      expect(mockPitClearTires).toHaveBeenCalledOnce();
      expect(mockSendMessage).toHaveBeenCalledOnce();
      expect(mockSendMessage).toHaveBeenCalledWith("#!t");
    });

    it("should not clear on dial down in select mode when tires match", async () => {
      mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0x000f, PlayerTireCompound: 0, PitSvTireCompound: 0 });

      await action.onDialDown(
        fakeEvent("a1", { mode: "toggle-tires", toggleMode: "select", tires: ["lf", "rf", "lr", "rr"] }) as any,
      );

      expect(mockPitClearTires).not.toHaveBeenCalled();
      expect(mockSendMessage).toHaveBeenCalledOnce();
      expect(mockSendMessage).toHaveBeenCalledWith("#!t");
    });

    it("should never clear on dial down in toggle mode", async () => {
      mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0x000f, PlayerTireCompound: 0, PitSvTireCompound: 0 });

      await action.onDialDown(
        fakeEvent("a1", { mode: "toggle-tires", toggleMode: "toggle", tires: ["rf", "rr"] }) as any,
      );

      expect(mockPitClearTires).not.toHaveBeenCalled();
      expect(mockSendMessage).toHaveBeenCalledWith("#!r");
    });

    it("should cycle compound on dial down for change-compound", async () => {
      mockGetSessionInfo.mockReturnValue({
        DriverInfo: {
          DriverTires: [
            { TireIndex: 0, TireCompoundType: "Hard" },
            { TireIndex: 1, TireCompoundType: "Wet" },
          ],
        },
      });
      mockGetCurrentTelemetry.mockReturnValue({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 0 });

      await action.onDialDown(fakeEvent("a1", { mode: "change-compound" }) as any);

      expect(mockPitTireCompound).toHaveBeenCalledOnce();
      expect(mockPitTireCompound).toHaveBeenCalledWith(1);
    });

    it("should call pit.clearTires on dial down for clear-tires", async () => {
      await action.onDialDown(fakeEvent("a1", { mode: "clear-tires" }) as any);

      expect(mockPitClearTires).toHaveBeenCalledOnce();
    });
  });

  describe("key icon tire-change granularity", () => {
    const settings = { mode: "toggle-tires", toggleMode: "select", tires: ["lf"] };
    let action: TireService;

    /** Number of tires drawn as configured-but-off (red) in a rendered data URI. */
    function redTires(dataUri: string): number {
      return (decodeURIComponent(dataUri).match(/fill="#FF4444"/g) ?? []).length;
    }

    beforeEach(() => {
      action = new TireService();
    });

    it("draws the expanded set on appear on an all-four car", async () => {
      mockGetTireChangeGranularity.mockReturnValue("all");

      await action.onWillAppear(fakeEvent("a1", settings) as any);

      expect(redTires(vi.mocked(action["setKeyImage"]).mock.calls[0][1])).toBe(4);
      expect(redTires(vi.mocked(action["setRegenerateCallback"]).mock.calls[0][1]())).toBe(4);
    });

    it("draws the expanded set when settings arrive on a per-side car", async () => {
      mockGetTireChangeGranularity.mockReturnValue("side");

      await action.onDidReceiveSettings(fakeEvent("a1", settings) as any);

      expect(redTires(vi.mocked(action["setKeyImage"]).mock.calls[0][1])).toBe(2);
      expect(redTires(vi.mocked(action["setRegenerateCallback"]).mock.calls[0][1]())).toBe(2);
    });

    it("re-renders the key when the car's granularity changes", async () => {
      await action.onWillAppear(fakeEvent("a1", settings) as any);
      const onTelemetry = vi.mocked(action["sdkController"].subscribe).mock.calls[0][1];
      const telemetry = { PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 0 };

      onTelemetry(telemetry, true);
      expect(action["updateKeyImage"]).not.toHaveBeenCalled();

      mockGetTireChangeGranularity.mockReturnValue("all");
      onTelemetry(telemetry, true);

      expect(action["updateKeyImage"]).toHaveBeenCalledOnce();
      expect(redTires(vi.mocked(action["updateKeyImage"]).mock.calls[0][1])).toBe(4);
      // The regenerate callback is registered after the awaited image push.
      await vi.waitFor(() => expect(action["setRegenerateCallback"]).toHaveBeenCalledTimes(2));
      expect(redTires(vi.mocked(action["setRegenerateCallback"]).mock.calls[1][1]())).toBe(4);
    });
  });

  describe("isTireSelected", () => {
    it("should return true when tire is in the array", () => {
      expect(isTireSelected({ tires: ["lf", "rf"] } as any, "lf")).toBe(true);
    });

    it("should return false when tire is not in the array", () => {
      expect(isTireSelected({ tires: ["lf", "rf"] } as any, "lr")).toBe(false);
    });

    it("should return false for empty tires array", () => {
      expect(isTireSelected({ tires: [] } as any, "lf")).toBe(false);
    });
  });

  describe("migrateTireSettings", () => {
    it("should pass through when tires key is present", () => {
      const result = migrateTireSettings({ mode: "toggle-tires", tires: ["lf", "rr"] });
      expect(result.tires).toEqual(["lf", "rr"]);
    });

    it("should migrate legacy booleans to tires array", () => {
      const result = migrateTireSettings({ mode: "toggle-tires", lf: true, rf: false, lr: true, rr: false });
      expect(result.tires).toEqual(["lf", "lr"]);
    });

    it("should migrate all true legacy booleans", () => {
      const result = migrateTireSettings({ mode: "toggle-tires", lf: true, rf: true, lr: true, rr: true });
      expect(result.tires).toEqual(["lf", "rf", "lr", "rr"]);
    });

    it("should migrate all false legacy booleans to empty array", () => {
      const result = migrateTireSettings({ mode: "toggle-tires", lf: false, rf: false, lr: false, rr: false });
      expect(result.tires).toEqual([]);
    });

    it("should return defaults for empty settings", () => {
      const result = migrateTireSettings({});
      expect(result.tires).toEqual(["lf", "rf", "lr", "rr"]);
    });

    it("should not migrate when tires key exists even with legacy booleans", () => {
      const result = migrateTireSettings({ tires: ["rr"], lf: true, rf: true, lr: true, rr: true });
      expect(result.tires).toEqual(["rr"]);
    });

    it("should migrate legacy action key to mode field", () => {
      const result = migrateTireSettings({ action: "toggle-tires", tires: ["lf", "rf"] });
      expect(result.mode).toBe("toggle-tires");
      expect((result as Record<string, unknown>).action).toBeUndefined();
    });
  });
});

// ── Settings writes onto the newest record (#1928) ──────────────────
//
// #1794 WI 2: the action -> mode rename goes through `migrationUpdate`, an
// unstamped key's `toggleMode` rides the stamp's write
// (`firstAppearanceUpdate`) and the other defaults go through `seedSettings`,
// each decided on the delivered payload and applied onto the newest record, and
// the action reads the record after its writes. Each race runs over a host
// whose sends settle at once and one whose sends settle only when released: a
// synthetic delayed settlement, which keeps the handler parked in its awaited
// write while newer events queue behind it, so a PI change can arrive before
// the plugin's write is reflected.

/** The version the plugin stamps today: this package's own. */
const CURRENT_VERSION = (
  JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }
).version;

const ALL_FOUR = ["lf", "rf", "lr", "rr"];

describe("tireDefaultsSeed and tireToggleModeFields (#1928)", () => {
  /** A stamp the host delivered: the key was placed by a plugin that stamps. */
  const STAMPED = { addedWithVersion: "1.13.0" };

  it("is null when the delivered settings hold both tires and toggleMode", () => {
    expect(tireDefaultsSeed({ tires: ["lf"], toggleMode: "toggle" })).toBeNull();
    expect(tireDefaultsSeed({ tires: [], toggleMode: "select" })).toBeNull();
    expect(tireToggleModeFields({ tires: ["lf"], toggleMode: "toggle" })).toBeUndefined();
    expect(tireToggleModeFields({ toggleMode: "select" })).toBeUndefined();
  });

  it("seeds a fresh key's four tires, and gives it select in the stamp's write", () => {
    expect(tireDefaultsSeed({})?.update({})).toEqual({ tires: ALL_FOUR });
    expect(tireDefaultsSeed(undefined)?.update({})).toEqual({ tires: ALL_FOUR });
    expect(tireToggleModeFields({})?.update({})).toEqual({ toggleMode: "select" });
    expect(tireToggleModeFields(undefined)?.update({})).toEqual({ toggleMode: "select" });
  });

  it("declares toggleMode as its one fill, in the stamp's write and the plain seed", () => {
    expect(tireToggleModeFields({})?.fills).toEqual(["toggleMode"]);
    expect(tireDefaultsSeed(STAMPED)?.fills).toEqual(["toggleMode"]);
  });

  it("carries a legacy key's boolean tires over", () => {
    expect(
      tireDefaultsSeed({
        mode: "toggle-tires",
        lf: true,
        rf: false,
        lr: true,
        rr: false,
        toggleMode: "select",
      })?.update({}),
    ).toEqual({
      tires: ["lf", "lr"],
    });
  });

  it("gives toggle in the stamp's write to a key delivered with data and no stamp, as the stamp rule reads one", () => {
    for (const addedWithVersion of [undefined, null, ""]) {
      const delivered = { mode: "toggle-tires", tires: ["lf"], addedWithVersion };

      expect(tireToggleModeFields(delivered)?.update({}), String(addedWithVersion)).toEqual({ toggleMode: "toggle" });
      // The plain seed leaves an unstamped key's toggleMode to the stamp's write.
      expect(tireDefaultsSeed(delivered), String(addedWithVersion)).toBeNull();
    }
  });

  it("gives select in the plain seed to a key delivered with a stamp, and nothing in the stamp's write", () => {
    const delivered = { mode: "toggle-tires", tires: ["lf"], ...STAMPED };

    expect(tireDefaultsSeed(delivered)?.update({})).toEqual({ toggleMode: "select" });
    expect(tireToggleModeFields(delivered)).toBeUndefined();
  });

  it("decides toggleMode on the delivered settings, not on the stamped record it runs on", () => {
    expect(
      tireToggleModeFields({ mode: "toggle-tires", tires: ["lf"] })?.update({
        mode: "toggle-tires",
        tires: ["lf"],
        addedWithVersion: CURRENT_VERSION,
      }),
    ).toEqual({ mode: "toggle-tires", tires: ["lf"], addedWithVersion: CURRENT_VERSION, toggleMode: "toggle" });
  });

  it("adds only what the record lacks, and nothing once both are there", () => {
    const seed = tireDefaultsSeed(STAMPED);

    expect(seed?.update({ tires: [] })).toEqual({ tires: [], toggleMode: "select" });
    expect(seed?.update({ toggleMode: "toggle" })).toEqual({ toggleMode: "toggle", tires: ALL_FOUR });
    expect(seed?.update({ tires: [], toggleMode: "toggle" })).toBeUndefined();

    const fields = tireToggleModeFields({ mode: "toggle-tires" });

    expect(fields?.update({ toggleMode: "select" })).toBeUndefined();
  });

  // A stored null or "" fails the schema, so the settings parse to defaults and
  // a Toggle Tires press sends the change-all macro; master's appear repaired it.
  describe.each([
    ['""', ""],
    ["null", null],
  ] as const)("a stored toggleMode of %s", (_case, blank) => {
    it("is filled with toggle in the stamp's write for a key delivered with data and no stamp", () => {
      const delivered = { mode: "toggle-tires", tires: ["lf"], toggleMode: blank };
      const fields = tireToggleModeFields(delivered);

      expect(fields?.update({ ...delivered, addedWithVersion: CURRENT_VERSION })).toEqual({
        mode: "toggle-tires",
        tires: ["lf"],
        toggleMode: "toggle",
        addedWithVersion: CURRENT_VERSION,
      });
      expect(fields?.fills).toEqual(["toggleMode"]);
      // The plain seed leaves an unstamped key's toggleMode to the stamp's write, and its tires are there.
      expect(tireDefaultsSeed(delivered)).toBeNull();
    });

    it("is filled with toggle in the stamp's write when it is the only setting delivered, as master filled it", () => {
      expect(tireToggleModeFields({ toggleMode: blank })?.update({ toggleMode: blank })).toEqual({
        toggleMode: "toggle",
      });
    });

    it("is filled with select by the plain seed for a key delivered with a stamp", () => {
      const delivered = { mode: "toggle-tires", tires: ["lf"], toggleMode: blank, ...STAMPED };
      const seed = tireDefaultsSeed(delivered);

      expect(seed?.update(delivered)).toEqual({ ...delivered, toggleMode: "select" });
      expect(seed?.fills).toEqual(["toggleMode"]);
      expect(tireToggleModeFields(delivered)).toBeUndefined();
    });

    it("is filled on the record too, when the PI's change stored one after a set value was delivered", () => {
      expect(tireDefaultsSeed(STAMPED)?.update({ tires: ["lf"], toggleMode: blank })).toEqual({
        tires: ["lf"],
        toggleMode: "select",
      });
      expect(tireToggleModeFields({})?.update({ toggleMode: blank })).toEqual({ toggleMode: "select" });
    });

    it("never replaces a select or toggle the PI wrote before the seed ran", () => {
      const fields = tireToggleModeFields({ mode: "toggle-tires", tires: ["lf"], toggleMode: blank });
      const seed = tireDefaultsSeed({ tires: ["lf"], toggleMode: blank, ...STAMPED });

      for (const chosen of ["select", "toggle"]) {
        expect(fields?.update({ tires: ["lf"], toggleMode: chosen }), chosen).toBeUndefined();
        expect(seed?.update({ tires: ["lf"], toggleMode: chosen }), chosen).toBeUndefined();
      }
    });
  });
});

describe("Tire Service writes onto the newest record (#1928)", () => {
  afterEach(() => {
    ContextSettingsActionBase.stampVersion = undefined;
  });

  /** The settings the key draws from: what the action last recorded for the context. */
  function drawn(action: TireService, host: OrderedActionHost) {
    return action["activeContexts"].get(host.context.id);
  }

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    it("gives a pre-stamp key with data toggle, although the record now holds the stamp", async () => {
      ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
      const action = new TireService();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({ mode: "toggle-tires", tires: ["lf", "rf"] });
      await host.drain();

      expect(host.stored).toEqual({
        mode: "toggle-tires",
        tires: ["lf", "rf"],
        addedWithVersion: CURRENT_VERSION,
        toggleMode: "toggle",
      });
      expect(drawn(action, host)).toMatchObject({ toggleMode: "toggle" });
      host.expectNoHandlerErrors();
    });

    // #1928's second read: a toggleMode written apart from the stamp is
    // dropped when the appearance ends while the stamp's send is awaited
    // (#1824), and the next appearance reads the key as stamped.
    it("stores toggle with the stamp when a pre-stamp key's appearance ends while the stamp's send is awaited", async () => {
      ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
      const action = new TireService();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({ mode: "toggle-tires" });
      // A page, folder or profile flip, before the stamp's send settles.
      host.disappear();
      await host.drain();

      expect(host.stored).toEqual({ mode: "toggle-tires", addedWithVersion: CURRENT_VERSION, toggleMode: "toggle" });

      host.appear(host.stored ?? {});
      await host.drain();

      expect(host.stored).toEqual({
        mode: "toggle-tires",
        addedWithVersion: CURRENT_VERSION,
        toggleMode: "toggle",
        tires: ALL_FOUR,
      });
      expect(drawn(action, host)).toMatchObject({ toggleMode: "toggle" });
      host.expectNoHandlerErrors();
    });

    it("gives a fresh key select and all four tires, keeping a PI change made during the appear", async () => {
      ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
      const action = new TireService();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({});
      host.piWrite({ mode: "toggle-tires", tires: ["lf", "rf"] });
      await host.drain();

      expect(host.stored).toEqual({
        mode: "toggle-tires",
        tires: ["lf", "rf"],
        toggleMode: "select",
        addedWithVersion: CURRENT_VERSION,
      });
      expect(action["getContextSettings"](host.context.id)).toEqual(host.stored);
      // Drawn from the record: the PI's payload carried no toggleMode.
      expect(drawn(action, host)).toMatchObject({ mode: "toggle-tires", tires: ["lf", "rf"], toggleMode: "select" });
      host.expectNoHandlerErrors();
    });

    it("gives the defaults back to a PI whole-form write without them, after they were written", async () => {
      ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
      const action = new TireService();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({});
      await host.drain();

      // select in the stamp's own write, then the tires seed.
      expect(host.sent).toEqual([
        { addedWithVersion: CURRENT_VERSION, toggleMode: "select" },
        { addedWithVersion: CURRENT_VERSION, toggleMode: "select", tires: ALL_FOUR },
      ]);

      // The PI's view predates the seed and the stamp.
      host.piWrite({ mode: "change-compound" });
      await host.drain();

      expect(host.stored).toEqual({
        mode: "change-compound",
        tires: ALL_FOUR,
        toggleMode: "select",
        addedWithVersion: CURRENT_VERSION,
      });
      expect(drawn(action, host)).toMatchObject({ mode: "change-compound", toggleMode: "select" });
      host.expectNoHandlerErrors();
    });

    it("never re-seeds a stored tires: [], on its appearance or after the user unticks every box", async () => {
      const action = new TireService();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({});
      await host.drain();
      // The user unticks every tire.
      host.piWrite({ tires: [], toggleMode: "select" });
      await host.drain();

      expect(host.stored).toEqual({ tires: [], toggleMode: "select" });

      host.disappear();
      host.appear({ mode: "toggle-tires", tires: [], toggleMode: "select" });
      host.piWrite({ mode: "toggle-tires", tires: [] });
      await host.drain();

      // No stamp here, so no toggleMode: it rides the stamp's write (#1928).
      expect(host.sent).toEqual([{ tires: ALL_FOUR }]);
      expect(host.stored).toEqual({ mode: "toggle-tires", tires: [] });
      expect(drawn(action, host)?.tires).toEqual([]);
      host.expectNoHandlerErrors();
    });

    it("lands the rename and the defaults of the old single write, keeping a PI change made during the appear", async () => {
      ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
      const action = new TireService();
      const host = new OrderedActionHost(action, { holdSends });
      const legacy = { action: "toggle-tires", lf: true, rf: false, lr: true, rr: false };
      const titleOverrides = { titleText: "MINE" };

      // The PI writes its whole form from its own view: the legacy key, no stamp.
      host.appear(legacy);
      host.piWrite({ ...legacy, titleOverrides });
      await host.drain();

      expect(host.stored).toEqual({
        mode: "toggle-tires",
        lf: true,
        rf: false,
        lr: true,
        rr: false,
        titleOverrides,
        tires: ["lf", "lr"],
        toggleMode: "toggle",
        addedWithVersion: CURRENT_VERSION,
      });
      expect(drawn(action, host)).toMatchObject({ mode: "toggle-tires", tires: ["lf", "lr"], toggleMode: "toggle" });
      host.expectNoHandlerErrors();
    });

    // A stored null or "" toggleMode fails the schema, which parses the key to
    // Change All Tires; the defaults fill it as master's appear handler did.
    describe.each([
      ['""', ""],
      ["null", null],
    ] as const)("a key stored with toggleMode %s", (_case, blank) => {
      it("gets toggle in the stamp's write when it has no stamp, its tires intact", async () => {
        ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
        const action = new TireService();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ mode: "toggle-tires", tires: ["lf"], toggleMode: blank });
        await host.drain();

        expect(host.sent).toEqual([
          { mode: "toggle-tires", tires: ["lf"], toggleMode: "toggle", addedWithVersion: CURRENT_VERSION },
        ]);
        expect(host.stored).toEqual({
          mode: "toggle-tires",
          tires: ["lf"],
          toggleMode: "toggle",
          addedWithVersion: CURRENT_VERSION,
        });
        expect(drawn(action, host)).toMatchObject({ mode: "toggle-tires", tires: ["lf"], toggleMode: "toggle" });
        // The add-only check accepted the fill: nothing was refused or left out.
        expect(action["logger"].warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("gets select from the plain seed when it has a stamp, its tires intact", async () => {
        ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
        const action = new TireService();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ mode: "toggle-tires", tires: ["lf"], toggleMode: blank, addedWithVersion: "1.20.0" });
        await host.drain();

        expect(host.sent).toEqual([
          { mode: "toggle-tires", tires: ["lf"], toggleMode: "select", addedWithVersion: "1.20.0" },
        ]);
        expect(host.stored).toEqual({
          mode: "toggle-tires",
          tires: ["lf"],
          toggleMode: "select",
          addedWithVersion: "1.20.0",
        });
        expect(drawn(action, host)).toMatchObject({ mode: "toggle-tires", tires: ["lf"], toggleMode: "select" });
        expect(action["logger"].warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("keeps the toggleMode the user picked in a PI change during the appear", async () => {
        ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
        const action = new TireService();
        const host = new OrderedActionHost(action, { holdSends });

        for (const stored of [
          { mode: "toggle-tires", tires: ["lf"], toggleMode: blank },
          { mode: "toggle-tires", tires: ["lf"], toggleMode: blank, addedWithVersion: "1.20.0" },
        ]) {
          host.appear(stored);
          host.piWrite({ ...stored, toggleMode: "select" });
          await host.drain();

          expect(host.stored, JSON.stringify(stored)).toEqual({
            mode: "toggle-tires",
            tires: ["lf"],
            toggleMode: "select",
            addedWithVersion: stored.addedWithVersion ?? CURRENT_VERSION,
          });
          expect(drawn(action, host)?.toggleMode, JSON.stringify(stored)).toBe("select");

          host.disappear();
          await host.drain();
        }

        expect(action["logger"].warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });
    });

    it("writes nothing on a fully configured key, across its appearance and settings events", async () => {
      ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
      const action = new TireService();
      const host = new OrderedActionHost(action, { holdSends });
      const stored = { mode: "toggle-tires", tires: ["rr"], toggleMode: "toggle", addedWithVersion: "1.20.0" };

      host.appear(stored);
      host.piWrite({ ...stored, tires: ["lr", "rr"] });
      await host.drain();

      expect(host.sent).toEqual([]);
      expect(drawn(action, host)?.tires).toEqual(["lr", "rr"]);
      host.expectNoHandlerErrors();
    });
  });

  it("the rename never answers differently once the plugin's own writes are in the settings", () => {
    /** `delivered` with the stamp at the current version and the seeded keys, each where it lacks them. */
    function withPluginWrites(delivered: Record<string, unknown>): Record<string, unknown> {
      const stamp = delivered.addedWithVersion;
      const unstamped = stamp === undefined || stamp === null || stamp === "";
      // The stamp's write carries tireToggleModeFields' toggleMode (#1928).
      const fields = unstamped ? tireToggleModeFields(delivered) : undefined;
      const bare = unstamped ? { ...delivered, addedWithVersion: CURRENT_VERSION } : { ...delivered };
      const stamped = fields?.update(bare) ?? bare;
      const seed = tireDefaultsSeed(delivered);

      return seed?.update(stamped) ?? stamped;
    }

    const fixtures: Record<string, unknown>[] = [
      {},
      { action: "toggle-tires" },
      { action: "toggle-tires", lf: true, rf: false, lr: true, rr: false },
      { action: "change-compound", tires: ["lf"], toggleMode: "select" },
      { action: "toggle-tires", mode: "clear-tires" },
      { mode: "toggle-tires", tires: [] },
      { action: "toggle-tires", addedWithVersion: "1.12.0" },
      { action: "toggle-tires", addedWithVersion: "" },
    ];

    for (const delivered of fixtures) {
      expect(migrateLegacyActionToMode(withPluginWrites(delivered)).changed, JSON.stringify(delivered)).toBe(
        migrateLegacyActionToMode(delivered).changed,
      );
    }
  });

  it("the rename never deletes a held seed's keys", () => {
    const seeded = { tires: [], toggleMode: "toggle", addedWithVersion: CURRENT_VERSION };
    const record = { action: "toggle-tires", lf: true, ...seeded };
    const update = migrationUpdate(record, migrateLegacyActionToMode);

    expect(update?.(record)).toEqual({ mode: "toggle-tires", lf: true, ...seeded });
  });
});
