import {
  type CameraCatalogService,
  createCameraCatalogPublisher,
  createElevationCheckSubscriber,
  createReplaySessionSubscriber,
} from "@iracedeck/deck-iracing";
import type { SDKController, TelemetryCallback } from "@iracedeck/iracing-sdk";
import type { SimSubscriber, SimSubscriberDeps } from "@iracedeck/plugin-runtime";
import { isGlobalSettingsInitialized, updateGlobalSettings } from "@iracedeck/settings";

import { createSessionStringSubscriber } from "./session-string-check.js";

/** What follows iRacing's ticks, in the order each is subscribed. */
export function createIracingSubscribers(
  controller: SDKController,
  cameraCatalog: CameraCatalogService,
  { createLogger, input, replayStore }: SimSubscriberDeps,
): readonly SimSubscriber[] {
  const onTick = (name: string, callback: TelemetryCallback): SimSubscriber => ({
    name,
    start: () => controller.subscribe(name, callback),
  });
  const getSessionInfo: SDKController["getSessionInfo"] = () => controller.getSessionInfo();

  // Detect an Administrator/integrity mismatch with iRacing and surface it as a
  // PI warning banner (issue #610). Both outcomes are logged at the default log
  // level so support logs always capture whether the check ran and what it found
  // (issue #902) — see createElevationCheckSubscriber in deck-iracing.
  const elevationCheck = onTick(
    "elevation-check",
    createElevationCheckSubscriber({
      getStatus: () => input.getElevationStatus(),
      logger: createLogger("Elevation"),
    }),
  );

  // Tell the user when iRacing's legacy session string cost something, and how
  // to switch it off (#1916).
  const sessionStringCheck = onTick("session-string-check", createSessionStringSubscriber(controller));

  // Follow the session the SDK is connected to into the replay session store
  // (#1162): open session_<SubSessionID>.json when the id appears or changes —
  // live or in a replay, so a .rpy opened days later finds its markers — and
  // close it on disconnect.
  const replaySession = replayStore && [
    onTick(
      "replay-session",
      createReplaySessionSubscriber({
        store: replayStore,
        getSessionInfo,
        logger: createLogger("ReplaySession"),
      }),
    ),
  ];

  // The camera catalog (#1653): record every new session info's camera groups
  // under its track — live or in a replay — and publish `_cameraCatalog`, the
  // run-scoped view the Camera Controls PI and the settings window's Camera
  // groups card read. It publishes once the catalog loads (`finishStart` began
  // the load), on every catalog change (an observation, the window's Remove),
  // on a change of the current session's track or groups, and with no session
  // on disconnect.
  const publisher = createCameraCatalogPublisher({
    catalog: cameraCatalog,
    getSessionInfo,
    publish: (partial) => updateGlobalSettings(partial),
    canPublish: isGlobalSettingsInitialized,
    logger: createLogger("CameraCatalog"),
  });
  const cameraCatalogTick = onTick("camera-catalog", publisher.onTick);
  const cameraCatalogPublisher: SimSubscriber = {
    name: cameraCatalogTick.name,
    start: () => {
      cameraCatalog.subscribe(publisher.onCatalogChange);
      cameraCatalogTick.start();
    },
  };

  return [elevationCheck, sessionStringCheck, ...(replaySession ?? []), cameraCatalogPublisher];
}
