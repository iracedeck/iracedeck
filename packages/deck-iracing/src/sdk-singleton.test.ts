import {
  focusIRacingBeforeInput,
  getSimConnection,
  initializeSimConnection,
  isSimConnectionInitialized,
  waitForQueuedKeys,
} from "@iracedeck/deck-core";
import { createFakeSimConnection } from "@iracedeck/deck-core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { IRACING_EXIT_SDK_CONFIRM_MS } from "./exit-confirm.js";
import { _resetSDK, getCommands, getController, getSDK, initializeSDK, isSDKInitialized } from "./sdk-singleton.js";
import { SimIRacingConnection } from "./sim-iracing-connection.js";

// The real deck-core, with initializeSimConnection wrapped so a test can read
// the options iRacing installs its connection with (#1599).
vi.mock("@iracedeck/deck-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/deck-core")>();

  return {
    ...actual,
    initializeSimConnection: vi.fn(actual.initializeSimConnection),
    focusIRacingBeforeInput: vi.fn(),
    waitForQueuedKeys: vi.fn(async () => {}),
  };
});

// Mock the iracing-sdk createSDK function
vi.mock("@iracedeck/iracing-sdk", () => ({
  IRACING_TEMPLATE_NAMESPACES: ["telemetry"],
  createSDK: vi.fn(() => ({
    sdk: { mockSdk: true },
    controller: { mockController: true },
    commands: { mockCommands: true },
  })),
}));

// Mock the logger
vi.mock("@iracedeck/logger", () => ({
  silentLogger: { mockLogger: true },
}));

describe("SDK Singleton", () => {
  afterEach(() => {
    _resetSDK();
    vi.clearAllMocks();
  });

  describe("isSDKInitialized", () => {
    it("should return false before initialization", () => {
      expect(isSDKInitialized()).toBe(false);
    });

    it("should return true after initialization", () => {
      initializeSDK();

      expect(isSDKInitialized()).toBe(true);
    });
  });

  describe("initializeSDK", () => {
    it("should return the SDK bundle", () => {
      const bundle = initializeSDK();

      expect(bundle).toHaveProperty("sdk");
      expect(bundle).toHaveProperty("controller");
      expect(bundle).toHaveProperty("commands");
    });

    it("should throw if called twice", () => {
      initializeSDK();

      expect(() => initializeSDK()).toThrow("SDK already initialized");
    });

    it("hands the focus-before-input hook to the SDK so chat text focuses first (#977)", async () => {
      const { createSDK } = await import("@iracedeck/iracing-sdk");

      initializeSDK();

      expect(createSDK).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ beforeKeystrokes: expect.any(Function) }),
      );
    });

    it("lets the keys already on their way go out before it focuses (#1911)", async () => {
      const { createSDK } = await import("@iracedeck/iracing-sdk");
      let queueEnds!: () => void;
      vi.mocked(waitForQueuedKeys).mockImplementationOnce(() => new Promise((resolve) => (queueEnds = resolve)));

      initializeSDK();
      const asking = vi.mocked(createSDK).mock.lastCall?.[1]?.beforeKeystrokes?.();

      await Promise.resolve();
      expect(focusIRacingBeforeInput).not.toHaveBeenCalled();

      queueEnds();
      await asking;
      expect(focusIRacingBeforeInput).toHaveBeenCalledOnce();
    });
  });

  describe("getSDK", () => {
    it("should throw if not initialized", () => {
      expect(() => getSDK()).toThrow("SDK not initialized");
    });

    it("should return the SDK bundle after initialization", () => {
      initializeSDK();
      const bundle = getSDK();

      expect(bundle).toHaveProperty("sdk");
      expect(bundle).toHaveProperty("controller");
      expect(bundle).toHaveProperty("commands");
    });
  });

  describe("getController", () => {
    it("should throw if not initialized", () => {
      expect(() => getController()).toThrow("SDK not initialized");
    });

    it("should return the controller after initialization", () => {
      initializeSDK();
      const controller = getController();

      expect(controller).toEqual({ mockController: true });
    });
  });

  describe("getCommands", () => {
    it("should throw if not initialized", () => {
      expect(() => getCommands()).toThrow("SDK not initialized");
    });

    it("should return the commands after initialization", () => {
      initializeSDK();
      const commands = getCommands();

      expect(commands).toEqual({ mockCommands: true });
    });
  });

  describe("_resetSDK", () => {
    it("should reset the SDK state", () => {
      initializeSDK();

      expect(isSDKInitialized()).toBe(true);

      _resetSDK();

      expect(isSDKInitialized()).toBe(false);
    });

    it("should allow re-initialization after reset", () => {
      initializeSDK();
      _resetSDK();

      expect(() => initializeSDK()).not.toThrow();
    });
  });

  describe("sim connection (#1363)", () => {
    it("installs the iRacing sim connection on initialization", () => {
      expect(isSimConnectionInitialized()).toBe(false);

      initializeSDK();

      expect(isSimConnectionInitialized()).toBe(true);
      expect(getSimConnection()).toBeInstanceOf(SimIRacingConnection);
    });

    it("refuses when a sim connection is already initialized, leaving the SDK uninitialized", async () => {
      const { createSDK } = await import("@iracedeck/iracing-sdk");
      vi.mocked(createSDK).mockClear();
      initializeSimConnection(createFakeSimConnection({ connected: false }).connection);

      expect(() => initializeSDK()).toThrow(/sim connection is already initialized/);
      expect(isSDKInitialized()).toBe(false);
      expect(createSDK).not.toHaveBeenCalled();
    });

    it("counts iRacing as absent after the app monitor's exit confirm (#1599)", () => {
      initializeSDK();

      expect(initializeSimConnection).toHaveBeenCalledWith(
        expect.any(SimIRacingConnection),
        expect.objectContaining({ absentDelayMs: IRACING_EXIT_SDK_CONFIRM_MS }),
      );
      expect(IRACING_EXIT_SDK_CONFIRM_MS).toBe(5000);
    });

    it("removes the sim connection on reset", () => {
      initializeSDK();
      _resetSDK();

      expect(isSimConnectionInitialized()).toBe(false);
    });
  });
});
