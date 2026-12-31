/**
 * The fuel dial over a car whose pit service answers, held to what it sent and
 * drew before it went through the neutral contract (#2145).
 *
 * The golden holds, for each input, the commands in the order they went out,
 * what the dial's screen read a moment later and once all was at rest (its
 * texts, and a hash of the whole image), and what the pit screen then asked
 * for. A difference FAILS. After a deliberate change, regenerate it with
 * `DECK_GOLDEN_UPDATE=1 pnpm test <this file>` and say in the pull request
 * what changed.
 */
import { afterEach, beforeEach, describe, it } from "vitest";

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
} from "../pit-service-deck.test-support.js";
import { FuelService } from "./fuel-service.js";

const golden = new Golden(import.meta.url, "fuel-dial");
const CARS = Object.entries(PIT_CARS);

const DIALS: readonly Settings[] = [
  { dial: { mode: "add-amount" } },
  { unit: "g", dial: { mode: "add-amount", stepSize: 0.5 } },
  { dial: { mode: "fill-to" } },
  { unit: "l", dial: { mode: "fill-to", stepSize: 5 } },
];
const GESTURES = {
  "toggle-fueling and fill-to-max": { pressAction: "toggle-fueling", longPressAction: "fill-to-max" },
  "switch-mode and toggle-autofuel-mode": { pressAction: "switch-mode", longPressAction: "toggle-autofuel-mode" },
  "fill-to-max and toggle-fueling": { pressAction: "fill-to-max", longPressAction: "toggle-fueling" },
  "toggle-autofuel-mode and switch-mode": { pressAction: "toggle-autofuel-mode", longPressAction: "switch-mode" },
} as const;

beforeEach(beginPitTest);
afterEach(endPitTest);

describe.each(CARS)("the fuel dial in %s", (carName, car) => {
  const startDial = async (settings: Settings): Promise<{ deck: PitDeck; id: string }> => {
    const dial = slot(new FuelService(), settings, "dial");

    return { deck: await startPitDeck(new PitDeck([dial], car)), id: dial.id };
  };
  const nameOf = (settings: Settings): string => `${carName}, ${JSON.stringify(settings)}`;

  it.each(DIALS)("turned: %j", { timeout: 120_000 }, async (settings) => {
    const { deck, id } = await startDial(settings);
    const lines: Lines = {};

    for (const [units, askedFor] of [
      [METRIC, Object.keys(ASKED)],
      [IMPERIAL, ["nothing"]],
    ] as const) {
      deck.service.displayUnits = units;

      for (const asked of askedFor) {
        await begin(deck, asked);
        // The dial takes up what is asked for once it has been left alone.
        await wait(4_000);

        for (const turns of [[1], [-1], [3], [-20], [1, 1, 1], [2, 2, -1], [40]]) {
          for (const ticks of turns) {
            await deck.deck.rotate(id, ticks);
            await wait(30);
          }

          lines[`units ${units}, ${asked} asked for, ${turns.join(", ")}`] = await outcome(deck, id);
        }
      }
    }

    golden.check(`turned ${nameOf(settings)}`, lines);
  });

  it.each(Object.entries(GESTURES))("pressed and held: %s", { timeout: 120_000 }, async (gestures, slots) => {
    for (const mode of ["add-amount", "fill-to"]) {
      const { deck, id } = await startDial({ dial: { mode, pushTurnAction: "full-empty", ...slots } });
      const lines: Lines = {};

      for (const asked of Object.keys(ASKED)) {
        await begin(deck, asked);
        await wait(4_000);

        for (const round of ["first", "second"]) {
          await deck.deck.dialDown(id);
          await wait(80);
          await deck.deck.dialUp(id);

          const pressed = await outcome(deck, id);

          await deck.deck.dialDown(id);
          await wait(700);

          const preview = deck.screen(id);

          await deck.deck.dialUp(id);
          lines[`${asked} asked for, ${round}`] = { pressed, preview, held: await outcome(deck, id) };
        }

        for (const ticks of [1, -1]) {
          await deck.deck.dialDown(id);
          await deck.deck.rotate(id, ticks, true);
          await deck.deck.dialUp(id);
          lines[`${asked} asked for, pushed and turned ${ticks}`] = await outcome(deck, id);
        }
      }

      golden.check(`${gestures}, ${mode}, ${carName}`, lines);
      await endPitTest();
      beginPitTest();
    }
  });

  it("filling to a target as the fuel burns, and through a stop", { timeout: 120_000 }, async () => {
    const { deck, id } = await startDial({ dial: { mode: "fill-to", stepSize: 1 } });
    const { service } = deck;
    const lines: Lines = {};
    const watch = async (name: string, seconds: number): Promise<void> => {
      const screens: string[] = [];

      for (let second = 0; second < seconds; second++) {
        await wait(1_000);

        const screen = deck.screen(id);

        if (screens.at(-1) !== screen) screens.push(screen);
      }

      lines[name] = { sent: deck.takeSent(), screens, asked: deck.asked() };
    };

    await deck.deck.rotate(id, 12);
    await watch("dialed", 2);
    service.burnLtrPerSecond = 0.4;
    await watch("burning", 20);
    service.requestLtr = 0;
    await watch("the request lowered in the sim", 3);
    service.isServiced = true;
    service.burnLtrPerSecond = -2;
    await watch("in the box", 6);
    service.isServiced = false;
    service.burnLtrPerSecond = 0.4;
    await watch("back out", 4);
    service.burnLtrPerSecond = -5;
    await watch("past the target", 10);
    await deck.deck.setConnected(false);
    lines["without the sim"] = { sent: deck.takeSent(), screen: deck.screen(id) };
    await deck.deck.rotate(id, 2);
    lines["turned without the sim"] = await outcome(deck, id);
    await deck.deck.setConnected(true);
    lines["the sim back"] = await outcome(deck, id);
    golden.check(`filling to a target, ${carName}`, lines);
  });
});
