/**
 * Phase 3 (#1349; 2 until #1112): the sim translator, the neutral state and the
 * commander (#714), the live race order the translator feeds the template
 * context, the camera catalog (#1653), and the read surfaces it hands on — the query-side runtime the Race Engineer reads (#1378), the host
 * extension's sim (#1500), so a plugin shell reads the session kind and the
 * tick without importing a sim package, the usage data client's sim (#1814),
 * and the camera catalog the settings window and the services phase use.
 */
import type { ProfileSwitchSessionKind } from "@iracedeck/app-constants";
import { getPluginPlatform, initializeSimCommander, initializeSimState } from "@iracedeck/deck-core";
import {
  createCameraCatalogRejectionReporter,
  createCameraCatalogService,
  createCameraStateGroup,
  createIracingCommander,
  onIRacingTerminated,
  resolveCameraCatalogPath,
} from "@iracedeck/deck-iracing";
import { unitSystemOf } from "@iracedeck/iracing-sdk";
import { createIracingSimRuntime, createIracingTranslatorOptions } from "@iracedeck/race-engineer-wiring";
import { createReplayStateGroup } from "@iracedeck/replay-engine";
import { resolveSettingsStorePath } from "@iracedeck/settings";
import {
  createIracingStateSource,
  getLiveRacePositions,
  getSessionDescriptor,
  getSessionKind,
  getSessionType,
  initializeSimEventsIracing,
  isPlayerOnTrack,
  onTranslatorTick,
  type SessionKind,
} from "@iracedeck/sim-events-iracing";
import type { UsageSim } from "@iracedeck/usage-data";

import type { Core, HostSim, Sim, TrackData } from "../types.js";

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

export function initSim(core: Core, trackData: TrackData): Sim {
  // Translate sdkController ticks → semantic events on the bus. The
  // translator and the replay recorder it starts (which publishes the
  // `replay.*` events on its own subscription) are the one producer of bus
  // events from `@iracedeck/iracing-sdk`. The translator's six
  // settings-backed options — the fuel margin, the corner lead, the gap
  // threshold and consistency gate, the opponent-flag opt-ins and range —
  // are built by the Race Engineer's wiring (#1378), so the scenario harness
  // runs the same ones. Beside them, the track store's two readers: the
  // translator does no file IO, so it seeds each track's learned pit-lane
  // landmarks (#1112) and each car's fuel laps there (#1081) from the store the
  // previous phase built, at the first live tick of a track and again after a
  // session change or a disconnect. And the
  // rejoin detector's development flag (#1113): off in every release build, so
  // it never runs there.
  initializeSimEventsIracing(core.bus, core.controller, core.adapter.createLogger("SimEventsIracing"), {
    ...createIracingTranslatorOptions(),
    loadPitLaneLandmarks: (track) => trackData.store.load(track),
    loadFuelLaps: (track, car) => trackData.store.loadFuelLaps(track, car),
    loadPitZone: (track) => trackData.store.loadPitZone(track),
    trafficRejoin: core.features.trafficRejoin === true,
  });

  // The two halves of the neutral contract (#714), iRacing's side of each: the
  // state every button and callout reads, and the commander every button sends
  // through. The state is built right after the translator, so that it hears of
  // a tick before any reader does.
  const replay = createReplayStateGroup({ onTick: onTranslatorTick });
  const state = createIracingStateSource(core.adapter.createLogger("SimState"), {
    replay,
    camera: createCameraStateGroup({ replay, onTick: onTranslatorTick, racePositions: getLiveRacePositions }),
  });

  initializeSimState(state);
  initializeSimCommander(
    createIracingCommander(core.adapter.createLogger("SimCommander"), { racePositions: getLiveRacePositions }),
  );

  // Feed the translator's live per-car race order into the template-context builder
  // so Telemetry Display / Chat / Race Admin driver prefixes report the same
  // continuously-updating positions (overall + class) as the Session Info display,
  // for every car (issue #700).
  core.controller.setLivePositionsProvider(() => getLiveRacePositions());

  // The host extension's view of the sim (#1500). Each member calls through
  // when it is used, so building it subscribes nothing; `onTick` listeners run
  // after the translator's own handling of each controller callback.
  const host: HostSim = {
    getSessionKind: () => getSessionKind(),
    getRawSessionType: () => getSessionType(),
    onTick: (listener) => onTranslatorTick(listener),
    onSimTerminated: (listener) => onIRacingTerminated(listener),
  };

  const usage = createUsageSim(core);

  // The camera catalog (#1653): every camera group name a session has shown,
  // and each track's latest list, in `cameras.json` beside the settings file
  // (so `IRACEDECK_SETTINGS_PATH` moves it too). iRacing-shaped, so it is the
  // sim's, built here; the settings window removes from it and the services
  // phase records into it and publishes `_cameraCatalog` once global settings
  // exist. An unparseable file is set aside with a banner. The load starts now
  // and finishes in the background; observations made meanwhile are kept, and
  // the exit flush lands the last debounced save, like the other stores'.
  const cameraCatalog = createCameraCatalogService({
    path: resolveCameraCatalogPath(resolveSettingsStorePath({ platform: getPluginPlatform(), env: process.env })),
    logger: core.adapter.createLogger("CameraCatalog"),
    onRejected: createCameraCatalogRejectionReporter(),
  });

  process.on("exit", () => cameraCatalog.flushSync());
  void cameraCatalog.start();

  // The one place a sim translator is chosen and constructed (#1349); a second
  // one slots in here (#1351).
  return { runtime: createIracingSimRuntime(state), host, usage, cameraCatalog };
}

/**
 * The usage data client's view of the sim (#1814, spec §5.4), built beside the
 * host's as the host's is (#1500): a separate interface per reader, never
 * members added to another's surface. Each member calls through when it is
 * used, so building it subscribes nothing and adds no startup call. The session
 * descriptor, the on-track read and the after-tick hook are the translator's;
 * a session change is the bus's `session.changed` (so the translator's identity
 * rule decides a boundary, #1509), and an incident and a pit stop are the bus's
 * `incident.occurred` / `incident.unannounced` and `pitStop.completed` (#1883); the sim's exit is the app monitor's; the
 * connection is the controller's; and the unit system is `iracing-sdk`'s
 * `unitSystemOf` over the controller's current telemetry
 * (`getCurrentTelemetry()`, spec §5.4), null before there is any (or while it
 * carries no `DisplayUnits`), so a day sealed before the sim has said reports
 * `unknown` rather than a guess.
 *
 * @internal Exported for `sim.test.ts`.
 */
export function createUsageSim(core: Pick<Core, "bus" | "controller">): UsageSim {
  return {
    getSessionDescriptor: () => getSessionDescriptor(),
    isPlayerOnTrack: () => isPlayerOnTrack(),
    isConnected: () => core.controller.getConnectionStatus(),
    getUnitSystem: () => {
      const displayUnits = core.controller.getCurrentTelemetry()?.DisplayUnits;

      return displayUnits === undefined ? null : unitSystemOf(displayUnits);
    },
    onTick: (listener) => onTranslatorTick(listener),
    onSessionChanged: (listener) => core.bus.subscribe("session.changed", () => listener()),
    // iRacing says all of it: the incident count, the tank and the pit service flags.
    raceFacts: { incidents: true, refuelling: true, tires: true },
    onIncident: (listener) => {
      // The announced ones, and those the driver left before they settled.
      const stops = [
        core.bus.subscribe("incident.occurred", ({ data }) => listener(data)),
        core.bus.subscribe("incident.unannounced", ({ data }) => listener(data)),
      ];

      return () => {
        for (const stop of stops) stop();
      };
    },
    onPitStop: (listener) => core.bus.subscribe("pitStop.completed", ({ data }) => listener(data)),
    onSimTerminated: (listener) => onIRacingTerminated(listener),
  };
}
