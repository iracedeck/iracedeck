import { getCommands, getController, sessionCameraGroups } from "@iracedeck/deck-iracing";
import { sendMarkerView } from "@iracedeck/deck-iracing/car-picks";
import type { ReplayModule } from "@iracedeck/plugin-runtime";
import { configureReplayEngine } from "@iracedeck/replay-engine";
import { getGlobalSettings } from "@iracedeck/settings";

export const iracingReplay: ReplayModule = {
  configure: (createLogger) =>
    configureReplayEngine({
      controller: getController(),
      // Reached on each use, as the gate always did, rather than captured here.
      replay: () => getCommands().replay,
      camera: () => getCommands().camera,
      markerCamera: {
        setting: () => getGlobalSettings().replayMarkerView,
        groups: sessionCameraGroups,
        showView: sendMarkerView,
        isDirectorChoosing: () => getCommands().camera.focusModeInEffect() !== null,
      },
      now: () => Date.now(),
      logger: createLogger("ReplayEngine"),
      // Read at the time of use, so a change in the settings window needs no re-wiring.
      settings: {
        replayJumpPlayback: () => getGlobalSettings().replayJumpPlayback,
        fastestLapSearchDelayMs: () => getGlobalSettings().fastestLapSearchDelayMs,
      },
    }),
};
