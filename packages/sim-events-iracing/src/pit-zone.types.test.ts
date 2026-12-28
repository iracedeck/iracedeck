/**
 * The pit-zone clip exists twice (issue #2067), as the fuel lap does
 * (`fuel-history.types.test.ts`): event-bus declares the `pitLane.zoneClipped`
 * payload inline, track-data declares what the store keeps.
 */
import type * as Bus from "@iracedeck/event-bus";
import type * as TrackData from "@iracedeck/track-data";
import { describe, expectTypeOf, it } from "vitest";

describe("the pit-zone clip matches across event-bus and track-data (issue #2067)", () => {
  it("in every field", () => {
    expectTypeOf<TrackData.PitZoneClip>().toEqualTypeOf<Bus.PitZoneClip>();
  });
});
