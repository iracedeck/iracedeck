/**
 * What the last actions to move draw and send, held to what they did before
 * they went through the neutral contract (#2146).
 *
 * Every mode of a key, each other choice of its settings beside it, and every
 * rotation and gesture of a dial, in each of the action's {@link Scene}s. A
 * golden holds the texts of each image with a hash of the whole, and for each
 * press, turn and touch the bindings and commands in the order they went out.
 * A difference FAILS. After a deliberate change, regenerate it with
 * `DECK_GOLDEN_UPDATE=1 pnpm test <this file>` and say in the pull request
 * what changed.
 */
import { type IDeckActionHandler, withHoldsEnded, withPressSounds } from "@iracedeck/deck-core";
import { afterEach, beforeEach, describe, it, vi } from "vitest";

import type { DeckSlot } from "../shared/live-deck.test-support.js";
import { CameraControls } from "./camera-controls/camera-controls.js";
import { type Settings, SpyDeck } from "./moved-actions-deck.test-support.js";
import { MOVED_ACTIONS } from "./moved-actions.test-support.js";
import { Golden, type Lines, slot } from "./pit-service-deck.test-support.js";

/** How many are on the deck at once: fewer is slower, more makes every tick dearer. */
const DECK_SIZE = 40;

let deck: SpyDeck | null = null;
let created: unknown = null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 31, 12));
});

afterEach(async () => {
  try {
    await deck?.stop();
  } finally {
    // Its listener for Auto Group is the module's, so it would outlive the test.
    if (created instanceof CameraControls) created._dispose();

    created = null;
    deck = null;
    vi.useRealTimers();
  }
});

/** An action with what the plugin puts around every one between it and the deck. */
const hosted = (create: () => unknown): IDeckActionHandler<unknown> => {
  created = create();

  return withPressSounds(withHoldsEnded(created as IDeckActionHandler<unknown>));
};

const chunksOf = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / DECK_SIZE) }, (_, at) =>
    items.slice(at * DECK_SIZE, (at + 1) * DECK_SIZE),
  );

describe.each(MOVED_ACTIONS.map((action) => [action.name, action] as const))("%s", (name, action) => {
  const golden = new Golden(import.meta.url, `${name}-moved`);
  const unbound = new Set(action.unbound);
  const bound = action.bindings.filter((binding) => !unbound.has(binding));

  const run = async (
    slots: readonly DeckSlot[],
    use: (on: SpyDeck, id: string) => Promise<Lines>,
    part: string,
  ): Promise<void> => {
    const running = await SpyDeck.start(slots, bound);

    deck = running;

    const lines: Lines = {};

    for (const [sceneName, scene] of Object.entries(action.scenes)) {
      await running.show(scene);
      lines[`shown ${sceneName}`] = running.screens();

      if (scene.isPressed === false) continue;

      for (const { id } of slots) {
        await running.show(scene);

        const used = await use(running, id);

        if (Object.keys(used).length > 0) lines[`${id} ${sceneName}`] = used;
      }
    }

    await running.setConnected(false);
    lines["shown without the sim"] = running.screens();
    golden.check(part, lines);
  };

  it.each(chunksOf(action.keys).map((keys, at) => [at, keys] as const))(
    "keys %i",
    { timeout: 300_000 },
    async (at, keys: readonly Settings[]) => {
      const it = hosted(action.create);

      await run(
        keys.map((settings) => slot(it, settings)),
        async (on, id) => ({ tapped: await on.press(id, 80), held: await on.press(id, 900) }),
        `keys ${at}`,
      );
    },
  );

  it.runIf(action.dials.length > 0).each(chunksOf(action.dials).map((dials, at) => [at, dials] as const))(
    "dials %i",
    { timeout: 300_000 },
    async (at, dials: readonly Settings[]) => {
      const it = hosted(action.create);

      await run(
        dials.map((dial) => slot(it, { dial }, "dial")),
        async (on, id) => ({
          "turned 1": await on.turn(id, 1),
          "turned -3": await on.turn(id, -3),
          "turned 1 while down": await on.turnWhileDown(id, 1),
          pressed: await on.pressDial(id, 80),
          "pressed long": await on.pressDial(id, 900),
          touched: await on.touch(id, false),
          "touched long": await on.touch(id, true),
        }),
        `dials ${at}`,
      );
    },
  );
});
