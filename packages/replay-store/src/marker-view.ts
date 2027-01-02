/**
 * Whose moment a marker is, and what a jump to it shows (#2023): the car and
 * the camera group stored on it, and the rule for using them. Pure: whoever
 * jumps reads the session and the camera, and sends what this answers.
 */
import type { ReplayMarkerView } from "@iracedeck/app-constants";

import type { ReplayMarker } from "./replay-markers.js";

/** A car by its place in the session's list and the number it had there, as the lap and incident records name theirs. */
export interface MarkerCar {
  readonly carIdx: number;
  readonly carNumberRaw: number;
}

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The marker's car, or null for one that has none or whose car can't be read. */
export function markerCar({ carIdx, carNumberRaw }: ReplayMarker): MarkerCar | null {
  return isFiniteNumber(carIdx) && isFiniteNumber(carNumberRaw) ? { carIdx, carNumberRaw } : null;
}

/** The name of the camera group the marker was added in, or null. */
export function markerCameraGroup({ cameraGroup }: ReplayMarker): string | null {
  return typeof cameraGroup === "string" && cameraGroup.trim() !== "" ? cameraGroup : null;
}

/** What looking the marker's camera group up in the session gave. */
export type MarkerGroupLookup =
  { readonly kind: "found"; readonly groupNum: number } | { readonly kind: "absent" } | { readonly kind: "ambiguous" };

export interface MarkerViewInput {
  readonly marker: ReplayMarker;
  /** The Marker jump camera setting. */
  readonly view: ReplayMarkerView;
  /** The number of the car now at the marker's `carIdx`; null with none there. */
  readonly carNumberNow: number | null;
  /** The marker's group in the session; null for a marker without one. */
  readonly group: MarkerGroupLookup | null;
  /** What the camera shows, or null to ask only what the jump brings along, whatever is on screen. */
  readonly onCamera: { readonly carIdx: number | null; readonly groupNum: number | null } | null;
}

/** The car to switch to and the group to switch to with it, null to keep the group; or why nothing switches. */
export type MarkerViewDecision =
  | { readonly switches: true; readonly car: MarkerCar; readonly groupNum: number | null }
  | { readonly switches: false; readonly reason: string };

/**
 * What a jump to the marker switches the camera to. The car's number is held
 * against the one now at its index, as the lap record does, since a sim can
 * hand an index to another car. A group the session lacks, or can't tell from
 * another, is left out and the car still switches.
 */
export function resolveMarkerView({
  marker,
  view,
  carNumberNow,
  group,
  onCamera,
}: MarkerViewInput): MarkerViewDecision {
  if (view === "keep") return { switches: false, reason: "the setting keeps the camera" };

  const car = markerCar(marker);

  if (car === null) return { switches: false, reason: "the marker has no car" };

  if (carNumberNow !== car.carNumberRaw) {
    return { switches: false, reason: `car index ${car.carIdx} is no longer the marker's car` };
  }

  const groupNum = view === "car-camera" && group?.kind === "found" ? group.groupNum : null;

  if (onCamera?.carIdx === car.carIdx && (groupNum === null || onCamera.groupNum === groupNum)) {
    return { switches: false, reason: "the camera shows it already" };
  }

  return { switches: true, car, groupNum };
}
