// Convenience handle so dual-press tests can switch the live tap direction the same
// way the runtime does (via the @iracedeck/deck-core getDualPressDirections reader).
import { getDualPressDirections } from "@iracedeck/deck-core";
// ---------------------------------------------------------------------------
// ABS Toggle tri-state (#827)
// ---------------------------------------------------------------------------
import { renderIconTemplate, resolveBorderSettings } from "@iracedeck/deck-core";
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContextSettingsActionBase } from "../../shared/context-settings-action.test-support.js";
import { passThroughDialFunnel } from "../../shared/dial-funnel.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { parseSetupBrakesSettings } from "./setup-brakes-settings.js";
import { generateSetupBrakesSvg, SETUP_BRAKES_GLOBAL_KEYS } from "./setup-brakes.js";
import { SetupBrakes } from "./setup-brakes.js";
import { absToggleState, generateAbsToggleSvg } from "./setup-brakes.js";

const mockGetDualPressDirections = getDualPressDirections as unknown as ReturnType<typeof vi.fn>;

const { mockTapBinding } = vi.hoisted(() => ({
  mockTapBinding: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@iracedeck/icons/setup-brakes/abs-toggle.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">abs-toggle {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-brakes/abs-adjust-increase.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">abs-adjust-increase {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-brakes/abs-adjust-decrease.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">abs-adjust-decrease {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-brakes/brake-bias-increase.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">brake-bias-increase {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-brakes/brake-bias-decrease.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">brake-bias-decrease {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-brakes/brake-bias-fine-increase.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">brake-bias-fine-increase {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-brakes/brake-bias-fine-decrease.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">brake-bias-fine-decrease {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-brakes/peak-brake-bias-increase.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">peak-brake-bias-increase {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-brakes/peak-brake-bias-decrease.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">peak-brake-bias-decrease {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-brakes/brake-misc-increase.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">brake-misc-increase {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-brakes/brake-misc-decrease.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">brake-misc-decrease {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-brakes/engine-braking-increase.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">engine-braking-increase {{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/setup-brakes/engine-braking-decrease.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">engine-braking-decrease {{mainLabel}} {{subLabel}}</svg>',
}));

vi.mock("@iracedeck/deck-core", async () => {
  const { z } = await import("zod");
  // The dial surface builds a real hold preview per context (#1120).
  const dialGesture = await import("@iracedeck/deck-core/testing");

  return {
    createHoldPreview: dialGesture.createHoldPreview,
    NOOP_HOLD_PREVIEW: dialGesture.NOOP_HOLD_PREVIEW,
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
      // REAL zod semantics for the extended settings schema (defaults, the `dial`
      // prefault, enum validation) — only the CommonSettings base fields are absent.
      extend: (shape: never) => z.object(shape).passthrough(),
    },
    // The settings half is the shared fake base, on the REAL ContextSettings
    // (#1761, #1794): the writes under test merge onto the newest record.
    ConnectionStateAwareAction: class MockConnectionStateAwareAction
      extends (await import("../../shared/context-settings-action.test-support.js")).ContextSettingsActionBase
    {
      setDialImage = passThroughDialFunnel().setDialImage;
      setDialNameCard = passThroughDialFunnel().setDialNameCard;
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
    escapeXml: (str: string) => str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    // Shared dial-gesture release classifier (used by the dial surface).
    classifyDialRelease: (args: {
      pressStartMs: number;
      nowMs: number;
      rotatedWhilePressed: boolean;
      thresholdMs?: number;
    }) => {
      if (args.rotatedWhilePressed) return "push-turn";

      return args.nowMs - args.pressStartMs >= (args.thresholdMs ?? 500) ? "long" : "short";
    },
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
  onGlobalSettingsChange: vi.fn(() => vi.fn()),
  getGlobalColors: vi.fn(() => ({})),
  getGlobalSettings: vi.fn(() => ({})),
  isSimHubBinding: vi.fn(
    (v: unknown) => v !== null && typeof v === "object" && (v as Record<string, unknown>).type === "simhub",
  ),
}));

/** Full parsed settings for the icon-generation helpers (real-zod defaults applied). */
function svgSettings(raw: Record<string, unknown>) {
  return parseSetupBrakesSettings(raw);
}

/** Create a minimal fake keypad event with the given action ID and settings. */
function fakeEvent(actionId: string, settings: Record<string, unknown> = {}) {
  return {
    action: { id: actionId, isKey: () => true, isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
    payload: { settings },
  };
}

/** Create a minimal fake dial (encoder) event. */
function fakeDialEvent(actionId: string, settings: Record<string, unknown> = {}) {
  return {
    action: {
      id: actionId,
      isKey: () => false,
      isDial: () => true,
      dialCanvas: () => ({ id: "sd-plus-strip", width: 200, height: 100 }) as const,
      setDialCanvas: vi.fn().mockResolvedValue(undefined),
      setTitle: vi.fn(),
      setImage: vi.fn().mockResolvedValue(undefined),
      setFeedback: vi.fn().mockResolvedValue(undefined),
      setTriggerDescription: vi.fn().mockResolvedValue(undefined),
    },
    payload: { settings },
  };
}

/** Create a minimal fake dial rotate event (dial context). */
function fakeDialRotateEvent(actionId: string, settings: Record<string, unknown>, ticks: number) {
  const ev = fakeDialEvent(actionId, settings);

  return { action: ev.action, payload: { settings, ticks, pressed: false } };
}

describe("SetupBrakes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("SETUP_BRAKES_GLOBAL_KEYS", () => {
    it("should have correct mapping for abs-toggle", () => {
      expect(SETUP_BRAKES_GLOBAL_KEYS["abs-toggle"]).toBe("setupBrakesAbsToggle");
    });

    it("should have correct mapping for abs-adjust-increase", () => {
      expect(SETUP_BRAKES_GLOBAL_KEYS["abs-adjust-increase"]).toBe("setupBrakesAbsAdjustIncrease");
    });

    it("should have correct mapping for abs-adjust-decrease", () => {
      expect(SETUP_BRAKES_GLOBAL_KEYS["abs-adjust-decrease"]).toBe("setupBrakesAbsAdjustDecrease");
    });

    it("should have correct mapping for brake-bias-increase", () => {
      expect(SETUP_BRAKES_GLOBAL_KEYS["brake-bias-increase"]).toBe("setupBrakesBrakeBiasIncrease");
    });

    it("should have correct mapping for brake-bias-decrease", () => {
      expect(SETUP_BRAKES_GLOBAL_KEYS["brake-bias-decrease"]).toBe("setupBrakesBrakeBiasDecrease");
    });

    it("should have correct mapping for brake-bias-fine-increase", () => {
      expect(SETUP_BRAKES_GLOBAL_KEYS["brake-bias-fine-increase"]).toBe("setupBrakesBrakeBiasFineIncrease");
    });

    it("should have correct mapping for brake-bias-fine-decrease", () => {
      expect(SETUP_BRAKES_GLOBAL_KEYS["brake-bias-fine-decrease"]).toBe("setupBrakesBrakeBiasFineDecrease");
    });

    it("should have correct mapping for peak-brake-bias-increase", () => {
      expect(SETUP_BRAKES_GLOBAL_KEYS["peak-brake-bias-increase"]).toBe("setupBrakesPeakBrakeBiasIncrease");
    });

    it("should have correct mapping for peak-brake-bias-decrease", () => {
      expect(SETUP_BRAKES_GLOBAL_KEYS["peak-brake-bias-decrease"]).toBe("setupBrakesPeakBrakeBiasDecrease");
    });

    it("should have correct mapping for brake-misc-increase", () => {
      expect(SETUP_BRAKES_GLOBAL_KEYS["brake-misc-increase"]).toBe("setupBrakesBrakeMiscIncrease");
    });

    it("should have correct mapping for brake-misc-decrease", () => {
      expect(SETUP_BRAKES_GLOBAL_KEYS["brake-misc-decrease"]).toBe("setupBrakesBrakeMiscDecrease");
    });

    it("should have correct mapping for engine-braking-increase", () => {
      expect(SETUP_BRAKES_GLOBAL_KEYS["engine-braking-increase"]).toBe("setupBrakesEngineBrakingIncrease");
    });

    it("should have correct mapping for engine-braking-decrease", () => {
      expect(SETUP_BRAKES_GLOBAL_KEYS["engine-braking-decrease"]).toBe("setupBrakesEngineBrakingDecrease");
    });

    it("should have exactly 13 entries", () => {
      expect(Object.keys(SETUP_BRAKES_GLOBAL_KEYS)).toHaveLength(13);
    });
  });

  describe("generateSetupBrakesSvg", () => {
    it("should generate a valid data URI for abs-toggle", () => {
      const result = generateSetupBrakesSvg(svgSettings({ setting: "abs-toggle", direction: "increase" }));

      expect(result).toContain("data:image/svg+xml");
    });

    it("should generate a valid data URI for brake-bias", () => {
      const result = generateSetupBrakesSvg(svgSettings({ setting: "brake-bias", direction: "increase" }));

      expect(result).toContain("data:image/svg+xml");
    });

    it("should generate a valid data URI for engine-braking", () => {
      const result = generateSetupBrakesSvg(svgSettings({ setting: "engine-braking", direction: "increase" }));

      expect(result).toContain("data:image/svg+xml");
    });

    it("should generate valid data URIs for all setting + direction combinations", () => {
      const settings = [
        "abs-toggle",
        "abs-adjust",
        "brake-bias",
        "brake-bias-fine",
        "peak-brake-bias",
        "brake-misc",
        "engine-braking",
      ] as const;
      const directions = ["increase", "decrease"] as const;

      for (const setting of settings) {
        for (const direction of directions) {
          const result = generateSetupBrakesSvg(svgSettings({ setting, direction }));
          expect(result).toContain("data:image/svg+xml");
        }
      }
    });

    it("should produce different icons for different settings", () => {
      const absToggle = generateSetupBrakesSvg(svgSettings({ setting: "abs-toggle", direction: "increase" }));
      const brakeBias = generateSetupBrakesSvg(svgSettings({ setting: "brake-bias", direction: "increase" }));

      expect(absToggle).not.toBe(brakeBias);
    });

    it("should produce different icons for increase vs decrease on directional controls", () => {
      const increase = generateSetupBrakesSvg(svgSettings({ setting: "brake-bias", direction: "increase" }));
      const decrease = generateSetupBrakesSvg(svgSettings({ setting: "brake-bias", direction: "decrease" }));

      expect(increase).not.toBe(decrease);
    });

    it("should produce same icon for non-directional controls regardless of direction", () => {
      const increase = generateSetupBrakesSvg(svgSettings({ setting: "abs-toggle", direction: "increase" }));
      const decrease = generateSetupBrakesSvg(svgSettings({ setting: "abs-toggle", direction: "decrease" }));

      expect(increase).toBe(decrease);
    });

    it("should include correct labels for abs-toggle", () => {
      const result = generateSetupBrakesSvg(svgSettings({ setting: "abs-toggle", direction: "increase" }));
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("ABS");
      expect(decoded).toContain("TOGGLE");
    });

    it("should include correct labels for brake-bias increase", () => {
      const result = generateSetupBrakesSvg(svgSettings({ setting: "brake-bias", direction: "increase" }));
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("BRAKE BIAS");
      expect(decoded).not.toContain("INCREASE");
    });

    it("should include correct labels for brake-bias decrease", () => {
      const result = generateSetupBrakesSvg(svgSettings({ setting: "brake-bias", direction: "decrease" }));
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("BRAKE BIAS");
      expect(decoded).not.toContain("DECREASE");
    });

    it("should include correct labels for brake-bias-fine increase", () => {
      const result = generateSetupBrakesSvg(svgSettings({ setting: "brake-bias-fine", direction: "increase" }));
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("BIAS FINE");
      expect(decoded).not.toContain("INCREASE");
    });

    it("should include correct labels for engine-braking decrease", () => {
      const result = generateSetupBrakesSvg(svgSettings({ setting: "engine-braking", direction: "decrease" }));
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("ENG BRAKE");
      expect(decoded).not.toContain("DECREASE");
    });

    it("should include correct labels for all combinations", () => {
      const expectedLabels: Record<string, Record<string, { line1: string; line2: string }>> = {
        "abs-toggle": {
          increase: { line1: "ABS", line2: "TOGGLE" },
          decrease: { line1: "ABS", line2: "TOGGLE" },
        },
        "abs-adjust": {
          increase: { line1: "ABS", line2: "ABS</svg>" },
          decrease: { line1: "ABS", line2: "ABS</svg>" },
        },
        "brake-bias": {
          increase: { line1: "BRAKE BIAS", line2: "BRAKE BIAS</svg>" },
          decrease: { line1: "BRAKE BIAS", line2: "BRAKE BIAS</svg>" },
        },
        "brake-bias-fine": {
          increase: { line1: "BIAS FINE", line2: "BIAS FINE</svg>" },
          decrease: { line1: "BIAS FINE", line2: "BIAS FINE</svg>" },
        },
        "peak-brake-bias": {
          increase: { line1: "PEAK BIAS", line2: "PEAK BIAS</svg>" },
          decrease: { line1: "PEAK BIAS", line2: "PEAK BIAS</svg>" },
        },
        "brake-misc": {
          increase: { line1: "BRAKE MISC", line2: "BRAKE MISC</svg>" },
          decrease: { line1: "BRAKE MISC", line2: "BRAKE MISC</svg>" },
        },
        "engine-braking": {
          increase: { line1: "ENG BRAKE", line2: "ENG BRAKE</svg>" },
          decrease: { line1: "ENG BRAKE", line2: "ENG BRAKE</svg>" },
        },
      };

      for (const [setting, directions] of Object.entries(expectedLabels)) {
        for (const [direction, labels] of Object.entries(directions)) {
          const result = generateSetupBrakesSvg(svgSettings({ setting, direction }));
          const decoded = decodeURIComponent(result);

          expect(decoded).toContain(labels.line1);
          expect(decoded).toContain(labels.line2);
        }
      }
    });
  });

  describe("tap behavior", () => {
    let action: SetupBrakes;

    beforeEach(() => {
      action = new SetupBrakes();
    });

    it("should call tapGlobalBinding on keyDown for abs-toggle", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "abs-toggle" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesAbsToggle");
    });

    it("should call tapGlobalBinding for brake-bias increase", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "brake-bias", direction: "increase" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesBrakeBiasIncrease");
    });

    it("should call tapGlobalBinding for brake-bias decrease", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "brake-bias", direction: "decrease" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesBrakeBiasDecrease");
    });

    it("should call tapGlobalBinding for abs-adjust increase", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "abs-adjust", direction: "increase" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesAbsAdjustIncrease");
    });

    it("should call tapGlobalBinding for engine-braking decrease", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "engine-braking", direction: "decrease" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesEngineBrakingDecrease");
    });

    it("should call tapGlobalBinding for peak-brake-bias increase", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "peak-brake-bias", direction: "increase" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesPeakBrakeBiasIncrease");
    });

    it("should call tapGlobalBinding for brake-misc decrease", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "brake-misc", direction: "decrease" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesBrakeMiscDecrease");
    });

    it("should call tapGlobalBinding even when no key binding is configured", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "abs-toggle" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesAbsToggle");
    });

    it("should call tapGlobalBinding for directional controls", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "brake-bias", direction: "increase" }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesBrakeBiasIncrease");
    });
  });

  describe("dial surface routing (#775)", () => {
    let action: SetupBrakes;

    beforeEach(() => {
      action = new SetupBrakes();
    });

    it("routes rotation to dial.setting, not the keypad setting", async () => {
      // The keypad half is bound to engine-braking; the dial half to brake-bias.
      const settings = { setting: "engine-braking", dial: { setting: "brake-bias" } };
      await action.onWillAppear(fakeDialEvent("dial-1", settings) as any);

      await action.onDialRotate(fakeDialRotateEvent("dial-1", settings, 1) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesBrakeBiasIncrease");
    });

    it("taps the decrease binding on a counter-clockwise turn", async () => {
      await action.onWillAppear(fakeDialEvent("dial-1", { dial: { setting: "brake-bias" } }) as any);
      await action.onDialRotate(fakeDialRotateEvent("dial-1", { dial: { setting: "brake-bias" } }, -1) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesBrakeBiasDecrease");
    });

    it("fires nothing on dial down; the press gesture fires on dial up", async () => {
      const settings = { dial: { setting: "brake-bias", pressAction: "toggle-abs" } };
      const ev = fakeDialEvent("dial-1", settings);
      await action.onWillAppear(ev as any);

      await action.onDialDown(ev as any);

      expect(mockTapBinding).not.toHaveBeenCalled();

      await action.onDialUp(ev as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesAbsToggle");
    });

    it("renders the dial canvas but no key image or active binding for a dial instance", async () => {
      const ev = fakeDialEvent("dial-1", { dial: { setting: "brake-bias" } });

      await action.onWillAppear(ev as any);

      expect(ev.action.setDialCanvas).toHaveBeenCalled();
      expect(ev.action.setFeedback).not.toHaveBeenCalled();
      expect((action as any).setKeyImage).not.toHaveBeenCalled();
    });

    it("pushes no touch-strip feedback for a keypad instance", async () => {
      const ev = fakeEvent("key-1", { setting: "brake-bias" });

      await action.onWillAppear(ev as any);

      expect((action as any).setKeyImage).toHaveBeenCalled();
    });
  });

  describe("view sub-modes (issue #541)", () => {
    let action: SetupBrakes;

    beforeEach(() => {
      action = new SetupBrakes();
      // iRacing exposes dcBrakeBias in percent units (54, not 0.54).
      vi.mocked(action["sdkController"].getCurrentTelemetry).mockReturnValue({ dcBrakeBias: 56 } as TelemetryData);
    });

    it("renders the formatted telemetry value for a View setting on willAppear", async () => {
      const ev = fakeEvent("action-1", { setting: "view-brake-bias" }) as any;
      await action.onWillAppear(ev);

      // The icon SVG carries the formatted value via the {{value}} placeholder.
      const calls = vi.mocked(action["setKeyImage"]).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      const svg = decodeURIComponent(calls[0][1] as string);
      expect(svg).toContain("56.0%");
    });

    it("does not call tapBinding when a View setting is pressed on a keypad", async () => {
      await action.onKeyDown(fakeEvent("action-1", { setting: "view-brake-bias" }) as any);

      expect(mockTapBinding).not.toHaveBeenCalled();
    });

    it("subscribes to telemetry on willAppear and unsubscribes on willDisappear", async () => {
      const subscribe = vi.mocked(action["sdkController"].subscribe);
      const unsubscribe = vi.mocked(action["sdkController"].unsubscribe);
      await action.onWillAppear(fakeEvent("action-1", { setting: "view-brake-bias" }) as any);

      expect(subscribe).toHaveBeenCalledWith("action-1", expect.any(Function));

      await action.onWillDisappear({ action: { id: "action-1" }, payload: { settings: {} } } as any);
      expect(unsubscribe).toHaveBeenCalledWith("action-1");
    });
  });

  describe("dual-press dispatch (issue #540)", () => {
    let action: SetupBrakes;

    beforeEach(() => {
      action = new SetupBrakes();
    });

    it("records keyDown on View + dual-press enabled and does not fire on its own", async () => {
      const tracker = (action as any).dualPress as { recordKeyDown: ReturnType<typeof vi.fn> };
      await action.onKeyDown(fakeEvent("action-1", { setting: "view-brake-bias", dualPressEnabled: true }) as any);

      expect(tracker.recordKeyDown).toHaveBeenCalledWith("action-1");
      expect(mockTapBinding).not.toHaveBeenCalled();
    });

    it("does not record keyDown when dual-press is disabled", async () => {
      const tracker = (action as any).dualPress as { recordKeyDown: ReturnType<typeof vi.fn> };
      await action.onKeyDown(fakeEvent("action-1", { setting: "view-brake-bias", dualPressEnabled: false }) as any);

      expect(tracker.recordKeyDown).not.toHaveBeenCalled();
      expect(mockTapBinding).not.toHaveBeenCalled();
    });

    it("fires the increase binding on a short press with tap-increases", async () => {
      const tracker = (action as any).dualPress as { computeOutcome: ReturnType<typeof vi.fn> };
      mockGetDualPressDirections.mockReturnValue("tap-increases");
      tracker.computeOutcome.mockReturnValue("increase");

      await action.onKeyUp(fakeEvent("action-1", { setting: "view-brake-bias", dualPressEnabled: true }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesBrakeBiasIncrease");
    });

    it("fires the decrease binding on a long press with tap-increases", async () => {
      const tracker = (action as any).dualPress as { computeOutcome: ReturnType<typeof vi.fn> };
      mockGetDualPressDirections.mockReturnValue("tap-increases");
      tracker.computeOutcome.mockReturnValue("decrease");

      await action.onKeyUp(fakeEvent("action-1", { setting: "view-brake-bias", dualPressEnabled: true }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesBrakeBiasDecrease");
    });

    it("inverts directions when the global dualPressDirections is tap-decreases", async () => {
      const tracker = (action as any).dualPress as { computeOutcome: ReturnType<typeof vi.fn> };
      mockGetDualPressDirections.mockReturnValue("tap-decreases");
      // The mock passes the chosen outcome through computeOutcome unchanged, so
      // we set the return based on what the tap direction should be.
      tracker.computeOutcome.mockImplementation((_id: string, tap: string, _long: string) => tap);

      await action.onKeyUp(fakeEvent("action-1", { setting: "view-brake-bias", dualPressEnabled: true }) as any);

      expect(mockTapBinding).toHaveBeenCalledWith("setupBrakesBrakeBiasDecrease");
    });

    it("does not fire when the tracker returns undefined (stray key-up)", async () => {
      const tracker = (action as any).dualPress as { computeOutcome: ReturnType<typeof vi.fn> };
      mockGetDualPressDirections.mockReturnValue("tap-increases");
      tracker.computeOutcome.mockReturnValue(undefined);

      await action.onKeyUp(fakeEvent("action-1", { setting: "view-brake-bias", dualPressEnabled: true }) as any);

      expect(mockTapBinding).not.toHaveBeenCalled();
    });

    it("does not fire when dual-press is disabled on key-up", async () => {
      const tracker = (action as any).dualPress as {
        computeOutcome: ReturnType<typeof vi.fn>;
        clear: ReturnType<typeof vi.fn>;
      };

      await action.onKeyUp(fakeEvent("action-1", { setting: "view-brake-bias", dualPressEnabled: false }) as any);

      expect(tracker.computeOutcome).not.toHaveBeenCalled();
      expect(tracker.clear).toHaveBeenCalledWith("action-1");
      expect(mockTapBinding).not.toHaveBeenCalled();
    });

    it("clears tracker on key-up for non-View settings (so future View presses start clean)", async () => {
      const tracker = (action as any).dualPress as { clear: ReturnType<typeof vi.fn> };

      await action.onKeyUp(fakeEvent("action-1", { setting: "brake-bias", direction: "increase" }) as any);

      expect(tracker.clear).toHaveBeenCalledWith("action-1");
    });

    it("clears tracker on willDisappear", async () => {
      const tracker = (action as any).dualPress as { clear: ReturnType<typeof vi.fn> };

      await action.onWillDisappear({
        action: { id: "action-1" },
        payload: { settings: { setting: "view-brake-bias" } },
      } as any);

      expect(tracker.clear).toHaveBeenCalledWith("action-1");
    });
  });

  describe("paired key styles", () => {
    it("parses keyStyle/pairPosition with defaults and catch-degradation", () => {
      const parsed = parseSetupBrakesSettings({ setting: "brake-bias" });
      expect(parsed.keyStyle).toBe("legacy");
      expect(parsed.pairPosition).toBe("auto");
      const degraded = parseSetupBrakesSettings({ setting: "brake-bias", keyStyle: "hologram" });
      expect(degraded.keyStyle).toBe("legacy");
      expect(degraded.setting).toBe("brake-bias"); // catch keeps the rest of the parse alive
    });
  });

  describe("hold-to-repeat wiring", () => {
    it("arms repeat for a paired-style key and fires repeatedly while held", async () => {
      vi.useFakeTimers();
      const action = new SetupBrakes();
      const ev = fakeEvent("action-1", { setting: "brake-bias", direction: "increase", keyStyle: "split" });

      await action.onKeyDown(ev as any);
      expect(mockTapBinding).toHaveBeenCalledTimes(1); // immediate first step

      await vi.advanceTimersByTimeAsync(500 + 150 * 3 + 20); // hold threshold + 3 intervals
      expect(mockTapBinding.mock.calls.length).toBeGreaterThanOrEqual(3);

      await action.onKeyUp(
        fakeEvent("action-1", { setting: "brake-bias", direction: "increase", keyStyle: "split" }) as any,
      );
      const after = mockTapBinding.mock.calls.length;

      await vi.advanceTimersByTimeAsync(1000);
      expect(mockTapBinding.mock.calls.length).toBe(after); // stopped on release

      vi.useRealTimers();
    });

    it("does not arm repeat for a legacy-style key", async () => {
      vi.useFakeTimers();
      const action = new SetupBrakes();

      await action.onKeyDown(
        fakeEvent("action-1", { setting: "brake-bias", direction: "increase", keyStyle: "legacy" }) as any,
      );
      await vi.advanceTimersByTimeAsync(2000);

      expect(mockTapBinding).toHaveBeenCalledTimes(1);

      vi.useRealTimers();
    });
  });
});

describe("absToggleState", () => {
  it("returns na without telemetry", () => {
    expect(absToggleState(null)).toBe("na");
  });

  it("returns na when dcABS is absent", () => {
    expect(absToggleState({} as never)).toBe("na");
  });

  it("returns on for a positive ABS level", () => {
    expect(absToggleState({ dcABS: 3 } as never)).toBe("on");
  });

  it("returns off for a zero ABS level", () => {
    expect(absToggleState({ dcABS: 0 } as never)).toBe("off");
  });

  it("returns na for a non-finite ABS level", () => {
    expect(absToggleState({ dcABS: Number.NaN } as never)).toBe("na");
    expect(absToggleState({ dcABS: Number.POSITIVE_INFINITY } as never)).toBe("na");
  });
});

describe("generateAbsToggleSvg", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the tri-state template with the matching status bar", () => {
    const result = generateAbsToggleSvg(svgSettings({ setting: "abs-toggle" }), "on");

    expect(result).toContain("data:image/svg+xml");

    const call = vi.mocked(renderIconTemplate).mock.calls.at(-1);

    expect(call?.[1]?.iconContent).toContain(">ON</text>");
  });

  it("passes the state color into border resolution", () => {
    generateAbsToggleSvg(svgSettings({ setting: "abs-toggle" }), "off");

    const call = vi.mocked(resolveBorderSettings).mock.calls.at(-1);

    expect(call?.[3]).toBe("#e74c3c");
  });

  it("shows N/A and dims behind the warning when the binding is missing", () => {
    generateAbsToggleSvg(svgSettings({ setting: "abs-toggle" }), "na", true);

    const call = vi.mocked(renderIconTemplate).mock.calls.at(-1);

    expect(call?.[1]?.iconContent).toContain(">N/A</text>");
    expect(call?.[1]?.iconContent).toContain("<warn/>");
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
  function drawn(action: SetupBrakes, host: OrderedActionHost) {
    return action["activeContexts"].get(host.context.id);
  }

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    describe("keypad keyStyle seed", () => {
      it("a fresh key with a PI change during the appear ends with the change plus split", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupBrakes();
        const host = new OrderedActionHost(action, { holdSends });
        const change = { setting: "brake-bias-fine", direction: "decrease" };

        host.appear({});
        host.piWrite(change);
        await host.drain();

        expect(host.stored).toEqual({ ...change, keyStyle: "split", addedWithVersion: STAMP });
        expect(action["getContextSettings"](host.context.id)).toEqual(host.stored);
        // Drawn from the record: the PI's payload carried no keyStyle.
        expect(drawn(action, host)).toMatchObject({
          setting: "brake-bias-fine",
          direction: "decrease",
          keyStyle: "split",
        });
        host.expectNoHandlerErrors();
      });

      it("a PI whole-form write without the seed, after the seed was written, gets it back", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupBrakes();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        await host.drain();

        expect(host.sent).toEqual([{ keyStyle: "split", addedWithVersion: STAMP }]);

        // The PI's view predates the seed.
        host.piWrite({ setting: "brake-bias-fine" });
        await host.drain();

        expect(host.sent).toEqual([
          { keyStyle: "split", addedWithVersion: STAMP },
          { setting: "brake-bias-fine", keyStyle: "split", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ setting: "brake-bias-fine", keyStyle: "split", addedWithVersion: STAMP });
        expect(drawn(action, host)?.keyStyle).toBe("split");
        host.expectNoHandlerErrors();
      });

      it("never seeds a key delivered with settings but no keyStyle, across appearances and settings events", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupBrakes();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ setting: "brake-bias" });
        await host.drain();
        host.piWrite({ setting: "brake-bias-fine" });
        await host.drain();
        host.disappear();
        host.appear({ setting: "brake-bias-fine" });
        host.piWrite({ setting: "brake-bias-fine", direction: "decrease" });
        await host.drain();

        // Every write only stamps what the host delivered or the PI wrote: none adds a keyStyle.
        expect(host.sent).toEqual([
          { setting: "brake-bias", addedWithVersion: STAMP },
          { setting: "brake-bias-fine", addedWithVersion: STAMP },
          // The second appearance waits behind the disappear; its stamp lands on the PI change that arrived meanwhile.
          { setting: "brake-bias-fine", direction: "decrease", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ setting: "brake-bias-fine", direction: "decrease", addedWithVersion: STAMP });
        expect(drawn(action, host)?.keyStyle).toBe("legacy");
        // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
        expect(action["logger"].warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("never overwrites a stored keyStyle", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupBrakes();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ setting: "brake-bias-fine", keyStyle: "legacy" });
        host.piWrite({ setting: "brake-bias-fine", keyStyle: "edge-chevrons" });
        await host.drain();

        expect(host.sent).toEqual([
          { setting: "brake-bias-fine", keyStyle: "legacy", addedWithVersion: STAMP },
          { setting: "brake-bias-fine", keyStyle: "edge-chevrons", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ setting: "brake-bias-fine", keyStyle: "edge-chevrons", addedWithVersion: STAMP });
        expect(drawn(action, host)?.keyStyle).toBe("edge-chevrons");
        // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
        expect(action["logger"].warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("keeps a style the user picked in a PI change during a fresh key's appear", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupBrakes();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        host.piWrite({ keyStyle: "legacy" });
        await host.drain();
        // A later whole-form write keeps the user's pick too.
        host.piWrite({ keyStyle: "legacy", setting: "brake-bias-fine" });
        await host.drain();

        expect(host.sent).toEqual([
          // The appear runs before the PI change arrives, so the fresh key is seeded first; the user's pick replaces it.
          { addedWithVersion: STAMP, keyStyle: "split" },
          { keyStyle: "legacy", addedWithVersion: STAMP },
          { keyStyle: "legacy", setting: "brake-bias-fine", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ keyStyle: "legacy", setting: "brake-bias-fine", addedWithVersion: STAMP });
        expect(drawn(action, host)?.keyStyle).toBe("legacy");
        // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
        expect(action["logger"].warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("keeps both the stamp and the seed through one appearance", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupBrakes();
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
        const action = new SetupBrakes();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        host.piWrite({ setting: "peak-brake-bias" });
        await host.drain();

        expect(host.stored).toEqual({ setting: "peak-brake-bias", keyStyle: "split", addedWithVersion: STAMP });
        expect(drawn(action, host)).toMatchObject({ setting: "peak-brake-bias", keyStyle: "split" });
        host.expectNoHandlerErrors();
      });
    });

    describe("dial dial.setting seed", () => {
      /** The dial surface, its lifecycle members spied (they draw through the host, which the mock base lacks). */
      function spyDialSurface(action: SetupBrakes) {
        const surface = action["dialSurface"];

        return {
          willAppear: vi.spyOn(surface, "willAppear").mockResolvedValue(undefined),
          didReceiveSettings: vi.spyOn(surface, "didReceiveSettings").mockResolvedValue(undefined),
        };
      }

      it("lands the seed and keeps a PI change made during the appear", async () => {
        const action = new SetupBrakes();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ setting: "brake-bias-fine" });
        host.piWrite({ setting: "brake-bias-fine", dial: { pressAction: "toggle-abs" } });
        await host.drain();

        expect(host.stored).toEqual({
          setting: "brake-bias-fine",
          dial: { pressAction: "toggle-abs", setting: "brake-bias-fine" },
        });
        // The surface is handed the record, not the PI's payload (which would parse to brake-bias).
        expect(surface.didReceiveSettings).toHaveBeenLastCalledWith(
          host.context,
          expect.objectContaining({
            dial: expect.objectContaining({ setting: "brake-bias-fine", pressAction: "toggle-abs" }),
          }),
        );
        host.expectNoHandlerErrors();
      });

      it("keeps a stored dial's own setting, from a PI change during the appear", async () => {
        const action = new SetupBrakes();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ setting: "brake-bias-fine" });
        host.piWrite({ setting: "brake-bias-fine", dial: { setting: "peak-brake-bias" } });
        await host.drain();

        expect(host.sent).toEqual([]);
        expect(host.stored).toEqual({ setting: "brake-bias-fine", dial: { setting: "peak-brake-bias" } });
        expect(surface.didReceiveSettings).toHaveBeenLastCalledWith(
          host.context,
          expect.objectContaining({ dial: expect.objectContaining({ setting: "peak-brake-bias" }) }),
        );
        host.expectNoHandlerErrors();
      });

      it("never seeds a dial delivered with a dial stored", async () => {
        const action = new SetupBrakes();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ setting: "brake-bias-fine", dial: { setting: "brake-bias" } });
        host.piWrite({ setting: "brake-bias-fine" });
        await host.drain();

        expect(host.sent).toEqual([]);
        expect(surface.willAppear).toHaveBeenCalledWith(
          host.context,
          expect.objectContaining({ dial: expect.objectContaining({ setting: "brake-bias" }) }),
        );
        host.expectNoHandlerErrors();
      });

      it("hands the dial surface the record on appear and after a PI write that dropped the seed", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new SetupBrakes();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ setting: "brake-bias-fine" });
        await host.drain();

        expect(host.stored).toEqual({
          setting: "brake-bias-fine",
          addedWithVersion: STAMP,
          dial: { setting: "brake-bias-fine" },
        });
        expect(surface.willAppear).toHaveBeenCalledExactlyOnceWith(
          host.context,
          expect.objectContaining({ dial: expect.objectContaining({ setting: "brake-bias-fine" }) }),
        );

        // A PI whole-form write from a view older than the seed and the stamp.
        host.piWrite({ setting: "brake-bias-fine" });
        await host.drain();

        expect(host.stored).toEqual({
          setting: "brake-bias-fine",
          dial: { setting: "brake-bias-fine" },
          addedWithVersion: STAMP,
        });
        expect(surface.didReceiveSettings).toHaveBeenLastCalledWith(
          host.context,
          expect.objectContaining({ dial: expect.objectContaining({ setting: "brake-bias-fine" }) }),
        );
        host.expectNoHandlerErrors();
      });
    });
  });
});
