/** Replay records for the tests of what reads one. */
import type {
  IncidentListing,
  LapStartListEntry,
  ReplayIncident,
  ReplaySessionStart,
  ReplaySessionStore,
} from "@iracedeck/replay-store";

import type { RecordStepSource } from "./replay-record-step.js";

/** The driver's own car in {@link recordSource}, car number 102. The camera is on car 4, car number 104. */
export const MY_CAR_IDX = 2;

/** A source over a recorded lap list for car 4, a session list and the incidents of any car. */
export function recordSource(
  laps: LapStartListEntry[] | null,
  sessions: ReplaySessionStart[] | null,
  camCarIdx: number | undefined = 4,
  incidents: ReplayIncident[] | null = null,
): RecordStepSource {
  return {
    store: {
      laps: {
        listLapStarts: () => (laps === null ? { hit: false, reason: "no file" } : { hit: true, starts: laps }),
      },
      sessions: {
        list: () => (sessions === null ? { hit: false, reason: "no file" } : { hit: true, starts: sessions }),
      },
      incidents: {
        list: (): IncidentListing =>
          incidents === null ? { hit: false, reason: "no file" } : { hit: true, incidents },
      },
    } as unknown as ReplaySessionStore,
    scope: undefined,
    camCarIdx,
    myCarIdx: MY_CAR_IDX,
    carNumberRaw: (carIdx) => (carIdx === 4 || carIdx === MY_CAR_IDX ? 100 + carIdx : null),
    lapApproachFrames: 60,
    lastSessionNum: 2,
  };
}

/** Laps 1, 2, 3 … of session 2 at `frames`, in the one instance {@link sessionsAt} records. */
export function lapsAt(frames: number[]): LapStartListEntry[] {
  return frames.map((frame, i) => ({ frame, lap: i + 1, sessionNum: 2, sessionUniqueId: 1 }));
}

/** Sessions 0, 1, 2 … of one instance at `frames`. */
export function sessionsAt(frames: number[]): ReplaySessionStart[] {
  return frames.map((frame, i) => ({ sessionNum: i, sessionUniqueId: 1, frame }));
}

/** Incidents of car `carIdx` at `frames`, as the record holds them: numbered as driven live. */
export function incidentsAt(carIdx: number, frames: number[], carNumberRaw = 100 + carIdx): ReplayIncident[] {
  return frames.map((frame) => ({
    carIdx,
    carNumberRaw,
    frame,
    sessionTimeMs: 0,
    delta: 1,
    source: "sessionInfo",
    sessionNum: 2,
    sessionUniqueId: 1,
  }));
}
