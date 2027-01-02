import { describe, expect, it } from "vitest";

import { incidentLandingFrame, MARKER_ORIGIN_INCIDENT, markerLandingFrame } from "./replay-landing.js";
import { addMarker, nextMarker, previousMarker, type ReplayMarker } from "./replay-markers.js";

describe("where a jump to an incident lands (#1641)", () => {
  it("five seconds before it, in the replay's numbering", () => {
    expect(incidentLandingFrame(40_000)).toBe(39_759);
  });

  it("no further back than the start", () => {
    expect(incidentLandingFrame(241)).toBe(0);
    expect(incidentLandingFrame(100)).toBe(0);
  });

  it("the marker added at it lands on the same frame", () => {
    expect(markerLandingFrame({ frame: 39_700, origin: MARKER_ORIGIN_INCIDENT })).toBe(incidentLandingFrame(40_000));
  });

  it("a marker the driver placed, or one of an origin not known here, lands on its own", () => {
    expect(markerLandingFrame({ frame: 39_700 })).toBe(39_700);
    expect(markerLandingFrame({ frame: 39_700, origin: "a newer build's" })).toBe(39_700);
  });

  it("is what tells whether a marker is there already, and what is next to the replay", () => {
    const at = (frame: number): ReplayMarker => ({ frame, sessionNum: 0, sessionTimeMs: 0 });
    const markers = [{ ...at(1_000), origin: MARKER_ORIGIN_INCIDENT }];

    // It lands on 1 059.
    expect(addMarker(markers, at(999))).toBe(false);
    expect(addMarker(markers, at(1_119))).toBe(false);
    expect(addMarker(markers, at(998))).toBe(true);
    expect(addMarker(markers, at(1_120))).toBe(true);

    expect(nextMarker(markers, 998)?.frame).toBe(1_000);
    expect(nextMarker(markers, 999)?.frame).toBe(1_120);
    expect(previousMarker(markers, 1_059)?.frame).toBe(998);
    expect(previousMarker(markers, 1_058)).toBeNull();
  });

  it("keeps the markers in order: none is added close enough for the lag to swap two", () => {
    const made = (frame: number, origin?: string): ReplayMarker => ({ frame, origin, sessionNum: 0, sessionTimeMs: 0 });
    const markers = [made(1_000, MARKER_ORIGIN_INCIDENT)];

    for (let frame = 800; frame < 1_200; frame++) addMarker(markers, made(frame));

    const landings = markers.map(markerLandingFrame);

    expect(markers.length).toBeGreaterThan(3);
    expect(landings).toEqual([...landings].sort((a, b) => a - b));
  });
});
