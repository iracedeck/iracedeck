import { describe, expect, it, vi } from "vitest";

import { createSimStateSource, NO_REPLAY, type StateSignal } from "./state-source.js";
import type { CarState } from "./state.js";
import { carState, displayState, fuelState, pitState, raceState, sessionState } from "./testing.js";

function fakeSim() {
  const listeners = new Set<() => void>();
  const sim = { present: true, tractionControl: 3 as number | null, moment: {} };
  const signal: StateSignal = {
    moment: () => sim.moment,
    onChange: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };
  const readCar = vi.fn((tractionControl1: number | null): CarState => ({ ...carState({ tractionControl1 }) }));
  const capture = () => {
    const { tractionControl } = sim;

    return () => readCar(tractionControl);
  };
  const source = createSimStateSource({
    isPresent: () => sim.present,
    groups: {
      race: { signal, capture: () => raceState },
      session: { signal, capture: () => sessionState },
      display: { signal, capture: () => displayState },
      fuel: { signal, capture: () => fuelState },
      pit: { signal, capture: () => pitState },
      car: { signal, capture },
      replay: NO_REPLAY,
    },
    runListener: (listener) => {
      try {
        listener();
      } catch {
        // The caller's error boundary.
      }
    },
  });
  const change = (): void => {
    for (const listener of listeners) listener();
  };

  return { sim, source, readCar, change };
}

describe("createSimStateSource", () => {
  it("reads a group the first time it is asked for, and once per change", () => {
    const { source, readCar, change } = fakeSim();

    const state = source.current();

    expect(readCar).not.toHaveBeenCalled();
    expect(state?.car.tractionControl1).toBe(3);
    expect(source.current()?.car.tractionControl1).toBe(3);
    expect(readCar).toHaveBeenCalledTimes(1);

    change();
    change();
    expect(readCar).toHaveBeenCalledTimes(1);
    expect(source.current()?.car.tractionControl1).toBe(3);
    expect(readCar).toHaveBeenCalledTimes(2);
  });

  it("hands out the same frozen object until something changes, and a new one after", () => {
    const { sim, source, change } = fakeSim();
    const before = source.current();

    expect(source.current()).toBe(before);
    expect(Object.isFrozen(before)).toBe(true);
    expect(Object.isFrozen(before?.car)).toBe(true);

    sim.tractionControl = 4;
    change();

    expect(source.current()).not.toBe(before);
    expect(source.current()?.car.tractionControl1).toBe(4);
    expect(before?.car.tractionControl1).toBe(3);
  });

  it("answers for its own moment, however late it is read", () => {
    const { sim, source, change } = fakeSim();
    const before = source.current();

    sim.tractionControl = 4;
    change();

    expect(source.current()?.car.tractionControl1).toBe(4);
    expect(before?.car.tractionControl1).toBe(3);
  });

  it("is up to date in the middle of an update, before the change is told", () => {
    const { sim, source, change } = fakeSim();
    const listener = vi.fn();

    source.subscribe(listener);
    expect(source.current()?.car.tractionControl1).toBe(3);

    sim.tractionControl = 4;
    sim.moment = {};
    expect(source.current()?.car.tractionControl1).toBe(4);
    expect(listener).not.toHaveBeenCalled();

    change();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("reads again what was read in the middle of an update, once it has settled", () => {
    const { sim, source, readCar, change } = fakeSim();

    sim.moment = {};
    const midway = source.current();

    expect(midway?.car.tractionControl1).toBe(3);

    // Worked out later in the same update.
    sim.tractionControl = 4;
    expect(source.current()).toBe(midway);

    change();
    const settled = source.current();

    expect(settled?.car.tractionControl1).toBe(4);
    expect(source.current()).toBe(settled);
    expect(midway?.car.tractionControl1).toBe(3);
    expect(readCar).toHaveBeenCalledTimes(2);
  });

  it("freezes a list and an object in a group too", () => {
    const { source, readCar } = fakeSim();

    // The outer one frozen already, as a shared "nothing" may be.
    readCar.mockReturnValue(Object.freeze({ wheels: [{ wear: 1 }] }) as unknown as CarState);

    const { wheels } = source.current()!.car as unknown as { wheels: object[] };

    expect([wheels, wheels[0]].map((value) => Object.isFrozen(value))).toEqual([true, true]);
  });

  it("is null while there is no sim, and never reads one", () => {
    const { sim, source, readCar, change } = fakeSim();

    sim.present = false;
    change();
    expect(source.current()).toBeNull();
    expect(readCar).not.toHaveBeenCalled();

    sim.present = true;
    change();
    expect(source.current()?.car.tractionControl1).toBe(3);
  });

  it("tells every listener of a change, whatever another one throws, until it is ended", () => {
    const { source, change } = fakeSim();
    const failing = vi.fn(() => {
      throw new Error("broken");
    });
    const listener = vi.fn(() => source.current()?.car.tractionControl1);

    source.subscribe(failing);
    const end = source.subscribe(listener);

    change();
    expect(failing).toHaveBeenCalledTimes(1);
    expect(listener).toHaveReturnedWith(3);

    end();
    change();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it("ends one of two subscriptions of the same function", () => {
    const { source, change } = fakeSim();
    const listener = vi.fn();
    const end = source.subscribe(listener);

    source.subscribe(listener);
    end();
    end();
    change();

    expect(listener).toHaveBeenCalledTimes(1);
  });
});
