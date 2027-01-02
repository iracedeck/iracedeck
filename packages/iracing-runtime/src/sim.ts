/**
 * iRacing, as the sim a plugin is given (#2293): each step makes the calls that
 * belong at its place in the startup order, and nothing else.
 */
import type { ProfileSwitchSessionKind } from "@iracedeck/app-constants";
import {
  CAMERA_CATALOG_REJECTED_WARNING_ID,
  createCameraCatalogRejectionReporter,
  createCameraCatalogService,
  createCameraStateGroup,
  createIracingCommander,
  ELEVATION_WARNING_ID,
  getController,
  hasElevationMismatch,
  initAppMonitor,
  initializeSDK,
  isIRacingActive,
  onIRacingStarted,
  onIRacingTerminated,
  readCurrentCameraGroups,
  resolveCameraCatalogPath,
  SESSION_STRING_WARNING_ID,
} from "@iracedeck/deck-iracing";
import { getNativeLoadStatus, IRacingNative } from "@iracedeck/iracing-native";
import type { HostSim, RunningSim, SimFinishDeps, SimModule } from "@iracedeck/plugin-runtime";
import {
  createIracingSimRuntime,
  createIracingTranslatorOptions,
  type SimRuntime,
} from "@iracedeck/race-engineer-wiring";
import { createReplayStateGroup } from "@iracedeck/replay-engine";
import {
  createIracingStateSource,
  getLiveRacePositions,
  getSessionKind,
  getSessionType,
  initializeSimEventsIracing,
  onTranslatorTick,
  readSimState,
  type SessionKind,
  simStateHeadline,
} from "@iracedeck/sim-events-iracing";

import { stateSection } from "./state-section.js";
import { createIracingSubscribers } from "./subscribers.js";
import { createUsageSim } from "./usage-sim.js";

/** Compiles only for `true`, so the conditional it is given fails the build when it is `false`. */
type IsTrue<T extends true> = T;

/**
 * The translator's `SessionKind` and the profile switch's
 * `ProfileSwitchSessionKind` name the same five kinds (#1500), checked in both
 * directions. They are kept apart on purpose — the translator imports no
 * deck-layer constant — and this is the one module that sees both, so a kind
 * added on either side fails `pnpm build` and `pnpm typecheck` here until the
 * other agrees. Exported only so the alias is not an unused one;
 * `sim.test.ts` checks that the classifier produces every kind.
 *
 * @internal
 */
export type SessionKindsAgree = IsTrue<
  [SessionKind] extends [ProfileSwitchSessionKind]
    ? [ProfileSwitchSessionKind] extends [SessionKind]
      ? true
      : false
    : false
>;

export const iracingSim: SimModule<SimRuntime> = {
  native: {
    key: "iracing",
    warningId: "native-addon-iracing",
    logSubject: "iRacing native addon (iracing_native.node)",
    logConsequence: "iRacing will read as not running",
    component: "iRacing component",
    bannerConsequence: "keys cannot read or control iRacing",
    loadStatus: getNativeLoadStatus,
  },
  process: {
    onStarted: onIRacingStarted,
    onExited: onIRacingTerminated,
    isRunning: isIRacingActive,
    hasElevationMismatch,
  },
  warningIds: [ELEVATION_WARNING_ID, CAMERA_CATALOG_REJECTED_WARNING_ID, SESSION_STRING_WARNING_ID],
  stateSection: stateSection(readSimState, simStateHeadline),

  connect: (createLogger) => {
    initializeSDK(createLogger("iRacingSDK"));
  },

  createState: ({ bus, createLogger, tracks, features }) => {
    // Translate sdkController ticks → semantic events on the bus. The
    // translator and the replay recorder it starts (which publishes the
    // `replay.*` events on its own subscription) are the one producer of bus
    // events from `@iracedeck/iracing-sdk`. The translator's six
    // settings-backed options — the fuel margin, the corner lead, the gap
    // threshold and consistency gate, the opponent-flag opt-ins and range —
    // are built by the Race Engineer's wiring (#1378), so the scenario harness
    // runs the same ones. Beside them, the track store's readers: the
    // translator does no file IO, so it seeds each track's learned pit-lane
    // landmarks (#1112) and each car's fuel laps there (#1081) from the store,
    // at the first live tick of a track and again after a session change or a
    // disconnect. And the rejoin detector's development flag (#1113): off in
    // every release build, so it never runs there.
    initializeSimEventsIracing(bus, getController(), createLogger("SimEventsIracing"), {
      ...createIracingTranslatorOptions(),
      loadPitLaneLandmarks: (track) => tracks.load(track),
      loadFuelLaps: (track, car) => tracks.loadFuelLaps(track, car),
      loadPitZone: (track) => tracks.loadPitZone(track),
      trafficRejoin: features.trafficRejoin === true,
    });

    const replay = createReplayStateGroup({ onTick: onTranslatorTick });

    return createIracingStateSource(createLogger("SimState"), {
      replay,
      camera: createCameraStateGroup({ replay, onTick: onTranslatorTick, racePositions: getLiveRacePositions }),
    });
  },

  createCommander: ({ createLogger }) =>
    createIracingCommander(createLogger("SimCommander"), { racePositions: getLiveRacePositions }),

  finishStart,

  createInput: () => {
    const native = new IRacingNative();

    return {
      sendKeyDown: (scanCodes) => native.sendScanKeyDown(scanCodes),
      sendKeyUp: (scanCodes) => native.sendScanKeyUp(scanCodes),
      sendKeySequence: (chords) => native.sendScanKeySequence(chords),
      setClipboardText: (text) => native.setClipboardText(text),
      focusWindow: () => native.focusIRacingWindow(),
      movePointer: (xFraction, yFraction) => native.moveMouseToIRacingWindow(xFraction, yFraction),
      getElevationStatus: () => native.getElevationStatus(),
    };
  },

  watchProcess: initAppMonitor,
};

function finishStart({ bus, createLogger, state, settingsPath }: SimFinishDeps): RunningSim<SimRuntime> {
  const controller = getController();

  // Feed the translator's live per-car race order into the template-context builder
  // so Telemetry Display / Chat / Race Admin driver prefixes report the same
  // continuously-updating positions (overall + class) as the Session Info display,
  // for every car (issue #700).
  controller.setLivePositionsProvider(() => getLiveRacePositions());

  // Each member calls through when it is used, so building it subscribes
  // nothing; `onTick` listeners run after the translator's own handling of each
  // controller callback.
  const host: HostSim = {
    getSessionKind: () => getSessionKind(),
    getRawSessionType: () => getSessionType(),
    onTick: (listener) => onTranslatorTick(listener),
    onSimTerminated: (listener) => onIRacingTerminated(listener),
  };

  // The camera catalog (#1653): every camera group name a session has shown,
  // and each track's latest list, in `cameras.json` beside the settings file
  // (so `IRACEDECK_SETTINGS_PATH` moves it too). An unparseable file is set
  // aside with a banner. The load starts now and finishes in the background;
  // observations made meanwhile are kept, and the exit flush lands the last
  // debounced save, like the other stores'.
  const cameraCatalog = createCameraCatalogService({
    path: resolveCameraCatalogPath(settingsPath),
    logger: createLogger("CameraCatalog"),
    onRejected: createCameraCatalogRejectionReporter(),
  });

  process.on("exit", () => cameraCatalog.flushSync());
  void cameraCatalog.start();

  return {
    host,
    usage: createUsageSim({ bus, controller }),
    cameraGroups: {
      // The catalog checks the name against its own entries and, when it holds
      // it, removes, saves and republishes `_cameraCatalog`.
      remove: (name) => {
        cameraCatalog.remove(name);
      },
      removeUnseen: (days) => {
        cameraCatalog.removeUnseen(days, readCurrentCameraGroups(controller.getSessionInfo())?.groups ?? []);
      },
    },
    createEngineerRuntime: () => createIracingSimRuntime(state),
    subscribers: (deps) => createIracingSubscribers(controller, cameraCatalog, deps),
  };
}
