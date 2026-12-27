/**
 * The Race Engineer dependencies the harness replaces (#1349 slice 2).
 *
 * The harness wires the Race Engineer through the plugins' own
 * `wireRaceEngineer`, and these five are the only dependencies it swaps. Four are
 * snapshots: each is set from the UI (`/api/session-start/snapshot`,
 * `/api/race-start/snapshot`, `/api/qualifying-invalidation/snapshot`,
 * `/api/sector-comparison/snapshot`) or a
 * shortcut, fully composed, because the translator would build it from session
 * info and telemetry the harness does not drive. Every other dependency comes
 * from the wiring, so the harness cannot miss one.
 *
 * The fifth is the cars next to the player (#1199): the mock's field never holds
 * the car a Closing Car button names, so the harness answers that nobody can say
 * and the line trusts the event.
 */
import type { PitCrewDeps } from "@iracedeck/audio-scenarios/pit-crew";

import { getHarnessQualifyingInvalidationSnapshot } from "./qualifying-invalidation-snapshot.js";
import { getHarnessRaceStartSnapshot } from "./race-start-snapshot.js";
import { getHarnessSectorComparison } from "./sector-comparison-snapshot.js";
import { getHarnessSessionStartSnapshot } from "./session-start-snapshot.js";

/** The harness's `overrides` for `wireRaceEngineer`: the four snapshot stubs and the unknown road neighbours. */
export function harnessRaceEngineerOverrides(): Partial<PitCrewDeps> {
  return {
    getSessionStartSnapshot: () => getHarnessSessionStartSnapshot(),
    getRaceStartSnapshot: () => getHarnessRaceStartSnapshot(),
    getQualifyingInvalidationSnapshot: () => getHarnessQualifyingInvalidationSnapshot(),
    getSectorComparison: () => getHarnessSectorComparison(),
    getRoadNeighbors: () => undefined,
  };
}
