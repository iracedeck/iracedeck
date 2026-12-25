import { describe, expect, it } from "vitest";

import {
  CAMERA_GROUP_UNSEEN_DAYS,
  cameraGroupCutoff,
  DEFAULT_CAMERA_GROUP_UNSEEN_DAYS,
  isCameraGroupUnseenSince,
} from "./camera-catalog.js";

const CUTOFF = new Date("2026-11-08T12:00:00.000Z");
const NONE: ReadonlySet<string> = new Set();
const group = (lastSeen: string, name = "Drone") => ({ name, lastSeen });

describe("removing many remembered camera groups (#1987)", () => {
  it("offers the default among the choices", () => {
    expect(CAMERA_GROUP_UNSEEN_DAYS).toContain(DEFAULT_CAMERA_GROUP_UNSEEN_DAYS);
  });

  it("puts the cutoff the given days back, and none for null", () => {
    expect(cameraGroupCutoff(30, new Date("2026-12-08T12:00:00.000Z"))).toEqual(CUTOFF);
    expect(cameraGroupCutoff(null, CUTOFF)).toBeNull();
  });

  it("takes a name seen before the cutoff, not at or after it", () => {
    expect(isCameraGroupUnseenSince(group("2026-11-08T11:59:59.999Z"), CUTOFF, NONE)).toBe(true);
    expect(isCameraGroupUnseenSince(group("2026-11-08T12:00:00.000Z"), CUTOFF, NONE)).toBe(false);
    expect(isCameraGroupUnseenSince(group("2026-11-09T12:00:00.000Z"), CUTOFF, NONE)).toBe(false);
  });

  it("counts a missing or unreadable time as old", () => {
    expect(isCameraGroupUnseenSince(group(""), CUTOFF, NONE)).toBe(true);
    expect(isCameraGroupUnseenSince(group("yesterday"), CUTOFF, NONE)).toBe(true);
  });

  it("takes every name for a null cutoff, and never one to keep", () => {
    expect(isCameraGroupUnseenSince(group("2026-11-09T12:00:00.000Z"), null, NONE)).toBe(true);
    expect(isCameraGroupUnseenSince(group(""), CUTOFF, new Set(["Drone"]))).toBe(false);
    expect(isCameraGroupUnseenSince(group(""), null, new Set(["Drone"]))).toBe(false);
  });
});
