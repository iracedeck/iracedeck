import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContextSettingsActionBase } from "../../shared/context-settings-action.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { ROTATION_SETTINGS, seedDialFromLegacySetting } from "./force-feedback-dial-surface.js";
import {
  FORCE_FEEDBACK_GLOBAL_KEYS,
  ForceFeedback,
  ForceFeedbackSettings,
  generateForceFeedbackSvg,
} from "./force-feedback.js";
import { migrateLfeIntensityModes } from "./migrate-lfe-intensity.js";

const { mockTapBinding } = vi.hoisted(() => ({
  mockTapBinding: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@iracedeck/icons/force-feedback/auto-compute-ffb-force.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">auto-compute</svg>',
}));
vi.mock("@iracedeck/icons/force-feedback/ffb-force-increase.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">ffb-increase</svg>',
}));
vi.mock("@iracedeck/icons/force-feedback/ffb-force-decrease.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">ffb-decrease</svg>',
}));
vi.mock("@iracedeck/icons/force-feedback/wheel-lfe-increase.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">wheel-lfe-increase</svg>',
}));
vi.mock("@iracedeck/icons/force-feedback/wheel-lfe-decrease.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">wheel-lfe-decrease</svg>',
}));
vi.mock("@iracedeck/icons/force-feedback/bass-shaker-lfe-increase.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">bass-shaker-increase</svg>',
}));
vi.mock("@iracedeck/icons/force-feedback/bass-shaker-lfe-decrease.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">bass-shaker-decrease</svg>',
}));
vi.mock("@iracedeck/deck-core", async (importOriginal) => ({
  // The REAL migration gate (#1794), which the action's migration writes through.
  migrationUpdate: (await importOriginal<typeof import("@iracedeck/deck-core")>()).migrationUpdate,
  CommonSettings: {
    extend: (_fields: unknown) => {
      const schema = {
        parse: (data: Record<string, unknown>) => ({ ...data }),
        safeParse: (data: Record<string, unknown>) => ({ success: true, data: { ...data } }),
      };

      return schema;
    },
    parse: (data: Record<string, unknown>) => ({ ...data }),
    safeParse: (data: Record<string, unknown>) => ({ success: true, data: { ...data } }),
  },
  // The settings half is the shared fake base, on the REAL ContextSettings
  // (#1761, #1794): the action reads its context's settings from the record.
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
  formatKeyBinding: vi.fn((b: { key: string; modifiers: string[] }) => {
    if (b.modifiers?.length) {
      return `${b.modifiers.join("+")}+${b.key}`;
    }

    return b.key;
  }),
  generateBorderParts: vi.fn(() => ({ defs: "", rects: "" })),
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
  resolveIconColors: vi.fn((_svg: unknown, _global: unknown, _overrides: unknown) => ({})),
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
}));

vi.mock("@iracedeck/settings", () => ({
  deleteGlobalSettings: vi.fn(),
  updateGlobalSettings: vi.fn(),
  getGlobalColors: vi.fn(() => ({})),
  getGlobalSettings: vi.fn(() => ({})),
  onGlobalSettingsChange: vi.fn(() => vi.fn()),
  isSimHubBinding: vi.fn(
    (v: unknown) => v !== null && typeof v === "object" && (v as Record<string, unknown>).type === "simhub",
  ),
}));

/** Create a minimal fake event with the given action ID and settings. */
function fakeEvent(actionId: string, settings: Record<string, unknown> = {}) {
  return {
    action: {
      id: actionId,
      isDial: vi.fn(() => false),
      setTitle: vi.fn(),
      setImage: vi.fn(),
      setSettings: vi.fn().mockResolvedValue(undefined),
    },
    payload: { settings },
  };
}

describe("ForceFeedback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("FORCE_FEEDBACK_GLOBAL_KEYS", () => {
    it("should have correct mapping for auto-compute-ffb-force", () => {
      expect(FORCE_FEEDBACK_GLOBAL_KEYS["auto-compute-ffb-force"]).toBe("forceFeedbackAutoCompute");
    });

    it("should share FFB Force increase key with cockpit-misc", () => {
      expect(FORCE_FEEDBACK_GLOBAL_KEYS["ffb-force-increase"]).toBe("cockpitMiscFfbForceIncrease");
    });

    it("should share FFB Force decrease key with cockpit-misc", () => {
      expect(FORCE_FEEDBACK_GLOBAL_KEYS["ffb-force-decrease"]).toBe("cockpitMiscFfbForceDecrease");
    });

    it("should have correct mapping for wheel-lfe-increase", () => {
      expect(FORCE_FEEDBACK_GLOBAL_KEYS["wheel-lfe-increase"]).toBe("forceFeedbackWheelLfeLouder");
    });

    it("should have correct mapping for wheel-lfe-decrease", () => {
      expect(FORCE_FEEDBACK_GLOBAL_KEYS["wheel-lfe-decrease"]).toBe("forceFeedbackWheelLfeQuieter");
    });

    it("should have correct mapping for bass-shaker-lfe-increase", () => {
      expect(FORCE_FEEDBACK_GLOBAL_KEYS["bass-shaker-lfe-increase"]).toBe("forceFeedbackBassShakerLfeLouder");
    });

    it("should have correct mapping for bass-shaker-lfe-decrease", () => {
      expect(FORCE_FEEDBACK_GLOBAL_KEYS["bass-shaker-lfe-decrease"]).toBe("forceFeedbackBassShakerLfeQuieter");
    });

    it("should have no entries for the retired intensity modes", () => {
      const keys = Object.keys(FORCE_FEEDBACK_GLOBAL_KEYS);
      expect(keys.filter((k) => k.includes("intensity"))).toEqual([]);
    });

    it("should have exactly 7 entries", () => {
      expect(Object.keys(FORCE_FEEDBACK_GLOBAL_KEYS)).toHaveLength(7);
    });
  });

  describe("generateForceFeedbackSvg", () => {
    it("should generate a valid data URI for auto-compute-ffb-force", () => {
      const result = generateForceFeedbackSvg(
        ForceFeedbackSettings.parse({ mode: "auto-compute-ffb-force", direction: "increase" }),
      );
      expect(result).toContain("data:image/svg+xml");
    });

    it("should produce same icon for auto-compute regardless of direction", () => {
      const increase = generateForceFeedbackSvg(
        ForceFeedbackSettings.parse({ mode: "auto-compute-ffb-force", direction: "increase" }),
      );
      const decrease = generateForceFeedbackSvg(
        ForceFeedbackSettings.parse({ mode: "auto-compute-ffb-force", direction: "decrease" }),
      );
      expect(increase).toBe(decrease);
    });

    it("should produce different icons for increase vs decrease on directional modes", () => {
      const increase = generateForceFeedbackSvg(
        ForceFeedbackSettings.parse({ mode: "ffb-force", direction: "increase" }),
      );
      const decrease = generateForceFeedbackSvg(
        ForceFeedbackSettings.parse({ mode: "ffb-force", direction: "decrease" }),
      );
      expect(increase).not.toBe(decrease);
    });

    it("should generate valid data URIs for all mode + direction combinations", () => {
      const modes = ["auto-compute-ffb-force", "ffb-force", "wheel-lfe", "bass-shaker-lfe"] as const;
      const directions = ["increase", "decrease"] as const;

      for (const mode of modes) {
        for (const direction of directions) {
          const result = generateForceFeedbackSvg(ForceFeedbackSettings.parse({ mode, direction }));
          expect(result).toContain("data:image/svg+xml");
        }
      }
    });

    it("should produce different icons for different modes", () => {
      const ffb = generateForceFeedbackSvg(ForceFeedbackSettings.parse({ mode: "ffb-force", direction: "increase" }));
      const wheelLfe = generateForceFeedbackSvg(
        ForceFeedbackSettings.parse({ mode: "wheel-lfe", direction: "increase" }),
      );
      expect(ffb).not.toBe(wheelLfe);
    });

    it("should include correct labels for auto-compute-ffb-force", () => {
      const result = generateForceFeedbackSvg(
        ForceFeedbackSettings.parse({ mode: "auto-compute-ffb-force", direction: "increase" }),
      );
      const decoded = decodeURIComponent(result);
      expect(decoded).toContain("AUTO");
      expect(decoded).toContain("FFB FORCE");
    });

    it("should include correct labels for ffb-force increase", () => {
      const result = generateForceFeedbackSvg(
        ForceFeedbackSettings.parse({ mode: "ffb-force", direction: "increase" }),
      );
      const decoded = decodeURIComponent(result);
      expect(decoded).toContain("INCREASE");
      expect(decoded).toContain("FFB FORCE");
    });

    it("should include correct labels for wheel-lfe decrease", () => {
      const result = generateForceFeedbackSvg(
        ForceFeedbackSettings.parse({ mode: "wheel-lfe", direction: "decrease" }),
      );
      const decoded = decodeURIComponent(result);
      expect(decoded).toContain("QUIETER");
      expect(decoded).toContain("WHEEL LFE");
    });

    it("should include correct labels for bass-shaker-lfe increase", () => {
      const result = generateForceFeedbackSvg(
        ForceFeedbackSettings.parse({ mode: "bass-shaker-lfe", direction: "increase" }),
      );
      const decoded = decodeURIComponent(result);
      expect(decoded).toContain("LOUDER");
      expect(decoded).toContain("BASS SHAKER");
    });
  });

  describe("tap behavior", () => {
    let action: ForceFeedback;

    beforeEach(() => {
      action = new ForceFeedback();
    });

    it("should call tapBinding on keyDown for auto-compute-ffb-force", async () => {
      await action.onKeyDown(fakeEvent("action-1", { mode: "auto-compute-ffb-force" }) as any);
      expect(mockTapBinding).toHaveBeenCalledWith("forceFeedbackAutoCompute");
    });

    it("should call tapBinding for ffb-force increase", async () => {
      await action.onKeyDown(fakeEvent("action-1", { mode: "ffb-force", direction: "increase" }) as any);
      expect(mockTapBinding).toHaveBeenCalledWith("cockpitMiscFfbForceIncrease");
    });

    it("should call tapBinding for ffb-force decrease", async () => {
      await action.onKeyDown(fakeEvent("action-1", { mode: "ffb-force", direction: "decrease" }) as any);
      expect(mockTapBinding).toHaveBeenCalledWith("cockpitMiscFfbForceDecrease");
    });

    it("should call tapBinding for wheel-lfe increase", async () => {
      await action.onKeyDown(fakeEvent("action-1", { mode: "wheel-lfe", direction: "increase" }) as any);
      expect(mockTapBinding).toHaveBeenCalledWith("forceFeedbackWheelLfeLouder");
    });

    it("should call tapBinding for bass-shaker-lfe decrease", async () => {
      await action.onKeyDown(fakeEvent("action-1", { mode: "bass-shaker-lfe", direction: "decrease" }) as any);
      expect(mockTapBinding).toHaveBeenCalledWith("forceFeedbackBassShakerLfeQuieter");
    });

    it("should tap the canonical wheel-lfe binding for the retired wheel-lfe-intensity mode", async () => {
      await action.onKeyDown(fakeEvent("action-1", { mode: "wheel-lfe-intensity", direction: "increase" }) as any);
      expect(mockTapBinding).toHaveBeenCalledWith("forceFeedbackWheelLfeLouder");
    });

    it("should tap the canonical bass-shaker-lfe binding for the retired haptic-lfe-intensity mode", async () => {
      await action.onKeyDown(fakeEvent("action-1", { mode: "haptic-lfe-intensity", direction: "decrease" }) as any);
      expect(mockTapBinding).toHaveBeenCalledWith("forceFeedbackBassShakerLfeQuieter");
    });
  });

  describe("legacy mode persistence", () => {
    let action: ForceFeedback;

    beforeEach(() => {
      action = new ForceFeedback();
    });

    it("should persist the migrated mode on willAppear for a retired mode", async () => {
      const ev = fakeEvent("action-1", { mode: "wheel-lfe-intensity", direction: "decrease" });
      await action.onWillAppear(ev as any);
      expect(ev.action.setSettings).toHaveBeenCalledWith({ mode: "wheel-lfe", direction: "decrease" });
    });

    it("should persist the migrated mode on didReceiveSettings for a retired mode", async () => {
      const ev = fakeEvent("action-1", { mode: "haptic-lfe-intensity", direction: "increase" });
      await action.onDidReceiveSettings(ev as any);
      expect(ev.action.setSettings).toHaveBeenCalledWith({ mode: "bass-shaker-lfe", direction: "increase" });
    });

    it("should not persist anything for canonical modes", async () => {
      const ev = fakeEvent("action-1", { mode: "wheel-lfe", direction: "increase" });
      await action.onWillAppear(ev as any);
      expect(ev.action.setSettings).not.toHaveBeenCalled();
    });
  });
});

// #1794 WI 2: the #848 intensity-mode migration is written through
// `migrationUpdate` onto the newest record, split from the #802 dial seed it
// used to share one write with, and the action reads the record after its
// writes. Each race case runs over a host whose sends settle at once and one
// whose sends settle only when released: a synthetic delayed settlement, which
// keeps the handler parked in its awaited write while newer events queue behind
// it, so a PI change can arrive before the plugin's write is reflected.
describe("ForceFeedback writes its migration onto the newest settings (#1928)", () => {
  const STAMP = "3.10.0";

  afterEach(() => {
    ContextSettingsActionBase.stampVersion = undefined;
  });

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    it("writes no migration for a fresh key, on its appearance or a later settings event", async () => {
      const host = new OrderedActionHost(new ForceFeedback(), { holdSends });

      host.appear({});
      await host.drain();
      host.piWrite({ mode: "wheel-lfe", direction: "decrease" });
      await host.drain();

      expect(host.sent).toEqual([]);
      expect(host.stored).toEqual({ mode: "wheel-lfe", direction: "decrease" });
      host.expectNoHandlerErrors();
    });

    it("re-applies the migration onto a newer settings event during the appear, keeping the PI change", async () => {
      ContextSettingsActionBase.stampVersion = STAMP;
      const action = new ForceFeedback();
      const host = new OrderedActionHost(action, { holdSends });

      // The key appears with a retired Mode; while its handler runs, the user
      // flips the direction. The PI writes its whole form from its own view:
      // the retired Mode, no stamp.
      host.appear({ mode: "wheel-lfe-intensity", direction: "increase" });
      const sentBeforeChange = host.sent.length;
      host.piWrite({ mode: "wheel-lfe-intensity", direction: "decrease" });
      await host.drain();

      const expected = { mode: "wheel-lfe", direction: "decrease", addedWithVersion: STAMP };

      expect(host.stored).toEqual(expected);
      expect(action["getContextSettings"](host.context.id)).toEqual(expected);
      // Nothing the plugin wrote after the change carries the old direction back.
      expect(host.sent.slice(sentBeforeChange).filter((written) => written.direction === "increase")).toEqual([]);
      host.expectNoHandlerErrors();
    });

    it("keeps both the stamp and the migration through one appearance", async () => {
      ContextSettingsActionBase.stampVersion = STAMP;
      const host = new OrderedActionHost(new ForceFeedback(), { holdSends });

      host.appear({ mode: "haptic-lfe-intensity", direction: "increase" });
      await host.drain();

      expect(host.stored).toEqual({ mode: "bass-shaker-lfe", direction: "increase", addedWithVersion: STAMP });
      host.expectNoHandlerErrors();
    });

    it("migrates a retired Mode a later settings event delivers, onto the stamped record", async () => {
      ContextSettingsActionBase.stampVersion = STAMP;
      const host = new OrderedActionHost(new ForceFeedback(), { holdSends });

      host.appear({ mode: "wheel-lfe", direction: "increase" });
      await host.drain();
      // A PI whole-form write from an old view: the retired Mode, and no stamp.
      host.piWrite({ mode: "haptic-lfe-intensity", direction: "increase" });
      await host.drain();

      expect(host.stored).toEqual({ mode: "bass-shaker-lfe", direction: "increase", addedWithVersion: STAMP });
      host.expectNoHandlerErrors();
    });
  });

  /** `migrate-lfe-intensity.test.ts`' fixtures, plus stamped and blank-stamp keys. */
  const FIXTURES: Record<string, unknown>[] = [
    { mode: "wheel-lfe-intensity", direction: "increase", flagsOverlay: true },
    { mode: "haptic-lfe-intensity", direction: "decrease" },
    ...["auto-compute-ffb-force", "ffb-force", "wheel-lfe", "bass-shaker-lfe"].map((mode) => ({
      mode,
      direction: "increase",
    })),
    { direction: "decrease" },
    { mode: "wheel-lfe", dial: { setting: "haptic-lfe-intensity", pressAction: "auto-ffb", borderColor: "#123456" } },
    { mode: "wheel-lfe-intensity", dial: { setting: "wheel-lfe-intensity" } },
    { dial: { setting: "ffb-force" } },
    {},
    { mode: "wheel-lfe-intensity", addedWithVersion: "1.10.0" },
    { mode: "wheel-lfe", addedWithVersion: "1.10.0" },
    { mode: "haptic-lfe-intensity", addedWithVersion: "" },
  ];

  /**
   * `delivered` with each plugin write added where it lacks it: the stamp, and
   * the `dial.setting` seed — the value the action's builder seeds, or any
   * other rotation value a seed can write.
   */
  function withPluginWrites(delivered: Record<string, unknown>, dialSetting: string): Record<string, unknown> {
    const written: Record<string, unknown> = { addedWithVersion: STAMP, ...delivered };

    if (written.dial === undefined) written.dial = { setting: dialSetting };

    return written;
  }

  /** The `dial.setting` values a seed may write for `delivered`: the builder's, then every rotation value. */
  function seedValues(delivered: Record<string, unknown>): string[] {
    const seeded = seedDialFromLegacySetting(migrateLfeIntensityModes(delivered).migrated);
    const built = (seeded?.dial as { setting?: string } | undefined)?.setting;

    return [...(built === undefined ? [] : [built]), ...ROTATION_SETTINGS];
  }

  it("never answers differently once the plugin's own writes are in the settings", () => {
    for (const delivered of FIXTURES) {
      for (const dialSetting of seedValues(delivered)) {
        expect(
          migrateLfeIntensityModes(withPluginWrites(delivered, dialSetting)).changed,
          `${JSON.stringify(delivered)} + dial.setting ${dialSetting}`,
        ).toBe(migrateLfeIntensityModes(delivered).changed);
      }
    }
  });

  it("never deletes or rewrites a held seed's keys", () => {
    for (const delivered of FIXTURES.filter((fixture) => fixture.dial === undefined)) {
      for (const dialSetting of seedValues(delivered)) {
        const { migrated } = migrateLfeIntensityModes({ ...delivered, dial: { setting: dialSetting } });

        expect(migrated.dial, `${JSON.stringify(delivered)} + dial.setting ${dialSetting}`).toEqual({
          setting: dialSetting,
        });
      }
    }
  });
});
