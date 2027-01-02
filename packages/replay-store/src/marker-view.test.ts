import { describe, expect, it } from "vitest";

import { markerCameraGroup, markerCar, type MarkerViewInput, resolveMarkerView } from "./marker-view.js";
import type { ReplayMarker } from "./replay-markers.js";

const marker = (fields: Record<string, unknown> = {}): ReplayMarker => ({
  frame: 600,
  sessionNum: 0,
  sessionTimeMs: 0,
  carIdx: 3,
  carNumberRaw: 42,
  cameraGroup: "TV1",
  ...fields,
});

const resolve = (input: Partial<MarkerViewInput>) =>
  resolveMarkerView({
    marker: marker(),
    view: "car-camera",
    carNumberNow: 42,
    group: { kind: "found", groupNum: 11 },
    onCamera: { carIdx: 7, groupNum: 2 },
    ...input,
  });

const CAR = { carIdx: 3, carNumberRaw: 42 };

describe("what a marker stores of its view (#2023)", () => {
  it("is a car and a camera group", () => {
    expect(markerCar(marker())).toEqual(CAR);
    expect(markerCar(marker({ carIdx: 0, carNumberRaw: 0 }))).toEqual({ carIdx: 0, carNumberRaw: 0 });
    expect(markerCameraGroup(marker())).toBe("TV1");
  });

  it.each([{ carIdx: undefined }, { carNumberRaw: undefined }, { carIdx: "3" }, { carNumberRaw: Number.NaN }])(
    "has no car with %j",
    (fields) => {
      expect(markerCar(marker(fields))).toBeNull();
    },
  );

  it.each([undefined, "", "  ", 11, null])("has no camera with the group %j", (cameraGroup) => {
    expect(markerCameraGroup(marker({ cameraGroup }))).toBeNull();
  });
});

describe("resolveMarkerView (#2023)", () => {
  it("switches nothing when the setting keeps the camera", () => {
    expect(resolve({ view: "keep" })).toEqual({ switches: false, reason: "the setting keeps the camera" });
  });

  it("switches nothing for a marker without a car, though it has a camera", () => {
    expect(resolve({ marker: marker({ carIdx: undefined }), carNumberNow: null })).toEqual({
      switches: false,
      reason: "the marker has no car",
    });
  });

  it.each([null, 7])("switches nothing when the number now at the index is %s", (carNumberNow) => {
    expect(resolve({ carNumberNow })).toMatchObject({ switches: false });
  });

  it("switches to the car alone under Marker's car, whatever group it stores", () => {
    expect(resolve({ view: "car" })).toEqual({ switches: true, car: CAR, groupNum: null });
  });

  it("switches to the car and its group together under Marker's car and camera", () => {
    expect(resolve({})).toEqual({ switches: true, car: CAR, groupNum: 11 });
  });

  it.each([null, { kind: "absent" }, { kind: "ambiguous" }] as const)(
    "still switches the car when the group is %j",
    (group) => {
      expect(resolve({ group })).toEqual({ switches: true, car: CAR, groupNum: null });
    },
  );

  it("switches nothing when the camera shows it already", () => {
    expect(resolve({ view: "car", onCamera: { carIdx: 3, groupNum: 2 } })).toMatchObject({ switches: false });
    expect(resolve({ onCamera: { carIdx: 3, groupNum: 11 } })).toMatchObject({ switches: false });
    expect(resolve({ group: { kind: "absent" }, onCamera: { carIdx: 3, groupNum: 2 } })).toMatchObject({
      switches: false,
    });
  });

  it("switches for the same car in another group", () => {
    expect(resolve({ onCamera: { carIdx: 3, groupNum: 2 } })).toEqual({ switches: true, car: CAR, groupNum: 11 });
  });

  it("says what the jump brings along when it isn't told what is on camera", () => {
    expect(resolve({ onCamera: null })).toEqual({ switches: true, car: CAR, groupNum: 11 });
  });
});
