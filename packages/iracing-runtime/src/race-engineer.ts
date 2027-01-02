import { raceEngineerStateHeadline, readRaceEngineerState } from "@iracedeck/audio-scenarios/pit-crew";
import type { RaceEngineerModule } from "@iracedeck/plugin-runtime";
import { type SimRuntime, wireRaceEngineer } from "@iracedeck/race-engineer-wiring";

import {
  applyRaceEngineerAudio,
  applyRadarEnabled,
  applyRadarVolume,
  armFeatureGateSync,
  isAudioPreviewKind,
  isRaceEngineerEnabled,
  isRadarEnabled,
  runAudioPreview,
  stopRaceEngineerPlayback,
  syncFeatureGates,
} from "./actions.js";
import { stateSection } from "./state-section.js";

export const iracingRaceEngineer: RaceEngineerModule<SimRuntime> = {
  stateSection: stateSection(readRaceEngineerState, raceEngineerStateHeadline),
  applyAudioState: () => {
    applyRadarVolume();
    applyRadarEnabled();
    applyRaceEngineerAudio();
  },
  syncFeatureGates,
  armFeatureGateSync,
  isRaceEngineerEnabled,
  isRadarEnabled,
  stopPlayback: stopRaceEngineerPlayback,
  runPreview: (kind, logger) => {
    if (isAudioPreviewKind(kind)) runAudioPreview(kind, logger);
  },
  wire: (bus, deps) => {
    wireRaceEngineer(bus, deps);
  },
};
