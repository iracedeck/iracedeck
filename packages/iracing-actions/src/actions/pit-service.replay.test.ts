/**
 * The pit service keys over a car whose pit service answers, held to what they
 * sent and drew before they went through the neutral contract (#2145).
 * `fuel-dial.replay.test.ts` holds the fuel dial.
 *
 * The goldens hold, for each input, the commands in the order they went out,
 * what the key read a moment later and once all was at
 * rest (its texts, and a hash of the whole image), and what the pit screen
 * then asked for. A difference FAILS. After a deliberate change, regenerate
 * them with `DECK_GOLDEN_UPDATE=1 pnpm test <this file>` and say in the pull
 * request what changed.
 */
import { afterEach, beforeEach, describe, it } from "vitest";

import type { DeckSlot } from "../shared/live-deck.test-support.js";
import { FUEL_SERVICE_MODES } from "./fuel-service/fuel-service-settings.js";
import { FuelService } from "./fuel-service/fuel-service.js";
import { PitQuickActions } from "./pit-quick-actions/pit-quick-actions.js";
import {
  ASKED,
  begin,
  beginPitTest,
  endPitTest,
  Golden,
  IMPERIAL,
  type Lines,
  METRIC,
  outcome,
  PIT_CARS,
  PitDeck,
  type Settings,
  slot,
  startPitDeck,
  wait,
} from "./pit-service-deck.test-support.js";
import { TireService } from "./tire-service/tire-service.js";

const golden = (action: string): Golden => new Golden(import.meta.url, `${action}-pit-keys`);
const CARS = Object.entries(PIT_CARS);

const BORDER = { borderOverrides: { enabled: true } };
const TITLE = { titleOverrides: { titleText: "LAP {{telemetry.Lap}}", showTitle: true } };

const PIT_KEYS: readonly Settings[] = [
  ...["clear-all-checkboxes", "windshield-tearoff", "request-fast-repair", "pit-summary"].flatMap((mode) => [
    { mode },
    { mode, ...BORDER, ...TITLE },
  ]),
  { action: "windshield-tearoff" },
];

const TIRE_KEYS: readonly Settings[] = [
  { mode: "change-all-tires" },
  { mode: "clear-tires" },
  { mode: "change-compound" },
  { mode: "change-compound", ...BORDER },
  ...[["lf", "rf", "lr", "rr"], ["lf", "lr"], ["rf"], ["rr", "lf"], []].flatMap((tires) =>
    ["select", "toggle"].map((toggleMode) => ({ mode: "toggle-tires", tires, toggleMode })),
  ),
  { mode: "toggle-tires", lf: true, rf: true, lr: false, rr: false, ...BORDER, ...TITLE },
];

const FUEL_KEYS: readonly Settings[] = [
  ...FUEL_SERVICE_MODES.map((mode) => ({ mode, unit: "auto" })),
  ...["add-fuel", "reduce-fuel", "set-fuel-amount"].flatMap((mode) =>
    ["l", "g", "k"].map((unit) => ({ mode, unit, amount: "2,5" })),
  ),
  { mode: "toggle-fuel-fill", ...BORDER, ...TITLE },
  { mode: "toggle-autofuel", ...BORDER },
  { mode: "add-fuel" },
  { mode: "set-fuel-amount", unit: "l", amount: 0 },
  { mode: "add-fuel", unit: "l", amount: 3, showBlackBox: true },
];

const keysOf = (action: unknown, keys: readonly Settings[]): DeckSlot[] => keys.map((key) => slot(action, key));

/** A press is let go before it is all carried out: one that steps the request on takes longer than a tap. */
async function press(deck: PitDeck, id: string, heldMs = 80): Promise<void> {
  const carriedOut = deck.deck.keyDown(id);

  await wait(heldMs);
  await deck.deck.keyUp(id);
  pressed.push(carriedOut);
}

/** The presses of the test under way, to hear of one that failed. */
let pressed: Promise<void>[] = [];

beforeEach(beginPitTest);

afterEach(async () => {
  const presses = pressed;

  pressed = [];

  try {
    await wait(5_000);
    await Promise.all(presses);
  } finally {
    await endPitTest();
  }
});

describe.each([
  ["pit-quick-actions", () => keysOf(new PitQuickActions(), PIT_KEYS)],
  ["tire-service", () => keysOf(new TireService(), TIRE_KEYS)],
  ["fuel-service", () => keysOf(new FuelService(), FUEL_KEYS)],
] as const)("the keys of %s", (name, slotsOf) => {
  it.each(CARS)("in %s", { timeout: 240_000 }, async (carName, car) => {
    const slots = slotsOf();
    const deck = await startPitDeck(new PitDeck(slots, car));
    const lines: Lines = {};
    const screens = (): Lines => Object.fromEntries(slots.map(({ id }) => [id, deck.screen(id)]));

    for (const units of [METRIC, IMPERIAL]) {
      deck.service.displayUnits = units;

      for (const asked of Object.keys(ASKED)) {
        await begin(deck, asked);
        lines[`shown with ${asked} asked for, units ${units}`] = screens();
      }
    }

    for (const asked of Object.keys(ASKED)) {
      for (const { id } of slots) {
        await begin(deck, asked);
        await press(deck, id);

        const first = await outcome(deck, id, 1_000);

        await press(deck, id);
        lines[`${id} with ${asked} asked for`] = { first, second: await outcome(deck, id, 1_000) };
      }
    }

    await deck.deck.setConnected(false);
    lines["shown without the sim"] = screens();
    deck.takeSent();

    for (const { id } of slots) await press(deck, id);

    lines["sent without the sim"] = deck.takeSent();
    await deck.deck.setConnected(true);
    lines["shown once it is back"] = screens();
    golden(name).check(carName, lines);
  });
});

describe("the keys that change fuel", () => {
  const held = [
    { mode: "add-fuel", unit: "l", amount: 1 },
    { mode: "reduce-fuel", unit: "l", amount: 1 },
  ];

  it.each(CARS)("held in %s", { timeout: 120_000 }, async (carName, car) => {
    const slots = keysOf(new FuelService(), held);
    const deck = await startPitDeck(new PitDeck(slots, car));
    const lines: Lines = {};

    for (const { id } of slots) {
      await begin(deck, "everything");
      await press(deck, id, 2_000);
      lines[id] = await outcome(deck, id);
    }

    golden("fuel-service").check(`held in ${carName}`, lines);
  });

  it.each(CARS)("with fueling left as it was, in %s", { timeout: 240_000 }, async (carName, car) => {
    const slots = keysOf(new FuelService(), FUEL_KEYS);
    const deck = await startPitDeck(new PitDeck(slots, car, { globalSettings: { enableFuelingOnChange: false } }));
    const lines: Lines = {};

    for (const asked of Object.keys(ASKED)) {
      for (const { id } of slots) {
        await begin(deck, asked);
        await press(deck, id);
        await press(deck, id);
        lines[`${id} with ${asked} asked for`] = await outcome(deck, id);
      }
    }

    golden("fuel-service").check(`fueling left as it was in ${carName}`, lines);
  });
});
