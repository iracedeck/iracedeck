import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { beforeEach, describe, expect, it } from "vitest";

import { type CarPitPlaceState, createCarPitPlaceState } from "../state.js";
import { createTickStepBoundary, TickSteps } from "../tick-steps.js";
import { type CarPitPlaceTick, enteredPitLane, lastSeenPitPlace, stepCarPitPlaces } from "./car-pit-place.js";

/** One tick's telemetry: only the surface array, which is all the tracker reads. */
function tick(surfaces: readonly unknown[] | undefined): TelemetryData {
  return { CarIdxTrackSurface: surfaces } as unknown as TelemetryData;
}

const { OnTrack, OffTrack, AproachingPits, InPitStall, NotInWorld } = TrkLoc;

describe("stepCarPitPlaces (#1926)", () => {
  let slice: CarPitPlaceState;

  /** Seeds the tracker on `surfaces`, asserting the seed tick hands on nothing. */
  function seed(surfaces: readonly unknown[]): void {
    expect(stepCarPitPlaces(slice, tick(surfaces))).toBeNull();
  }

  /** A tick after the seed: the view, which must be there. */
  function step(surfaces: readonly unknown[]): CarPitPlaceTick {
    const view = stepCarPitPlaces(slice, tick(surfaces));

    expect(view).not.toBeNull();

    return view!;
  }

  beforeEach(() => {
    slice = createCarPitPlaceState();
  });

  it("seeds on its first tick and returns null, then returns the view", () => {
    expect(stepCarPitPlaces(slice, tick([OnTrack, AproachingPits]))).toBeNull();
    expect(slice.seeded).toBe(true);
    expect(slice.places).toEqual(["circuit", "pitLane"]);

    const view = step([OnTrack, AproachingPits]);

    expect(view.previous).toEqual(["circuit", "pitLane"]);
    expect(view.current).toEqual(["circuit", "pitLane"]);
  });

  it("reads no edge off the seed tick, though a car is already in the pit lane there", () => {
    seed([OnTrack, AproachingPits]);

    expect(enteredPitLane(step([OnTrack, AproachingPits]), 1)).toBe(false);
  });

  it("maps each surface to its place, and NotInWorld and an unreadable value to null", () => {
    seed([OnTrack, OnTrack, OnTrack, OnTrack, OnTrack, OnTrack, OnTrack]);

    const view = step([OnTrack, OffTrack, AproachingPits, InPitStall, NotInWorld, undefined, 42]);

    expect(view.current).toEqual(["circuit", "circuit", "pitLane", "stall", null, null, null]);
  });

  it("leaves previous at the last in-world place through a NotInWorld tick, which lastSeenPitPlace reports", () => {
    seed([OnTrack, OnTrack]);
    step([OnTrack, AproachingPits]);

    const blink = step([OnTrack, NotInWorld]);

    expect(blink.current[1]).toBeNull();
    expect(blink.previous[1]).toBe("pitLane");
    expect(lastSeenPitPlace(blink, 1)).toBe("pitLane");

    // A second blinking tick still holds it.
    const again = step([OnTrack, NotInWorld]);

    expect(again.previous[1]).toBe("pitLane");
    expect(lastSeenPitPlace(again, 1)).toBe("pitLane");
    expect(lastSeenPitPlace(again, 0)).toBe("circuit");
  });

  it("reads null for a car never seen in the world since the seed", () => {
    seed([OnTrack, NotInWorld]);

    const view = step([OnTrack, NotInWorld]);

    expect(view.previous[1]).toBeNull();
    expect(lastSeenPitPlace(view, 1)).toBeNull();
  });

  it("reads an unreadable surface as null now and clears previous on the next tick", () => {
    seed([OnTrack, AproachingPits]);

    const unreadable = step([OnTrack, undefined]);

    expect(unreadable.current[1]).toBeNull();
    expect(unreadable.previous[1]).toBe("pitLane");

    const after = step([OnTrack, AproachingPits]);

    expect(after.previous[1]).toBeNull();
  });

  it("returns null without the surface array and leaves the baseline, so the edge is seen on the next tick", () => {
    seed([OnTrack, OnTrack]);

    expect(stepCarPitPlaces(slice, tick(undefined))).toBeNull();
    expect(slice.places).toEqual(["circuit", "circuit"]);
    expect(enteredPitLane(step([OnTrack, AproachingPits]), 1)).toBe(true);
  });

  it("stays unseeded on a tick without the surface array", () => {
    expect(stepCarPitPlaces(slice, tick(undefined))).toBeNull();
    expect(slice.seeded).toBe(false);
  });

  it("sizes the view to this tick's array when the field grows or shrinks", () => {
    seed([OnTrack]);

    const grown = step([OnTrack, AproachingPits]);

    expect(grown.previous).toEqual(["circuit", null]);
    expect(enteredPitLane(grown, 1)).toBe(false);

    const shrunk = step([OnTrack]);

    expect(shrunk.previous).toEqual(["circuit"]);
    expect(shrunk.current).toEqual(["circuit"]);
  });

  it("hands on a view the next tick does not rewrite", () => {
    seed([OnTrack]);

    const first = step([AproachingPits]);

    step([InPitStall]);

    expect(first.previous).toEqual(["circuit"]);
    expect(first.current).toEqual(["pitLane"]);
  });

  describe("a throw", () => {
    /** Surfaces whose read of `carIdx` throws while `fault.on`. */
    function faulty(values: number[], carIdx: number, fault: { on: boolean }): number[] {
      const surfaces = values.slice();

      Object.defineProperty(surfaces, carIdx, {
        get: () => {
          if (fault.on) throw new Error("odd surface row");

          return values[carIdx];
        },
      });

      return surfaces;
    }

    it("hands on null through the translator's fallback and leaves the baseline, so the next tick sees the edge", () => {
      const steps = new TickSteps({
        boundary: createTickStepBoundary({ logger: silentLogger, now: () => 0 }),
        prefix: "translator:",
      });
      const fault = { on: true };

      seed([OnTrack, OnTrack]);

      const thrown = steps.fallbackValue("stepCarPitPlaces", null, () =>
        stepCarPitPlaces(slice, tick(faulty([OnTrack, AproachingPits], 1, fault))),
      );

      expect(thrown).toBeNull();
      expect(slice.places).toEqual(["circuit", "circuit"]);

      fault.on = false;

      expect(enteredPitLane(step([OnTrack, AproachingPits]), 1)).toBe(true);
    });

    it("in one car's read costs that car only under the translator's unit runner, whose baseline it keeps", () => {
      const steps = new TickSteps({
        boundary: createTickStepBoundary({ logger: silentLogger, now: () => 0 }),
        prefix: "translator:",
      });
      const fault = { on: true };

      seed([OnTrack, OnTrack, AproachingPits]);

      const view = steps.fallbackValue("stepCarPitPlaces", null, () =>
        stepCarPitPlaces(slice, tick(faulty([AproachingPits, AproachingPits, OnTrack], 1, fault)), steps.runUnit),
      );

      // The other cars are read and advanced: car 0's entry is seen this tick.
      expect(view).not.toBeNull();
      expect(view!.current).toEqual(["pitLane", null, "circuit"]);
      expect(enteredPitLane(view!, 0)).toBe(true);
      expect(enteredPitLane(view!, 1)).toBe(false);
      // The failed car keeps its baseline, so its entry is seen on the next tick.
      expect(slice.places).toEqual(["pitLane", "circuit", "circuit"]);

      fault.on = false;

      const next = step([AproachingPits, AproachingPits, OnTrack]);

      expect(enteredPitLane(next, 1)).toBe(true);
      expect(enteredPitLane(next, 0)).toBe(false);
    });

    it("on the seed tick leaves the tracker unseeded", () => {
      expect(() => stepCarPitPlaces(slice, tick(faulty([OnTrack, OnTrack], 0, { on: true })))).toThrow(
        "odd surface row",
      );
      expect(slice.seeded).toBe(false);
    });
  });

  it("re-seeds after the replay wipe's fresh slice, reading no edge across the glance", () => {
    seed([OnTrack, OnTrack]);
    step([OnTrack, OnTrack]);

    // The replay wipe recreates the slice (it is not in `preservedAcrossReplay`).
    slice = createCarPitPlaceState();

    expect(stepCarPitPlaces(slice, tick([OnTrack, AproachingPits]))).toBeNull();
    expect(enteredPitLane(step([OnTrack, AproachingPits]), 1)).toBe(false);
  });
});

describe("enteredPitLane (#1926)", () => {
  const view = (previous: CarPitPlaceTick["previous"], current: CarPitPlaceTick["current"]): CarPitPlaceTick => ({
    previous,
    current,
  });

  it("is true for circuit → pit lane only", () => {
    expect(enteredPitLane(view(["circuit"], ["pitLane"]), 0)).toBe(true);
  });

  it("is false for stall → pit lane, the drive out (#1212)", () => {
    expect(enteredPitLane(view(["stall"], ["pitLane"]), 0)).toBe(false);
  });

  it("is false for a car placed in its stall, and for circuit → stall", () => {
    expect(enteredPitLane(view([null], ["stall"]), 0)).toBe(false);
    expect(enteredPitLane(view(["circuit"], ["stall"]), 0)).toBe(false);
  });

  it("is false for a car whose last place is unknown, and for one staying in the pit lane", () => {
    expect(enteredPitLane(view([null], ["pitLane"]), 0)).toBe(false);
    expect(enteredPitLane(view(["pitLane"], ["pitLane"]), 0)).toBe(false);
  });

  it("is false out of the world and past the array", () => {
    expect(enteredPitLane(view(["circuit"], [null]), 0)).toBe(false);
    expect(enteredPitLane(view(["circuit"], ["pitLane"]), 5)).toBe(false);
  });

  it("reads a car that blinked out on the way in through the tracker: circuit, NotInWorld, pit lane", () => {
    const slice = createCarPitPlaceState();

    stepCarPitPlaces(slice, tick([OnTrack]));
    stepCarPitPlaces(slice, tick([NotInWorld]));

    expect(enteredPitLane(stepCarPitPlaces(slice, tick([AproachingPits]))!, 0)).toBe(true);
  });

  it("never reads a towed car's drive out as an entry: circuit, NotInWorld, stall, pit lane", () => {
    const slice = createCarPitPlaceState();
    const seen: boolean[] = [];

    stepCarPitPlaces(slice, tick([OnTrack]));

    for (const surface of [NotInWorld, InPitStall, AproachingPits, OnTrack]) {
      seen.push(enteredPitLane(stepCarPitPlaces(slice, tick([surface]))!, 0));
    }

    expect(seen).toEqual([false, false, false, false]);
  });
});

describe("lastSeenPitPlace (#1926)", () => {
  it("is current when in the world, else previous, else null", () => {
    const view: CarPitPlaceTick = { previous: ["circuit", "stall", null], current: ["pitLane", null, null] };

    expect(lastSeenPitPlace(view, 0)).toBe("pitLane");
    expect(lastSeenPitPlace(view, 1)).toBe("stall");
    expect(lastSeenPitPlace(view, 2)).toBeNull();
    expect(lastSeenPitPlace(view, 9)).toBeNull();
  });
});
