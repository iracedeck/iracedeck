import { silentLogger } from "@iracedeck/logger";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { INativeSDK } from "./interfaces.js";
import { HEALTHY_SESSION_INFO, IRacingSDK } from "./IRacingSDK.js";
import { VarType } from "./types.js";

// Mock native SDK
function createMockNative(): INativeSDK {
  return {
    startup: vi.fn().mockReturnValue(true),
    shutdown: vi.fn(),
    isConnected: vi.fn().mockReturnValue(true),
    getHeader: vi.fn().mockReturnValue({
      ver: 1,
      status: 1,
      tickRate: 60,
      sessionInfoUpdate: 0,
      sessionInfoLen: 100,
      sessionInfoOffset: 144,
      numVars: 2,
      varHeaderOffset: 244,
      numBuf: 4,
      bufLen: 1000,
    }),
    getData: vi.fn(),
    waitForData: vi.fn(),
    getSessionInfoStr: vi.fn().mockReturnValue("WeekendInfo:\n  TrackName: Spa"),
    getVarHeaderEntry: vi.fn(),
    varNameToIndex: vi.fn().mockReturnValue(-1),
    broadcastMsg: vi.fn(),
    sendChatMessage: vi.fn().mockResolvedValue(true),
  };
}

describe("IRacingSDK", () => {
  let mockNative: INativeSDK;
  let sdk: IRacingSDK;

  beforeEach(() => {
    mockNative = createMockNative();
    sdk = new IRacingSDK(mockNative);
  });

  describe("connect", () => {
    it("should call native startup and return true on success", () => {
      // Setup mock to return var headers
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);

      const result = sdk.connect();

      expect(mockNative.startup).toHaveBeenCalled();
      expect(result).toBe(true);
    });

    it("should return false when startup fails", () => {
      vi.mocked(mockNative.startup).mockReturnValue(false);

      const result = sdk.connect();

      expect(result).toBe(false);
    });

    it("should return false when header is null", () => {
      vi.mocked(mockNative.getHeader).mockReturnValue(null);

      const result = sdk.connect();

      expect(result).toBe(false);
      expect(mockNative.shutdown).toHaveBeenCalled();
    });
  });

  describe("disconnect", () => {
    it("should call native shutdown when connected", () => {
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      sdk.connect();

      sdk.disconnect();

      expect(mockNative.shutdown).toHaveBeenCalled();
    });

    it("should not call shutdown if not connected", () => {
      sdk.disconnect();

      expect(mockNative.shutdown).not.toHaveBeenCalled();
    });
  });

  describe("isConnected", () => {
    it("should return false when not connected", () => {
      expect(sdk.isConnected()).toBe(false);
    });

    it("should return true when connected and native returns true", () => {
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      sdk.connect();

      expect(sdk.isConnected()).toBe(true);
    });

    it("should return false when native isConnected returns false", () => {
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      sdk.connect();
      vi.mocked(mockNative.isConnected).mockReturnValue(false);

      expect(sdk.isConnected()).toBe(false);
    });
  });

  describe("getTelemetry", () => {
    it("should return null when not connected", () => {
      expect(sdk.getTelemetry()).toBe(null);
    });

    it("should return null when waitForData returns null", () => {
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      sdk.connect();
      vi.mocked(mockNative.waitForData).mockReturnValue(null);

      expect(sdk.getTelemetry()).toBe(null);
    });

    it("should parse telemetry from buffer", () => {
      // Setup var headers
      vi.mocked(mockNative.getHeader).mockReturnValue({
        ver: 1,
        status: 1,
        tickRate: 60,
        sessionInfoUpdate: 0,
        sessionInfoLen: 100,
        sessionInfoOffset: 144,
        numVars: 1,
        varHeaderOffset: 244,
        numBuf: 4,
        bufLen: 1000,
      });
      vi.mocked(mockNative.getVarHeaderEntry)
        .mockReturnValueOnce({
          type: VarType.Float,
          offset: 0,
          count: 1,
          countAsTime: false,
          name: "Speed",
          desc: "Speed m/s",
          unit: "m/s",
        })
        .mockReturnValue(null);

      sdk.connect();

      // Create buffer with float value at offset 0
      const buffer = Buffer.alloc(4);
      buffer.writeFloatLE(50.5, 0);
      vi.mocked(mockNative.waitForData).mockReturnValue(buffer);

      const telemetry = sdk.getTelemetry();

      expect(telemetry).not.toBe(null);
      expect(telemetry?.Speed).toBeCloseTo(50.5, 1);
    });

    // The layout iRacing publishes: every variable packed at its own element
    // size, the per-car bool array 72 bytes long with an int array right
    // behind it. Read at any other stride, element i of the bool array is
    // another car's flag, and the last ones are the next variable's bytes.
    describe("arrays, at each type's own element size (issue #1930)", () => {
      const CARS = 72;

      type ArrayVar = {
        name: string;
        type: VarType;
        /** The bytes one element takes, as `irsdk_defines.h` gives it: written out, so the test does not lean on `VarTypeBytes`. */
        bytes: number;
        values: readonly (number | boolean)[];
        write: (buffer: Buffer, offset: number, value: number) => void;
      };

      /** Lay the arrays out back to back in a real buffer and read them through the SDK. */
      function read(vars: readonly ArrayVar[]): Record<string, unknown> {
        const offsets: number[] = [];
        let size = 0;

        for (const { bytes, values } of vars) {
          offsets.push(size);
          size += bytes * values.length;
        }

        const buffer = Buffer.alloc(size);

        vars.forEach(({ bytes, values, write }, v) => {
          values.forEach((value, i) => write(buffer, offsets[v]! + i * bytes, Number(value)));
        });

        vi.mocked(mockNative.getHeader).mockReturnValue({
          ver: 1,
          status: 1,
          tickRate: 60,
          sessionInfoUpdate: 0,
          sessionInfoLen: 100,
          sessionInfoOffset: 144,
          numVars: vars.length,
          varHeaderOffset: 244,
          numBuf: 4,
          bufLen: size,
        });
        vi.mocked(mockNative.getVarHeaderEntry).mockImplementation((index) => ({
          type: vars[index]!.type,
          offset: offsets[index]!,
          count: vars[index]!.values.length,
          countAsTime: false,
          name: vars[index]!.name,
          desc: "",
          unit: "",
        }));
        vi.mocked(mockNative.waitForData).mockReturnValue(buffer);
        sdk.connect();

        return sdk.getTelemetry() as Record<string, unknown>;
      }

      const ints = (name: string, values: readonly number[], type: VarType = VarType.Int): ArrayVar => ({
        name,
        type,
        bytes: 4,
        values,
        write: (buffer, offset, value) => buffer.writeInt32LE(value, offset),
      });

      it("reads each car's own flag, and none of the int array behind it", () => {
        const onPitRoad = [2, 12, 40, 71];
        const positions = Array.from({ length: CARS }, (_, i) => i + 1);
        const telemetry = read([
          {
            name: "CarIdxOnPitRoad",
            type: VarType.Bool,
            bytes: 1,
            values: Array.from({ length: CARS }, (_, i) => onPitRoad.includes(i)),
            write: (buffer, offset, value) => buffer.writeInt8(value, offset),
          },
          ints("CarIdxPosition", positions),
        ]);
        const flags = telemetry.CarIdxOnPitRoad as boolean[];

        expect(flags).toHaveLength(CARS);
        expect(flags.flatMap((on, i) => (on === false ? [] : [[i, on]]))).toEqual(onPitRoad.map((i) => [i, true]));
        expect(telemetry.CarIdxPosition).toEqual(positions);
      });

      it("reads an array of every other type back as it was written", () => {
        const telemetry = read([
          {
            name: "Doubles",
            type: VarType.Double,
            bytes: 8,
            values: [1.5, -2.25, 1e12],
            write: (buffer, offset, value) => buffer.writeDoubleLE(value, offset),
          },
          {
            name: "Floats",
            type: VarType.Float,
            bytes: 4,
            values: [0.5, -0.25, 1024],
            write: (buffer, offset, value) => buffer.writeFloatLE(value, offset),
          },
          ints("Ints", [7, -8, 2_000_000_000]),
          ints("BitFields", [0x0001_0000, 0x0000_8000, 3], VarType.BitField),
          {
            name: "Chars",
            type: VarType.Char,
            bytes: 1,
            values: [65, 66, 67, 68, 69],
            write: (buffer, offset, value) => buffer.writeInt8(value, offset),
          },
        ]);

        expect(telemetry).toEqual({
          Doubles: [1.5, -2.25, 1e12],
          Floats: [0.5, -0.25, 1024],
          Ints: [7, -8, 2_000_000_000],
          BitFields: [0x0001_0000, 0x0000_8000, 3],
          Chars: [65, 66, 67, 68, 69],
        });
      });
    });
  });

  describe("getSessionInfo", () => {
    it("should return null when not connected", () => {
      expect(sdk.getSessionInfo()).toBe(null);
    });

    it("should parse YAML session info", () => {
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      sdk.connect();

      const sessionInfo = sdk.getSessionInfo();

      expect(sessionInfo).not.toBe(null);
      expect((sessionInfo?.WeekendInfo as Record<string, unknown>)?.TrackName).toBe("Spa");
    });

    it("should cache session info", () => {
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      sdk.connect();

      sdk.getSessionInfo();
      sdk.getSessionInfo();

      // getHeader called once in connect, then once per getSessionInfo call
      expect(mockNative.getSessionInfoStr).toHaveBeenCalledTimes(1);
    });

    // The Euro NASCAR car's session info repeats `Tires:` under CarSetup (#1461),
    // shaped as in a live dump: the first holds TireType, the second the corners
    const DUPLICATE_KEY_YAML = [
      "---",
      "DriverInfo:",
      " DriverCarIdx: 0",
      " Drivers:",
      " - CarIdx: 0",
      '   CarNumber: "46"',
      "CarSetup:",
      " Tires:",
      "  TireType:",
      "   TireType: Dry",
      " Tires:",
      "  LeftFront:",
      "   ColdPressure: 159 kPa",
      "...",
      "",
    ].join("\n");

    it("parses YAML that repeats a map key, keeping both sections", () => {
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      vi.mocked(mockNative.getSessionInfoStr).mockReturnValue(DUPLICATE_KEY_YAML);
      sdk.connect();

      const sessionInfo = sdk.getSessionInfo() as Record<string, any> | null;

      expect(sessionInfo?.DriverInfo.Drivers[0].CarNumber).toBe("46");
      expect(sessionInfo?.CarSetup.Tires.TireType.TireType).toBe("Dry");
      expect(sessionInfo?.CarSetup.Tires.LeftFront.ColdPressure).toBe("159 kPa");
    });

    it("warns about a repeated key once per connection", () => {
      const logger = { ...silentLogger, warn: vi.fn(), debug: vi.fn() };
      sdk = new IRacingSDK(mockNative, logger);
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      vi.mocked(mockNative.getSessionInfoStr).mockReturnValue(DUPLICATE_KEY_YAML);
      sdk.connect();
      sdk.getSessionInfo();

      const header = mockNative.getHeader();
      vi.mocked(mockNative.getHeader).mockReturnValue({ ...header!, sessionInfoUpdate: 1 });
      sdk.getSessionInfo();

      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.debug).toHaveBeenCalledWith("Repeated session info keys: CarSetup.Tires");

      sdk.disconnect();
      sdk.connect();
      sdk.getSessionInfo();

      expect(logger.warn).toHaveBeenCalledTimes(2);
    });

    const UNPARSEABLE_YAML = "WeekendInfo:\n  TrackName: Spa\n]";
    const LEGACY_YAML = "DriverInfo:\n Drivers:\n - CarIdx: 0\n   AbbrevName:  , C\n";

    /** Makes iRacing publish `yaml` as its next session-info update, and reads it. */
    function publish(yaml: string, update: number): unknown {
      vi.mocked(mockNative.getHeader).mockReturnValue({ ...mockNative.getHeader()!, sessionInfoUpdate: update });
      vi.mocked(mockNative.getSessionInfoStr).mockReturnValue(yaml);

      return sdk.getSessionInfo();
    }

    it("repairs a legacy session string, warns once per key per connection, and reports each update's health (#1916)", () => {
      const logger = { ...silentLogger, warn: vi.fn(), debug: vi.fn(), error: vi.fn() };
      sdk = new IRacingSDK(mockNative, logger);
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      sdk.connect();
      expect(sdk.getSessionInfoHealth()).toBe(HEALTHY_SESSION_INFO);

      expect(publish(LEGACY_YAML, 1)).toEqual({ DriverInfo: { Drivers: [{ CarIdx: 0, AbbrevName: ", C" }] } });
      expect(sdk.getSessionInfoHealth()).toEqual({
        repairedKeys: ["DriverInfo.Drivers[].AbbrevName"],
        failed: null,
        legacyMode: true,
      });
      expect(sdk.getUnparsedSessionInfo()).toBeNull();
      publish(LEGACY_YAML, 2);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.debug).toHaveBeenCalledWith("Repaired session info keys: DriverInfo.Drivers[].AbbrevName");

      publish("WeekendInfo:\n  TrackName: Spa", 3);
      expect(sdk.getSessionInfoHealth()).toBe(HEALTHY_SESSION_INFO);

      sdk.disconnect();
      sdk.connect();
      publish(LEGACY_YAML, 4);
      expect(logger.warn).toHaveBeenCalledTimes(2);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("starts over on a reconnect no disconnect came before, as the controller's reconnect poll makes (#1916)", () => {
      const logger = { ...silentLogger, warn: vi.fn() };
      sdk = new IRacingSDK(mockNative, logger);
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      sdk.connect();
      publish(LEGACY_YAML, 1);

      sdk.connect();
      expect(sdk.getSessionInfoHealth()).toBe(HEALTHY_SESSION_INFO);
      publish(LEGACY_YAML, 1);

      expect(logger.warn).toHaveBeenCalledTimes(2);
    });

    it("logs a failure once however its position moves, and keeps the string that failed (#1916)", () => {
      const logger = { ...silentLogger, error: vi.fn() };
      sdk = new IRacingSDK(mockNative, logger);
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      sdk.connect();

      publish(UNPARSEABLE_YAML, 1);
      expect(publish(`Extra: 1\n${UNPARSEABLE_YAML}`, 2)).toBeNull();

      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(sdk.getSessionInfoHealth()).toEqual({
        repairedKeys: [],
        failed: expect.stringMatching(/^[A-Z_]+$/),
        legacyMode: true,
      });
      expect(sdk.getUnparsedSessionInfo()).toBe(`Extra: 1\n${UNPARSEABLE_YAML}`);

      sdk.disconnect();
      expect(sdk.getSessionInfoHealth()).toBe(HEALTHY_SESSION_INFO);
      expect(sdk.getUnparsedSessionInfo()).toBeNull();
    });

    it("names a failure without the session's text when the parser's message quotes it (#1916)", () => {
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      sdk.connect();

      expect(publish("Drivers:\n - *Lampén\n", 1)).toBeNull();
      expect(sdk.getSessionInfoHealth().failed).toBe("ReferenceError");
    });

    it("parses a failed update once and logs it once, until the next update", () => {
      const logger = { ...silentLogger, error: vi.fn() };
      sdk = new IRacingSDK(mockNative, logger);
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      vi.mocked(mockNative.getSessionInfoStr).mockReturnValue(UNPARSEABLE_YAML);
      sdk.connect();

      expect(sdk.getSessionInfo()).toBe(null);
      expect(sdk.getSessionInfo()).toBe(null);
      expect(mockNative.getSessionInfoStr).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledTimes(1);

      const header = mockNative.getHeader();
      vi.mocked(mockNative.getHeader).mockReturnValue({ ...header!, sessionInfoUpdate: 1 });
      vi.mocked(mockNative.getSessionInfoStr).mockReturnValue("WeekendInfo:\n  TrackName: Spa");

      const sessionInfo = sdk.getSessionInfo();

      expect((sessionInfo?.WeekendInfo as Record<string, unknown>)?.TrackName).toBe("Spa");
      expect(mockNative.getSessionInfoStr).toHaveBeenCalledTimes(2);
    });

    it("drops the previous update's session info when the next update fails to parse", () => {
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      sdk.connect();
      expect(sdk.getSessionInfo()).not.toBe(null);

      const header = mockNative.getHeader();
      vi.mocked(mockNative.getHeader).mockReturnValue({ ...header!, sessionInfoUpdate: 1 });
      vi.mocked(mockNative.getSessionInfoStr).mockReturnValue(UNPARSEABLE_YAML);

      expect(sdk.getSessionInfo()).toBe(null);
    });

    it("retries when the native SDK returned no YAML string", () => {
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      vi.mocked(mockNative.getSessionInfoStr).mockReturnValueOnce("");
      sdk.connect();

      expect(sdk.getSessionInfo()).toBe(null);
      expect(sdk.getSessionInfo()).not.toBe(null);
      expect(mockNative.getSessionInfoStr).toHaveBeenCalledTimes(2);
    });
  });

  describe("getVarNames", () => {
    it("should return empty array when no vars", () => {
      vi.mocked(mockNative.getVarHeaderEntry).mockReturnValue(null);
      vi.mocked(mockNative.getHeader).mockReturnValue({
        ver: 1,
        status: 1,
        tickRate: 60,
        sessionInfoUpdate: 0,
        sessionInfoLen: 100,
        sessionInfoOffset: 144,
        numVars: 0,
        varHeaderOffset: 244,
        numBuf: 4,
        bufLen: 1000,
      });
      sdk.connect();

      expect(sdk.getVarNames()).toEqual([]);
    });

    it("should return var names after connect", () => {
      vi.mocked(mockNative.getHeader).mockReturnValue({
        ver: 1,
        status: 1,
        tickRate: 60,
        sessionInfoUpdate: 0,
        sessionInfoLen: 100,
        sessionInfoOffset: 144,
        numVars: 2,
        varHeaderOffset: 244,
        numBuf: 4,
        bufLen: 1000,
      });
      vi.mocked(mockNative.getVarHeaderEntry)
        .mockReturnValueOnce({
          type: VarType.Float,
          offset: 0,
          count: 1,
          countAsTime: false,
          name: "Speed",
          desc: "Speed",
          unit: "m/s",
        })
        .mockReturnValueOnce({
          type: VarType.Int,
          offset: 4,
          count: 1,
          countAsTime: false,
          name: "Gear",
          desc: "Gear",
          unit: "",
        })
        .mockReturnValue(null);

      sdk.connect();

      expect(sdk.getVarNames()).toEqual(["Speed", "Gear"]);
    });
  });
});
