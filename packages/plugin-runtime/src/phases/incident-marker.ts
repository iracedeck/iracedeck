/**
 * The marker an own incident gets by itself (issue #1854), as a pure rule over
 * what the replay store recorded: `initReplay` calls it for every recorded
 * rise and adds what it returns. The store keeps no marker policy and reads no
 * setting; this module reads neither either, it is handed the level.
 * Design: docs/superpowers/specs/2026-11-29-issue-1854-incident-replay-markers.md.
 */
import type { ReplayIncidentMarkerLevel } from "@iracedeck/app-constants";
import type { IncidentSource, RecordedIncidentRise, ReplayMarker } from "@iracedeck/replay-store";
import { INCIDENT_LEAD_IN_FRAMES, MARKER_ORIGIN_INCIDENT } from "@iracedeck/replay-store";

/** Replay frames per second — the recording's fixed rate. */
const FRAMES_PER_SECOND = 60;

/** The incident total each level marks from. */
const LEVEL_POINTS: Record<Exclude<ReplayIncidentMarkerLevel, "off">, number> = { "1x": 1, "2x": 2, "4x": 4 };

/** The driver's own counter; another car's count comes from the session YAML and is never marked. */
const OWN_INCIDENT: IncidentSource = "telemetry";

/**
 * The marker to add for a recorded rise at `level`, or null for none. Only the
 * rise that takes the driver's own incident from below the level to it or past
 * it adds one, so a marker deleted while the incident is still being counted
 * is not brought back by its next rise. The marker sits {@link INCIDENT_LEAD_IN_FRAMES}
 * before the incident's first frame, in the record's raw live numbering, as a
 * marker added from the car does; `replay-store`'s `markerLandingFrame` says
 * where a jump to it lands.
 */
export function incidentMarkerFor(rise: RecordedIncidentRise, level: ReplayIncidentMarkerLevel): ReplayMarker | null {
  if (level === "off" || rise.incident.source !== OWN_INCIDENT) return null;

  const points = LEVEL_POINTS[level];

  if (rise.totalBefore >= points || rise.totalAfter < points) return null;

  const { carIdx, carNumberRaw, frame, sessionNum, sessionTimeMs } = rise.incident;

  return {
    frame: Math.max(0, frame - INCIDENT_LEAD_IN_FRAMES),
    sessionNum,
    sessionTimeMs: Math.max(0, sessionTimeMs - (INCIDENT_LEAD_IN_FRAMES * 1000) / FRAMES_PER_SECOND),
    origin: MARKER_ORIGIN_INCIDENT,
    incidentCount: rise.totalAfter,
    carIdx,
    carNumberRaw,
  };
}
