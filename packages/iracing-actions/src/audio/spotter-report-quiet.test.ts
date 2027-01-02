import { beforeEach, describe, expect, it, vi } from "vitest";

import { keepQuietForDamageReport } from "./spotter-report-quiet.js";

const mocks = vi.hoisted(() => ({
  openDamageReportQuiet: vi.fn(),
  initialized: true,
  settings: { raceEngineerQuietOnDamageReport: true },
}));

vi.mock("@iracedeck/audio-scenarios", () => ({
  isAudioScenariosInitialized: () => mocks.initialized,
  getScenarioEngine: () => {
    if (!mocks.initialized) throw new Error("not initialized");

    return "engine";
  },
}));
vi.mock("@iracedeck/audio-scenarios/pit-crew", () => ({ openDamageReportQuiet: mocks.openDamageReportQuiet }));
vi.mock("@iracedeck/settings", () => ({ getGlobalSettings: () => mocks.settings }));

describe("keepQuietForDamageReport (issue #1996)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.initialized = true;
    mocks.settings = { raceEngineerQuietOnDamageReport: true };
  });

  it("keeps the engine quiet for the report", () => {
    keepQuietForDamageReport();

    expect(mocks.openDamageReportQuiet.mock.calls).toEqual([["engine"]]);
  });

  it("does nothing with the setting off", () => {
    mocks.settings = { raceEngineerQuietOnDamageReport: false };
    keepQuietForDamageReport();

    expect(mocks.openDamageReportQuiet).not.toHaveBeenCalled();
  });

  it("does nothing before the engine is up", () => {
    mocks.initialized = false;

    expect(() => keepQuietForDamageReport()).not.toThrow();
    expect(mocks.openDamageReportQuiet).not.toHaveBeenCalled();
  });
});
