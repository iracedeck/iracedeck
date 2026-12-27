/**
 * The fuel lap types exist twice (issue #1081), as the pit-lane landmarks' do
 * (`pit-lane-landmarks.types.test.ts`): event-bus declares the
 * `fuel.lapRecorded` payload inline, track-data declares what the store keeps.
 * They are the same but for `sessionKind`, a closed list on the bus and any
 * string in a file a later version may have written.
 */
import type * as Bus from "@iracedeck/event-bus";
import type * as TrackData from "@iracedeck/track-data";
import { describe, expectTypeOf, it } from "vitest";

describe("fuel lap types match across event-bus and track-data (issue #1081)", () => {
  it("the car", () => {
    expectTypeOf<TrackData.FuelCarIdentity>().toEqualTypeOf<Bus.FuelCarIdentity>();
  });

  it("the lap, but for its session kind", () => {
    expectTypeOf<Omit<TrackData.FuelHistoryLap, "sessionKind">>().toEqualTypeOf<
      Omit<Bus.RecordedFuelLap, "sessionKind">
    >();
    expectTypeOf<Bus.RecordedFuelLap["sessionKind"]>().toExtend<TrackData.FuelHistoryLap["sessionKind"]>();
  });
});
