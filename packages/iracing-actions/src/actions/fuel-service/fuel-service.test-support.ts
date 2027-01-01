/**
 * The sim's fuel, for a test of Fuel Service on the neutral contract (#714):
 * the values the state carries, and a commander that keeps what was asked for.
 * A car banks nothing until {@link FuelSim.banks} says how it does, so a
 * request that is meant to land needs that call.
 */
import type { SimCommander, SimIntent } from "@iracedeck/sim-contract";
import { createFakeCommander } from "@iracedeck/sim-contract/testing";
import { type Mock, vi } from "vitest";

import type { NeutralDeck } from "../../shared/neutral-deck.test-support.js";

/** One update of the sim. A value left out is one the sim doesn't tell. */
export interface FuelValues {
  /** Metric when left out: the sim always tells its units. */
  units?: "metric" | "imperial";
  /** Litres in the tank. */
  level?: number;
  /** Litres asked for of the next stop. */
  bank?: number;
  /** Whether fueling is on. */
  refuel?: boolean;
  autofuelOn?: boolean;
  autofuelAvailable?: boolean;
  isServicing?: boolean;
}

/** What stays the same from one update to the next. */
export interface FuelCar {
  id?: string;
  /** Litres the tank may hold. */
  capacity?: number;
}

export class FuelSim {
  /** Every amount asked for, in litres; 0 empties the request. */
  readonly setAmount: Mock<(litres: number) => void> = vi.fn();
  /** Every time fueling was taken off, with the amount kept. */
  readonly cancel: Mock<() => void> = vi.fn();
  /** Everything else asked for. */
  readonly ask: Mock<(intent: SimIntent) => void> = vi.fn();
  /** Hand this to `NeutralDeck.start`, then {@link connect} the deck. */
  readonly commander: SimCommander;
  /** The last update; `null` is the sim gone. */
  values: FuelValues | null = null;
  private car: FuelCar = {};
  private deck: NeutralDeck | null = null;

  constructor() {
    const fake = createFakeCommander();

    this.commander = {
      ...fake,
      send: (intent, options) => {
        if (intent === "pit.setRefuelAmount") this.setAmount("value" in options ? Number(options.value) : Number.NaN);
        else if (intent === "pit.cancelRefuel") this.cancel();
        else this.ask(intent);

        return Promise.resolve("sent");
      },
    };
  }

  connect(deck: NeutralDeck): void {
    this.deck = deck;
  }

  /** One update, in which the sim tells `values` and nothing else. */
  set(values: FuelValues | null): void {
    this.values = values && { ...values };
    this.publish();
  }

  /** One update in which only `values` have changed. */
  change(values: FuelValues): void {
    this.set({ ...this.values, ...values });
  }

  /** Changes the car, or with `null` the sim no longer tells which it is. */
  drive(car: FuelCar | null): void {
    this.car = car ?? {};
    this.publish();
  }

  /**
   * From now on an amount asked for moves the bank to `bankOf` of it at once,
   * and one of 0 empties it.
   */
  banks(bankOf: (litres: number) => number): void {
    this.setAmount.mockImplementation((litres) => this.change({ bank: litres > 0 ? bankOf(litres) : 0 }));
  }

  private publish(): void {
    const now = this.values;

    this.deck?.state(
      now && {
        car: { id: this.car.id ?? null },
        fuel: { level: now.level ?? null, capacity: this.car.capacity ?? null },
        pit: {
          refuelAmount: now.bank ?? null,
          refuelRequested: now.refuel ?? null,
          autofuelOn: now.autofuelOn ?? null,
          autofuelAvailable: now.autofuelAvailable ?? null,
          isServicing: now.isServicing ?? null,
        },
        display: { unitSystem: now.units ?? "metric" },
      },
    );
  }
}
