import { describe, expect, expectTypeOf, it } from "vitest";

import * as barrel from "./index.js";
import * as testing from "./testing.js";

/**
 * The testing entry is for tests (#1597): the main barrel is the production
 * surface, and `@iracedeck/deck-core/testing` carries the ordering contract
 * suite and its harness types, which no production source may import — an
 * adapter imports `ContextEventOrder` from the barrel and runs the suite from
 * its tests. It also re-exports the real dial-gesture helpers and icon
 * throttle (#1375), the real `ContextEventOrder` (#1761), the real
 * `CommonSettings` (#1850), the real `arrivalEventFields` (#1824) and the real
 * settings-migration helpers (#1928), and the real routed commander with the
 * binding dispatcher it taps through (#2141), for tests that mock the barrel, and three real implementations the barrel does not
 * carry at all: `ContextSettings` (#1761, off the barrel since #1794, so no
 * action builds a second record), `stampSeed` (#1794, the stamp rule only
 * `BaseAction` writes) and `EffectiveSettingsChannel` (#1864, composed into
 * `BaseAction`, so no production code builds a second one), and the fake sim
 * connection (#1736). This file
 * holds the two surfaces apart; that no production source imports the entry
 * is the root guard's, `scripts/testing-entries-test-only.test.mjs`, which
 * holds every package's `./testing` entry to it (#1375).
 */

/** The real implementations the entry re-exports for tests that mock the barrel (#1375). */
const REAL_IMPLEMENTATIONS = [
  "arrivalEventFields",
  "CommonSettings",
  "ContextEventOrder",
  "createRoutedCommander",
  "getBindingDispatcher",
  "IconUpdateThrottle",
  "initializeBindingDispatcher",
  "_resetBindingDispatcher",
  "NOOP_HOLD_PREVIEW",
  "classifyDialRelease",
  "createHoldPreview",
  "migrateLegacyActionToMode",
  "migrationUpdate",
  "initializeSimConnection",
  "_resetSimConnection",
  "getTemplateContext",
  "subscribeTemplateRefresh",
  "unsubscribeTemplateRefresh",
  "registerTemplateNamespace",
  "_resetTemplateNamespaces",
] as const;

/** The real implementations only the testing entry carries: the barrel must not (#1794). */
const TESTING_ONLY_IMPLEMENTATIONS = [
  "ContextSettings",
  "createFakeSimConnection",
  "EffectiveSettingsChannel",
  "stampSeed",
] as const;

describe("deck-core's testing entry (#1597)", () => {
  it("carries the suite and its harness types, and the barrel carries none of them", () => {
    const reals: readonly string[] = [...REAL_IMPLEMENTATIONS, ...TESTING_ONLY_IMPLEMENTATIONS];
    const suite = Object.keys(testing).filter((name) => !reals.includes(name));

    expect(suite.sort()).toEqual([
      "CONTEXT_EVENT_ORDER_ACTION_UUID",
      "CONTEXT_EVENT_ORDER_HOST_EVENTS",
      "CONTEXT_EVENT_ORDER_INPUT_EVENTS",
      "CONTEXT_EVENT_ORDER_SCENARIOS",
    ]);
    expect(testing.CONTEXT_EVENT_ORDER_SCENARIOS.length).toBeGreaterThanOrEqual(11);

    for (const name of suite) expect(barrel, name).not.toHaveProperty(name);

    // The references beside the suite are test support, reachable from neither entry.
    for (const name of [
      "UnorderedReferenceAdapter",
      "SerialReferenceAdapter",
      "InTaskBroadcastReferenceAdapter",
      "InTaskLivenessReferenceAdapter",
      "LateAppearDropReferenceAdapter",
      "NoArrivalTokenReferenceAdapter",
      "NoAppearanceTokenReferenceAdapter",
      "SettingsEndsAppearanceReferenceAdapter",
      "NoPiMessageReferenceAdapter",
      "PiBehindAppearOnlyReferenceAdapter",
      "NoPiSendReferenceAdapter",
      "OrderedReferenceAdapter",
    ]) {
      expect(barrel).not.toHaveProperty(name);
      expect(testing).not.toHaveProperty(name);
    }
  });

  it("re-exports the very implementations the barrel ships, for tests that mock the barrel (#1375)", () => {
    for (const name of REAL_IMPLEMENTATIONS) {
      expect(testing, name).toHaveProperty(name);
      expect(testing[name], name).toBe(barrel[name]);
    }
  });

  it("carries the settings record, the stamp rule and the effective-settings channel, which the barrel does not (#1794, #1864)", () => {
    for (const name of TESTING_ONLY_IMPLEMENTATIONS) {
      expect(typeof testing[name], name).toBe("function");
      expect(barrel, name).not.toHaveProperty(name);
    }
  });

  it("the barrel exports the settings-write surface an action uses (#1794)", () => {
    expect(typeof barrel.migrationUpdate).toBe("function");
    // Types: these lines fail the type gate if either name leaves the barrel or changes shape.
    expectTypeOf<barrel.ContextSettingsUpdater>().toEqualTypeOf<testing.ContextSettingsUpdater>();
    expectTypeOf<barrel.SettingsWriter>().toEqualTypeOf<(update: barrel.ContextSettingsUpdater) => Promise<boolean>>();
    expectTypeOf<testing.SettingsWriter>().toEqualTypeOf<barrel.SettingsWriter>();
  });

  it("the barrel exports the effective-settings hook's types, and the channel's reader type is the entry's alone (#1864)", () => {
    // Types: these lines fail the type gate if a name leaves its entry or changes shape.
    expectTypeOf<barrel.EffectiveSettingsValues>().toEqualTypeOf<Readonly<Record<string, string | number | boolean>>>();
    expectTypeOf<barrel.EffectiveSettingsPublishEvent>().not.toBeAny();
    expectTypeOf<testing.EffectiveSettingsReader>().toEqualTypeOf<
      (contextId: string) => barrel.EffectiveSettingsValues
    >();
    // @ts-expect-error the reader type is on the testing entry only
    expectTypeOf<barrel.EffectiveSettingsReader>().not.toBeAny();
  });

  it("the barrel exports the primitive the adapters build on", () => {
    expect(typeof barrel.ContextEventOrder).toBe("function");
    expect(barrel.CONTEXT_EVENT_WAIT_LIMIT_MS).toBe(10_000);
  });
});
