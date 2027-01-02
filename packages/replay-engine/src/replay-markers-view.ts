/**
 * The session's markers as every button reads them (#714): what the neutral
 * state's `replay.markers` is filled from.
 */
import type { ReplayMarker } from "@iracedeck/replay-store";
import type { MarkerPick, NearMarker, ReplayMarkersState } from "@iracedeck/sim-contract";

import {
  canAddMarker,
  FRAMES_PER_SECOND,
  type MarkerDirection,
  markerIndexAt,
  markerOriginOf,
  type NearestMarker,
  nearestMarker,
  ownMarkers,
  readReplayContext,
  resolveMarkerViewStart,
  reviewedMarkerOrigin,
} from "./replay-markers.js";
import { walkRecordedEntries } from "./replay-record-walk.js";

/** The markers and the place they are looked at from, at one moment. */
export interface MarkersReading {
  /** By frame, the first first. The same list for as long as nothing in it changes. */
  readonly markers: readonly ReplayMarker[];
  /** The frame on screen: the end of the recording outside a replay. */
  readonly frame: number;
  /** Where a step would start, or `null` outside a replay and with nothing to step from. */
  readonly stepsFrom: number | null;
  readonly canAdd: boolean;
}

/** What of a marker anything here is worked out from. */
const isSameMarker = (a: ReplayMarker, b: ReplayMarker | undefined): boolean =>
  a.frame === b?.frame && a.pressFrame === b.pressFrame && a.origin === b.origin && a.incidentCount === b.incidentCount;

const areSameMarkers = (a: readonly ReplayMarker[], b: readonly ReplayMarker[]): boolean =>
  a.length === b.length && a.every((marker, index) => isSameMarker(marker, b[index]));

/** Returns what reads the markers as they are now, `null` when they can't be told: the same object while nothing in it has changed. */
export function createMarkersReader(): () => MarkersReading | null {
  let last: MarkersReading | null = null;

  return () => {
    const context = readReplayContext();

    if (!context.ok) return (last = null);

    const listed = context.store.markers.list(context.scope);
    const markers = last !== null && areSameMarkers(last.markers, listed) ? last.markers : listed;
    const frame = context.frame;
    const stepsFrom = context.inReplay ? resolveMarkerViewStart(context) : null;
    const canAdd = canAddMarker(context);

    if (
      last === null ||
      last.markers !== markers ||
      last.frame !== frame ||
      last.stepsFrom !== stepsFrom ||
      last.canAdd !== canAdd
    ) {
      last = { markers, frame, stepsFrom, canAdd };
    }

    return last;
  };
}

/** The markers in the contract's words. */
export function markersState({ markers, frame, stepsFrom, canAdd }: MarkersReading): ReplayMarkersState {
  const pick = (marker: ReplayMarker): MarkerPick => ({
    number: markers.indexOf(marker) + 1,
    origin: markerOriginOf(marker),
  });
  const near = (nearest: NearestMarker | null): NearMarker | null =>
    nearest && { ...pick(nearest.marker), within: Math.ceil(nearest.distance / FRAMES_PER_SECOND) };
  const step = (direction: MarkerDirection): MarkerPick | null => {
    if (stepsFrom === null) return null;

    const walked = walkRecordedEntries(markers, stepsFrom, direction, 1);

    return walked.hit ? pick(walked.entry) : null;
  };
  const playing = stepsFrom === null ? -1 : markerIndexAt(markers, stepsFrom);

  return {
    places: markers.map((marker) => marker.frame / FRAMES_PER_SECOND),
    at: frame / FRAMES_PER_SECOND,
    canAdd,
    playing: playing === -1 ? null : playing + 1,
    reviewed: stepsFrom === null ? null : reviewedMarkerOrigin(markers, stepsFrom),
    next: step("next"),
    previous: step("previous"),
    nearest: near(nearestMarker(markers, frame)),
    nearestOwn: near(nearestMarker(ownMarkers(markers), frame)),
  };
}
