/**
 * Phase 2 (#1112): the per-track store the learned pit-lane landmarks, the
 * player's fuel laps (#1081) and the pit-zone clips (#2067) persist in — one file per track under `%LOCALAPPDATA%\iRaceDeck\Track Data`, in a
 * folder per sim, shared by every deck host — with its exit flush and the bus
 * subscriptions that feed it.
 *
 * It runs before the sim phase because the translator takes the store's
 * readers when it is constructed (`loadPitLaneLandmarks`, `loadFuelLaps`,
 * `loadPitZone`), and after the core phase because it needs the bus and a logger. Nothing reaches the file until
 * the translator accepts an edge, a lap or a clip on a live tick, which the host's connect at
 * the end of startup is what makes possible.
 */
import { initializeTrackStore, resolveTrackDataDirectory } from "@iracedeck/track-store";

import type { Core, TrackData } from "../types.js";

export function initTrackStore(core: Core): TrackData {
  // Not per ecosystem, unlike the settings and replay stores: a pit lane is a
  // fact about a track, and the store merges on every write, so two deck
  // hosts share one folder (spec decision 3). No sim is named here: each
  // sample's track identity carries its own, and the store files it under a
  // folder of that name.
  const directory = resolveTrackDataDirectory({ env: process.env });
  const store = initializeTrackStore({ directory, logger: core.adapter.createLogger("TrackStore") });

  // Writes are debounced (2 s, at most 10 s from the first unsaved sample),
  // so the last pit stop of a session would be lost without a synchronous
  // flush on the way out — the same flush the settings and replay stores get.
  process.on("exit", () => store.flushSync());

  // Every edge the translator accepts, from any car, is folded into the
  // track's file. The payload's summary is the translator's own view and is
  // not read: the store folds the raw sample with the same model.
  core.bus.subscribe("pitLane.landmarkLearned", (ev) => {
    store.recordSample(ev.data);
  });

  // Every lap of the player's whose fuel use counts, for the next session in
  // this car at this track (#1081).
  core.bus.subscribe("fuel.lapRecorded", (ev) => {
    store.recordFuelLap(ev.data);
  });

  // Every car seen driving through the pit approach zone and out of it again,
  // so that the next visit knows the racing line runs through it (#2067).
  core.bus.subscribe("pitLane.zoneClipped", (ev) => {
    store.recordPitZoneClip(ev.data);
  });

  return { store, directory };
}
