import { describe, expect, it } from "vitest";

import type { SendOptionsFor } from "./commander.js";
import type { SimIntent } from "./intents.js";

/** Stands for a call of `send`: what it takes is checked by the compiler, which builds this file too. */
const optionsFor = <Intent extends SimIntent>(_intent: Intent, options: SendOptionsFor<Intent>): object => options;

const origin = { contextId: "key" };
const isStillWanted = (): boolean => true;

describe("SendOptionsFor", () => {
  it("takes for an intent only what every sim does with it", () => {
    const taken = [
      optionsFor("replay.fastForward", { origin, steps: 3 }),
      optionsFor("tractionControl.slot1.increase", { origin, steps: 2, press: "hold", isStillWanted }),
      optionsFor("replay.setSpeed", { origin, value: 0.5 }),
      optionsFor("camera.leader", { origin, isStillWanted }),
      // @ts-expect-error A step command that takes one step at a time.
      optionsFor("replay.jumpToLive", { origin, steps: 2 }),
      // @ts-expect-error Nothing withdraws a replay command once it is asked for.
      optionsFor("replay.nextLap", { origin, isStillWanted }),
      // @ts-expect-error A value the intent can't do without.
      optionsFor("replay.setSpeed", { origin }),
      // @ts-expect-error One of the two is no command that takes steps.
      optionsFor("replay.stop" as "replay.rewind" | "replay.stop", { origin, steps: 2 }),
    ];

    expect(taken).toHaveLength(8);
  });
});
