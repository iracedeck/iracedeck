import { migrateLegacyActionToMode } from "@iracedeck/deck-core";
import { arrivalEventFields, ContextEventOrder } from "@iracedeck/deck-core/testing";
import { silentLogger } from "@iracedeck/logger";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContextSettingsActionBase } from "../../shared/context-settings-action.test-support.js";
import {
  generateMediaCaptureSvg,
  MEDIA_CAPTURE_GLOBAL_KEYS,
  MediaCapture,
  MediaCaptureSettings,
} from "./media-capture.js";

vi.mock("@iracedeck/icons/media-capture/start-stop-video.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/media-capture/video-timer.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/media-capture/toggle-video-capture.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/media-capture/take-screenshot.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/media-capture/take-giant-screenshot.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/media-capture/reload-all-textures.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/media-capture/reload-car-textures.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));

vi.mock("@iracedeck/deck-iracing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-iracing")>()),
  getCommands: vi.fn(() => ({
    videoCapture: {
      screenshot: vi.fn(() => true),
      start: vi.fn(() => true),
      stop: vi.fn(() => true),
      toggle: vi.fn(() => true),
      showTimer: vi.fn(() => true),
      hideTimer: vi.fn(() => true),
    },
    texture: {
      reloadAll: vi.fn(() => true),
      reloadCar: vi.fn(() => true),
    },
  })),
}));

vi.mock("@iracedeck/deck-core", async (importOriginal) => ({
  CommonSettings: {
    extend: (_fields: unknown) => {
      // Return a mock Zod-like schema
      const schema = {
        parse: (data: Record<string, unknown>) => ({ ...data }),
        safeParse: (data: Record<string, unknown>) => ({ success: true, data: { ...data } }),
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
    logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    sdkController = { subscribe: vi.fn(), unsubscribe: vi.fn(), getCurrentTelemetry: vi.fn() };
    setKeyImage = vi.fn();
    setRegenerateCallback = vi.fn();
    isBindingMissing = vi.fn(() => false);
  },
  formatKeyBinding: vi.fn((b: { key: string; modifiers: string[] }) => {
    if (b.modifiers?.length) {
      return `${b.modifiers.join("+")}+${b.key}`;
    }

    return b.key;
  }),
  // The REAL migration and its gate (#1794), which the action's migration writes through.
  migrateLegacyActionToMode: (await importOriginal<typeof import("@iracedeck/deck-core")>()).migrateLegacyActionToMode,
  migrationUpdate: (await importOriginal<typeof import("@iracedeck/deck-core")>()).migrationUpdate,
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
  getGlobalColors: vi.fn(() => ({})),
  getGlobalSettings: vi.fn(() => ({})),
  isSimHubBinding: vi.fn(
    (v: unknown) => v !== null && typeof v === "object" && (v as Record<string, unknown>).type === "simhub",
  ),
}));

const ALL_ACTIONS = [
  "start-stop-video",
  "video-timer",
  "toggle-video-capture",
  "take-screenshot",
  "take-giant-screenshot",
  "reload-all-textures",
  "reload-car-textures",
] as const;

describe("MediaCapture", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("MEDIA_CAPTURE_GLOBAL_KEYS", () => {
    it("should have exactly 1 keyboard-based action", () => {
      expect(Object.keys(MEDIA_CAPTURE_GLOBAL_KEYS)).toHaveLength(1);
    });

    it("should have correct mapping for take-giant-screenshot", () => {
      expect(MEDIA_CAPTURE_GLOBAL_KEYS["take-giant-screenshot"]).toBe("mediaCaptureGiantScreenshot");
    });

    it("should use mediaCapture prefix for all global keys", () => {
      for (const [_action, key] of Object.entries(MEDIA_CAPTURE_GLOBAL_KEYS)) {
        expect(key).toMatch(/^mediaCapture/);
      }
    });

    it("should have unique global keys for all actions", () => {
      const values = Object.values(MEDIA_CAPTURE_GLOBAL_KEYS);
      const uniqueValues = new Set(values);

      expect(uniqueValues.size).toBe(values.length);
    });
  });

  describe("generateMediaCaptureSvg", () => {
    it("should generate a valid data URI for start-stop-video", () => {
      const result = generateMediaCaptureSvg(MediaCaptureSettings.parse({ mode: "start-stop-video" }));

      expect(result).toContain("data:image/svg+xml");
    });

    it("should generate valid data URIs for all 7 actions", () => {
      for (const mode of ALL_ACTIONS) {
        const result = generateMediaCaptureSvg(MediaCaptureSettings.parse({ mode }));

        expect(result).toContain("data:image/svg+xml");
      }
    });

    it("should produce different icons for different actions", () => {
      const startStop = generateMediaCaptureSvg(MediaCaptureSettings.parse({ mode: "start-stop-video" }));
      const screenshot = generateMediaCaptureSvg(MediaCaptureSettings.parse({ mode: "take-screenshot" }));

      expect(startStop).not.toBe(screenshot);
    });

    it("should include correct labels for start-stop-video", () => {
      const result = generateMediaCaptureSvg(MediaCaptureSettings.parse({ mode: "start-stop-video" }));
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("START/STOP");
      expect(decoded).toContain("VIDEO");
    });

    it("should include correct labels for take-screenshot", () => {
      const result = generateMediaCaptureSvg(MediaCaptureSettings.parse({ mode: "take-screenshot" }));
      const decoded = decodeURIComponent(result);

      expect(decoded).toContain("SCREENSHOT");
      expect(decoded).toContain("CAPTURE");
    });

    it("should include correct labels for all actions", () => {
      const expectedLabels: Record<string, { mainLabel: string; subLabel: string }> = {
        "start-stop-video": { mainLabel: "START/STOP", subLabel: "VIDEO" },
        "video-timer": { mainLabel: "TIMER", subLabel: "VIDEO" },
        "toggle-video-capture": { mainLabel: "TOGGLE", subLabel: "VIDEO" },
        "take-screenshot": { mainLabel: "SCREENSHOT", subLabel: "CAPTURE" },
        "take-giant-screenshot": { mainLabel: "GIANT", subLabel: "SCREENSHOT" },
        "reload-all-textures": { mainLabel: "RELOAD ALL", subLabel: "TEXTURES" },
        "reload-car-textures": { mainLabel: "RELOAD CAR", subLabel: "TEXTURES" },
      };

      for (const [mode, labels] of Object.entries(expectedLabels)) {
        const result = generateMediaCaptureSvg(
          MediaCaptureSettings.parse({
            mode: mode as (typeof ALL_ACTIONS)[number],
          }),
        );
        const decoded = decodeURIComponent(result);

        expect(decoded).toContain(labels.mainLabel);
        expect(decoded).toContain(labels.subLabel);
      }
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
 * counts as no stamp, as the base's stamp rule reads it). Media Capture seeds
 * nothing.
 */
function withPluginWrites(delivered: Record<string, unknown>): Record<string, unknown> {
  const stamp = delivered.addedWithVersion;

  return stamp === undefined || stamp === null || stamp === ""
    ? { ...delivered, addedWithVersion: CURRENT_VERSION }
    : { ...delivered };
}

/**
 * One Media Capture key on a fake host (#1928). The host stores one object per
 * context, replaced whole by each plugin write and each Property Inspector
 * change; its `setSettings` resolves at once or, deferred, only when `settle`
 * releases it: the Mirabox and Ulanzi websocket, where a PI change arrives
 * while the plugin's write is still in flight. Events run through the REAL
 * `ContextEventOrder`, as an adapter dispatches them.
 */
function settingsHost(action: MediaCapture, deferred: boolean) {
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

describe("Media Capture writes its action-to-mode migration onto the newest settings (#1928)", () => {
  afterEach(() => {
    ContextSettingsActionBase.stampVersion = undefined;
  });

  describe.each([
    { host: "resolving its writes at once", deferred: false },
    { host: "resolving its writes only when released", deferred: true },
  ])("on a host $host", ({ deferred }) => {
    it("writes nothing for a fresh key, on its appearance or a later settings event", async () => {
      const host = settingsHost(new MediaCapture(), deferred);

      await host.settle(host.deliver("willAppear", {}));
      await host.settle(host.deliver("didReceiveSettings", { mode: "start-stop-video" }));

      expect(host.setSettings).not.toHaveBeenCalled();
    });

    it("keeps both the stamp and the migration through one appearance (#1243)", async () => {
      ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
      const host = settingsHost(new MediaCapture(), deferred);

      await host.settle(host.deliver("willAppear", { action: "take-screenshot" }));

      expect(host.stored()).toEqual({ mode: "take-screenshot", addedWithVersion: CURRENT_VERSION });
    });

    it("re-applies the migration onto a Property Inspector change made during the appearance, keeping the change", async () => {
      ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
      const action = new MediaCapture();
      const host = settingsHost(action, deferred);
      const titleOverrides = { titleText: "MINE" };

      // The key appears; while its handler runs, the user edits the title.
      // The PI writes its whole form from its own view: the legacy key, no stamp.
      const appeared = host.deliver("willAppear", { action: "take-screenshot" });
      const sentBeforeChange = host.setSettings.mock.calls.length;
      const received = host.deliver("didReceiveSettings", { action: "take-screenshot", titleOverrides });

      await host.settle(appeared, received);

      const expected = { mode: "take-screenshot", titleOverrides, addedWithVersion: CURRENT_VERSION };
      const writtenAfterChange = host.setSettings.mock.calls.slice(sentBeforeChange).map(([written]) => written);

      // Nothing written after the change drops it again.
      expect(writtenAfterChange.filter((written) => written.titleOverrides === undefined)).toEqual([]);
      expect(host.stored()).toEqual(expected);
      expect(action["getContextSettings"]("ctx-1")).toEqual(expected);
    });

    it("never reverts a Mode the Property Inspector picked during the appearance", async () => {
      ContextSettingsActionBase.stampVersion = CURRENT_VERSION;
      const action = new MediaCapture();
      const host = settingsHost(action, deferred);
      const appeared = host.deliver("willAppear", { action: "take-screenshot" });
      const sentBeforeChange = host.setSettings.mock.calls.length;
      // The PI keeps the legacy key it was handed and adds the Mode picked.
      const received = host.deliver("didReceiveSettings", { action: "take-screenshot", mode: "start-stop-video" });

      await host.settle(appeared, received);

      const writtenAfterChange = host.setSettings.mock.calls.slice(sentBeforeChange).map(([written]) => written);

      expect(writtenAfterChange.filter((written) => written.mode !== "start-stop-video")).toEqual([]);
      expect(action["getContextSettings"]("ctx-1")).toMatchObject({ mode: "start-stop-video" });
      expect(host.stored()).toMatchObject({ mode: "start-stop-video" });
    });
  });

  it("never answers differently once the plugin's own writes are in the settings", () => {
    // deck-core's migrate-legacy-action fixtures, plus stamped and blank-stamp keys.
    const fixtures: Record<string, unknown>[] = [
      { action: "take-screenshot" },
      { action: "take-screenshot", titleOverrides: { titleText: "X" } },
      { action: "take-screenshot", mode: "start-stop-video" },
      { mode: "start-stop-video" },
      {},
      { action: "take-screenshot", addedWithVersion: "1.10.0" },
      { mode: "start-stop-video", addedWithVersion: "1.10.0" },
      { action: "take-screenshot", addedWithVersion: "" },
    ];

    for (const delivered of fixtures) {
      expect(migrateLegacyActionToMode(withPluginWrites(delivered)).changed, JSON.stringify(delivered)).toBe(
        migrateLegacyActionToMode(delivered).changed,
      );
    }
  });
});
