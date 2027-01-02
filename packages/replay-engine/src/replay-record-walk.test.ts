import { describe, expect, it } from "vitest";

import {
  recordedIndexAt,
  type RecordedSpanRule,
  type ReplayWalkDirection,
  walkRecordedEntries,
  walkRecordedIndex,
} from "./replay-record-walk.js";

/** {@link walkRecordedEntries} over bare frames with no rule — the marker walk — reduced to where it lands. */
function stepFrames(frames: readonly number[], anchor: number, direction: ReplayWalkDirection, steps: number) {
  const walked = walkRecordedEntries(
    frames.map((frame) => ({ frame })),
    anchor,
    direction,
    steps,
  );

  return walked.hit ? { frame: walked.entry.frame, steps: walked.steps } : null;
}

describe("walkRecordedEntries without a rule (the marker walk)", () => {
  const list = [1_000, 2_000, 3_000, 4_000];

  describe("Next: the first landing more than 60 frames past the anchor", () => {
    it("skips an entry 60 frames ahead or less, and takes one 61 ahead", () => {
      expect(stepFrames(list, 1_940, "next", 1)).toEqual({ frame: 3_000, steps: 1 });
      expect(stepFrames(list, 1_939, "next", 1)).toEqual({ frame: 2_000, steps: 1 });
    });

    it("from on an entry goes to the one after it", () => {
      expect(stepFrames(list, 2_000, "next", 1)).toEqual({ frame: 3_000, steps: 1 });
    });

    it("from before the list is its first entry", () => {
      expect(stepFrames(list, 0, "next", 1)).toEqual({ frame: 1_000, steps: 1 });
    });

    it("is a miss past the last entry's window", () => {
      expect(stepFrames(list, 3_940, "next", 1)).toBeNull();
      expect(stepFrames(list, 9_000, "next", 1)).toBeNull();
    });
  });

  describe("Previous: the entry the anchor is in past 120 frames, else the one before", () => {
    it("within 120 frames of an entry goes to the one before it", () => {
      expect(stepFrames(list, 3_000, "previous", 1)).toEqual({ frame: 2_000, steps: 1 });
      expect(stepFrames(list, 3_120, "previous", 1)).toEqual({ frame: 2_000, steps: 1 });
    });

    it("more than 120 frames past an entry goes back to that entry", () => {
      expect(stepFrames(list, 3_121, "previous", 1)).toEqual({ frame: 3_000, steps: 1 });
    });

    it("is a miss before the list, and on its first entry", () => {
      expect(stepFrames(list, 999, "previous", 1)).toBeNull();
      expect(stepFrames(list, 1_050, "previous", 1)).toBeNull();
    });
  });

  describe("steps", () => {
    it("moves further entries after the first step", () => {
      expect(stepFrames(list, 1_000, "next", 2)).toEqual({ frame: 3_000, steps: 2 });
      expect(stepFrames(list, 4_500, "previous", 3)).toEqual({ frame: 2_000, steps: 3 });
    });

    it("stops at either end and reports the steps it took", () => {
      expect(stepFrames(list, 1_500, "next", 10)).toEqual({ frame: 4_000, steps: 3 });
      expect(stepFrames(list, 3_500, "previous", 10)).toEqual({ frame: 1_000, steps: 3 });
    });

    it("zero steps is a miss", () => {
      expect(stepFrames(list, 0, "next", 0)).toBeNull();
      expect(stepFrames(list, 9_000, "previous", 0)).toBeNull();
    });

    it("an empty list is a miss", () => {
      expect(stepFrames([], 0, "next", 1)).toBeNull();
      expect(stepFrames([], 0, "previous", 1)).toBeNull();
    });
  });
});

describe("walkRecordedEntries with a span rule (#1426)", () => {
  /** Entries numbered like laps: consecutive numbers follow each other in the record. */
  type Numbered = { frame: number; n: number };
  const closed: RecordedSpanRule<Numbered> = { adjacent: (a, b) => b.n === a.n + 1, lastSpanOpen: false };
  const open: RecordedSpanRule<Numbered> = { ...closed, lastSpanOpen: true };
  // 1, 2, 3, then a gap, then 7, 8, 9.
  const list: Numbered[] = [1, 2, 3, 7, 8, 9].map((n) => ({ frame: n * 1_000, n }));

  it("steps more than one entry and stops before a gap, reporting the steps it took", () => {
    expect(walkRecordedEntries(list, 1_500, "next", 5, closed)).toMatchObject({ hit: true, index: 2, steps: 2 });
    expect(walkRecordedEntries(list, 8_500, "previous", 5, closed)).toMatchObject({ hit: true, index: 3, steps: 2 });
  });

  it("a first step that would cross a gap is a miss", () => {
    expect(walkRecordedEntries(list, 2_950, "next", 3, closed)).toEqual({ hit: false, reason: "gap in the record" });
    expect(walkRecordedEntries(list, 7_050, "previous", 1, closed)).toEqual({
      hit: false,
      reason: "gap in the record",
    });
  });

  it("an anchor in no recorded span is outside the record", () => {
    // Before the list, in the entry before the gap, and past a closed last entry.
    expect(walkRecordedEntries(list, 500, "next", 1, closed)).toEqual({ hit: false, reason: "outside the record" });
    expect(walkRecordedEntries(list, 3_500, "previous", 1, closed)).toEqual({
      hit: false,
      reason: "outside the record",
    });
    expect(walkRecordedEntries(list, 9_500, "previous", 1, closed)).toEqual({
      hit: false,
      reason: "outside the record",
    });
  });

  it("an open last span takes an anchor past the last entry", () => {
    expect(walkRecordedEntries(list, 9_500, "previous", 1, open)).toMatchObject({ hit: true, index: 5, steps: 1 });
    expect(walkRecordedEntries(list, 9_500, "next", 1, open)).toEqual({ hit: false, reason: "nothing that way" });
  });

  it("without a rule the walk crosses every pair, as Replay Markers always has", () => {
    expect(walkRecordedEntries(list, 2_500, "next", 3)).toMatchObject({ hit: true, index: 4, steps: 3 });
    expect(walkRecordedEntries(list, 500, "next", 1)).toMatchObject({ hit: true, index: 0, steps: 1 });
  });
});

describe("walkRecordedEntries with a landing (#1426)", () => {
  const list = [1_000, 2_000, 3_000].map((frame) => ({ frame }));
  const landing = (entry: { frame: number }) => entry.frame + 120;

  it("Previous measures its window from the landing of the entry the anchor is in", () => {
    // 2 200 is 200 past the start but 80 past the landing: still in the window, so the one before.
    expect(walkRecordedEntries(list, 2_200, "previous", 1, undefined, landing)).toMatchObject({ hit: true, index: 0 });
    expect(walkRecordedEntries(list, 2_241, "previous", 1, undefined, landing)).toMatchObject({ hit: true, index: 1 });
  });

  it("the entry the anchor is in and Next are still found on the recorded frames", () => {
    // Between a start and its landing the anchor is in that entry: Previous goes before it.
    expect(walkRecordedEntries(list, 2_050, "previous", 1, undefined, landing)).toMatchObject({ hit: true, index: 0 });
    expect(walkRecordedEntries(list, 2_050, "next", 1, undefined, landing)).toMatchObject({ hit: true, index: 2 });
    expect(walkRecordedEntries(list, 1_939, "next", 1, undefined, landing)).toMatchObject({ hit: true, index: 1 });
  });

  it("with no landing the windows are the marker ones, on the entry itself", () => {
    expect(walkRecordedEntries(list, 2_120, "previous", 1)).toMatchObject({ hit: true, index: 0 });
    expect(walkRecordedEntries(list, 2_121, "previous", 1)).toMatchObject({ hit: true, index: 1 });
  });
});

describe("walkRecordedIndex", () => {
  it("one step stays on the start and counts one", () => {
    expect(walkRecordedIndex(4, 1, "next", 1)).toEqual({ index: 1, steps: 1 });
    expect(walkRecordedIndex(4, 1, "next", 0)).toEqual({ index: 1, steps: 1 });
  });

  it("clamps at either end and counts only what it moved", () => {
    expect(walkRecordedIndex(4, 1, "next", 9)).toEqual({ index: 3, steps: 3 });
    expect(walkRecordedIndex(4, 1, "previous", 9)).toEqual({ index: 0, steps: 2 });
  });
});

describe("recordedIndexAt", () => {
  it("names the entry at the frame or up to 120 frames past it, else -1", () => {
    expect(recordedIndexAt([1_000, 2_000], 2_120)).toBe(1);
    expect(recordedIndexAt([1_000, 2_000], 2_121)).toBe(-1);
    expect(recordedIndexAt([1_000, 2_000], 999)).toBe(-1);
  });
});
