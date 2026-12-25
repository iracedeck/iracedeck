import { describe, expect, it, vi } from "vitest";

import {
  createFuelHistorySeed,
  FUEL_LAPS_UNAVAILABLE,
  type FuelHistoryIdentity,
  type FuelLapsLoader,
  loadFuelHistorySeed,
  noteRecordedFuelLap,
} from "./fuel-history-seed.js";
import type { FuelHistoryLap } from "./fuel-history.js";
import { LOAD_RETRY_MAX_MS, LOAD_RETRY_MS } from "./load-retry.js";

const T0 = Date.parse("2026-12-25T12:00:00.000Z");

function identity(carId = 67, trackId = 324): FuelHistoryIdentity {
  return {
    track: {
      sim: "iracing",
      trackId,
      trackName: "tsukuba 2kfull",
      trackConfigName: "",
      trackLength: "2.03 km",
      trackLengthM: 2030,
      trackVersion: null,
    },
    car: { carId, carPath: "mx5 mx52016" },
  };
}

function lap(number: number, endedAt: number): FuelHistoryLap {
  return {
    subSessionId: 1,
    sessionNum: 0,
    lap: number,
    endedAt: new Date(endedAt).toISOString(),
    sessionKind: "practice",
    fuelUsed: 1.2,
    lapTime: 65,
  };
}

describe("loadFuelHistorySeed", () => {
  it("asks once per car and track", () => {
    const loader = vi.fn<FuelLapsLoader>(() => [lap(1, T0 - 1)]);
    const seed = createFuelHistorySeed();

    expect(loadFuelHistorySeed(seed, null, loader, T0)).toEqual({ kind: "kept" });
    expect(loadFuelHistorySeed(seed, identity(), loader, T0)).toEqual({ kind: "loaded", laps: [lap(1, T0 - 1)] });
    // The same car and track read again from new session info.
    expect(loadFuelHistorySeed(seed, identity(), loader, T0 + 1)).toEqual({ kind: "kept" });
    expect(loadFuelHistorySeed(seed, null, loader, T0 + 1)).toEqual({ kind: "kept" });
    expect(loader).toHaveBeenCalledTimes(1);

    expect(loadFuelHistorySeed(seed, identity(68), loader, T0 + 2).kind).toBe("loaded");
    expect(loadFuelHistorySeed(seed, identity(68, 326), loader, T0 + 3).kind).toBe("loaded");
    expect(loader).toHaveBeenCalledTimes(3);
  });

  it("loads nothing without a loader or a stored lap", () => {
    expect(loadFuelHistorySeed(createFuelHistorySeed(), identity(), null, T0)).toEqual({ kind: "loaded", laps: [] });
    expect(loadFuelHistorySeed(createFuelHistorySeed(), identity(), () => null, T0)).toEqual({
      kind: "loaded",
      laps: [],
    });
  });

  it("does not ask a loader that threw again", () => {
    const error = new Error("boom");
    const loader = vi.fn<FuelLapsLoader>(() => {
      throw error;
    });
    const seed = createFuelHistorySeed();

    expect(loadFuelHistorySeed(seed, identity(), loader, T0)).toEqual({ kind: "threw", error });
    expect(loadFuelHistorySeed(seed, identity(), loader, T0 + LOAD_RETRY_MAX_MS)).toEqual({ kind: "kept" });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("asks again on a back-off while the laps cannot be read, then leaves out what was recorded meanwhile", () => {
    let answer: ReturnType<FuelLapsLoader> = FUEL_LAPS_UNAVAILABLE;
    const seed = createFuelHistorySeed();
    const ask = (now: number) => loadFuelHistorySeed(seed, identity(), () => answer, now);

    expect(ask(T0)).toEqual({ kind: "unavailable", attempt: 1, retryInMs: LOAD_RETRY_MS });
    expect(ask(T0 + LOAD_RETRY_MS - 1)).toEqual({ kind: "kept" });
    expect(ask(T0 + LOAD_RETRY_MS)).toEqual({ kind: "unavailable", attempt: 2, retryInMs: 2 * LOAD_RETRY_MS });

    // The store's answer holds the lap this process recorded since, which the buffer has already.
    noteRecordedFuelLap(seed, lap(2, T0 + 6_000));
    answer = [lap(1, T0 - 65_000), lap(2, T0 + 6_000)];

    expect(ask(T0 + 3 * LOAD_RETRY_MS)).toEqual({ kind: "loaded", laps: [lap(1, T0 - 65_000)] });
    expect(ask(T0 + 100 * LOAD_RETRY_MS)).toEqual({ kind: "kept" });
  });

  it("takes a track's changed name or length without asking again", () => {
    const seed = createFuelHistorySeed();
    const loader = vi.fn<FuelLapsLoader>(() => null);
    const renamed = { ...identity(), track: { ...identity().track, trackName: "tsukuba new" } };

    loadFuelHistorySeed(seed, identity(), loader, T0);

    expect(loadFuelHistorySeed(seed, renamed, loader, T0 + 1)).toEqual({ kind: "kept" });
    expect(seed.identity).toBe(renamed);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("keeps every other stored lap when the clock was set back while a retry waited", () => {
    const seed = createFuelHistorySeed();
    const back = T0 - 3_600_000;
    const mine = lap(3, back + 1_000);
    const answers: ReturnType<FuelLapsLoader>[] = [FUEL_LAPS_UNAVAILABLE, [lap(1, T0 - 1_800_000), mine]];
    const loader: FuelLapsLoader = () => answers.shift()!;

    loadFuelHistorySeed(seed, identity(), loader, T0);
    noteRecordedFuelLap(seed, mine);

    expect(loadFuelHistorySeed(seed, identity(), loader, back + 2_000)).toMatchObject({ laps: [{ lap: 1 }] });
  });

  it("starts the back-off over for another car", () => {
    const seed = createFuelHistorySeed();
    const loader: FuelLapsLoader = () => FUEL_LAPS_UNAVAILABLE;

    loadFuelHistorySeed(seed, identity(), loader, T0);
    loadFuelHistorySeed(seed, identity(), loader, T0 + LOAD_RETRY_MS);

    expect(loadFuelHistorySeed(seed, identity(68), loader, T0 + LOAD_RETRY_MS + 1)).toMatchObject({ attempt: 1 });
  });
});
