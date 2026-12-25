/**
 * Incident markers (issue #1854).
 *
 * Which of the driver's own incidents get a replay marker automatically: none
 * (`off`), or every incident of that many points or more. A level means "that
 * size or larger", so `2x` skips off-tracks and still marks a 4x.
 *
 * In the `app-constants` leaf because the settings schema, the plugin's marker
 * rule and the settings window's select (pinned by a test in `pi-components`)
 * all name the same four values.
 */

export const REPLAY_INCIDENT_MARKER_LEVELS = ["off", "1x", "2x", "4x"] as const;

export type ReplayIncidentMarkerLevel = (typeof REPLAY_INCIDENT_MARKER_LEVELS)[number];

export const DEFAULT_REPLAY_INCIDENT_MARKER_LEVEL: ReplayIncidentMarkerLevel = "off";
