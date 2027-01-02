import { getTemplateContext, type KeyCombination, migrationUpdate } from "@iracedeck/deck-core";
import {
  buildTemplateContext,
  classifyCarNumberTarget,
  getPlayerCarNumberFromSessionInfo,
} from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { resolveTemplate } from "@iracedeck/template-engine";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetSelectIntents,
  getSelectIntent,
  SELECT_INTENT_CONFIRM_MS,
  setSelectIntent,
} from "../../shared/car-select-intent.js";
import { ContextSettingsActionBase } from "../../shared/context-settings-action.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { availableProfilesForDevice } from "../../shared/profile-entries.js";
import { isUnstampedLegacyKey, migrateUseViewedCarToDriverTarget } from "./migrate-use-viewed-car.js";
import { buildAdminCommand, buildAdminCommandPrefix, resolveDriverTarget } from "./race-admin-commands.js";
import { getModesByOptgroup, RACE_ADMIN_MODE_META, RACE_ADMIN_MODES } from "./race-admin-modes.js";
import { generateRaceAdminSvg, RaceAdmin } from "./race-admin.js";

// Mock iracing-sdk
vi.mock("@iracedeck/iracing-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/iracing-sdk")>()),
  classifyCarNumberTarget: vi.fn(() => "user"),
  getPlayerCarNumberFromSessionInfo: vi.fn(() => null),
  buildTemplateContext: vi.fn(() => ({ display: () => undefined, raw: () => ({ found: false }) })),
}));

vi.mock("@iracedeck/template-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/template-engine")>()),
  resolveTemplate: vi.fn((template: string) => template),
}));

// The bundled profiles the shared reader (unit-tested in
// shared/profile-entries.test.ts) reads are mocked to a device (type 2)
// shipping the two Race Admin profiles. The data is mocked rather than the
// reader's exports, so the real profile-list updater the action writes
// through (#1761) lists the same entries; press-time resolution keeps its
// device-blind double.
vi.mock("../data/profiles.json", () => ({
  default: [
    { name: "iRaceDeck Race Admin Cars XL", deviceType: 2, displayName: "iRaceDeck Race Admin Cars" },
    { name: "iRaceDeck Race Admin Per Car XL", deviceType: 2, displayName: "iRaceDeck Race Admin Per Car" },
  ],
}));
vi.mock("../../shared/profile-entries.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/profile-entries.js")>()),
  availableProfilesForDevice: vi.fn(() => ["iRaceDeck Race Admin Cars XL", "iRaceDeck Race Admin Per Car XL"]),
}));

// The selector's icon is tested in race-admin-selector.test.ts.
vi.mock("./race-admin-selector.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./race-admin-selector.js")>()),
  generateSelectorSvg: vi.fn(
    (car: { carNumber: string } | null, _settings: unknown, highlighted?: boolean) =>
      `data:selector,${car?.carNumber ?? ""},${highlighted ? "H" : ""}`,
  ),
}));

// Mock all icon imports — must use inline strings (vi.mock is hoisted, can't reference outer variables)
vi.mock("@iracedeck/icons/race-admin/yellow.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/black-flag.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/dq-driver.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/show-dqs-field.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/show-dqs-driver.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/clear-penalties.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/clear-all.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/wave-around.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/eol.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/pit-close.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/pit-open.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/pace-laps.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/single-file-restart.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/double-file-restart.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/advance-session.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/grid-set.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/grid-start.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/track-state.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/grant-admin.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/revoke-admin.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/remove-driver.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/enable-chat-all.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/enable-chat-driver.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/disable-chat-all.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/disable-chat-driver.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/message-all.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/race-admin/rc-message.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));

// Mock shared utilities
const mockSendMessage = vi.fn(async () => true);
const mockBeginChat = vi.fn(() => true);
const mockSetClipboardText = vi.fn(() => true);
const { mockWaitForQueuedKeys } = vi.hoisted(() => ({ mockWaitForQueuedKeys: vi.fn(async () => {}) }));
const mockSendKeyCombination = vi.fn<(combination: KeyCombination) => Promise<boolean>>(async () => true);

// The SDK accessors in their own module, where the action and the shared car picks both read them.
vi.mock("@iracedeck/deck-iracing/sdk-singleton", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getCommands: vi.fn(() => ({
    chat: { sendMessage: mockSendMessage, beginChat: mockBeginChat },
  })),
}));

// Small default open→paste delay so the real-timer tests below resolve quickly.
// vi.hoisted so the object-returning factory is initialized before the hoisted
// vi.mock("@iracedeck/settings") factory references it.
const { mockGetGlobalSettings } = vi.hoisted(() => ({
  mockGetGlobalSettings: vi.fn((): Record<string, unknown> => ({ chatOpenToPasteDelayMs: 10 })),
}));

vi.mock("@iracedeck/deck-core", async () => ({
  // The REAL migration gate (#1794), which the action's migration writes through.
  migrationUpdate: (await import("@iracedeck/deck-core/testing")).migrationUpdate,
  getTemplateContext: vi.fn(() => ({ display: () => "combined", raw: () => ({ found: false }) })),
  CommonSettings: {
    extend: (_fields: unknown) => {
      const schema = {
        parse: (data: Record<string, unknown>) => ({ ...data }),
        safeParse: (data: Record<string, unknown>) => ({ success: true, data: { ...data } }),
      };

      return schema;
    },
  },
  // Minimal reimplementation of the #753 profile-name helpers (the real ones
  // are covered by deck-core's own device-profiles tests).
  deviceProfileName: (name: string, deviceType: number | undefined): string => {
    if (name.endsWith(" XL") || name.endsWith(" SD")) return name;

    return deviceType === 2 ? `${name} XL` : name;
  },
  resolveProfileNameForDevice: (
    name: string,
    deviceType: number | undefined,
    availableNames: readonly string[],
  ): string | undefined => {
    if (availableNames.includes(name)) return name;

    const suffixed = deviceType === 2 && !name.endsWith(" XL") ? `${name} XL` : name;

    return availableNames.includes(suffixed) ? suffixed : undefined;
  },
  // The base's settings half is the REAL per-context record (#1761).
  ConnectionStateAwareAction: class MockConnectionStateAwareAction
    extends (await import("../../shared/context-settings-action.test-support.js")).ContextSettingsActionBase
  {
    logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    sdkController = {
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
      getCurrentTelemetry: vi.fn(() => null),
      getSessionInfo: vi.fn(() => null),
    };
    simState = vi.fn(() => null);
    setViewLocal = vi.fn();
  },
  getClipboard: vi.fn(() => ({ setClipboardText: mockSetClipboardText })),
  requestProfileSwitch: vi.fn(async () => true),
  getKeyboard: vi.fn(() => ({ sendKeyCombination: mockSendKeyCombination })),
  waitForQueuedKeys: mockWaitForQueuedKeys,
  generateBorderParts: vi.fn(() => ({ defs: "", rects: "" })),
  getGlobalBorderSettings: vi.fn(() => ({})),
  getGlobalGraphicSettings: vi.fn(() => ({})),
  LogLevel: { Info: 2 },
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
  assembleIcon: vi.fn(
    ({ graphicSvg, title }: { graphicSvg: string; colors: unknown; title: { titleText: string } }) => {
      const encoded = encodeURIComponent(`<svg>${graphicSvg}${title?.titleText ?? ""}</svg>`);

      return `data:image/svg+xml,${encoded}`;
    },
  ),
}));

vi.mock("@iracedeck/settings", () => ({
  updateGlobalSettings: vi.fn(),
  getGlobalSettings: mockGetGlobalSettings,
  getGlobalColors: vi.fn(() => ({})),
}));

describe("RaceAdmin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ── Mode Definitions ────────────────────────────────────────

  describe("RACE_ADMIN_MODES", () => {
    it("should have 28 modes", () => {
      expect(RACE_ADMIN_MODES).toHaveLength(28);
    });

    it("should have metadata for every mode", () => {
      for (const mode of RACE_ADMIN_MODES) {
        expect(RACE_ADMIN_MODE_META[mode]).toBeDefined();
        expect(RACE_ADMIN_MODE_META[mode].displayName).toBeTruthy();
        expect(RACE_ADMIN_MODE_META[mode].mainLabel).toBeTruthy();
        expect(RACE_ADMIN_MODE_META[mode].subLabel).toBeTruthy();
        expect(RACE_ADMIN_MODE_META[mode].optgroup).toBeTruthy();
      }
    });

    it("should have 4 optgroups", () => {
      const groups = getModesByOptgroup();
      expect(groups.size).toBe(4);
      expect(groups.has("Race Control")).toBe(true);
      expect(groups.has("Session Management")).toBe(true);
      expect(groups.has("Driver & Chat Management")).toBe(true);
      expect(groups.has("Car Selection")).toBe(true);
    });

    it("should have correct mode counts per optgroup", () => {
      const groups = getModesByOptgroup();
      expect(groups.get("Race Control")).toHaveLength(14);
      expect(groups.get("Session Management")).toHaveLength(4);
      expect(groups.get("Driver & Chat Management")).toHaveLength(9);
      expect(groups.get("Car Selection")).toHaveLength(1);
    });
  });

  // ── Driver Targeting ────────────────────────────────────────

  describe("resolveDriverTarget", () => {
    const baseSettings = {
      mode: "black-flag" as const,
      driverTarget: "viewed-car" as const,
      carNumber: "",
      message: "",
      penaltyType: "time",
      penaltyValue: "30",
      paceLapsOperation: "+",
      paceLapsValue: "1",
      gridSetMinutes: "5",
      trackStatePercent: "50",
    };

    it("should return viewed car number when driverTarget is viewed-car", () => {
      const meta = RACE_ADMIN_MODE_META["black-flag"];
      const result = resolveDriverTarget({ ...baseSettings, driverTarget: "viewed-car" }, "42", meta);
      expect(result).toBe("42");
    });

    it("should return null when driverTarget is viewed-car but no viewed car", () => {
      const meta = RACE_ADMIN_MODE_META["black-flag"];
      const result = resolveDriverTarget({ ...baseSettings, driverTarget: "viewed-car" }, null, meta);
      expect(result).toBeNull();
    });

    it("should return pre-defined car number when driverTarget is specific", () => {
      const meta = RACE_ADMIN_MODE_META["black-flag"];
      const result = resolveDriverTarget({ ...baseSettings, driverTarget: "specific", carNumber: "7" }, null, meta);
      expect(result).toBe("7");
    });

    it("should return null when driverTarget is specific and carNumber is empty", () => {
      const meta = RACE_ADMIN_MODE_META["black-flag"];
      const result = resolveDriverTarget({ ...baseSettings, driverTarget: "specific", carNumber: "" }, null, meta);
      expect(result).toBeNull();
    });

    it("should return null when driverTarget is type-in-chat (handled by executeMode)", () => {
      const meta = RACE_ADMIN_MODE_META["black-flag"];
      const result = resolveDriverTarget({ ...baseSettings, driverTarget: "type-in-chat" }, "42", meta);
      expect(result).toBeNull();
    });

    it("should return the shared selected car number when driverTarget is selected-car", () => {
      const meta = RACE_ADMIN_MODE_META["black-flag"];
      const result = resolveDriverTarget({ ...baseSettings, driverTarget: "selected-car" }, null, meta, "24");
      expect(result).toBe("24");
    });

    it("should return null when driverTarget is selected-car but nothing is selected", () => {
      const meta = RACE_ADMIN_MODE_META["black-flag"];
      const result = resolveDriverTarget({ ...baseSettings, driverTarget: "selected-car" }, null, meta, null);
      expect(result).toBeNull();
    });

    it("should return null for modes that do not need a driver", () => {
      const meta = RACE_ADMIN_MODE_META["yellow"];
      const result = resolveDriverTarget(baseSettings, "42", meta);
      expect(result).toBeNull();
    });
  });

  // ── Command Building ────────────────────────────────────────

  describe("buildAdminCommand", () => {
    const mockSdkController = {} as unknown;
    const baseSettings = {
      mode: "yellow" as const,
      driverTarget: "viewed-car" as const,
      carNumber: "",
      message: "",
      penaltyType: "time",
      penaltyValue: "30",
      paceLapsOperation: "+",
      paceLapsValue: "1",
      gridSetMinutes: "5",
      trackStatePercent: "50",
    };

    it("should build simple parameterless commands", () => {
      expect(buildAdminCommand("clear-all", baseSettings, null, mockSdkController as never)).toBe("!clearall");
      expect(buildAdminCommand("pit-close", baseSettings, null, mockSdkController as never)).toBe("!pitclose");
      expect(buildAdminCommand("pit-open", baseSettings, null, mockSdkController as never)).toBe("!pitopen");
      expect(buildAdminCommand("grid-start", baseSettings, null, mockSdkController as never)).toBe("!gridstart");
    });

    it("should build commands with message", () => {
      const settings = { ...baseSettings, message: "Caution for incident" };
      const result = buildAdminCommand("yellow", settings, null, mockSdkController as never);
      expect(result).toBe("!yellow Caution for incident");
    });

    it("should build commands with driver target (viewed car)", () => {
      const result = buildAdminCommand("dq-driver", baseSettings, "42", mockSdkController as never);
      expect(result).toBe("!dq #42");
    });

    it("should build commands with driver target (pre-defined)", () => {
      const settings = { ...baseSettings, driverTarget: "specific" as const, carNumber: "7" };
      const result = buildAdminCommand("dq-driver", settings, null, mockSdkController as never);
      expect(result).toBe("!dq #7");
    });

    it("should build commands with driver target (selected car)", () => {
      const settings = { ...baseSettings, driverTarget: "selected-car" as const };
      const result = buildAdminCommand("dq-driver", settings, null, mockSdkController as never, "24");
      expect(result).toBe("!dq #24");
    });

    it("should return null for selected-car when nothing is selected", () => {
      const settings = { ...baseSettings, driverTarget: "selected-car" as const };
      const result = buildAdminCommand("dq-driver", settings, null, mockSdkController as never, null);
      expect(result).toBeNull();
    });

    it("should return null when required driver is missing", () => {
      const result = buildAdminCommand("dq-driver", baseSettings, null, mockSdkController as never);
      expect(result).toBeNull();
    });

    it("should build black flag with time penalty", () => {
      const settings = { ...baseSettings, penaltyType: "time", penaltyValue: "30" };
      const result = buildAdminCommand("black-flag", settings, "42", mockSdkController as never);
      expect(result).toBe("!black #42 30");
    });

    it("should build black flag with laps penalty", () => {
      const settings = { ...baseSettings, penaltyType: "laps", penaltyValue: "2" };
      const result = buildAdminCommand("black-flag", settings, "42", mockSdkController as never);
      expect(result).toBe("!black #42 2L");
    });

    it("should build black flag with drive-through penalty", () => {
      const settings = { ...baseSettings, penaltyType: "drivethrough", penaltyValue: "" };
      const result = buildAdminCommand("black-flag", settings, "42", mockSdkController as never);
      expect(result).toBe("!black #42 D");
    });

    it("should build pace laps with add operation", () => {
      const settings = { ...baseSettings, paceLapsOperation: "+", paceLapsValue: "2" };
      const result = buildAdminCommand("pace-laps", settings, null, mockSdkController as never);
      expect(result).toBe("!pacelaps +2");
    });

    it("should build pace laps with subtract operation", () => {
      const settings = { ...baseSettings, paceLapsOperation: "-", paceLapsValue: "1" };
      const result = buildAdminCommand("pace-laps", settings, null, mockSdkController as never);
      expect(result).toBe("!pacelaps -1");
    });

    it("should build pace laps with set operation", () => {
      const settings = { ...baseSettings, paceLapsOperation: "=", paceLapsValue: "3" };
      const result = buildAdminCommand("pace-laps", settings, null, mockSdkController as never);
      expect(result).toBe("!pacelaps 3");
    });

    it("should build grid set with minutes", () => {
      const settings = { ...baseSettings, gridSetMinutes: "5" };
      const result = buildAdminCommand("grid-set", settings, null, mockSdkController as never);
      expect(result).toBe("!gridset 5");
    });

    it("should build track state with percentage", () => {
      const settings = { ...baseSettings, trackStatePercent: "75" };
      const result = buildAdminCommand("track-state", settings, null, mockSdkController as never);
      expect(result).toBe("!trackstate 75");
    });

    it("should build restart commands", () => {
      expect(buildAdminCommand("single-file-restart", baseSettings, null, mockSdkController as never)).toBe(
        "!restart single",
      );
      expect(buildAdminCommand("double-file-restart", baseSettings, null, mockSdkController as never)).toBe(
        "!restart double",
      );
    });

    it("should build driver + message commands", () => {
      const settings = { ...baseSettings, message: "Penalty issued" };
      const result = buildAdminCommand("clear-penalties", settings, "7", mockSdkController as never);
      expect(result).toBe("!clear #7 Penalty issued");
    });

    it("should build required message commands", () => {
      const settings = { ...baseSettings, message: "Race starting soon" };
      expect(buildAdminCommand("message-all", settings, null, mockSdkController as never)).toBe(
        "/all Race starting soon",
      );
      expect(buildAdminCommand("rc-message", settings, null, mockSdkController as never)).toBe(
        "/rc Race starting soon",
      );
    });

    it("should return null for required message commands with empty message", () => {
      expect(buildAdminCommand("message-all", baseSettings, null, mockSdkController as never)).toBeNull();
      expect(buildAdminCommand("rc-message", baseSettings, null, mockSdkController as never)).toBeNull();
    });

    it("should build show-dqs-field without driver", () => {
      const result = buildAdminCommand("show-dqs-field", baseSettings, null, mockSdkController as never);
      expect(result).toBe("!showdqs");
    });

    it("should build show-dqs-driver with viewed car", () => {
      const result = buildAdminCommand("show-dqs-driver", baseSettings, "42", mockSdkController as never);
      expect(result).toBe("!showdqs #42");
    });

    it("should return null for show-dqs-driver without driver", () => {
      const result = buildAdminCommand("show-dqs-driver", baseSettings, null, mockSdkController as never);
      expect(result).toBeNull();
    });

    it("should collapse newlines in messages", () => {
      const settings = { ...baseSettings, message: "Line 1\nLine 2\r\nLine 3" };
      const result = buildAdminCommand("yellow", settings, null, mockSdkController as never);
      expect(result).toBe("!yellow Line 1 Line 2 Line 3");
    });

    it("should resolve template variables in messages", () => {
      vi.mocked(resolveTemplate).mockReturnValueOnce("Driver 42 warned");
      const settings = { ...baseSettings, message: "{{self.name}} warned" };
      const result = buildAdminCommand("yellow", settings, null, mockSdkController as never);
      // The sim's part is built at the press, and deck-core's namespaces join it (#1736).
      expect(buildTemplateContext).toHaveBeenCalledWith(mockSdkController);
      expect(getTemplateContext).toHaveBeenCalledWith(vi.mocked(buildTemplateContext).mock.results.at(-1)?.value);
      expect(resolveTemplate).toHaveBeenCalledWith(
        "{{self.name}} warned",
        vi.mocked(getTemplateContext).mock.results.at(-1)?.value,
      );
      expect(result).toBe("!yellow Driver 42 warned");
    });
  });

  // ── Icon Generation ─────────────────────────────────────────

  describe("generateRaceAdminSvg", () => {
    const defaultSettings = {
      addedWithVersion: "",
      windowFocus: "global" as const,
      mode: "yellow" as const,
      driverTarget: "viewed-car" as const,
      carNumber: "",
      message: "",
      penaltyType: "time" as const,
      penaltyValue: "30",
      paceLapsOperation: "+" as const,
      paceLapsValue: "1",
      gridSetMinutes: "5",
      trackStatePercent: "50",
      selectorPage: "0",
      selectorTargetProfile: "",
    };

    it("should generate a valid data URI", () => {
      const result = generateRaceAdminSvg("yellow", defaultSettings);
      expect(result).toContain("data:image/svg+xml");
    });

    it("should include correct labels for yellow mode", () => {
      const result = generateRaceAdminSvg("yellow", defaultSettings);
      const decoded = decodeURIComponent(result);
      expect(decoded).toContain("YELLOW");
      expect(decoded).toContain("CAUTION");
    });

    it("should show car number when driverTarget is specific", () => {
      const settings = { ...defaultSettings, driverTarget: "specific" as const, carNumber: "42" };
      const result = generateRaceAdminSvg("black-flag", settings);
      const decoded = decodeURIComponent(result);
      expect(decoded).toContain("#42");
    });

    it("should show default sub label when using viewed car", () => {
      const settings = { ...defaultSettings, driverTarget: "viewed-car" as const };
      const result = generateRaceAdminSvg("black-flag", settings);
      const decoded = decodeURIComponent(result);
      expect(decoded).toContain("FLAG");
    });

    it("should show default sub label for type-in-chat (no fixed number)", () => {
      const settings = { ...defaultSettings, driverTarget: "type-in-chat" as const, carNumber: "999" };
      const result = generateRaceAdminSvg("black-flag", settings);
      const decoded = decodeURIComponent(result);
      // Falls through to the default subLabel; the carNumber is irrelevant here.
      expect(decoded).toContain("FLAG");
      expect(decoded).not.toContain("#999");
    });

    it("should produce different icons for different modes", () => {
      const yellowSvg = generateRaceAdminSvg("yellow", defaultSettings);
      const pitCloseSvg = generateRaceAdminSvg("pit-close", defaultSettings);
      expect(yellowSvg).not.toBe(pitCloseSvg);
    });

    it("should render the dynamic selector icon for select-car mode", () => {
      const settings = { ...defaultSettings, mode: "select-car" as const };
      expect(generateRaceAdminSvg("select-car", settings, { carNumber: "24", lastName: "Doe" })).toBe(
        "data:selector,24,",
      );
    });

    it("should show the resolved car number on the selected-car target", () => {
      const settings = { ...defaultSettings, driverTarget: "selected-car" as const };
      const decoded = decodeURIComponent(generateRaceAdminSvg("black-flag", settings, { carNumber: "24" }));
      expect(decoded).toContain("#24");
    });

    it("should show NO CAR on the selected-car target when nothing is selected", () => {
      const settings = { ...defaultSettings, driverTarget: "selected-car" as const };
      const decoded = decodeURIComponent(generateRaceAdminSvg("black-flag", settings, null));
      expect(decoded).toContain("NO CAR");
    });

    // Penalty-aware black-flag default title (#792)

    it("should show BLACK 30S for a time penalty", () => {
      const settings = { ...defaultSettings, penaltyType: "time" as const, penaltyValue: "30" };
      const decoded = decodeURIComponent(generateRaceAdminSvg("black-flag", settings));
      expect(decoded).toContain("FLAG\nBLACK 30S");
    });

    it("should show BLACK 3L for a laps penalty", () => {
      const settings = { ...defaultSettings, penaltyType: "laps" as const, penaltyValue: "3" };
      const decoded = decodeURIComponent(generateRaceAdminSvg("black-flag", settings));
      expect(decoded).toContain("FLAG\nBLACK 3L");
    });

    it("should show BLACK DT for a drive-through penalty regardless of value", () => {
      for (const penaltyValue of ["30", "", "garbage"]) {
        const settings = { ...defaultSettings, penaltyType: "drivethrough" as const, penaltyValue };
        const decoded = decodeURIComponent(generateRaceAdminSvg("black-flag", settings));
        expect(decoded).toContain("FLAG\nBLACK DT");
      }
    });

    it("should fall back to plain BLACK when the penalty value is empty", () => {
      const settings = { ...defaultSettings, penaltyType: "time" as const, penaltyValue: "  " };
      const decoded = decodeURIComponent(generateRaceAdminSvg("black-flag", settings));
      expect(decoded).toContain("FLAG\nBLACK</svg>");
    });

    it("should fall back to plain BLACK when the penalty value is not a number", () => {
      const settings = { ...defaultSettings, penaltyType: "laps" as const, penaltyValue: "abc" };
      const decoded = decodeURIComponent(generateRaceAdminSvg("black-flag", settings));
      expect(decoded).toContain("FLAG\nBLACK</svg>");
    });

    it("should keep the selected-car number sub-label on the penalty-aware title", () => {
      const settings = { ...defaultSettings, driverTarget: "selected-car" as const, penaltyValue: "30" };
      const decoded = decodeURIComponent(generateRaceAdminSvg("black-flag", settings, { carNumber: "42" }));
      expect(decoded).toContain("#42\nBLACK 30S");
    });

    it("should keep the NO CAR sub-label on the penalty-aware title when nothing is selected", () => {
      const settings = { ...defaultSettings, driverTarget: "selected-car" as const, penaltyValue: "30" };
      const decoded = decodeURIComponent(generateRaceAdminSvg("black-flag", settings, null));
      expect(decoded).toContain("NO CAR\nBLACK 30S");
    });
  });

  // ── Command Prefix (type-in-chat) ───────────────────────────

  describe("buildAdminCommandPrefix", () => {
    it("returns the meta.command with a trailing space for driver-targeted modes", () => {
      expect(buildAdminCommandPrefix("dq-driver")).toBe("!dq ");
      expect(buildAdminCommandPrefix("clear-penalties")).toBe("!clear ");
      expect(buildAdminCommandPrefix("black-flag")).toBe("!black ");
      expect(buildAdminCommandPrefix("wave-around")).toBe("!waveby ");
      expect(buildAdminCommandPrefix("eol")).toBe("!eol ");
    });

    it("returns the prefix even for non-driver modes (caller filters by needsDriver)", () => {
      expect(buildAdminCommandPrefix("yellow")).toBe("!yellow ");
      expect(buildAdminCommandPrefix("clear-all")).toBe("!clearall ");
    });

    it("never returns a prefix without trailing whitespace", () => {
      for (const mode of RACE_ADMIN_MODES) {
        const prefix = buildAdminCommandPrefix(mode);

        if (prefix !== null) {
          expect(prefix.endsWith(" ")).toBe(true);
        }
      }
    });
  });

  // ── Action Class: type-in-chat fire path ────────────────────

  describe("RaceAdmin.executeMode (via onKeyDown)", () => {
    const baseSettings = {
      mode: "dq-driver" as const,
      driverTarget: "type-in-chat" as const,
      carNumber: "",
      message: "",
      penaltyType: "time",
      penaltyValue: "30",
      paceLapsOperation: "+",
      paceLapsValue: "1",
      gridSetMinutes: "5",
      trackStatePercent: "50",
    };

    function makeKeyDownEvent(settings: Record<string, unknown>) {
      return {
        action: { id: "ctx-1", setSettings: vi.fn(async () => {}) },
        payload: { settings },
      } as never;
    }

    beforeEach(() => {
      mockSetClipboardText.mockClear();
      mockSendKeyCombination.mockClear();
      mockBeginChat.mockClear();
      mockSendMessage.mockClear();
      mockSetClipboardText.mockReturnValue(true);
      mockBeginChat.mockReturnValue(true);
      mockSendKeyCombination.mockResolvedValue(true);
    });

    it("type-in-chat: writes prefix, opens chat, pastes Ctrl+V, never sends Enter", async () => {
      const action = new RaceAdmin();
      const ev = makeKeyDownEvent(baseSettings);

      await action.onKeyDown(ev);
      // Wait past the configurable open→paste delay (mocked to 10ms) so the
      // keyboard call has fired.
      await new Promise((r) => setTimeout(r, 150));

      expect(mockSetClipboardText).toHaveBeenCalledTimes(1);
      expect(mockSetClipboardText).toHaveBeenCalledWith("!dq ");

      expect(mockBeginChat).toHaveBeenCalledTimes(1);

      expect(mockSendKeyCombination).toHaveBeenCalledTimes(1);
      expect(mockSendKeyCombination).toHaveBeenCalledWith({ key: "v", code: "KeyV", modifiers: ["ctrl"] });

      // Crucially: no Enter key sent and no SDK chat.sendMessage call.
      const enterCalls = mockSendKeyCombination.mock.calls.filter(
        ([combination]) => combination.key.toLowerCase() === "enter",
      );
      expect(enterCalls).toHaveLength(0);
      expect(mockSendMessage).not.toHaveBeenCalled();
    });

    it("type-in-chat: waits for the keys already on their way before it opens the chat (#1911)", async () => {
      let queueEnds!: () => void;
      mockWaitForQueuedKeys.mockImplementationOnce(() => new Promise<void>((resolve) => (queueEnds = resolve)));

      const press = new RaceAdmin().onKeyDown(makeKeyDownEvent(baseSettings));
      await new Promise((r) => setTimeout(r, 0));
      expect(mockWaitForQueuedKeys).toHaveBeenCalledOnce();
      expect(mockSetClipboardText).not.toHaveBeenCalled();
      expect(mockBeginChat).not.toHaveBeenCalled();

      queueEnds();
      await press;
      expect(mockBeginChat).toHaveBeenCalledOnce();
    });

    it("type-in-chat: open→paste wait honors the chatOpenToPasteDelayMs setting", async () => {
      mockGetGlobalSettings.mockReturnValueOnce({ chatOpenToPasteDelayMs: 800 });
      vi.useFakeTimers();

      try {
        const action = new RaceAdmin();
        const promise = action.onKeyDown(makeKeyDownEvent(baseSettings));

        // Flush the synchronous pipeline (clipboard write + beginChat) up to the delay.
        await vi.advanceTimersByTimeAsync(0);
        expect(mockSetClipboardText).toHaveBeenCalledTimes(1);
        expect(mockBeginChat).toHaveBeenCalledTimes(1);
        expect(mockSendKeyCombination).not.toHaveBeenCalled();

        // Just before the configured delay elapses, the paste must not have fired.
        await vi.advanceTimersByTimeAsync(799);
        expect(mockSendKeyCombination).not.toHaveBeenCalled();

        // Crossing the 800ms boundary fires the paste.
        await vi.advanceTimersByTimeAsync(1);
        await promise;
        expect(mockSendKeyCombination).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("type-in-chat: clipboard write failure aborts before opening chat", async () => {
      mockSetClipboardText.mockReturnValueOnce(false);
      const action = new RaceAdmin();

      await action.onKeyDown(makeKeyDownEvent(baseSettings));
      await new Promise((r) => setTimeout(r, 150));

      expect(mockSetClipboardText).toHaveBeenCalledTimes(1);
      expect(mockBeginChat).not.toHaveBeenCalled();
      expect(mockSendKeyCombination).not.toHaveBeenCalled();
    });

    it("type-in-chat: beginChat() failure aborts before sending Ctrl+V", async () => {
      mockBeginChat.mockReturnValueOnce(false);
      const action = new RaceAdmin();

      await action.onKeyDown(makeKeyDownEvent(baseSettings));
      await new Promise((r) => setTimeout(r, 150));

      expect(mockSetClipboardText).toHaveBeenCalledTimes(1);
      expect(mockBeginChat).toHaveBeenCalledTimes(1);
      expect(mockSendKeyCombination).not.toHaveBeenCalled();
    });

    it("non-driver mode + leftover driverTarget=type-in-chat falls through to chat.sendMessage", async () => {
      const action = new RaceAdmin();
      const ev = makeKeyDownEvent({
        ...baseSettings,
        mode: "yellow", // needsDriver=false
        driverTarget: "type-in-chat",
        message: "Caution!",
      });

      await action.onKeyDown(ev);

      expect(mockSendMessage).toHaveBeenCalledTimes(1);
      expect(mockSendMessage).toHaveBeenCalledWith("!yellow Caution!");
      expect(mockSetClipboardText).not.toHaveBeenCalled();
      expect(mockBeginChat).not.toHaveBeenCalled();
    });

    it("type-in-chat: re-entrant fires while one is in flight are dropped", async () => {
      const action = new RaceAdmin();
      const ev = makeKeyDownEvent(baseSettings);

      // Fire two in rapid succession; the second should bail before clipboard write.
      const first = action.onKeyDown(ev);
      const second = action.onKeyDown(ev);
      await Promise.all([first, second]);
      await new Promise((r) => setTimeout(r, 150));

      expect(mockSetClipboardText).toHaveBeenCalledTimes(1);
      expect(mockBeginChat).toHaveBeenCalledTimes(1);
      expect(mockSendKeyCombination).toHaveBeenCalledTimes(1);
    });

    it("driverTarget=specific dispatches via SDK chat.sendMessage as before", async () => {
      const action = new RaceAdmin();
      await action.onKeyDown(makeKeyDownEvent({ ...baseSettings, driverTarget: "specific", carNumber: "42" }));

      expect(mockSendMessage).toHaveBeenCalledTimes(1);
      expect(mockSendMessage).toHaveBeenCalledWith("!dq #42");
      expect(mockSetClipboardText).not.toHaveBeenCalled();
    });
  });

  // ── Car Selector: select-car mode + selected-car target (#732) ──

  describe("RaceAdmin car selector", () => {
    const selectorSettings = {
      mode: "select-car" as const,
      driverTarget: "type-in-chat" as const,
      carNumber: "",
      message: "",
      penaltyType: "time",
      penaltyValue: "30",
      paceLapsOperation: "+",
      paceLapsValue: "1",
      gridSetMinutes: "5",
      trackStatePercent: "50",
      selectorPage: "0",
      selectorTargetProfile: "iRaceDeck Race Admin Per Car",
    };

    function makeSelectorAppear(id: string, column: number, row: number, settings: Record<string, unknown>) {
      return {
        action: { id, deviceId: "dev-1", deviceType: 2, setSettings: vi.fn(async () => {}) },
        payload: { settings: { ...settings }, coordinates: { column, row } },
      } as never;
    }

    it("pushes the device profile entries for the Target Profile dropdown on appear (select-car only)", async () => {
      const action = new RaceAdmin();
      const ev = {
        action: { id: "ctx-sel", deviceId: "dev-1", deviceType: 2, setSettings: vi.fn(async () => {}) },
        payload: { settings: { ...selectorSettings }, coordinates: { column: 1, row: 0 } },
      } as never;

      await action.onWillAppear(ev);

      const setSettings = (ev as { action: { setSettings: ReturnType<typeof vi.fn> } }).action.setSettings;
      expect(setSettings).toHaveBeenCalledTimes(1);
      expect(setSettings).toHaveBeenCalledWith({
        ...selectorSettings,
        _deviceProfiles: [
          { name: "iRaceDeck Race Admin Cars XL", label: "iRaceDeck Race Admin Cars" },
          { name: "iRaceDeck Race Admin Per Car XL", label: "iRaceDeck Race Admin Per Car" },
        ],
      });

      // Second appear with the entries already stored: an unchanged list writes nothing.
      setSettings.mockClear();
      const ev2 = {
        action: { id: "ctx-sel", deviceId: "dev-1", deviceType: 2, setSettings },
        payload: {
          settings: {
            ...selectorSettings,
            _deviceProfiles: [
              { name: "iRaceDeck Race Admin Cars XL", label: "iRaceDeck Race Admin Cars" },
              { name: "iRaceDeck Race Admin Per Car XL", label: "iRaceDeck Race Admin Per Car" },
            ],
          },
          coordinates: { column: 1, row: 0 },
        },
      } as never;
      await action.onWillAppear(ev2);
      expect(setSettings).not.toHaveBeenCalled();
    });

    it("does not push the profile list for non-selector modes", async () => {
      const action = new RaceAdmin();
      const ev = {
        action: { id: "ctx-cmd", deviceId: "dev-1", deviceType: 2, setSettings: vi.fn(async () => {}) },
        payload: {
          settings: { ...selectorSettings, mode: "yellow", driverTarget: "viewed-car" },
          coordinates: { column: 1, row: 0 },
        },
      } as never;

      await action.onWillAppear(ev);

      expect((ev as { action: { setSettings: ReturnType<typeof vi.fn> } }).action.setSettings).not.toHaveBeenCalled();
    });

    describe("settings writes against the newest settings (#1761)", () => {
      const raceAdminEntries = [
        { name: "iRaceDeck Race Admin Cars XL", label: "iRaceDeck Race Admin Cars" },
        { name: "iRaceDeck Race Admin Per Car XL", label: "iRaceDeck Race Admin Per Car" },
      ];
      const { driverTarget: _driverTarget, ...legacySelector } = selectorSettings;

      /** One select-car key's events, all writing to the same `setSettings`. */
      function selectorContext() {
        const setSettings = vi.fn<(settings: Record<string, unknown>) => Promise<void>>(async () => {});
        const action = { id: "ctx-sel", deviceId: "dev-1", deviceType: 2, setSettings };
        const event = (settings: Record<string, unknown>, superseded = false) =>
          ({
            action,
            payload: { settings, coordinates: { column: 1, row: 0 } },
            isSuperseded: () => superseded,
          }) as never;

        return { setSettings, event, written: () => setSettings.mock.calls.map(([settings]) => settings) };
      }

      afterEach(() => {
        ContextSettingsActionBase.stampVersion = undefined;
      });

      it("migrates a legacy useViewedCar key and lists the profiles in one consistent object", async () => {
        const action = new RaceAdmin();
        const { event, written } = selectorContext();

        await action.onWillAppear(event({ ...legacySelector, useViewedCar: true }));

        const migrated = { ...legacySelector, driverTarget: "viewed-car" };

        // The list write merges onto the migrated record: it neither restores
        // useViewedCar nor drops driverTarget.
        expect(written()).toEqual([migrated, { ...migrated, _deviceProfiles: raceAdminEntries }]);
        expect(action["getContextSettings"]("ctx-sel")).toEqual({ ...migrated, _deviceProfiles: raceAdminEntries });
      });

      it("backfills a stamped key with no driverTarget and keeps the backfill under the list", async () => {
        const action = new RaceAdmin();
        const { event, written } = selectorContext();

        await action.onWillAppear(event({ ...legacySelector, addedWithVersion: "1.14.0" }));

        const final = written().at(-1);

        expect(written()).toHaveLength(2);
        expect(final).toEqual({
          ...legacySelector,
          addedWithVersion: "1.14.0",
          driverTarget: "viewed-car",
          _deviceProfiles: raceAdminEntries,
        });
        expect(final).not.toHaveProperty("useViewedCar");
      });

      it("keeps this appearance's stamp, the migration and the list together", async () => {
        ContextSettingsActionBase.stampVersion = "3.10.0";
        const action = new RaceAdmin();
        const { event, written } = selectorContext();

        await action.onWillAppear(event({ ...legacySelector, useViewedCar: false }));

        expect(written().at(-1)).toEqual({
          ...legacySelector,
          addedWithVersion: "3.10.0",
          driverTarget: "specific",
          _deviceProfiles: raceAdminEntries,
        });
      });

      it("does not backfill viewed-car on a fresh key whose only stamp is this appearance's", async () => {
        // The base has stamped the record before the migration runs; that
        // stamp must not make a brand-new key read as an implicit-legacy one.
        ContextSettingsActionBase.stampVersion = "3.10.0";
        const action = new RaceAdmin();
        const { event, written } = selectorContext();

        await action.onWillAppear(event(legacySelector));

        expect(written()).toEqual([
          { ...legacySelector, addedWithVersion: "3.10.0" },
          { ...legacySelector, addedWithVersion: "3.10.0", _deviceProfiles: raceAdminEntries },
        ]);
      });

      it("keeps the type-in-chat default on a new key across its later settings events (#1817)", async () => {
        // The PI never stores the driverTarget default, so every event after the
        // first carries this appearance's stamp and no driverTarget: the host's
        // echo of the stamp, a PI change, and the key's next appearance.
        ContextSettingsActionBase.stampVersion = "3.10.0";
        const action = new RaceAdmin();
        const { event, written } = selectorContext();
        const stamped = { ...legacySelector, addedWithVersion: "3.10.0" };

        await action.onWillAppear(event(legacySelector));
        await action.onDidReceiveSettings(event(stamped));
        await action.onDidReceiveSettings(event({ ...stamped, selectorPage: "1" }));
        await action.onWillAppear(event({ ...stamped, _deviceProfiles: raceAdminEntries }));

        expect(written().length).toBeGreaterThan(0);

        for (const settings of written()) expect(settings).not.toHaveProperty("driverTarget");

        expect(action["getContextSettings"]("ctx-sel")).not.toHaveProperty("driverTarget");
      });

      it("backfills viewed-car on a key made before the stamp existed, in a driver Mode (#1817)", async () => {
        // A 1.3.0–1.12.x key stored its Mode but no stamp; the base stamps it
        // with this version first, so only the payload shows it is legacy.
        ContextSettingsActionBase.stampVersion = "3.10.0";
        const action = new RaceAdmin();
        const { event, written } = selectorContext();
        const legacy = { mode: "dq-driver", carNumber: "", penaltyValue: "30" };

        await action.onWillAppear(event(legacy));

        // One write: the backfill rides the stamp's own (#1928).
        expect(written()).toEqual([{ ...legacy, addedWithVersion: "3.10.0", driverTarget: "viewed-car" }]);
        expect(action["getContextSettings"]("ctx-sel")?.driverTarget).toBe("viewed-car");

        // Its next appearance carries the stored target and writes nothing more.
        const count = written().length;

        await action.onWillAppear(event({ ...legacy, addedWithVersion: "3.10.0", driverTarget: "viewed-car" }));

        expect(written()).toHaveLength(count);
        expect(action["getContextSettings"]("ctx-sel")?.driverTarget).toBe("viewed-car");
      });

      it("keeps a newer driverTarget over the unstamped-legacy backfill (#1817)", async () => {
        ContextSettingsActionBase.stampVersion = "3.10.0";
        const action = new RaceAdmin();
        const { event, written } = selectorContext();
        const legacy = { mode: "dq-driver" };

        await action.onWillAppear(event(legacy, true));
        await action.onDidReceiveSettings(event({ ...legacy, addedWithVersion: "3.10.0", driverTarget: "specific" }));

        expect(written()).not.toContainEqual(expect.objectContaining({ driverTarget: "viewed-car" }));
        expect(action["getContextSettings"]("ctx-sel")?.driverTarget).toBe("specific");
      });

      // This file mocks the settings schema, so Zod's defaults do not apply: a
      // key on the Type in Chat default reads here as no `driverTarget` at all,
      // and a payload needs a Mode for the icon to render.

      it("keeps the type-in-chat default on a fresh key across its later events (#1817)", async () => {
        // `yellow` stands in for a fresh key's empty first payload (the schema's
        // default Mode); `isUnstampedLegacyKey({})` is covered on its own.
        ContextSettingsActionBase.stampVersion = "3.10.0";
        const action = new RaceAdmin();
        const { event, written } = selectorContext();
        const picked = { mode: "dq-driver", addedWithVersion: "3.10.0" };

        await action.onWillAppear(event({ mode: "yellow" }));
        await action.onDidReceiveSettings(event(picked));
        await action.onWillAppear(event(picked));

        expect(written()).toEqual([{ mode: "yellow", addedWithVersion: "3.10.0" }]);
        expect(action["getContextSettings"]("ctx-sel")).not.toHaveProperty("driverTarget");
      });

      it("does not backfill an unstamped key that reaches a driver Mode after its appearance (#1817)", async () => {
        // No stamp is written (plugin config not initialised), so the PI's
        // change arrives unstamped; only an appearance is judged.
        const action = new RaceAdmin();
        const { event, written } = selectorContext();

        await action.onWillAppear(event({ mode: "yellow" }));
        await action.onDidReceiveSettings(event({ mode: "dq-driver" }));

        expect(written()).toEqual([]);
        expect(action["getContextSettings"]("ctx-sel")).not.toHaveProperty("driverTarget");
      });

      it("never writes the list when newer settings in another Mode have arrived", async () => {
        const action = new RaceAdmin();
        const { setSettings, event } = selectorContext();

        await action.onWillAppear(event(selectorSettings, true));
        await action.onDidReceiveSettings(event({ ...selectorSettings, mode: "yellow" }));

        expect(setSettings).not.toHaveBeenCalled();
      });

      it("writes the list onto the newer settings when they are still in select-car", async () => {
        const action = new RaceAdmin();
        const { event, written } = selectorContext();
        const newer = { ...selectorSettings, selectorPage: "1" };

        await action.onWillAppear(event(selectorSettings, true));

        expect(written()).toEqual([]);

        await action.onDidReceiveSettings(event(newer));

        expect(written()).toEqual([{ ...newer, _deviceProfiles: raceAdminEntries }]);
      });

      it("re-applies a superseded migration onto newer settings that still carry the legacy key", async () => {
        const action = new RaceAdmin();
        const { event, written } = selectorContext();
        const newer = { ...legacySelector, useViewedCar: true, selectorPage: "1" };

        await action.onWillAppear(event({ ...legacySelector, useViewedCar: true }, true));

        expect(written()).toEqual([]);

        await action.onDidReceiveSettings(event(newer));

        const final = written().at(-1);

        expect(final).toEqual({
          ...legacySelector,
          selectorPage: "1",
          driverTarget: "viewed-car",
          _deviceProfiles: raceAdminEntries,
        });
        expect(final).not.toHaveProperty("useViewedCar");
      });

      it("judges the Mode from the newest record, not the event it is handed", async () => {
        const action = new RaceAdmin();
        const { setSettings, event } = selectorContext();

        await action.onWillAppear(event({ ...selectorSettings, mode: "yellow" }));
        await action["pushDeviceProfiles"](event(selectorSettings));

        expect(setSettings).not.toHaveBeenCalled();
      });
    });

    describe("focus-camera intent (#790)", () => {
      beforeEach(() => {
        _resetSelectIntents();
      });

      afterEach(() => {
        _resetSelectIntents();
      });

      // A sent switch may still be ignored by the host, so the intent stays
      // pending until a select-car key appears on its device (#1840).
      describe("confirmed by a select-car key appearing (#1840)", () => {
        beforeEach(() => {
          vi.useFakeTimers();
          setSelectIntent("dev-1", { action: "focus-camera" }, silentLogger);
        });

        afterEach(() => {
          _resetSelectIntents();
          vi.useRealTimers();
        });

        it("keeps the intent past the window once a select-car key appears on its device", async () => {
          await new RaceAdmin().onWillAppear(makeSelectorAppear("ctx-sel", 1, 0, selectorSettings));

          vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS * 2);

          expect(getSelectIntent("dev-1")).toEqual({ action: "focus-camera" });
        });

        it("reads a legacy select-car key's Mode the way the rest of the action does", async () => {
          const { driverTarget: _, ...rest } = selectorSettings;

          await new RaceAdmin().onWillAppear(makeSelectorAppear("ctx-sel", 1, 0, { ...rest, useViewedCar: true }));

          vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS);

          expect(getSelectIntent("dev-1")).toEqual({ action: "focus-camera" });
        });

        it("confirms before the base appear runs, so a slow one cannot outlast the window", async () => {
          const base = vi
            .spyOn(ContextSettingsActionBase.prototype, "onWillAppear")
            .mockImplementationOnce(() => new Promise<void>(() => {}));

          try {
            void new RaceAdmin().onWillAppear(makeSelectorAppear("ctx-sel", 1, 0, selectorSettings));

            vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS);

            expect(base).toHaveBeenCalledOnce();
            expect(getSelectIntent("dev-1")).toEqual({ action: "focus-camera" });
          } finally {
            base.mockRestore();
          }
        });

        it("is not confirmed by a Race Admin key in another Mode", async () => {
          await new RaceAdmin().onWillAppear(
            makeSelectorAppear("ctx-y", 1, 0, { ...selectorSettings, mode: "yellow" }),
          );

          vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS);

          expect(getSelectIntent("dev-1")).toBeUndefined();
        });

        it("is not confirmed by a select-car key on another device", async () => {
          const other = {
            action: { id: "ctx-other", deviceId: "dev-2", deviceType: 2, setSettings: vi.fn(async () => {}) },
            payload: { settings: { ...selectorSettings }, coordinates: { column: 1, row: 0 } },
          } as never;

          await new RaceAdmin().onWillAppear(other);

          vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS);

          expect(getSelectIntent("dev-1")).toBeUndefined();
        });

        it("is not confirmed by a visible key changed into select-car in the PI", async () => {
          const action = new RaceAdmin();

          await action.onWillAppear(makeSelectorAppear("ctx-sel", 1, 0, { ...selectorSettings, mode: "yellow" }));
          await action.onDidReceiveSettings(makeSelectorAppear("ctx-sel", 1, 0, selectorSettings));

          vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS);

          expect(getSelectIntent("dev-1")).toBeUndefined();
        });
      });
    });
  });

  describe("RaceAdmin user-management target guard", () => {
    const baseSettings = {
      mode: "revoke-admin" as const,
      driverTarget: "specific" as const,
      carNumber: "7",
      message: "",
      penaltyType: "time",
      penaltyValue: "30",
      paceLapsOperation: "+",
      paceLapsValue: "1",
      gridSetMinutes: "5",
      trackStatePercent: "50",
    };

    function makeEvent(settings: Record<string, unknown>) {
      return {
        action: { id: "ctx-guard", showAlert: vi.fn(async () => {}), setSettings: vi.fn(async () => {}) },
        payload: { settings },
      } as never;
    }

    // clearAllMocks keeps implementations, so restore the factory default
    // ("user") after each test to avoid leaking a stubbed classification.
    afterEach(() => {
      vi.mocked(classifyCarNumberTarget).mockReset();
      vi.mocked(getPlayerCarNumberFromSessionInfo).mockReset();
    });

    it("refuses a user-management command aimed at an AI car and flashes the key alert", async () => {
      vi.mocked(classifyCarNumberTarget).mockReturnValue("ai");
      const action = new RaceAdmin();
      const ev = makeEvent(baseSettings);

      await action.onKeyDown(ev);

      expect(mockSendMessage).not.toHaveBeenCalled();
      expect((ev as { action: { showAlert: ReturnType<typeof vi.fn> } }).action.showAlert).toHaveBeenCalledTimes(1);
    });

    it("refuses a user-management command aimed at a number not in the session", async () => {
      vi.mocked(classifyCarNumberTarget).mockReturnValue("unknown");
      const action = new RaceAdmin();

      await action.onKeyDown(makeEvent(baseSettings));

      expect(mockSendMessage).not.toHaveBeenCalled();
    });

    it("dispatches normally when the target is a human user's car", async () => {
      vi.mocked(classifyCarNumberTarget).mockReturnValue("user");
      const action = new RaceAdmin();

      await action.onKeyDown(makeEvent(baseSettings));

      expect(mockSendMessage).toHaveBeenCalledWith("!nadmin #7");
    });

    it("does not guard car-targeted race-control commands (valid against AI cars)", async () => {
      vi.mocked(classifyCarNumberTarget).mockReturnValue("ai");
      const action = new RaceAdmin();

      await action.onKeyDown(makeEvent({ ...baseSettings, mode: "black-flag", penaltyType: "drivethrough" }));

      expect(mockSendMessage).toHaveBeenCalledWith("!black #7 D");
      expect(classifyCarNumberTarget).not.toHaveBeenCalled();
    });

    it("refuses revoke-admin aimed at the sender's own car", async () => {
      vi.mocked(getPlayerCarNumberFromSessionInfo).mockReturnValue("7");
      const action = new RaceAdmin();
      const ev = makeEvent(baseSettings); // revoke-admin, target #7

      await action.onKeyDown(ev);

      expect(mockSendMessage).not.toHaveBeenCalled();
      expect((ev as { action: { showAlert: ReturnType<typeof vi.fn> } }).action.showAlert).toHaveBeenCalledTimes(1);
    });

    it("revoke-admin still dispatches against someone else's car", async () => {
      vi.mocked(getPlayerCarNumberFromSessionInfo).mockReturnValue("42");
      const action = new RaceAdmin();

      await action.onKeyDown(makeEvent(baseSettings)); // target #7, own car #42

      expect(mockSendMessage).toHaveBeenCalledWith("!nadmin #7");
    });

    it("grant-admin on the sender's own car is not blocked (only revoke refuses self)", async () => {
      vi.mocked(getPlayerCarNumberFromSessionInfo).mockReturnValue("7");
      const action = new RaceAdmin();

      await action.onKeyDown(makeEvent({ ...baseSettings, mode: "grant-admin" }));

      expect(mockSendMessage).toHaveBeenCalledWith("!admin #7");
    });

    it("flags exactly revoke-admin as refusesSelfTarget", () => {
      const flagged = RACE_ADMIN_MODES.filter((m) => RACE_ADMIN_MODE_META[m].refusesSelfTarget === true);
      expect(flagged).toEqual(["revoke-admin"]);
    });

    it("flags exactly the five user-management modes as targetsUser", () => {
      const flagged = RACE_ADMIN_MODES.filter((m) => RACE_ADMIN_MODE_META[m].targetsUser === true);
      expect([...flagged].sort()).toEqual(
        ["disable-chat-driver", "enable-chat-driver", "grant-admin", "remove-driver", "revoke-admin"].sort(),
      );
    });
  });

  // ── Action Class: settings migration ────────────────────────

  describe("RaceAdmin settings migration (useViewedCar → driverTarget)", () => {
    function makeWillAppearEvent(settings: Record<string, unknown>) {
      return {
        action: {
          id: "ctx-1",
          setSettings: vi.fn<(settings: Record<string, unknown>) => Promise<void>>(async () => {}),
        },
        payload: { settings },
      };
    }

    it("persists migrated payload (without useViewedCar) when legacy key present", async () => {
      const action = new RaceAdmin();
      const ev = makeWillAppearEvent({ mode: "dq-driver", useViewedCar: false, carNumber: "7" });

      await action.onWillAppear(ev as never);

      const setSettings = ev.action.setSettings;
      expect(setSettings).toHaveBeenCalledTimes(1);
      const persisted = setSettings.mock.calls[0]![0];
      expect(persisted).toMatchObject({ mode: "dq-driver", driverTarget: "specific", carNumber: "7" });
      expect(persisted.useViewedCar).toBeUndefined();
    });

    it("does not call setSettings when settings already use driverTarget", async () => {
      const action = new RaceAdmin();
      const ev = makeWillAppearEvent({ mode: "dq-driver", driverTarget: "viewed-car" });

      await action.onWillAppear(ev as never);

      const setSettings = ev.action.setSettings;
      expect(setSettings).not.toHaveBeenCalled();
    });

    it("maps legacy useViewedCar=true to driverTarget=viewed-car", async () => {
      const action = new RaceAdmin();
      const ev = makeWillAppearEvent({ mode: "dq-driver", useViewedCar: true });

      await action.onWillAppear(ev as never);

      const setSettings = ev.action.setSettings;
      const persisted = setSettings.mock.calls[0]![0];
      expect(persisted.driverTarget).toBe("viewed-car");
    });

    it("backfills driverTarget=viewed-car for pre-existing buttons that never wrote useViewedCar", async () => {
      // Regression for CodeRabbit catch on PR #495: pre-#491 buttons whose
      // users never toggled the "Use Viewed Car" checkbox have neither
      // useViewedCar nor driverTarget in saved settings. Without backfill
      // they'd silently flip to the new "type-in-chat" default.
      const action = new RaceAdmin();
      const ev = makeWillAppearEvent({ mode: "dq-driver", addedWithVersion: "1.14.0" });

      await action.onWillAppear(ev as never);

      const setSettings = ev.action.setSettings;
      expect(setSettings).toHaveBeenCalledTimes(1);
      const persisted = setSettings.mock.calls[0]![0];
      expect(persisted.driverTarget).toBe("viewed-car");
      expect(persisted.useViewedCar).toBeUndefined();
    });

    it("does not backfill a button added at or after 1.15.0-rc.1 (#1817)", async () => {
      const action = new RaceAdmin();
      const ev = makeWillAppearEvent({ mode: "dq-driver", addedWithVersion: "1.15.0-rc.1" });

      await action.onWillAppear(ev as never);

      expect(ev.action.setSettings).not.toHaveBeenCalled();
    });

    it("does not persist for a fresh button with no addedWithVersion and no useViewedCar", async () => {
      // Brand-new button — addedWithVersion is missing on first appear, so we
      // fall through to the schema default ("type-in-chat") without writing.
      // (Note: base-action's own onWillAppear may persist addedWithVersion, but
      // race-admin's migrateSettings does not.)
      const action = new RaceAdmin();
      const ev = makeWillAppearEvent({ mode: "yellow" });

      await action.onWillAppear(ev as never);

      const setSettings = ev.action.setSettings;
      expect(setSettings).not.toHaveBeenCalled();
    });
  });
});

// ── Settings writes onto the newest record (#1928) ──────────────────

describe("Race Admin writes its driverTarget migration onto the newest settings (#1928)", () => {
  /** The version the plugin stamps today: this package's own. */
  const CURRENT_VERSION = (
    JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }
  ).version;

  /**
   * `delivered` with the plugin's own writes added where it lacks them: the
   * `addedWithVersion` stamp at the current version (a stored `null` or `""`
   * counts as no stamp, as the base's stamp rule reads it), the device's
   * profile list, and the seeded `driverTarget: "viewed-car"` the stamp's
   * write carries for an unstamped legacy key (`firstAppearanceUpdate`).
   */
  function withPluginWrites(delivered: Record<string, unknown>): Record<string, unknown> {
    const stamp = delivered.addedWithVersion;

    return {
      _deviceProfiles: availableProfilesForDevice(2),
      ...(isUnstampedLegacyKey(delivered) ? { driverTarget: "viewed-car" } : {}),
      ...delivered,
      ...(stamp === undefined || stamp === null || stamp === "" ? { addedWithVersion: CURRENT_VERSION } : {}),
    };
  }

  beforeEach(() => {
    ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
  });

  afterEach(() => {
    ContextSettingsActionBase.stampVersion = undefined;
  });

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    it("never writes a driverTarget on a fresh key, on its appearance or any later event", async () => {
      const action = new RaceAdmin();
      // This file mocks the settings schema, so an empty payload parses to no
      // Mode and cannot be drawn; what this tests is the writes.
      const host = new OrderedActionHost(action, { holdSends });
      const stamped = { addedWithVersion: CURRENT_VERSION };

      // A fresh key: the empty payload; the user picking a driver Mode (the PI
      // never stores the driverTarget default) from a view that has the stamp;
      // and the key's next appearance.
      host.appear({});
      await host.drain();
      host.piWrite({ ...stamped, mode: "dq-driver" });
      await host.drain();
      host.disappear();
      host.appear({ ...stamped, mode: "dq-driver" });
      await host.drain();

      expect(host.sent).toEqual([stamped]);
      expect(action["getContextSettings"](host.context.id)).not.toHaveProperty("driverTarget");
      host.expectNoHandlerErrors();
    });

    it("still backfills viewed-car on a key made before the stamp existed (#1817)", async () => {
      const action = new RaceAdmin();
      const host = new OrderedActionHost(action, { holdSends });
      const legacy = { mode: "dq-driver", carNumber: "", penaltyValue: "30" };

      host.appear(legacy);
      await host.drain();

      const backfilled = { ...legacy, addedWithVersion: CURRENT_VERSION, driverTarget: "viewed-car" };

      // One write: the backfill rides the stamp's own.
      expect(host.sent).toEqual([backfilled]);
      expect(host.stored).toEqual(backfilled);
      expect(action["getContextSettings"](host.context.id)?.driverTarget).toBe("viewed-car");
      host.expectNoHandlerErrors();
    });

    // #1928's second read: a backfill written apart from the stamp is dropped
    // when the appearance ends while the stamp's send is awaited (#1824), and
    // the next appearance reads the now-stamped key as new: Type in Chat.
    it("stores viewed-car with the stamp when a pre-stamp key's appearance ends while the stamp's send is awaited", async () => {
      const action = new RaceAdmin();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({ mode: "dq-driver" });
      // A page, folder or profile flip, before the stamp's send settles.
      host.disappear();
      await host.drain();

      const backfilled = { mode: "dq-driver", addedWithVersion: CURRENT_VERSION, driverTarget: "viewed-car" };

      expect(host.stored).toEqual(backfilled);

      host.appear(host.stored ?? {});
      await host.drain();

      expect(host.stored).toEqual(backfilled);
      expect(action["getContextSettings"](host.context.id)?.driverTarget).toBe("viewed-car");
      host.expectNoHandlerErrors();
    });

    it("re-applies the backfill onto a Property Inspector change made during the appearance", async () => {
      const action = new RaceAdmin();
      const host = new OrderedActionHost(action, { holdSends });

      // The PI writes its whole form from its own view: no stamp, no driverTarget.
      host.appear({ mode: "dq-driver" });
      host.piWrite({ mode: "dq-driver", penaltyValue: "60" });
      await host.drain();

      const expected = {
        mode: "dq-driver",
        penaltyValue: "60",
        addedWithVersion: CURRENT_VERSION,
        driverTarget: "viewed-car",
      };

      expect(host.stored).toEqual(expected);
      expect(action["getContextSettings"](host.context.id)).toEqual(expected);
      host.expectNoHandlerErrors();
    });

    it("keeps a newer driverTarget over the backfill", async () => {
      const action = new RaceAdmin();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({ mode: "dq-driver" });
      const sentBeforeChange = host.sent.length;
      host.piWrite({ mode: "dq-driver", driverTarget: "specific" });
      await host.drain();

      expect(host.sent.slice(sentBeforeChange)).not.toContainEqual(
        expect.objectContaining({ driverTarget: "viewed-car" }),
      );
      expect(host.stored).toEqual({ mode: "dq-driver", driverTarget: "specific", addedWithVersion: CURRENT_VERSION });
      expect(action["getContextSettings"](host.context.id)?.driverTarget).toBe("specific");
      host.expectNoHandlerErrors();
    });

    it("keeps both the stamp and an explicit useViewedCar migration through one appearance (#1243)", async () => {
      const host = new OrderedActionHost(new RaceAdmin(), { holdSends });

      host.appear({ mode: "dq-driver", useViewedCar: true });
      await host.drain();

      expect(host.stored).toEqual({ mode: "dq-driver", driverTarget: "viewed-car", addedWithVersion: CURRENT_VERSION });
      host.expectNoHandlerErrors();
    });
  });

  it("never answers differently once the plugin's own writes are in the settings", () => {
    // migrate-use-viewed-car.test.ts' fixtures. The rename is Race Admin's one
    // migration: the unstamped-legacy backfill is a seed in the stamp's write.
    const fixtures: Record<string, unknown>[] = [
      { useViewedCar: true },
      { useViewedCar: false },
      { useViewedCar: "true" },
      { useViewedCar: "yes", mode: "dq-driver" },
      { driverTarget: "specific", useViewedCar: true },
      { driverTarget: "viewed-car", addedWithVersion: "1.14.0" },
      { mode: "dq-driver", addedWithVersion: "1.14.0" },
      { mode: "dq-driver", addedWithVersion: "1.15.0-rc.0" },
      { mode: "dq-driver", addedWithVersion: "1.15.0-rc.1" },
      { mode: "dq-driver", addedWithVersion: "3.10.0" },
      { mode: "dq-driver", addedWithVersion: "not-a-version" },
      { mode: "dq-driver", addedWithVersion: "" },
      { mode: "dq-driver" },
      { mode: "yellow" },
      { addedWithVersion: "1.14.0", useViewedCar: false },
      {},
    ];

    // The seeded key is among the plugin's writes for some fixture.
    expect(fixtures.some((delivered) => withPluginWrites(delivered).driverTarget !== delivered.driverTarget)).toBe(
      true,
    );

    for (const delivered of fixtures) {
      expect(migrateUseViewedCarToDriverTarget(withPluginWrites(delivered)).changed, JSON.stringify(delivered)).toBe(
        migrateUseViewedCarToDriverTarget(delivered).changed,
      );
    }
  });

  it("the rename never deletes a held seed's keys", () => {
    // driverTarget is seeded by the stamp's write for an unstamped legacy key.
    const seeded = { driverTarget: "viewed-car", addedWithVersion: CURRENT_VERSION };

    // Gated on a delivered legacy payload, applied to a newest record that
    // already holds the seed (with or without a leftover useViewedCar).
    for (const [delivered, record] of [
      [
        { mode: "dq-driver", useViewedCar: false },
        { mode: "dq-driver", ...seeded },
      ],
      [
        { mode: "dq-driver", useViewedCar: false },
        { mode: "dq-driver", useViewedCar: false, ...seeded },
      ],
      [
        { mode: "dq-driver", addedWithVersion: "1.14.0" },
        { mode: "dq-driver", ...seeded },
      ],
    ]) {
      const update = migrationUpdate(delivered, migrateUseViewedCarToDriverTarget);

      expect(update, JSON.stringify(delivered)).not.toBeNull();
      expect(update?.(record) ?? record, JSON.stringify(record)).toEqual(expect.objectContaining(seeded));
    }
  });
});
