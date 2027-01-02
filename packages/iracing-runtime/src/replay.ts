import { getCommands, getController } from "@iracedeck/deck-iracing";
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
      now: () => Date.now(),
      logger: createLogger("ReplayEngine"),
      // Read at the time of use, so a change in the settings window needs no re-wiring.
      settings: {
        replayJumpPlayback: () => getGlobalSettings().replayJumpPlayback,
        fastestLapSearchDelayMs: () => getGlobalSettings().fastestLapSearchDelayMs,
      },
    }),
};
