/** Replay records for the tests of what reads one. */
import type { LapStartListEntry, ReplaySessionStart, ReplaySessionStore } from "@iracedeck/replay-store";

import type { RecordStepSource } from "./replay-record-step.js";

/** A source over a recorded lap list for car 4 (car number 104) and a session list. */
export function recordSource(
  laps: LapStartListEntry[] | null,
  sessions: ReplaySessionStart[] | null,
  camCarIdx: number | undefined = 4,
): RecordStepSource {
  return {
    store: {
      laps: {
        listLapStarts: () => (laps === null ? { hit: false, reason: "no file" } : { hit: true, starts: laps }),
      },
      sessions: {
        list: () => (sessions === null ? { hit: false, reason: "no file" } : { hit: true, starts: sessions }),
      },
    } as unknown as ReplaySessionStore,
    scope: undefined,
    camCarIdx,
    carNumberRaw: (carIdx) => (carIdx === 4 ? 104 : null),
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
