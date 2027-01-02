/**
 * Phase 3 (#1349; 2 until #1112): starts the product's sim and installs its
 * neutral state and commander (#714) in deck-core, between the sim's own steps
 * (#2293). The state is installed right after the sim starts reading, so that
 * it hears of a tick before any reader does, and the Race Engineer's runtime
 * is made last, over the same state, so that a key and a callout read one.
 */
import { getPluginPlatform, initializeSimCommander, initializeSimState } from "@iracedeck/deck-core";
import { resolveSettingsStorePath } from "@iracedeck/settings";

import type { CreateLogger, PluginProduct } from "../product.js";
import type { Core, Sim, TrackData } from "../types.js";

export function initSim<EngineerRuntime>(
  core: Core,
  { sim, raceEngineer }: Pick<PluginProduct<EngineerRuntime>, "sim" | "raceEngineer">,
  trackData: TrackData,
): Sim<EngineerRuntime> {
  const { bus, features } = core;
  const createLogger: CreateLogger = (scope) => core.adapter.createLogger(scope);

  const state = sim.createState({ bus, createLogger, tracks: trackData.store, features });

  initializeSimState(state);
  initializeSimCommander(sim.createCommander({ createLogger }));

  const running = sim.finishStart({
    bus,
    createLogger,
    state,
    settingsPath: resolveSettingsStorePath({ platform: getPluginPlatform(), env: process.env }),
  });

  return raceEngineer
    ? { running, engineer: { module: raceEngineer, runtime: running.createEngineerRuntime() } }
    : { running };
}
