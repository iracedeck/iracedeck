import { describe, expect, it } from "vitest";

import type { NativeAddonStatuses } from "./native-addons.js";
import { classifyNativeLoadFailure } from "./native-load-cause.js";
import {
  applySimulatedNativeBlock,
  isPreReleaseVersion,
  SIMULATE_NATIVE_BLOCK_ENV,
  SIMULATED_BLOCK_ERROR,
  simulatedNativeBlockLine,
} from "./simulated-native-block.js";

/** The names the switch is written with: the sim's is its own. */
const NAMES = { sim: "fakesim", audio: "audio", rasterizer: "rasterizer" } as const;

const REAL: NativeAddonStatuses = {
  sim: { kind: "native" },
  audio: { kind: "native" },
  rasterizer: { kind: "native" },
};

const BLOCKED = { kind: "load-failed", error: SIMULATED_BLOCK_ERROR } as const;

const DEV = "3.11.0-dev.0";

describe("isPreReleaseVersion (#1694)", () => {
  it.each([
    ["3.11.0-dev.0", true],
    ["3.11.0-rc.1", true],
    ["3.11.0", false],
    // Build metadata is no pre-release, whatever it holds.
    ["3.11.0+win-1", false],
    ["3.11.0-dev.0+win-1", true],
    ["v3.11.0", false],
    ["3.11.0.0", false],
    ["", false],
    ["-", false],
    ["placeholder-version", false],
  ])("reads %s as %s", (version, expected) => {
    expect(isPreReleaseVersion(version)).toBe(expected);
  });
});

describe("applySimulatedNativeBlock (#1694)", () => {
  it.each(["3.11.0-dev.0", "3.11.0-rc.1"])("is honoured in %s", (version) => {
    expect(applySimulatedNativeBlock(NAMES, REAL, "fakesim", version)).toEqual({
      statuses: { ...REAL, sim: BLOCKED },
      simulated: ["sim"],
    });
  });

  it("is ignored completely in a release version, whatever it names", () => {
    const result = applySimulatedNativeBlock(NAMES, REAL, "fakesim,audio,rasterizer", "3.11.0");

    expect(result.simulated).toEqual([]);
    expect(result.statuses).toBe(REAL);
  });

  it.each([
    ["fakesim", { ...REAL, sim: BLOCKED }],
    ["audio", { ...REAL, audio: BLOCKED }],
    ["rasterizer", { ...REAL, rasterizer: BLOCKED }],
    ["fakesim,audio,rasterizer", { sim: BLOCKED, audio: BLOCKED, rasterizer: BLOCKED }],
  ])("blocks exactly %s", (value, statuses) => {
    expect(applySimulatedNativeBlock(NAMES, REAL, value, DEV).statuses).toEqual(statuses);
  });

  it("ignores case and whitespace, lists each component once and in order", () => {
    expect(applySimulatedNativeBlock(NAMES, REAL, "  RASTERIZER , FakeSim,fakesim ", DEV).simulated).toEqual([
      "sim",
      "rasterizer",
    ]);
  });

  it("ignores an unknown token beside a known one, and simulates nothing for only unknown ones", () => {
    expect(applySimulatedNativeBlock(NAMES, REAL, "radar,audio", DEV).simulated).toEqual(["audio"]);

    const none = applySimulatedNativeBlock(NAMES, REAL, "radar, ,", DEV);
    expect(none.simulated).toEqual([]);
    expect(none.statuses).toBe(REAL);
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["blank", "   "],
  ])("simulates nothing when %s", (_name, value) => {
    const result = applySimulatedNativeBlock(NAMES, REAL, value, DEV);

    expect(result.simulated).toEqual([]);
    expect(result.statuses).toBe(REAL);
  });

  it("replaces a mock, but leaves a disabled rasterizer alone", () => {
    const statuses: NativeAddonStatuses = {
      sim: { kind: "native" },
      audio: { kind: "mock", reason: "platform" },
      rasterizer: { kind: "disabled" },
    };

    expect(applySimulatedNativeBlock(NAMES, statuses, "fakesim,audio,rasterizer", DEV)).toEqual({
      statuses: { sim: BLOCKED, audio: BLOCKED, rasterizer: { kind: "disabled" } },
      simulated: ["sim", "audio"],
    });
  });

  // A variable left set must never hide why a component really failed.
  it("never replaces a real failure, and simulates the others", () => {
    const statuses: NativeAddonStatuses = { ...REAL, sim: { kind: "load-failed", error: "real" } };

    expect(applySimulatedNativeBlock(NAMES, statuses, "fakesim,audio", DEV)).toEqual({
      statuses: { ...statuses, audio: BLOCKED },
      simulated: ["audio"],
    });
    expect(applySimulatedNativeBlock(NAMES, statuses, "fakesim", DEV)).toEqual({ statuses, simulated: [] });
  });

  it("never touches the statuses it was handed", () => {
    const real = { ...REAL };

    applySimulatedNativeBlock(NAMES, real, "fakesim", DEV);

    expect(real).toEqual(REAL);
  });

  // The simulated error must take the real classifier's application-control path, from the text alone.
  it("reports an error the text classifier reads as application control", () => {
    expect(classifyNativeLoadFailure(SIMULATED_BLOCK_ERROR, undefined)).toBe("application-control");
  });
});

describe("simulatedNativeBlockLine (#1694)", () => {
  it("names the variable and the simulated components, and says which lines are not real", () => {
    expect(simulatedNativeBlockLine(NAMES, ["sim", "rasterizer"])).toBe(
      `${SIMULATE_NATIVE_BLOCK_ENV} is set in this pre-release build: simulating a Windows application control block of fakesim, rasterizer; only the lines below marked [simulated] are not real`,
    );
  });
});
