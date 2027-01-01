import { beforeEach, describe, expect, it, vi } from "vitest";

import { keepQuietForDamageReport } from "./spotter-report-quiet.js";

const mocks = vi.hoisted(() => ({
  openQuietWindow: vi.fn(),
  initialized: true,
  settings: { raceEngineerQuietOnDamageReport: true },
}));

vi.mock("@iracedeck/audio-scenarios", () => ({
  SPOTTER_REPORT_QUIET_MS: 5000,
  isAudioScenariosInitialized: () => mocks.initialized,
  getScenarioEngine: () => {
    if (!mocks.initialized) throw new Error("not initialized");

    return { openQuietWindow: mocks.openQuietWindow };
  },
}));
vi.mock("@iracedeck/audio-service", () => ({ AudioBus: { Voice: "voice" } }));
vi.mock("@iracedeck/settings", () => ({ getGlobalSettings: () => mocks.settings }));

describe("keepQuietForDamageReport (issue #1996)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.initialized = true;
    mocks.settings = { raceEngineerQuietOnDamageReport: true };
  });

  it("opens a quiet window on the voice bus", () => {
    keepQuietForDamageReport();

    expect(mocks.openQuietWindow.mock.calls).toEqual([["voice", 5000]]);
  });

  it("does nothing with the setting off", () => {
    mocks.settings = { raceEngineerQuietOnDamageReport: false };
    keepQuietForDamageReport();

    expect(mocks.openQuietWindow).not.toHaveBeenCalled();
  });

  it("does nothing before the engine is up", () => {
    mocks.initialized = false;

    expect(() => keepQuietForDamageReport()).not.toThrow();
    expect(mocks.openQuietWindow).not.toHaveBeenCalled();
  });
});
