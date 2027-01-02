import { silentLogger } from "@iracedeck/logger";
import { callLog, implement, resetRecorder } from "@iracedeck/plugin-runtime/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { iracingRaceEngineer } from "./race-engineer.js";

vi.mock("@iracedeck/race-engineer-wiring", async () =>
  (await import("./test-support/module-mocks.js")).raceEngineerWiringMock(),
);
vi.mock("./actions.js", async () => (await import("./test-support/module-mocks.js")).actionsMock());

describe("iracingRaceEngineer (#2293)", () => {
  beforeEach(() => resetRecorder());

  it("applies the radar's volume, its channel and then the engineer's", () => {
    iracingRaceEngineer.applyAudioState();

    expect(callLog).toEqual(["applyRadarVolume", "applyRadarEnabled", "applyRaceEngineerAudio"]);
  });

  it("reports itself in the snapshot as not started before there is a scenario engine", () => {
    const { read, headline } = iracingRaceEngineer.stateSection;
    const state = read();

    expect(state).toEqual({ initialized: false });
    expect(headline?.(state)).toEqual([["Race Engineer", "not initialized"]]);
  });

  it("plays a preview it knows and ignores any other kind", () => {
    implement("isAudioPreviewKind", (kind) => kind === "radar");

    iracingRaceEngineer.runPreview("nonsense", silentLogger);
    expect(callLog).not.toContain("runAudioPreview");

    iracingRaceEngineer.runPreview("radar", silentLogger);
    expect(callLog).toContain("runAudioPreview");
  });
});
