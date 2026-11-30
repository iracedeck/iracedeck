/**
 * `TranslatorController` is the one place a controller member the translator
 * calls is added (issue #1862), and the pause members came in through it
 * (issue #1759). These are type-level checks: a member dropped from the `Pick`,
 * a `SimPauseSource` no longer intersected, or the replay recorder's narrower
 * `Pick` widened to the pause members fails the typecheck here.
 */
import type { PauseState, SDKController, SimPauseSource } from "@iracedeck/iracing-sdk";
import { describe, expectTypeOf, it } from "vitest";

import type { ReplayRecorderController } from "./replay-recorder.js";
import type { TranslatorController } from "./translator-controller.js";

describe("TranslatorController (issues #1862, #1759)", () => {
  it("includes onPauseChange, with SimPauseSource's signature", () => {
    expectTypeOf<TranslatorController>().toHaveProperty("onPauseChange");
    expectTypeOf<TranslatorController["onPauseChange"]>().toEqualTypeOf<SimPauseSource["onPauseChange"]>();
    expectTypeOf<TranslatorController>().toMatchTypeOf<SimPauseSource>();
  });

  it("includes getPauseState, answering the SDK's PauseState", () => {
    expectTypeOf<TranslatorController>().toHaveProperty("getPauseState");
    expectTypeOf<ReturnType<TranslatorController["getPauseState"]>>().toEqualTypeOf<PauseState>();
  });

  it("is still satisfied by the real SDKController", () => {
    expectTypeOf<SDKController>().toMatchTypeOf<TranslatorController>();
  });

  it("does not widen the replay recorder's controller to the pause members", () => {
    expectTypeOf<keyof ReplayRecorderController>().toEqualTypeOf<
      "subscribe" | "unsubscribe" | "getSessionInfo" | "getReplayState"
    >();
  });
});
