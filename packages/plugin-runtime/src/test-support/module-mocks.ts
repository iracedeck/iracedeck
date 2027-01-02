/**
 * The `vi.mock` factories every phase test (and the order test) uses (#1349).
 *
 * `vi.mock` is hoisted per test file, so each file still names every module it
 * mocks, one line each — but the bodies live here, so a module's mock changes
 * in one place. From `src/phases/` the block reads:
 *
 * ```typescript
 * vi.mock("@iracedeck/deck-core", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/diagnostics", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/settings-window", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/replay-store", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/track-store", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/app-updates", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/voice-packs", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/settings", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/event-bus", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/audio-feedback", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/audio-service", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/audio-scenarios", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/audio-native", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/usage-data", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/rasterizer", async () => (await import("../test-support/module-mocks.js")).rasterizerMock());
 * vi.mock("../smart-app-control.js", async () => (await import("../test-support/module-mocks.js")).smartAppControlMock());
 * ```
 *
 * (`./test-support/…` and `./smart-app-control.js` from `src/`.) The sim, the actions, the
 * Race Engineer and the replay need no mock: a test hands the phase a
 * `createFakeProduct()` (#2293). A product's own test takes these from
 * `@iracedeck/plugin-runtime/testing`. This module imports
 * nothing but the recorder, and types: importing a module it mocks from here
 * would load the mock from inside its own factory. `@iracedeck/audio-scenarios/pit-crew`,
 * `@iracedeck/logger` and `node:*` stay real.
 */
import type { Deprecation } from "@iracedeck/app-constants";
import type { BaseAction } from "@iracedeck/deck-core";

import { recordingModule, stub } from "./recorder.js";

/**
 * The real module with every function and class export recorded and every
 * other export (constants, schemas, enums) kept real. Pass the factory's
 * `importOriginal` argument.
 */
export async function recordedModule(importOriginal: () => Promise<unknown>): Promise<Record<string, unknown>> {
  return recordingModule((await importOriginal()) as Record<string, unknown>);
}

/**
 * `@iracedeck/rasterizer`: `createSvgRasterizer` and `getResvgLoadStatus`,
 * recorded, and a stand-in `ResvgLoadError`. Never loads resvg. An
 * unimplemented `getResvgLoadStatus` returns a stub, whose `kind` is no status,
 * so it reads as neither failed nor disabled; `implement` it for a specific one.
 */
export function rasterizerMock(): Record<string, unknown> {
  return {
    createSvgRasterizer: stub("createSvgRasterizer"),
    getResvgLoadStatus: stub("getResvgLoadStatus"),
    ResvgLoadError: class ResvgLoadError extends Error {
      override name = "ResvgLoadError";
    },
  };
}

/**
 * `../smart-app-control.js` (#1694): `readSmartAppControlState` recorded, so no
 * test spawns `reg`. Unimplemented, it answers a stub — no state, so a failed
 * load whose text names nothing classifies as `other`; `implement` it for one.
 * Every test that runs `initCore` mocks it, since a failed load's diagnosis
 * calls it.
 */
export function smartAppControlMock(): Record<string, unknown> {
  return { readSmartAppControlState: stub("readSmartAppControlState") };
}

/** What {@link fakeActionInstance} returns: a `BaseAction` that keeps the rules it was handed. */
export type FakeActionInstance = BaseAction & { handedRules?: readonly Deprecation[] };

/**
 * A registered action's stand-in: the one `BaseAction` member `registerActions`
 * calls itself, `setDeprecations` (#1813), which keeps the rules on the
 * instance rather than in `callLog`, so the order lists stay about calls. Every
 * other member is absent; the wrappers and the adapter are fakes in these tests.
 */
export function fakeActionInstance(): FakeActionInstance {
  const instance = {
    handedRules: undefined as readonly Deprecation[] | undefined,
    setDeprecations(rules: readonly Deprecation[]): void {
      instance.handedRules = rules;
    },
  };

  return instance as unknown as FakeActionInstance;
}

/**
 * A registration's usage descriptor stand-in (#1814): never parsed in these
 * tests, since `withUsageCounting` is recorded; it names its UUID so a test
 * can tell which registration's descriptor reached the wrapper.
 */
export function fakeUsageDescriptor(uuid: string): { settings: never; mode: string } {
  return { settings: undefined as never, mode: `mode-of:${uuid}` };
}
