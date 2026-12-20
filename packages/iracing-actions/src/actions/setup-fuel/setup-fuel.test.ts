import { getDualPressDirections } from "@iracedeck/deck-core";
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContextSettingsActionBase } from "../../shared/context-settings-action.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { generateSetupFuelSvg, parseSetupFuelSettings, SETUP_FUEL_GLOBAL_KEYS, SetupFuel } from "./setup-fuel.js";

// Convenience handle so dual-press tests can switch the live tap direction the same
// way the runtime does (via the @iracedeck/deck-core getDualPressDirections reader).
const mockGetDualPressDirections = getDualPressDirections as unknown as ReturnType<typeof vi.fn>;

const { mockTapBinding } = vi.hoisted(() => ({
  mockTapBinding: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@iracedeck/icons/setup-fuel/disable-fuel-cut.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">disable-fuel-cut {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-fuel/fcy-mode-toggle.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">fcy-mode-toggle {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-fuel/fuel-cut-position-decrease.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">fuel-cut-position-decrease {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-fuel/fuel-cut-position-increase.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">fuel-cut-position-increase {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-fuel/fuel-mixture-decrease.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">fuel-mixture-decrease {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-fuel/fuel-mixture-increase.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">fuel-mixture-increase {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-fuel/low-fuel-accept.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">low-fuel-accept {{mainLabel}} {{subLabel}}</svg>',
}));

vi.mock("@iracedeck/deck-core", async () => {
  const { z } = await import("zod");

  return {
    IconUpdateThrottle: class {
      schedule(_id: string, render: () => unknown): void {
        try {
          void Promise.resolve(render()).catch(() => {});
        } catch {
          // Swallow sync throws — matches the production render contract.
        }
      }
      clear(): void {}
      clearAll(): void {}
    },
    CommonSettings: {
      // REAL zod semantics for the extended settings schema (defaults, enum
      // validation, keyStyle/pairPosition catch-degradation) — only the
      // CommonSettings base fields are absent.
      extend: (shape: never) => z.object(shape).passthrough(),
    },
    // The settings half is the shared fake base, on the REAL ContextSettings
    // (#1761, #1794): the writes under test merge onto the newest record.
    ConnectionStateAwareAction: class MockConnectionStateAwareAction
      extends (await import("../../shared/context-settings-action.test-support.js")).ContextSettingsActionBase
    {
      logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      sdkController = { subscribe: vi.fn(), unsubscribe: vi.fn(), getCurrentTelemetry: vi.fn() };
      setKeyImage = vi.fn();
      setRegenerateCallback = vi.fn();
      updateKeyImage = vi.fn().mockResolvedValue(true);
      tapBinding = mockTapBinding;
      holdBinding = vi.fn().mockResolvedValue(undefined);
      releaseBinding = vi.fn().mockResolvedValue(undefined);
      isBindingMissing = vi.fn(() => false);
    },
    DualPressTracker: class MockDualPressTracker {
      recordKeyDown = vi.fn();
      computeOutcome = vi.fn(() => undefined);
      clear = vi.fn();
      hasPending = vi.fn(() => false);
    },
    getDualPressThresholdMs: vi.fn(() => 500),
    getDualPressDirections: vi.fn(() => "tap-increases"),
    formatKeyBinding: vi.fn((b: { key: string; modifiers: string[] }) => {
      if (b.modifiers?.length) {
        return `${b.modifiers.join("+")}+${b.key}`;
      }

      return b.key;
    }),
    generateBorderParts: vi.fn(() => ({ defs: "", rects: "" })),
    generateTitleText: vi.fn(({ text, fill }: { text: string; fill: string }) => {
      if (!text) return "";

      return `<text fill="${fill}">${text}</text>`;
    }),
    renderIconTemplate: vi.fn((_template: string, data: Record<string, string>) => {
      return `<svg>${data.value ?? ""} ${data.titleContent ?? ""}</svg>`;
    }),
    svgToDataUri: vi.fn((svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`),
    getGlobalBorderSettings: vi.fn(() => ({})),
    getGlobalGraphicSettings: vi.fn(() => ({})),
    getKeyboard: vi.fn(() => ({
      sendKeyCombination: vi.fn().mockResolvedValue(true),
    })),
    LogLevel: { Info: 2 },
    parseBinding: vi.fn(),
    parseKeyBinding: vi.fn(),
    isSimHubInitialized: vi.fn(() => false),
    getSimHub: vi.fn(() => ({
      startRole: vi.fn().mockResolvedValue(true),
      stopRole: vi.fn().mockResolvedValue(true),
    })),
    getGlobalTitleSettings: vi.fn(() => ({})),
    resolveIconColors: vi.fn((_svg, _global, _overrides) => ({})),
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
    applyBindingWarning: vi.fn((content: string) => `${content}<warn/>`),
    // Dial-surface deck-core exports (#797) — only dial flows reach them
    // (keypad tests never hit them).
    classifyDialRelease: (args: {
      pressStartMs: number;
      nowMs: number;
      rotatedWhilePressed: boolean;
      thresholdMs?: number;
    }) => {
      if (args.rotatedWhilePressed) return "push-turn";

      return args.nowMs - args.pressStartMs >= (args.thresholdMs ?? 500) ? "long" : "short";
    },
    escapeXml: (str: string) => str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    assembleIcon: vi.fn(
      ({
        graphicSvg,
        title,
        bindingMissing,
      }: {
        graphicSvg: string;
        colors: unknown;
        title: { titleText: string };
        bindingMissing?: boolean;
      }) => {
        const warn = bindingMissing ? "<warn/>" : "";
        const encoded = encodeURIComponent(`<svg>${graphicSvg}${title?.titleText ?? ""}${warn}</svg>`);

        return `data:image/svg+xml,${encoded}`;
      },
    ),
  };
});

vi.mock("@iracedeck/settings", () => ({
  getGlobalColors: vi.fn(() => ({})),
  getGlobalSettings: vi.fn(() => ({})),
  isSimHubBinding: vi.fn(
    (v: unknown) => v !== null && typeof v === "object" && (v as Record<string, unknown>).type === "simhub",
  ),
  // Dial surface (#797): onGlobalSettingsChange runs at construction.
  onGlobalSettingsChange: vi.fn(() => vi.fn()),
}));

/** Create a minimal fake event with the given action ID and settings. */
function fakeEvent(actionId: string, settings: Record<string, unknown> = {}) {
  return {
    action: { id: actionId, isKey: () => true, isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
    payload: { settings },
  };
}

describe("SetupFuel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("SETUP_FUEL_GLOBAL_KEYS", () => {
    it("should have correct mapping for fuel-mixture-increase", () => {
      expect(SETUP_FUEL_GLOBAL_KEYS["fuel-mixture-increase"]).toBe("setupFuelFuelMixtureIncrease");
    });

    it("should have correct mapping for fuel-mixture-decrease", () => {
      expect(SETUP_FUEL_GLOBAL_KEYS["fuel-mixture-decrease"]).toBe("setupFuelFuelMixtureDecrease");
    });

    it("should have correct mapping for fuel-cut-position-increase", () => {
      expect(SETUP_FUEL_GLOBAL_KEYS["fuel-cut-position-increase"]).toBe("setupFuelFuelCutPositionIncrease");
    });

    it("should have correct mapping for fuel-cut-position-decrease", () => {
      expect(SETUP_FUEL_GLOBAL_KEYS["fuel-cut-position-decrease"]).toBe("setupFuelFuelCutPositionDecrease");
    });

    it("should have correct mapping for disable-fuel-cut", () => {
      expect(SETUP_FUEL_GLOBAL_KEYS["disable-fuel-cut"]).toBe("setupFuelDisableFuelCut");
    });

    it("should have correct mapping for low-fuel-accept", () => {
      expect(SETUP_FUEL_GLOBAL_KEYS["low-fuel-accept"]).toBe("setupFuelLowFuelAccept");
    });

    it("should have correct mapping for fcy-mode-toggle", () => {
      expect(SETUP_FUEL_GLOBAL_KEYS["fcy-mode-toggle"]).toBe("setupFuelFcyModeToggle");
    });

    it("should have exactly 7 entries", () => {
      expect(Object.keys(SETUP_FUEL_GLOBAL_KEYS)).toHaveLength(7);
    });
  });

  describe("generateSetupFuelSvg", () => {
    it("should generate a valid data URI for disable-fuel-cut", () => {
      const result = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "disable-fuel-cut", direction: "increase" }),
      );

      expect(result).toContain("data:image/svg+xml");
    });

    it("should generate a valid data URI for low-fuel-accept", () => {
      const result = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "low-fuel-accept", direction: "increase" }),
      );

      expect(result).toContain("data:image/svg+xml");
    });

    it("should generate a valid data URI for fcy-mode-toggle", () => {
      const result = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "fcy-mode-toggle", direction: "increase" }),
      );

      expect(result).toContain("data:image/svg+xml");
    });

    it("should generate a valid data URI for fuel-mixture", () => {
      const result = generateSetupFuelSvg(parseSetupFuelSettings({ setting: "fuel-mixture", direction: "increase" }));

      expect(result).toContain("data:image/svg+xml");
    });

    it("should generate a valid data URI for fuel-cut-position", () => {
      const result = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "fuel-cut-position", direction: "increase" }),
      );

      expect(result).toContain("data:image/svg+xml");
    });

    it("should generate valid data URIs for all setting + direction combinations", () => {
      const settings = [
        "fuel-mixture",
        "fuel-cut-position",
        "disable-fuel-cut",
        "low-fuel-accept",
        "fcy-mode-toggle",
      ] as const;
      const directions = ["increase", "decrease"] as const;

      for (const setting of settings) {
        for (const direction of directions) {
          const result = generateSetupFuelSvg(parseSetupFuelSettings({ setting, direction }));
          expect(result).toContain("data:image/svg+xml");
        }
      }
    });

    it("should produce different icons for different settings", () => {
      const fuelMixture = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "fuel-mixture", direction: "increase" }),
      );
      const disableFuelCut = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "disable-fuel-cut", direction: "increase" }),
      );

      expect(fuelMixture).not.toBe(disableFuelCut);
    });

    it("should produce different icons for increase vs decrease on directional controls", () => {
      const increase = generateSetupFuelSvg(parseSetupFuelSettings({ setting: "fuel-mixture", direction: "increase" }));
      const decrease = generateSetupFuelSvg(parseSetupFuelSettings({ setting: "fuel-mixture", direction: "decrease" }));

      expect(increase).not.toBe(decrease);
    });

    it("should produce same icon for non-directional controls regardless of direction", () => {
      const increase = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "disable-fuel-cut", direction: "increase" }),
      );
      const decrease = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "disable-fuel-cut", direction: "decrease" }),
      );

      expect(increase).toBe(decrease);
    });

    it("should produce same icon for low-fuel-accept regardless of direction", () => {
      const increase = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "low-fuel-accept", direction: "increase" }),
      );
      const decrease = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "low-fuel-accept", direction: "decrease" }),
      );

      expect(increase).toBe(decrease);
    });

    it("should produce same icon for fcy-mode-toggle regardless of direction", () => {
      const increase = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "fcy-mode-toggle", direction: "increase" }),
      );
      const decrease = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "fcy-mode-toggle", direction: "decrease" }),
      );

      expect(increase).toBe(decrease);
    });

    it("should include correct labels for fuel-mixture increase", () => {
      const result = generateSetupFuelSvg(parseSetupFuelSettings({ setting: "fuel-mixture", direction: "increase" }));
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("FUEL MIX");
      expect(decoded).not.toContain("INCREASE");
    });

    it("should include correct labels for fuel-mixture decrease", () => {
      const result = generateSetupFuelSvg(parseSetupFuelSettings({ setting: "fuel-mixture", direction: "decrease" }));
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("FUEL MIX");
      expect(decoded).not.toContain("DECREASE");
    });

    it("should include correct labels for fuel-cut-position increase", () => {
      const result = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "fuel-cut-position", direction: "increase" }),
      );
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("FUEL CUT");
      expect(decoded).not.toContain("INCREASE");
    });

    it("should include correct labels for disable-fuel-cut", () => {
      const result = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "disable-fuel-cut", direction: "increase" }),
      );
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("FUEL CUT");
      expect(decoded).toContain("DISABLE");
    });

    it("should include correct labels for low-fuel-accept", () => {
      const result = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "low-fuel-accept", direction: "increase" }),
      );
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("LOW FUEL");
      expect(decoded).toContain("ACCEPT");
    });

    it("should include correct labels for fcy-mode-toggle", () => {
      const result = generateSetupFuelSvg(
        parseSetupFuelSettings({ setting: "fcy-mode-toggle", direction: "increase" }),
      );
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("FCY MODE");
      expect(decoded).toContain("TOGGLE");
    });

    it("should include correct labels for all combinations", () => {
      const expectedLabels: Record<string, Record<string, { line1: string; line2: string }>> = {
        "fuel-mixture": {
          increase: { line1: "FUEL MIX", line2: "FUEL MIX</svg>" },
          decrease: { line1: "FUEL MIX", line2: "FUEL MIX</svg>" },
        },
        "fuel-cut-position": {
          increase: { line1: "FUEL CUT", line2: "FUEL CUT</svg>" },
          decrease: { line1: "FUEL CUT", line2: "FUEL CUT</svg>" },
        },
        "disable-fuel-cut": {
          increase: { line1: "FUEL CUT", line2: "DISABLE" },
          decrease: { line1: "FUEL CUT", line2: "DISABLE" },
        },
        "low-fuel-accept": {
          increase: { line1: "LOW FUEL", line2: "ACCEPT" },
          decrease: { line1: "LOW FUEL", line2: "ACCEPT" },
        },
        "fcy-mode-toggle": {
          increase: { line1: "FCY MODE", line2: "TOGGLE" },
          decrease: { line1: "FCY MODE", line2: "TOGGLE" },
        },
      };

      for (const [setting, directions] of Object.entries(expectedLabels)) {
        for (const [direction, labels] of Object.entries(directions)) {
          const result = generateSetupFuelSvg(
            parseSetupFuelSettings({
              setting: setting,
              direction: direction,
            }),
          );
          const decoded = decodeURIComponent(result);

          expect(decoded).toContain(labels.line1);
          expect(decoded).toContain(labels.line2);
        }
      }
    });
  });

  describe("tap behavior", () => {
    let action: SetupFuel;

    beforeEach(() => {
      action = new SetupFuel();
    });

    it("should call tapGlobalBinding on keyDown for disable-fuel-cut", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "disable-fuel-cut" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupFuelDisableFuelCut");
    });

    it("should call tapGlobalBinding on keyDown for low-fuel-accept", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "low-fuel-accept" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupFuelLowFuelAccept");
    });

    it("should call tapGlobalBinding on keyDown for fcy-mode-toggle", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "fcy-mode-toggle" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupFuelFcyModeToggle");
    });

    it("should call tapGlobalBinding for fuel-mixture increase", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "fuel-mixture", direction: "increase" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupFuelFuelMixtureIncrease");
    });

    it("should call tapGlobalBinding for fuel-mixture decrease", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "fuel-mixture", direction: "decrease" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupFuelFuelMixtureDecrease");
    });

    it("should call tapGlobalBinding for fuel-cut-position increase", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "fuel-cut-position", direction: "increase" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupFuelFuelCutPositionIncrease");
    });

    it("should call tapGlobalBinding for fuel-cut-position decrease", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "fuel-cut-position", direction: "decrease" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupFuelFuelCutPositionDecrease");
    });

    it("should call tapGlobalBinding even when no key binding is configured", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "disable-fuel-cut" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupFuelDisableFuelCut");
    });

    it("should call tapGlobalBinding for directional settings", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "fuel-mixture", direction: "increase" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupFuelFuelMixtureIncrease");
    });
  });

  // Dial-surface behavior is exercised by setup-fuel-dial-surface.test.ts (#797);
  // the former "encoder behavior" block tested the pre-dial-surface coupling.

  describe("view sub-modes (issue #541)", () => {
    let action: SetupFuel;

    beforeEach(() => {
      action = new SetupFuel();
      vi.mocked(action["sdkController"].getCurrentTelemetry).mockReturnValue({ dcFuelMixture: 5 } as TelemetryData);
    });

    it("renders the formatted telemetry value for a View setting", async () => {
      const ev = fakeEvent("action-1", { setting: "view-fuel-mixture" }) as any;
      await action.onWillAppear(ev);
      const [[, image]] = vi.mocked(action["setKeyImage"]).mock.calls;
      const svg = decodeURIComponent(image as string);
      expect(svg).toContain("5");
    });

    it("does not fire a binding when a View setting is pressed", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "view-fuel-cut-position" }) as any);

      expect(mockTapBinding).not.toHaveBeenCalled();
    });
  });

  describe("dual-press dispatch (issue #540)", () => {
    let action: SetupFuel;

    beforeEach(() => {
      action = new SetupFuel();
    });

    it("records keyDown on View + dual-press enabled and does not fire on its own", async () => {
      const tracker = (action as any).dualPress as { recordKeyDown: ReturnType<typeof vi.fn> };
      await action.onKeyDown(fakeEvent("action-1", { setting: "view-fuel-mixture", dualPressEnabled: true }) as any);

      expect(tracker.recordKeyDown).toHaveBeenCalledWith("action-1");
      expect(mockTapBinding).not.toHaveBeenCalled();
    });

    it("does not record keyDown when dual-press is disabled", async () => {
      const tracker = (action as any).dualPress as { recordKeyDown: ReturnType<typeof vi.fn> };
      await action.onKeyDown(fakeEvent("action-1", { setting: "view-fuel-mixture", dualPressEnabled: false }) as any);

      expect(tracker.recordKeyDown).not.toHaveBeenCalled();
      expect(mockTapBinding).not.toHaveBeenCalled();
    });

    it("fires the increase binding on a short press with tap-increases", async () => {
      const tracker = (action as any).dualPress as { computeOutcome: ReturnType<typeof vi.fn> };
      mockGetDualPressDirections.mockReturnValue("tap-increases");
      tracker.computeOutcome.mockReturnValue("increase");

      await action.onKeyUp(fakeEvent("action-1", { setting: "view-fuel-mixture", dualPressEnabled: true }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupFuelFuelMixtureIncrease");
    });

    it("fires the decrease binding on a long press with tap-increases", async () => {
      const tracker = (action as any).dualPress as { computeOutcome: ReturnType<typeof vi.fn> };
      mockGetDualPressDirections.mockReturnValue("tap-increases");
      tracker.computeOutcome.mockReturnValue("decrease");

      await action.onKeyUp(fakeEvent("action-1", { setting: "view-fuel-mixture", dualPressEnabled: true }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupFuelFuelMixtureDecrease");
    });

    it("inverts directions when the global dualPressDirections is tap-decreases", async () => {
      const tracker = (action as any).dualPress as { computeOutcome: ReturnType<typeof vi.fn> };
      mockGetDualPressDirections.mockReturnValue("tap-decreases");
      // The mock passes the chosen outcome through computeOutcome unchanged, so
      // we set the return based on what the tap direction should be.
      tracker.computeOutcome.mockImplementation((_id: string, tap: string, _long: string) => tap);

      await action.onKeyUp(fakeEvent("action-1", { setting: "view-fuel-mixture", dualPressEnabled: true }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupFuelFuelMixtureDecrease");
    });

    it("does not fire when the tracker returns undefined (stray key-up)", async () => {
      const tracker = (action as any).dualPress as { computeOutcome: ReturnType<typeof vi.fn> };
      mockGetDualPressDirections.mockReturnValue("tap-increases");
      tracker.computeOutcome.mockReturnValue(undefined);

      await action.onKeyUp(fakeEvent("action-1", { setting: "view-fuel-mixture", dualPressEnabled: true }) as any);

      expect(mockTapBinding).not.toHaveBeenCalled();
    });

    it("does not fire when dual-press is disabled on key-up", async () => {
      const tracker = (action as any).dualPress as {
        computeOutcome: ReturnType<typeof vi.fn>;
        clear: ReturnType<typeof vi.fn>;
      };

      await action.onKeyUp(fakeEvent("action-1", { setting: "view-fuel-mixture", dualPressEnabled: false }) as any);

      expect(tracker.computeOutcome).not.toHaveBeenCalled();
      expect(tracker.clear).toHaveBeenCalledWith("action-1");
      expect(mockTapBinding).not.toHaveBeenCalled();
    });

    it("clears tracker on key-up for non-View settings (so future View presses start clean)", async () => {
      const tracker = (action as any).dualPress as { clear: ReturnType<typeof vi.fn> };

      await action.onKeyUp(fakeEvent("action-1", { setting: "fuel-mixture", direction: "increase" }) as any);

      expect(tracker.clear).toHaveBeenCalledWith("action-1");
    });

    it("clears tracker on willDisappear", async () => {
      const tracker = (action as any).dualPress as { clear: ReturnType<typeof vi.fn> };

      await action.onWillDisappear({
        action: { id: "action-1" },
        payload: { settings: { setting: "view-fuel-mixture" } },
      } as any);

      expect(tracker.clear).toHaveBeenCalledWith("action-1");
    });
  });

  describe("paired key styles", () => {
    it("parses keyStyle/pairPosition with defaults and catch-degradation", () => {
      const parsed = parseSetupFuelSettings({ setting: "fuel-mixture" });
      expect(parsed.keyStyle).toBe("legacy");
      expect(parsed.pairPosition).toBe("auto");
      const degraded = parseSetupFuelSettings({ setting: "fuel-mixture", keyStyle: "hologram" });
      expect(degraded.keyStyle).toBe("legacy");
      expect(degraded.setting).toBe("fuel-mixture"); // catch keeps the rest of the parse alive
    });
  });

  describe("hold-to-repeat wiring", () => {
    it("arms repeat for a paired-style key and fires repeatedly while held", async () => {
      vi.useFakeTimers();
      const action = new SetupFuel();
      const ev = fakeEvent("action-1", { setting: "fuel-mixture", direction: "increase", keyStyle: "split" });

      await action.onKeyDown(ev as any);
      expect(mockTapBinding).toHaveBeenCalledTimes(1); // immediate first step

      await vi.advanceTimersByTimeAsync(500 + 150 * 3 + 20); // hold threshold + 3 intervals
      expect(mockTapBinding.mock.calls.length).toBeGreaterThanOrEqual(3);

      await action.onKeyUp(
        fakeEvent("action-1", { setting: "fuel-mixture", direction: "increase", keyStyle: "split" }) as any,
      );
      const after = mockTapBinding.mock.calls.length;

      await vi.advanceTimersByTimeAsync(1000);
      expect(mockTapBinding.mock.calls.length).toBe(after); // stopped on release

      vi.useRealTimers();
    });

    it("does not arm repeat for a legacy-style key", async () => {
      vi.useFakeTimers();
      const action = new SetupFuel();

      await action.onKeyDown(
        fakeEvent("action-1", { setting: "fuel-mixture", direction: "increase", keyStyle: "legacy" }) as any,
      );
      await vi.advanceTimersByTimeAsync(2000);

      expect(mockTapBinding).toHaveBeenCalledTimes(1);

      vi.useRealTimers();
    });
  });
});

// #1794 WI 2: a fresh key's keyStyle rides the stamp's write
// (`firstAppearanceUpdate`, #1928) and the dial.setting seed goes through
// `seedSettings` onto the newest record; the action reads the record after its
// writes. Each case runs over a host whose sends settle at once and one whose
// sends settle only when released: a synthetic delayed settlement, which keeps
// the handler parked in its awaited write while newer events queue behind it,
// so a PI change can arrive before the plugin's write is reflected.
describe("settings writes onto the newest record (#1928)", () => {
  const STAMP = "3.10.0";

  afterEach(() => {
    ContextSettingsActionBase.stampVersion = undefined;
  });

  /** The settings the keypad draws from: what the action last recorded for the context. */
  function drawn(action: SetupFuel, host: OrderedActionHost) {
    return action["activeContexts"].get(host.context.id);
  }

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    describe("keypad keyStyle seed", () => {
      it("a fresh key with a PI change during the appear ends with the change plus split", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupFuel();
        const host = new OrderedActionHost(action, { holdSends });
        const change = { setting: "fuel-cut-position", direction: "decrease" };

        host.appear({});
        host.piWrite(change);
        await host.drain();

        expect(host.stored).toEqual({ ...change, keyStyle: "split", addedWithVersion: STAMP });
        expect(action["getContextSettings"](host.context.id)).toEqual(host.stored);
        // Drawn from the record: the PI's payload carried no keyStyle.
        expect(drawn(action, host)).toMatchObject({
          setting: "fuel-cut-position",
          direction: "decrease",
          keyStyle: "split",
        });
        host.expectNoHandlerErrors();
      });

      it("a PI whole-form write without the seed, after the seed was written, gets it back", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupFuel();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        await host.drain();

        expect(host.sent).toEqual([{ keyStyle: "split", addedWithVersion: STAMP }]);

        // The PI's view predates the seed.
        host.piWrite({ setting: "fuel-cut-position" });
        await host.drain();

        expect(host.sent).toEqual([
          { keyStyle: "split", addedWithVersion: STAMP },
          { setting: "fuel-cut-position", keyStyle: "split", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ setting: "fuel-cut-position", keyStyle: "split", addedWithVersion: STAMP });
        expect(drawn(action, host)?.keyStyle).toBe("split");
        host.expectNoHandlerErrors();
      });

      it("never seeds a key delivered with settings but no keyStyle, across appearances and settings events", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupFuel();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ setting: "fuel-mixture" });
        await host.drain();
        host.piWrite({ setting: "fuel-cut-position" });
        await host.drain();
        host.disappear();
        host.appear({ setting: "fuel-cut-position" });
        host.piWrite({ setting: "fuel-cut-position", direction: "decrease" });
        await host.drain();

        // Every write only stamps what the host delivered or the PI wrote: none adds a keyStyle.
        expect(host.sent).toEqual([
          { setting: "fuel-mixture", addedWithVersion: STAMP },
          { setting: "fuel-cut-position", addedWithVersion: STAMP },
          // The second appearance waits behind the disappear; its stamp lands on the PI change that arrived meanwhile.
          { setting: "fuel-cut-position", direction: "decrease", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ setting: "fuel-cut-position", direction: "decrease", addedWithVersion: STAMP });
        expect(drawn(action, host)?.keyStyle).toBe("legacy");
        // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
        expect(action["logger"].warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("never overwrites a stored keyStyle", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupFuel();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ setting: "fuel-cut-position", keyStyle: "legacy" });
        host.piWrite({ setting: "fuel-cut-position", keyStyle: "edge-chevrons" });
        await host.drain();

        expect(host.sent).toEqual([
          { setting: "fuel-cut-position", keyStyle: "legacy", addedWithVersion: STAMP },
          { setting: "fuel-cut-position", keyStyle: "edge-chevrons", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({
          setting: "fuel-cut-position",
          keyStyle: "edge-chevrons",
          addedWithVersion: STAMP,
        });
        expect(drawn(action, host)?.keyStyle).toBe("edge-chevrons");
        // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
        expect(action["logger"].warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("keeps a style the user picked in a PI change during a fresh key's appear", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupFuel();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        host.piWrite({ keyStyle: "legacy" });
        await host.drain();
        // A later whole-form write keeps the user's pick too.
        host.piWrite({ keyStyle: "legacy", setting: "fuel-cut-position" });
        await host.drain();

        expect(host.sent).toEqual([
          // The appear runs before the PI change arrives, so the fresh key is seeded first; the user's pick replaces it.
          { addedWithVersion: STAMP, keyStyle: "split" },
          { keyStyle: "legacy", addedWithVersion: STAMP },
          { keyStyle: "legacy", setting: "fuel-cut-position", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ keyStyle: "legacy", setting: "fuel-cut-position", addedWithVersion: STAMP });
        expect(drawn(action, host)?.keyStyle).toBe("legacy");
        // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
        expect(action["logger"].warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("keeps both the stamp and the seed through one appearance", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupFuel();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        await host.drain();

        expect(host.sent).toEqual([{ addedWithVersion: STAMP, keyStyle: "split" }]);
        expect(host.stored).toEqual({ addedWithVersion: STAMP, keyStyle: "split" });
        expect(drawn(action, host)?.keyStyle).toBe("split");
        host.expectNoHandlerErrors();
      });

      it("keeps the stamp, the seed and a PI change made during the appear", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupFuel();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        host.piWrite({ setting: "fuel-mixture" });
        await host.drain();

        expect(host.stored).toEqual({ setting: "fuel-mixture", keyStyle: "split", addedWithVersion: STAMP });
        expect(drawn(action, host)).toMatchObject({ setting: "fuel-mixture", keyStyle: "split" });
        host.expectNoHandlerErrors();
      });
    });

    describe("dial dial.setting seed", () => {
      /** The dial surface, its lifecycle members spied (they draw through the host, which the mock base lacks). */
      function spyDialSurface(action: SetupFuel) {
        const surface = action["dialSurface"];

        return {
          willAppear: vi.spyOn(surface, "willAppear").mockResolvedValue(undefined),
          didReceiveSettings: vi.spyOn(surface, "didReceiveSettings").mockResolvedValue(undefined),
        };
      }

      it("lands the seed and keeps a PI change made during the appear", async () => {
        const action = new SetupFuel();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ setting: "fuel-cut-position" });
        host.piWrite({ setting: "fuel-cut-position", dial: { pressAction: "none" } });
        await host.drain();

        expect(host.stored).toEqual({
          setting: "fuel-cut-position",
          dial: { pressAction: "none", setting: "fuel-cut-position" },
        });
        // The surface is handed the record, not the PI's payload (which would parse to fuel-mixture).
        expect(surface.didReceiveSettings).toHaveBeenLastCalledWith(
          host.context,
          expect.objectContaining({ setting: "fuel-cut-position", pressAction: "none" }),
        );
        host.expectNoHandlerErrors();
      });

      it("keeps a stored dial's own setting, from a PI change during the appear", async () => {
        const action = new SetupFuel();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ setting: "fuel-cut-position" });
        host.piWrite({ setting: "fuel-cut-position", dial: { setting: "fuel-mixture" } });
        await host.drain();

        expect(host.sent).toEqual([]);
        expect(host.stored).toEqual({ setting: "fuel-cut-position", dial: { setting: "fuel-mixture" } });
        expect(surface.didReceiveSettings).toHaveBeenLastCalledWith(
          host.context,
          expect.objectContaining({ setting: "fuel-mixture" }),
        );
        host.expectNoHandlerErrors();
      });

      it("never seeds a dial delivered with a dial stored", async () => {
        const action = new SetupFuel();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ setting: "fuel-cut-position", dial: { setting: "fuel-mixture" } });
        host.piWrite({ setting: "fuel-cut-position" });
        await host.drain();

        expect(host.sent).toEqual([]);
        expect(surface.willAppear).toHaveBeenCalledWith(
          host.context,
          expect.objectContaining({ setting: "fuel-mixture" }),
        );
        host.expectNoHandlerErrors();
      });

      it("hands the dial surface the record on appear and after a PI write that dropped the seed", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupFuel();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ setting: "fuel-cut-position" });
        await host.drain();

        expect(host.stored).toEqual({
          setting: "fuel-cut-position",
          addedWithVersion: STAMP,
          dial: { setting: "fuel-cut-position" },
        });
        expect(surface.willAppear).toHaveBeenCalledExactlyOnceWith(
          host.context,
          expect.objectContaining({ setting: "fuel-cut-position" }),
        );

        // A PI whole-form write from a view older than the seed and the stamp.
        host.piWrite({ setting: "fuel-cut-position" });
        await host.drain();

        expect(host.stored).toEqual({
          setting: "fuel-cut-position",
          dial: { setting: "fuel-cut-position" },
          addedWithVersion: STAMP,
        });
        expect(surface.didReceiveSettings).toHaveBeenLastCalledWith(
          host.context,
          expect.objectContaining({ setting: "fuel-cut-position" }),
        );
        host.expectNoHandlerErrors();
      });
    });
  });
});
