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
 * vi.mock("@iracedeck/replay-engine", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/track-store", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/app-updates", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/voice-packs", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/settings", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/deck-iracing", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/event-bus", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/sim-events-iracing", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/audio-feedback", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/audio-service", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/audio-scenarios", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/iracing-native", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/audio-native", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/usage-data", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
 * vi.mock("@iracedeck/rasterizer", async () => (await import("../test-support/module-mocks.js")).rasterizerMock());
 * vi.mock("@iracedeck/race-engineer-wiring", async () => (await import("../test-support/module-mocks.js")).raceEngineerWiringMock());
 * vi.mock("../actions.js", async () => (await import("../test-support/module-mocks.js")).actionsMock());
 * vi.mock("../smart-app-control.js", async () => (await import("../test-support/module-mocks.js")).smartAppControlMock());
 * ```
 *
 * (`./test-support/…`, `./actions.js` and `./smart-app-control.js` from `src/`.) This module imports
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

/** `@iracedeck/race-engineer-wiring`: the calls the bootstrap makes, recorded. */
export function raceEngineerWiringMock(): Record<string, unknown> {
  return {
    createIracingSimRuntime: stub("createIracingSimRuntime"),
    createIracingTranslatorOptions: stub("createIracingTranslatorOptions"),
    wireRaceEngineer: stub("wireRaceEngineer"),
  };
}

/** The plugin-level hooks `src/actions.ts` re-exports, each mocked as a recorded stub under its own name. */
export const ACTION_HOOKS = [
  "applyRaceEngineerAudio",
  "applyRadarEnabled",
  "applyRadarVolume",
  "armFeatureGateSync",
  "isAudioPreviewKind",
  "isRaceEngineerEnabled",
  "isRadarEnabled",
  "migrateLfeIntensityBindingKeys",
  "runAudioPreview",
  "setReplayBusyIndicatorLogger",
  "stopRaceEngineerPlayback",
  "syncFeatureGates",
] as const;

/** `actionsMock()`'s `BINDING_SETTING_KEYS`: the usage data phase hands it on as `bindingKeys`. */
export const MOCK_BINDING_SETTING_KEYS: readonly string[] = ["blackBoxFuel", "pitSpeedLimiter"];

/** The UUIDs of `actionsMock()`'s `SHARED_ACTIONS`, in order. */
export const MOCK_SHARED_ACTION_UUIDS = ["shared.a", "shared.b"] as const;

/** The UUIDs of `actionsMock()`'s `STREAM_DECK_ACTIONS`, in order. */
export const MOCK_STREAM_DECK_ACTION_UUIDS = ["sd.switch-profile"] as const;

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

/**
 * `src/actions.ts`, so no test loads `@iracedeck/iracing-actions`: the hooks
 * recorded, the binding-default maps empty, and two short action lists whose
 * entries create a {@link fakeActionInstance}. Keep it in step with `actions.ts`'s
 * exports — when a phase reads a name missing here, Vitest throws
 * `No "X" export is defined on the "…" mock` at the first access.
 */
export function actionsMock(): Record<string, unknown> {
  const entry = (uuid: string) => ({ uuid, scope: uuid, create: fakeActionInstance, usage: fakeUsageDescriptor(uuid) });

  return {
    ...Object.fromEntries(ACTION_HOOKS.map((name) => [name, stub(name)])),
    BINDING_SETTING_KEYS: MOCK_BINDING_SETTING_KEYS,
    CAMERA_EDITOR_SWAPPED_BINDING_DEFAULTS: [],
    CAR_CYCLE_BINDING_DEFAULTS: {},
    MEDIA_CAPTURE_UNREADABLE_BINDING_DEFAULTS: {},
    SETUP_CHASSIS_BINDING_KEY_RENAMES: {},
    SHARED_ACTIONS: MOCK_SHARED_ACTION_UUIDS.map(entry),
    STREAM_DECK_ACTIONS: MOCK_STREAM_DECK_ACTION_UUIDS.map(entry),
  };
}
