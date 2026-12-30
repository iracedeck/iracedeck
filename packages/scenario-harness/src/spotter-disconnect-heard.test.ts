/**
 * What the spotter is HEARD to say when the sim goes away with a car alongside
 * (issue #1890): nothing. The translator's teardown publishes
 * `radar.changed → clear`, which used to be announced as a live "Clear.".
 *
 * This runs where the mock controller, the translator and the scenario engine
 * meet (`heard-rig.test-util.ts`), because the silence rests on the order
 * between them: the telemetry is dropped before the teardown is published.
 */
import { CarLeftRight, TrkLoc } from "@iracedeck/iracing-sdk";
import { describe, expect, it, vi } from "vitest";

import { useHeardRig } from "./heard-rig.test-util.js";
import { SCENARIO_SHORTCUTS } from "./scenario-shortcuts.js";

const CLEAR = "spotter/clear";

/** Racing off pit road, with `CarLeftRight` as given. */
const alongside = (carLeftRight: CarLeftRight) => ({
  patch: {
    IsOnTrack: true,
    OnPitRoad: false,
    PlayerTrackSurface: TrkLoc.OnTrack,
    Speed: 40,
    CarLeftRight: carLeftRight,
  },
  tick: true,
  holdMs: 1000,
});

describe("what the spotter is heard to say when the sim disconnects (issue #1890)", () => {
  const { boot, apply, heard, connectSim } = useHeardRig([]);

  it("says nothing more once iRacing is gone", () => {
    boot("race");
    apply([alongside(CarLeftRight.CarLeft)]);
    expect(heard()).toContain("spotter/car-left");
    const spokenAt = heard().length;

    connectSim(false);
    vi.advanceTimersByTime(10_000);

    expect(heard()).toHaveLength(spokenAt);
  });

  it("control: a real clear on track still says 'Clear.'", () => {
    boot("race");
    apply([alongside(CarLeftRight.CarLeft)]);

    apply([alongside(CarLeftRight.Clear)]);
    vi.advanceTimersByTime(10_000);

    expect(heard()).toContain(CLEAR);
  });

  it("every Radar button asks for a connected mock SDK, since the spotter is silent without one", () => {
    const radar = SCENARIO_SHORTCUTS.filter((shortcut) => shortcut.category === "Radar");

    expect(radar.length).toBeGreaterThan(0);

    for (const { id, requires } of radar) expect(requires, id).toEqual(["sdk-connected"]);
  });
});
