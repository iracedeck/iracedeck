import { migrateLegacyActionToMode } from "@iracedeck/deck-core";
import { arrivalEventFields, ContextEventOrder } from "@iracedeck/deck-core/testing";
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContextSettingsActionBase } from "../../shared/context-settings-action.test-support.js";
import { passThroughDialFunnel } from "../../shared/dial-funnel.test-support.js";
import {
  generatePitQuickActionsSvg,
  isFastRepairAvailable,
  isFastRepairOn,
  isWindshieldOn,
  PitQuickActions,
  PitQuickActionsSettings,
  type PitQuickActionTelemetryState,
} from "./pit-quick-actions.js";

const {
  mockPitClear,
  mockPitWindshield,
  mockPitClearWindshield,
  mockPitFastRepair,
  mockPitClearFastRepair,
  mockGetCommands,
} = vi.hoisted(() => ({
  mockPitClear: vi.fn(() => true),
  mockPitWindshield: vi.fn(() => true),
  mockPitClearWindshield: vi.fn(() => true),
  mockPitFastRepair: vi.fn(() => true),
  mockPitClearFastRepair: vi.fn(() => true),
  mockGetCommands: vi.fn(() => ({
    pit: {
      clear: mockPitClear,
      windshield: mockPitWindshield,
      clearWindshield: mockPitClearWindshield,
      fastRepair: mockPitFastRepair,
      clearFastRepair: mockPitClearFastRepair,
    },
  })),
}));

vi.mock("@iracedeck/iracing-sdk", () => ({
  PitSvFlags: { WindshieldTearoff: 0x0020, FastRepair: 0x0040 },
  hasFlag: (value: number | undefined, flag: number) => value !== undefined && (value & flag) !== 0,
}));

vi.mock("@iracedeck/icons/pit-quick-actions/clear-all-checkboxes.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));

// Dynamic SVG templates (pit-quick-actions-fast-repair.svg, pit-quick-actions-windshield.svg)
// are loaded by Vitest's svg-raw plugin from the real files — tests assert against the real
// template content (labels like "WINDSHIELD", "FAST REPAIR"), so they must NOT be mocked.

vi.mock("../../icons/status-bar.js", () => ({
  statusBarOn: () => '<rect class="status-on"/>',
  statusBarOff: () => '<rect class="status-off"/>',
  statusBarNA: () => '<rect class="status-na"/>',
  borderColorForState: (state: string) => ({ on: "#2ecc71", off: "#e74c3c", na: "#888888" })[state],
}));

vi.mock("@iracedeck/deck-iracing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-iracing")>()),
  getCommands: mockGetCommands,
}));

vi.mock("@iracedeck/deck-core", async (importOriginal) => ({
  CommonSettings: {
    extend: () => {
      const defaults = { mode: "clear-all-checkboxes" };
      const schema = {
        parse: (data: Record<string, unknown>) => ({ ...defaults, ...data }),
        safeParse: (data: Record<string, unknown>) => ({ success: true, data: { ...defaults, ...data } }),
      };

      return schema;
    },
    parse: (data: Record<string, unknown>) => ({ ...data }),
    safeParse: (data: Record<string, unknown>) => ({ success: true, data: { ...data } }),
  },
  // The base's settings half is the REAL per-context record (#1761, #1928).
  ConnectionStateAwareAction: class MockConnectionStateAwareAction
    extends (await import("../../shared/context-settings-action.test-support.js")).ContextSettingsActionBase
  {
    setDialImage = passThroughDialFunnel().setDialImage;
    setDialNameCard = passThroughDialFunnel().setDialNameCard;
    logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    sdkController = { subscribe: vi.fn(), unsubscribe: vi.fn(), getCurrentTelemetry: vi.fn() };
    updateKeyImage = vi.fn();
    setKeyImage = vi.fn();
    setRegenerateCallback = vi.fn();
  },
  // The REAL migration and its gate (#1794), which the action's migration writes through.
  migrateLegacyActionToMode: (await importOriginal<typeof import("@iracedeck/deck-core")>()).migrateLegacyActionToMode,
  migrationUpdate: (await importOriginal<typeof import("@iracedeck/deck-core")>()).migrationUpdate,
  generateBorderParts: vi.fn(() => ({ defs: "", rects: "" })),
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
  resolveIconColors: vi.fn((_svg: string, _global: unknown, _overrides: unknown) => ({
    graphic1Color: "#ffffff",
  })),
  generateTitleText: vi.fn((opts: { text: string }) => `<text>${opts.text}</text>`),
  renderIconTemplate: vi.fn((template: string, data: Record<string, string>) => {
    let result = template;

    for (const [key, value] of Object.entries(data)) {
      result = result.replace(new RegExp(`\\{\\{${key}\\}\\}`, "g"), value ?? "");
    }

    return result;
  }),
  svgToDataUri: vi.fn((svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`),
}));

vi.mock("@iracedeck/settings", () => ({
  getGlobalColors: vi.fn(() => ({})),
}));

/** Create a minimal fake event with the given action ID and settings. */
function fakeEvent(actionId: string, settings: Record<string, unknown> = {}) {
  return {
    action: { id: actionId, setTitle: vi.fn(), setImage: vi.fn() },
    payload: { settings },
  };
}

function mockTelemetry(action: PitQuickActions, telemetry: TelemetryData | null): void {
  vi.mocked(action["sdkController"].getCurrentTelemetry).mockReturnValue(telemetry);
}

describe("PitQuickActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("telemetry state helpers", () => {
    it("isWindshieldOn returns true when flag is set", () => {
      expect(isWindshieldOn({ PitSvFlags: 0x0020 } as any)).toBe(true);
    });

    it("isWindshieldOn returns false when flag is not set", () => {
      expect(isWindshieldOn({ PitSvFlags: 0 } as any)).toBe(false);
    });

    it("isWindshieldOn returns false when telemetry is null", () => {
      expect(isWindshieldOn(null)).toBe(false);
    });

    it("isFastRepairOn returns true when flag is set", () => {
      expect(isFastRepairOn({ PitSvFlags: 0x0040 } as any)).toBe(true);
    });

    it("isFastRepairOn returns false when flag is not set", () => {
      expect(isFastRepairOn({ PitSvFlags: 0 } as any)).toBe(false);
    });

    it("isFastRepairAvailable returns true when available > 0", () => {
      expect(isFastRepairAvailable({ FastRepairAvailable: 2 } as any)).toBe(true);
    });

    it("isFastRepairAvailable returns false when available is 0", () => {
      expect(isFastRepairAvailable({ FastRepairAvailable: 0 } as any)).toBe(false);
    });

    it("isFastRepairAvailable defaults to true when undefined", () => {
      expect(isFastRepairAvailable({} as any)).toBe(true);
    });

    it("isFastRepairAvailable defaults to true when telemetry is null", () => {
      expect(isFastRepairAvailable(null)).toBe(true);
    });
  });

  describe("generatePitQuickActionsSvg", () => {
    it("should generate a valid data URI for clear-all-checkboxes", () => {
      const result = generatePitQuickActionsSvg(PitQuickActionsSettings.parse({ mode: "clear-all-checkboxes" }));

      expect(result).toContain("data:image/svg+xml");
    });

    it("should include correct labels for static action types", () => {
      const result = generatePitQuickActionsSvg(PitQuickActionsSettings.parse({ mode: "clear-all-checkboxes" }));
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("CLEAR ALL");
      expect(decoded).toContain("PIT");
    });

    it("should show ON status bar for windshield-tearoff when on", () => {
      const telemetryState: PitQuickActionTelemetryState = { windshieldOn: true };
      const result = generatePitQuickActionsSvg(
        PitQuickActionsSettings.parse({ mode: "windshield-tearoff" }),
        telemetryState,
      );
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("status-on");
      expect(decoded).toContain("WINDSHIELD");
      expect(decoded).toContain("TEAROFF");
    });

    it("should show OFF status bar for windshield-tearoff when off", () => {
      const telemetryState: PitQuickActionTelemetryState = { windshieldOn: false };
      const result = generatePitQuickActionsSvg(
        PitQuickActionsSettings.parse({ mode: "windshield-tearoff" }),
        telemetryState,
      );
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("status-off");
    });

    it("should show ON status bar for fast repair when on and available", () => {
      const telemetryState: PitQuickActionTelemetryState = { fastRepairOn: true, fastRepairAvailable: true };
      const result = generatePitQuickActionsSvg(
        PitQuickActionsSettings.parse({ mode: "request-fast-repair" }),
        telemetryState,
      );
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("status-on");
      expect(decoded).toContain("FAST");
      expect(decoded).toContain("REPAIR");
    });

    it("should show N/A status bar for fast repair when not available", () => {
      const telemetryState: PitQuickActionTelemetryState = { fastRepairOn: false, fastRepairAvailable: false };
      const result = generatePitQuickActionsSvg(
        PitQuickActionsSettings.parse({ mode: "request-fast-repair" }),
        telemetryState,
      );
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("status-na");
    });

    it("should use static icon for clear-all-checkboxes regardless of telemetry", () => {
      const telemetryState: PitQuickActionTelemetryState = { windshieldOn: true };
      const result = generatePitQuickActionsSvg(
        PitQuickActionsSettings.parse({ mode: "clear-all-checkboxes" }),
        telemetryState,
      );
      const decoded = decodeURIComponent(result);

      expect(decoded).not.toContain("status-on");
      expect(decoded).not.toContain("status-off");
    });

    it("should show N/A status bar for windshield-tearoff when no telemetry is available", () => {
      const telemetryState: PitQuickActionTelemetryState = {};
      const result = generatePitQuickActionsSvg(
        PitQuickActionsSettings.parse({ mode: "windshield-tearoff" }),
        telemetryState,
      );
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("status-na");
      expect(decoded).not.toContain("status-off");
    });

    it("should show N/A status bar for windshield-tearoff when telemetryState is undefined", () => {
      const result = generatePitQuickActionsSvg(PitQuickActionsSettings.parse({ mode: "windshield-tearoff" }));
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("status-na");
    });

    it("should show N/A status bar for fast repair when no telemetry is available", () => {
      const telemetryState: PitQuickActionTelemetryState = {};
      const result = generatePitQuickActionsSvg(
        PitQuickActionsSettings.parse({ mode: "request-fast-repair" }),
        telemetryState,
      );
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("status-na");
      expect(decoded).not.toContain("status-off");
    });

    it("should show N/A status bar for fast repair when telemetryState is undefined", () => {
      const result = generatePitQuickActionsSvg(PitQuickActionsSettings.parse({ mode: "request-fast-repair" }));
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("status-na");
    });
  });

  describe("key press behavior", () => {
    let action: PitQuickActions;

    beforeEach(() => {
      action = new PitQuickActions();
    });

    it("should call pit.clear() on keyDown for clear-all-checkboxes", async () => {
      await action.onKeyDown(fakeEvent("action-1", { mode: "clear-all-checkboxes" }) as any);

      expect(mockPitClear).toHaveBeenCalledOnce();
      expect(mockPitWindshield).not.toHaveBeenCalled();
      expect(mockPitFastRepair).not.toHaveBeenCalled();
    });

    it("should call pit.windshield() on keyDown when windshield is not set", async () => {
      mockTelemetry(action, { PitSvFlags: 0 });
      await action.onKeyDown(fakeEvent("action-1", { mode: "windshield-tearoff" }) as any);

      expect(mockPitWindshield).toHaveBeenCalledOnce();
      expect(mockPitClearWindshield).not.toHaveBeenCalled();
    });

    it("should call pit.clearWindshield() on keyDown when windshield is already set", async () => {
      mockTelemetry(action, { PitSvFlags: 0x0020 });
      await action.onKeyDown(fakeEvent("action-1", { mode: "windshield-tearoff" }) as any);

      expect(mockPitClearWindshield).toHaveBeenCalledOnce();
      expect(mockPitWindshield).not.toHaveBeenCalled();
    });

    it("should call pit.fastRepair() on keyDown when fast repair is not set", async () => {
      mockTelemetry(action, { PitSvFlags: 0 });
      await action.onKeyDown(fakeEvent("action-1", { mode: "request-fast-repair" }) as any);

      expect(mockPitFastRepair).toHaveBeenCalledOnce();
      expect(mockPitClearFastRepair).not.toHaveBeenCalled();
    });

    it("should call pit.clearFastRepair() on keyDown when fast repair is already set", async () => {
      mockTelemetry(action, { PitSvFlags: 0x0040 });
      await action.onKeyDown(fakeEvent("action-1", { mode: "request-fast-repair" }) as any);

      expect(mockPitClearFastRepair).toHaveBeenCalledOnce();
      expect(mockPitFastRepair).not.toHaveBeenCalled();
    });

    it("should not call any pit command when telemetry is null for windshield-tearoff", async () => {
      mockTelemetry(action, null);
      await action.onKeyDown(fakeEvent("action-1", { mode: "windshield-tearoff" }) as any);

      expect(mockPitWindshield).not.toHaveBeenCalled();
      expect(mockPitClearWindshield).not.toHaveBeenCalled();
    });

    it("should not call any pit command when telemetry is null for request-fast-repair", async () => {
      mockTelemetry(action, null);
      await action.onKeyDown(fakeEvent("action-1", { mode: "request-fast-repair" }) as any);

      expect(mockPitFastRepair).not.toHaveBeenCalled();
      expect(mockPitClearFastRepair).not.toHaveBeenCalled();
    });

    it("should default to clear-all-checkboxes when no action is specified", async () => {
      await action.onKeyDown(fakeEvent("action-1", {}) as any);

      expect(mockPitClear).toHaveBeenCalledOnce();
    });
  });

  describe("encoder behavior", () => {
    let action: PitQuickActions;

    beforeEach(() => {
      action = new PitQuickActions();
    });

    it("should call pit.clear() on dialDown for clear-all-checkboxes", async () => {
      await action.onDialDown(fakeEvent("action-1", { mode: "clear-all-checkboxes" }) as any);

      expect(mockPitClear).toHaveBeenCalledOnce();
    });

    it("should call pit.windshield() on dialDown when windshield is not set", async () => {
      mockTelemetry(action, { PitSvFlags: 0 });
      await action.onDialDown(fakeEvent("action-1", { mode: "windshield-tearoff" }) as any);

      expect(mockPitWindshield).toHaveBeenCalledOnce();
      expect(mockPitClearWindshield).not.toHaveBeenCalled();
    });

    it("should call pit.clearWindshield() on dialDown when windshield is already set", async () => {
      mockTelemetry(action, { PitSvFlags: 0x0020 });
      await action.onDialDown(fakeEvent("action-1", { mode: "windshield-tearoff" }) as any);

      expect(mockPitClearWindshield).toHaveBeenCalledOnce();
      expect(mockPitWindshield).not.toHaveBeenCalled();
    });

    it("should call pit.fastRepair() on dialDown when fast repair is not set", async () => {
      mockTelemetry(action, { PitSvFlags: 0 });
      await action.onDialDown(fakeEvent("action-1", { mode: "request-fast-repair" }) as any);

      expect(mockPitFastRepair).toHaveBeenCalledOnce();
      expect(mockPitClearFastRepair).not.toHaveBeenCalled();
    });

    it("should call pit.clearFastRepair() on dialDown when fast repair is already set", async () => {
      mockTelemetry(action, { PitSvFlags: 0x0040 });
      await action.onDialDown(fakeEvent("action-1", { mode: "request-fast-repair" }) as any);

      expect(mockPitClearFastRepair).toHaveBeenCalledOnce();
      expect(mockPitFastRepair).not.toHaveBeenCalled();
    });
  });

  describe("telemetry subscription lifecycle", () => {
    let action: PitQuickActions;

    beforeEach(() => {
      action = new PitQuickActions();
    });

    it("should subscribe to telemetry on onWillAppear", async () => {
      await action.onWillAppear(fakeEvent("action-1", { mode: "windshield-tearoff" }) as any);

      expect(action["sdkController"].subscribe).toHaveBeenCalledWith("action-1", expect.any(Function));
    });

    it("should unsubscribe from telemetry on onWillDisappear", async () => {
      await action.onWillAppear(fakeEvent("action-1", { mode: "windshield-tearoff" }) as any);
      await action.onWillDisappear(fakeEvent("action-1") as any);

      expect(action["sdkController"].unsubscribe).toHaveBeenCalledWith("action-1");
    });
  });

  describe("legacy action -> mode migration", () => {
    it("should persist migrated settings on onWillAppear when legacy action is present", async () => {
      const action = new PitQuickActions();
      const setSettings = vi.fn().mockResolvedValue(undefined);
      const ev = {
        action: { id: "action-1", setTitle: vi.fn(), setImage: vi.fn(), setSettings },
        payload: { settings: { action: "windshield-tearoff" } },
      };
      await action.onWillAppear(ev as any);

      expect(setSettings).toHaveBeenCalledWith({ mode: "windshield-tearoff" });
    });
  });
});

// ── Settings writes onto the newest record (#1928) ──────────────────

/** The version the plugin stamps today: this package's own. */
const CURRENT_VERSION = (
  JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }
).version;

/**
 * `delivered` with the plugin's own writes added where it lacks them: the
 * `addedWithVersion` stamp at the current version (a stored `null` or `""`
 * counts as no stamp, as the base's stamp rule reads it). Pit Quick Actions seeds
 * nothing.
 */
function withPluginWrites(delivered: Record<string, unknown>): Record<string, unknown> {
  const stamp = delivered.addedWithVersion;

  return stamp === undefined || stamp === null || stamp === ""
    ? { ...delivered, addedWithVersion: CURRENT_VERSION }
    : { ...delivered };
}

/**
 * One Pit Quick Actions key on a fake host (#1928). The host stores one object per
 * context, replaced whole by each plugin write and each Property Inspector
 * change; its `setSettings` resolves at once or, deferred, only when `settle`
 * releases it: the Mirabox and Ulanzi websocket, where a PI change arrives
 * while the plugin's write is still in flight. Events run through the REAL
 * `ContextEventOrder`, as an adapter dispatches them.
 */
function settingsHost(action: PitQuickActions, deferred: boolean) {
  const order = new ContextEventOrder(silentLogger);
  let stored: Record<string, unknown> | undefined;
  const inFlight: Array<() => void> = [];
  const setSettings = vi.fn<(settings: Record<string, unknown>) => Promise<void>>((next) => {
    stored = next;

    return deferred ? new Promise<void>((resolve) => inFlight.push(resolve)) : Promise.resolve();
  });
  const context = {
    id: "ctx-1",
    isKey: () => true,
    isDial: () => false,
    setSettings,
    setTitle: vi.fn(async () => {}),
    setImage: vi.fn(async () => {}),
  };

  return {
    setSettings,
    /** What the host stores for the context now. */
    stored: () => stored,
    /** The host stores `settings`, then delivers them as a `kind` event. */
    deliver(kind: "willAppear" | "didReceiveSettings", settings: Record<string, unknown>): Promise<void> {
      stored = settings;

      return (
        order.enqueue(context.id, kind, (arrival) => {
          const ev = { action: context, payload: { settings }, ...arrivalEventFields(arrival) } as never;

          return kind === "willAppear" ? action.onWillAppear(ev) : action.onDidReceiveSettings(ev);
        }) ?? Promise.resolve()
      );
    },
    /** Releases the host's writes as they go out, until every task has finished. */
    async settle(...tasks: Promise<void>[]): Promise<void> {
      let done = false;
      const all = Promise.all(tasks).finally(() => {
        done = true;
      });

      while (!done) {
        for (const release of inFlight.splice(0)) release();

        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }

      await all;
    },
  };
}

describe("Pit Quick Actions writes its action-to-mode migration onto the newest settings (#1928)", () => {
  afterEach(() => {
    ContextSettingsActionBase.stampVersion = undefined;
  });

  describe.each([
    { host: "resolving its writes at once", deferred: false },
    { host: "resolving its writes only when released", deferred: true },
  ])("on a host $host", ({ deferred }) => {
    it("writes nothing for a fresh key, on its appearance or a later settings event", async () => {
      const host = settingsHost(new PitQuickActions(), deferred);

      await host.settle(host.deliver("willAppear", {}));
      await host.settle(host.deliver("didReceiveSettings", { mode: "request-fast-repair" }));

      expect(host.setSettings).not.toHaveBeenCalled();
    });

    it("keeps both the stamp and the migration through one appearance (#1243)", async () => {
      ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
      const host = settingsHost(new PitQuickActions(), deferred);

      await host.settle(host.deliver("willAppear", { action: "windshield-tearoff" }));

      expect(host.stored()).toEqual({ mode: "windshield-tearoff", addedWithVersion: CURRENT_VERSION });
    });

    it("re-applies the migration onto a Property Inspector change made during the appearance, keeping the change", async () => {
      ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
      const action = new PitQuickActions();
      const host = settingsHost(action, deferred);
      const titleOverrides = { titleText: "MINE" };

      // The key appears; while its handler runs, the user edits the title.
      // The PI writes its whole form from its own view: the legacy key, no stamp.
      const appeared = host.deliver("willAppear", { action: "windshield-tearoff" });
      const sentBeforeChange = host.setSettings.mock.calls.length;
      const received = host.deliver("didReceiveSettings", { action: "windshield-tearoff", titleOverrides });

      await host.settle(appeared, received);

      const expected = { mode: "windshield-tearoff", titleOverrides, addedWithVersion: CURRENT_VERSION };
      const writtenAfterChange = host.setSettings.mock.calls.slice(sentBeforeChange).map(([written]) => written);

      // Nothing written after the change drops it again.
      expect(writtenAfterChange.filter((written) => written.titleOverrides === undefined)).toEqual([]);
      expect(host.stored()).toEqual(expected);
      expect(action["getContextSettings"]("ctx-1")).toEqual(expected);
    });

    it("never reverts a Mode the Property Inspector picked during the appearance", async () => {
      ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
      const action = new PitQuickActions();
      const host = settingsHost(action, deferred);
      const appeared = host.deliver("willAppear", { action: "windshield-tearoff" });
      const sentBeforeChange = host.setSettings.mock.calls.length;
      // The PI keeps the legacy key it was handed and adds the Mode picked.
      const received = host.deliver("didReceiveSettings", {
        action: "windshield-tearoff",
        mode: "request-fast-repair",
      });

      await host.settle(appeared, received);

      const writtenAfterChange = host.setSettings.mock.calls.slice(sentBeforeChange).map(([written]) => written);

      expect(writtenAfterChange.filter((written) => written.mode !== "request-fast-repair")).toEqual([]);
      expect(action["getContextSettings"]("ctx-1")).toMatchObject({ mode: "request-fast-repair" });
      expect(host.stored()).toMatchObject({ mode: "request-fast-repair" });
    });
  });

  it("never answers differently once the plugin's own writes are in the settings", () => {
    // deck-core's migrate-legacy-action fixtures, plus stamped and blank-stamp keys.
    const fixtures: Record<string, unknown>[] = [
      { action: "windshield-tearoff" },
      { action: "windshield-tearoff", titleOverrides: { titleText: "X" } },
      { action: "windshield-tearoff", mode: "request-fast-repair" },
      { mode: "request-fast-repair" },
      {},
      { action: "windshield-tearoff", addedWithVersion: "1.10.0" },
      { mode: "request-fast-repair", addedWithVersion: "1.10.0" },
      { action: "windshield-tearoff", addedWithVersion: "" },
    ];

    for (const delivered of fixtures) {
      expect(migrateLegacyActionToMode(withPluginWrites(delivered)).changed, JSON.stringify(delivered)).toBe(
        migrateLegacyActionToMode(delivered).changed,
      );
    }
  });
});
