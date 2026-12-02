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

const REAL: NativeAddonStatuses = {
  iracing: { kind: "native" },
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
    expect(applySimulatedNativeBlock(REAL, "iracing", version)).toEqual({
      statuses: { ...REAL, iracing: BLOCKED },
      simulated: ["iracing"],
    });
  });

  it("is ignored completely in a release version, whatever it names", () => {
    const result = applySimulatedNativeBlock(REAL, "iracing,audio,rasterizer", "3.11.0");

    expect(result.simulated).toEqual([]);
    expect(result.statuses).toBe(REAL);
  });

  it.each([
    ["iracing", { ...REAL, iracing: BLOCKED }],
    ["audio", { ...REAL, audio: BLOCKED }],
    ["rasterizer", { ...REAL, rasterizer: BLOCKED }],
    ["iracing,audio,rasterizer", { iracing: BLOCKED, audio: BLOCKED, rasterizer: BLOCKED }],
  ])("blocks exactly %s", (value, statuses) => {
    expect(applySimulatedNativeBlock(REAL, value, DEV).statuses).toEqual(statuses);
  });

  it("ignores case and whitespace, lists each component once and in order", () => {
    expect(applySimulatedNativeBlock(REAL, "  RASTERIZER , Iracing,iracing ", DEV).simulated).toEqual([
      "iracing",
      "rasterizer",
    ]);
  });

  it("ignores an unknown token beside a known one, and simulates nothing for only unknown ones", () => {
    expect(applySimulatedNativeBlock(REAL, "radar,audio", DEV).simulated).toEqual(["audio"]);

    const none = applySimulatedNativeBlock(REAL, "radar, ,", DEV);
    expect(none.simulated).toEqual([]);
    expect(none.statuses).toBe(REAL);
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["blank", "   "],
  ])("simulates nothing when %s", (_name, value) => {
    const result = applySimulatedNativeBlock(REAL, value, DEV);

    expect(result.simulated).toEqual([]);
    expect(result.statuses).toBe(REAL);
  });

  it("replaces a mock, but leaves a disabled rasterizer alone", () => {
    const statuses: NativeAddonStatuses = {
      iracing: { kind: "native" },
      audio: { kind: "mock", reason: "platform" },
      rasterizer: { kind: "disabled" },
    };

    expect(applySimulatedNativeBlock(statuses, "iracing,audio,rasterizer", DEV)).toEqual({
      statuses: { iracing: BLOCKED, audio: BLOCKED, rasterizer: { kind: "disabled" } },
      simulated: ["iracing", "audio"],
    });
  });

  // A variable left set must never hide why a component really failed.
  it("never replaces a real failure, and simulates the others", () => {
    const statuses: NativeAddonStatuses = { ...REAL, iracing: { kind: "load-failed", error: "real" } };

    expect(applySimulatedNativeBlock(statuses, "iracing,audio", DEV)).toEqual({
      statuses: { ...statuses, audio: BLOCKED },
      simulated: ["audio"],
    });
    expect(applySimulatedNativeBlock(statuses, "iracing", DEV)).toEqual({ statuses, simulated: [] });
  });

  it("never touches the statuses it was handed", () => {
    const real = { ...REAL };

    applySimulatedNativeBlock(real, "iracing", DEV);

    expect(real).toEqual(REAL);
  });

  // The simulated error must take the real classifier's application-control path, from the text alone.
  it("reports an error the text classifier reads as application control", () => {
    expect(classifyNativeLoadFailure(SIMULATED_BLOCK_ERROR, undefined)).toBe("application-control");
  });
});

describe("simulatedNativeBlockLine (#1694)", () => {
  it("names the variable and the simulated components, and says which lines are not real", () => {
    expect(simulatedNativeBlockLine(["iracing", "rasterizer"])).toBe(
      `${SIMULATE_NATIVE_BLOCK_ENV} is set in this pre-release build: simulating a Windows application control block of iracing, rasterizer; only the lines below marked [simulated] are not real`,
    );
  });
});
