import type { PluginProduct } from "@iracedeck/plugin-runtime";
import type { SimRuntime } from "@iracedeck/race-engineer-wiring";

import { iracingActions } from "./action-catalog.js";
import { iracingRaceEngineer } from "./race-engineer.js";
import { iracingReplay } from "./replay.js";
import { iracingSim } from "./sim.js";

/** iRaceDeck for iRacing, whatever the deck software. */
export const iracingProduct: PluginProduct<SimRuntime> = {
  sim: iracingSim,
  actions: iracingActions,
  raceEngineer: iracingRaceEngineer,
  replay: iracingReplay,
};
