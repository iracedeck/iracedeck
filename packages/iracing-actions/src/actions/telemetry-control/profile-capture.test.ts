import type { ProfileCaptureStatus } from "@iracedeck/diagnostics";
import type { ILogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PROFILE_CAPTURE_RESULT_MS, ProfileCaptureKeys } from "./profile-capture.js";

/** The plugin's one capture service, which the settings window starts too. */
const service = vi.hoisted(() => {
  const listeners = new Set<(status: ProfileCaptureStatus) => void>();
  let current: ProfileCaptureStatus = { state: "idle" };

  return {
    isThere: true,
    listeners,
    publish(status: ProfileCaptureStatus) {
      current = status;

      for (const listener of [...listeners]) listener(status);
    },
    status: () => current,
    onStatus(listener: (status: ProfileCaptureStatus) => void) {
      listeners.add(listener);

      return () => void listeners.delete(listener);
    },
    capture: vi.fn(),
  };
});

vi.mock("@iracedeck/diagnostics", () => ({
  isCpuProfileCaptureInitialized: () => service.isThere,
  getCpuProfileCapture: () => service,
}));

const logger = { info: vi.fn(), warn: vi.fn() };
const shown = new Map<string, string | undefined>();

let keys: ProfileCaptureKeys;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  shown.clear();
  service.isThere = true;
  service.listeners.clear();
  service.publish({ state: "idle" });
  service.capture.mockReset().mockImplementation(async () => {
    if (service.status().state === "capturing") return { ok: false, reason: "already running", busy: true };

    service.publish({ state: "capturing", startedAt: Date.now(), durationMs: 30_000 });

    return new Promise<never>(() => {});
  });
  logger.info.mockReset();
  logger.warn.mockReset();
  keys = new ProfileCaptureKeys({
    logger: logger as unknown as ILogger,
    show: (contextId, title) => void shown.set(contextId, title),
  });
});

afterEach(() => vi.useRealTimers());

describe("ProfileCaptureKeys", () => {
  it("leaves a key its own title until a capture runs, and then counts down once a second", () => {
    keys.follow("k1");
    expect(shown).toEqual(new Map([["k1", undefined]]));

    keys.start();
    expect(shown.get("k1")).toBe("PROFILING\n30 s");

    vi.advanceTimersByTime(5000);
    expect(shown.get("k1")).toBe("PROFILING\n25 s");
  });

  it("never counts below zero while the file is being written", () => {
    keys.follow("k1");
    keys.start();
    vi.advanceTimersByTime(34_000);

    expect(shown.get("k1")).toBe("PROFILING\n0 s");
  });

  it.each<[string, ProfileCaptureStatus]>([
    ["SAVED", { state: "saved", startedAt: 1_000_000, file: "cpu-x.cpuprofile" }],
    ["FAILED", { state: "failed", startedAt: 1_000_000, reason: "disk full" }],
  ])("says %s for a moment, and then the key has its own title again", (title, outcome) => {
    keys.follow("k1");
    keys.start();
    vi.advanceTimersByTime(30_000);
    service.publish(outcome);

    vi.advanceTimersByTime(PROFILE_CAPTURE_RESULT_MS - 1);
    expect(shown.get("k1")).toBe(title);

    vi.advanceTimersByTime(1);
    expect(shown.get("k1")).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows a capture the settings window started, and a press during it starts no second one", async () => {
    keys.follow("k1");
    void service.capture();
    vi.advanceTimersByTime(10_000);
    keys.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(shown.get("k1")).toBe("PROFILING\n20 s");
    expect(logger.info).toHaveBeenCalledWith("CPU profile capture already running");
  });

  it("shows a capture that runs already on a key that appears, and no older outcome", () => {
    service.publish({ state: "saved", startedAt: 1, file: "old.cpuprofile" });
    keys.follow("k1");
    expect(shown.get("k1")).toBeUndefined();
    keys.leave("k1");

    service.publish({ state: "capturing", startedAt: 1_000_000 - 12_000, durationMs: 30_000 });
    keys.follow("k1");
    keys.follow("k2");
    expect([shown.get("k1"), shown.get("k2")]).toEqual(["PROFILING\n18 s", "PROFILING\n18 s"]);
  });

  it("stops its timer and stops listening with the last key", () => {
    keys.follow("k1");
    keys.follow("k2");
    keys.start();
    keys.leave("k1");
    expect(vi.getTimerCount()).toBe(1);

    keys.leave("k2");
    expect(vi.getTimerCount()).toBe(0);
    expect(service.listeners.size).toBe(0);
  });

  it("warns instead of throwing in a plugin that has no capture", () => {
    service.isThere = false;
    keys.follow("k1");
    keys.start();

    expect(service.capture).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith("CPU profile capture is not available in this plugin");
  });
});
