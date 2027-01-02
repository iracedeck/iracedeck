/**
 * The `vi.mock` factories for what iRacing's product is made of (#2293), over
 * `@iracedeck/plugin-runtime/testing`'s recorder. Like that package's own, this
 * module imports nothing it mocks.
 */
import { fakeActionInstance, fakeUsageDescriptor, stub } from "@iracedeck/plugin-runtime/testing";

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
