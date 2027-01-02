import { describe, expect, it } from "vitest";

import {
  CAR_ABSENCE_GRACE_S,
  createCarTracesState,
  presentCar,
  recordRaceTraces,
  recordRoadTraces,
} from "./car-traces.js";

describe("recordRaceTraces", () => {
  it("records each car's progress and its place on the lap", () => {
    const state = createCarTracesState();

    recordRaceTraces(state, 10, [3.25, -0.1, undefined]);
    recordRaceTraces(state, 11, [3.26, -0.09, undefined]);

    expect(state.cars[0]).toEqual({
      trace: [
        { progress: 3.25, time: 10 },
        { progress: 3.26, time: 11 },
      ],
      progress: 3.26,
      position: expect.closeTo(0.26, 9),
      absentSince: null,
    });
    expect(state.cars[1]!.position).toBeCloseTo(0.91, 9);
    expect(state.cars[2]).toBeUndefined();
  });

  it("keeps a car without a reading, however long, and says it is absent", () => {
    const state = createCarTracesState();

    recordRaceTraces(state, 10, [3.25]);

    for (const [time, reading] of [
      [11, null],
      [60, Number.NaN],
    ] as const)
      recordRaceTraces(state, time, [reading]);

    expect(state.cars[0]).toMatchObject({ progress: 3.25, absentSince: 11 });
    expect(presentCar(state, 0)).toBeUndefined();
    recordRaceTraces(state, 61, [3.3]);
    expect(presentCar(state, 0)).toMatchObject({ progress: 3.3 });
  });

  it("forgets a car that left the list, and the ones past its end", () => {
    const state = createCarTracesState();

    recordRaceTraces(state, 10, [1, 2, 3]);
    recordRaceTraces(state, 11, [1, undefined]);

    expect(state.cars).toHaveLength(2);
    expect(state.cars[1]).toBeUndefined();
  });

  it("takes no news from the same time again or from no time", () => {
    const state = createCarTracesState();

    recordRaceTraces(state, 10, [1]);

    const before = structuredClone(state);

    recordRaceTraces(state, 10, [1.5]);
    recordRaceTraces(state, Number.NaN, [1.5]);
    expect(state).toEqual(before);
  });

  it("moves the recorded times with a corrected clock, and starts again on a restarted one", () => {
    const state = createCarTracesState();

    recordRaceTraces(state, 10, [1, 2]);
    recordRaceTraces(state, 11, [1.01, null]);
    recordRaceTraces(state, 10.5, [1.02, null]);
    expect(state.cars[0]!.trace.map(({ time }) => time)).toEqual([8.5, 9.5, 10.5]);
    expect(state.cars[1]!.absentSince).toBe(9.5);

    recordRaceTraces(state, 2, [0.1, 0.2]);
    expect(state.cars[0]!.trace).toEqual([{ progress: 0.1, time: 2 }]);
  });

  it("keeps one car's throw to that car", () => {
    const state = createCarTracesState();
    let calls = 0;

    recordRaceTraces(state, 10, [1, 2], (unit) => {
      if (calls++ === 0) return false;

      unit();

      return true;
    });

    expect(state.cars[0]).toBeUndefined();
    expect(state.cars[1]!.progress).toBe(2);
  });

  it("counts a car whose turn failed as absent, not as where it was before", () => {
    for (const recordTraces of [recordRaceTraces, recordRoadTraces]) {
      const state = createCarTracesState();

      recordTraces(state, 10, [0.1]);
      recordTraces(state, 11, [0.2], () => false);

      expect(presentCar(state, 0)).toBeUndefined();
      expect(state.cars[0]!.trace).toHaveLength(1);
    }
  });
});

describe("recordRoadTraces", () => {
  it("counts on across the line, both ways", () => {
    const state = createCarTracesState();

    for (const [time, at] of [
      [1, 0.98],
      [1.2, 0.01],
      [1.4, 0.99],
    ] as const)
      recordRoadTraces(state, time, [at]);

    expect(state.cars[0]).toMatchObject({ progress: expect.closeTo(0.99, 9), position: 0.99 });
    expect(state.cars[0]!.trace).toHaveLength(1);
  });

  it("forgets every car after a hole in the readings", () => {
    const state = createCarTracesState();

    recordRoadTraces(state, 10, [0.5, 0.6]);
    recordRoadTraces(state, 110, [0.501, null]);

    expect(state.cars[0]!.trace).toEqual([{ progress: 0.501, time: 110 }]);
    expect(state.cars[1]).toBeUndefined();
  });

  it.each([Number.NaN, Infinity])("keeps every car when the time is %d", (time) => {
    const state = createCarTracesState();

    recordRoadTraces(state, 10, [0.5]);

    const before = structuredClone(state);

    recordRoadTraces(state, time, [0.6]);
    expect(state).toEqual(before);
  });

  it("counts on after a short hole", () => {
    const state = createCarTracesState();

    recordRoadTraces(state, 10, [0.98]);
    recordRoadTraces(state, 12, [0.01]);

    expect(state.cars[0]).toMatchObject({ progress: expect.closeTo(1.01, 9), trace: { length: 2 } });
  });

  it("starts a car again that comes back after the grace with no reading in between", () => {
    const state = createCarTracesState();

    recordRoadTraces(state, 10, [0.98]);
    recordRoadTraces(state, 10.2, [null]);
    recordRoadTraces(state, 11, [0.01]);

    expect(state.cars[0]!.trace).toEqual([{ progress: 0.01, time: 11 }]);
  });

  it("holds a car through the grace, and then forgets it", () => {
    const state = createCarTracesState();

    recordRoadTraces(state, 10, [0.5]);
    recordRoadTraces(state, 10.2, [null]);
    recordRoadTraces(state, 10.2 + CAR_ABSENCE_GRACE_S, [null]);
    expect(state.cars[0]).toMatchObject({ progress: 0.5, absentSince: 10.2 });

    recordRoadTraces(state, 10.3 + CAR_ABSENCE_GRACE_S, [null]);
    expect(state.cars[0]).toBeUndefined();
  });

  it("forgets a car off the road at once", () => {
    const state = createCarTracesState();

    recordRoadTraces(state, 10, [0.5]);
    recordRoadTraces(state, 10.1, [undefined]);
    expect(state.cars[0]).toBeUndefined();
  });

  it("never counts on from a race", () => {
    const state = createCarTracesState();

    recordRaceTraces(state, 10, [7.5]);
    recordRoadTraces(state, 11, [0.51]);
    expect(state).toMatchObject({ scale: "road", cars: [{ progress: 0.51 }] });
  });
});
