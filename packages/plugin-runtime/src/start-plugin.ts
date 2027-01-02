import { initAudio } from "./phases/audio.js";
import { initCore } from "./phases/core.js";
import { initInput } from "./phases/input.js";
import { initRaceEngineer } from "./phases/race-engineer.js";
import { registerActions } from "./phases/register-actions.js";
import { initReplay } from "./phases/replay.js";
import { initSettings } from "./phases/settings.js";
import { initSim } from "./phases/sim.js";
import { startServices } from "./phases/start-services.js";
import { initTrackStore } from "./phases/track-store.js";
import { initUsageData } from "./phases/usage-data.js";
import { initVoicePacks } from "./phases/voice-packs.js";
import type { PluginProduct } from "./product.js";
import type { PluginHost, VoicePacks } from "./types.js";

/**
 * Start a deck plugin (#1349): `product`, what it is for, on `host`, the deck
 * software it runs in (#2293). Synchronous like the module scope it replaced:
 * the fire-and-forget work (the first catalog ask, the settings server, the
 * voice-pack launch step, the 15 s notices timer, the usage data service's
 * start) stays fire-and-forget.
 * Each phase takes what it needs as arguments, so it cannot run before that
 * exists; the order test of a product, `iracing-runtime`'s
 * `start-plugin.test.ts`, pins the rest of the order.
 */
export function startPlugin<EngineerRuntime>(host: PluginHost, product: PluginProduct<EngineerRuntime>): void {
  const { actions, raceEngineer } = product;
  const core = initCore(host, product);
  const trackData = initTrackStore(core);
  const sim = initSim(core, product, trackData);
  const input = initInput(core);
  const audio = initAudio(core, raceEngineer);
  let voicePacks: VoicePacks | undefined;

  if (sim.engineer) {
    voicePacks = initVoicePacks(core, audio, sim.engineer.module);
    initRaceEngineer(core, sim.engineer, audio, voicePacks);
  }

  // Construct-only (#1814): after the Race Engineer, whose registered catalog
  // is its callout list; before the phases that take it.
  const usage = initUsageData(core, actions, sim, voicePacks);
  const settings = initSettings(core, {
    actions,
    audio,
    raceEngineer,
    voicePacks,
    trackData,
    cameraGroups: sim.running.cameraGroups,
    usage,
  });

  const replay = product.replay && initReplay(core, product.replay);
  registerActions(core, actions, input, usage);
  startServices(core, { actions, sim: sim.running, input, settings, usage, raceEngineer, voicePacks, replay });

  // Always last: every handler is registered before the host can deliver an event.
  core.adapter.connect();
}
