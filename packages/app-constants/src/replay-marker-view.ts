/**
 * Marker jump camera (issue #2023).
 *
 * What a jump to a replay marker shows:
 *
 * - `keep`       — the camera stays as it is.
 * - `car`        — the marker's car, in the camera on screen.
 * - `car-camera` — the marker's car in the camera group it was added in.
 *
 * In the `app-constants` leaf because the settings schema, the rule for what a
 * jump shows (`replay-store`) and the settings window's select (pinned by a
 * test in `pi-components`) all name the same three values.
 */

export const REPLAY_MARKER_VIEWS = ["keep", "car", "car-camera"] as const;

export type ReplayMarkerView = (typeof REPLAY_MARKER_VIEWS)[number];

export const DEFAULT_REPLAY_MARKER_VIEW: ReplayMarkerView = "keep";

/** Folds any stored value into a view. An unknown one reads as the default, which touches no camera. */
export function parseReplayMarkerView(value: unknown): ReplayMarkerView {
  return REPLAY_MARKER_VIEWS.find((view) => view === value) ?? DEFAULT_REPLAY_MARKER_VIEW;
}
