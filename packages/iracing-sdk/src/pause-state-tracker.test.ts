import type { TelemetryData } from "@iracedeck/iracing-native";
import { describe, expect, it } from "vitest";

import { PauseStateTracker } from "./pause-state-tracker.js";
import { SIM_PAUSE_THRESHOLD_MS } from "./telemetry-features.js";

const read = (sessionTick: number): TelemetryData => ({ SessionTick: sessionTick }) as TelemetryData;

describe("PauseStateTracker (#1759)", () => {
  it("starts running with nothing read", () => {
    expect(new PauseStateTracker().read()).toEqual({
      paused: false,
      sinceMs: null,
      lastTick: null,
      lastAdvanceAt: null,
    });
  });

  it("reports each edge once, on the step that decides it", () => {
    const tracker = new PauseStateTracker();
    const edges = [
      tracker.step(read(1), 0, true),
      tracker.step(read(1), SIM_PAUSE_THRESHOLD_MS - 1, true),
      tracker.step(null, SIM_PAUSE_THRESHOLD_MS, true),
      tracker.step(null, SIM_PAUSE_THRESHOLD_MS + 10, true),
      tracker.step(read(1), 2000, true),
      tracker.step(read(2), 2010, true),
      tracker.step(read(3), 2020, true),
    ];

    expect(edges).toEqual([
      null,
      null,
      { paused: true, atMs: SIM_PAUSE_THRESHOLD_MS },
      null,
      null,
      { paused: false, atMs: 2010 },
      null,
    ]);
    expect(tracker.read()).toMatchObject({ paused: false, sinceMs: 2010, lastTick: 3 });
  });

  it("never pauses with the clock alone: only a step decides", () => {
    const tracker = new PauseStateTracker();
    tracker.step(read(1), 0, true);

    expect(tracker.read().paused).toBe(false);
  });

  it("noteRead records an off-poll advance without an edge; the next step tells the resume", () => {
    const tracker = new PauseStateTracker();
    tracker.step(read(1), 0, true);
    tracker.step(read(1), 600, true);
    expect(tracker.read().paused).toBe(true);

    tracker.noteRead(read(2), 700, true);
    expect(tracker.read().paused).toBe(true);

    expect(tracker.step(null, 710, true)).toEqual({ paused: false, atMs: 710 });
  });

  it("noteRead keeps a running sim running when the off-poll read took the buffer the poll would have read", () => {
    const tracker = new PauseStateTracker();
    tracker.step(read(1), 0, true);
    tracker.noteRead(read(2), 400, true);

    expect(tracker.step(null, 600, true)).toBeNull();
    expect(tracker.read().paused).toBe(false);
  });

  it("noteRead out of the live view turns the rule off without an edge, so null steps in a view still live report no pause", () => {
    const tracker = new PauseStateTracker();
    tracker.step(read(1), 0, true);
    tracker.noteRead(read(2), 100, false);

    const edges = [];

    for (let nowMs = 110; nowMs <= 1000; nowMs += 10) edges.push(tracker.step(null, nowMs, true));

    expect(edges.filter((edge) => edge !== null)).toEqual([]);
    expect(tracker.read()).toEqual({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null });
  });

  it("noteRead out of the live view leaves a standing pause for the next step to end and report", () => {
    const tracker = new PauseStateTracker();
    tracker.step(read(1), 0, true);
    tracker.step(read(1), 600, true);

    tracker.noteRead(read(1), 700, false);
    expect(tracker.read().paused).toBe(true);

    expect(tracker.step(null, 710, true)).toEqual({ paused: false, atMs: 710 });
  });

  describe("out of the live view (amended 2026-11-30)", () => {
    it("reports no pause, however long the clock stands still", () => {
      const tracker = new PauseStateTracker();
      const edges = [tracker.step(read(1), 0, true)];

      for (let nowMs = 10; nowMs <= 900; nowMs += 10) edges.push(tracker.step(read(1), nowMs, false));

      expect(edges.filter((edge) => edge !== null)).toEqual([]);
      expect(tracker.read().paused).toBe(false);
    });

    it("reports the end of a pause on the first step out of it", () => {
      const tracker = new PauseStateTracker();
      tracker.step(read(1), 0, true);
      tracker.step(read(1), 600, true);

      expect(tracker.step(read(1), 610, false)).toEqual({ paused: false, atMs: 610 });
      expect(tracker.step(read(1), 620, false)).toBeNull();
    });

    it("measures the half second from the return to the live view", () => {
      const tracker = new PauseStateTracker();
      tracker.step(read(1), 0, false);
      tracker.step(read(1), 900, false);

      expect(tracker.step(read(1), 1000, true)).toBeNull();
      expect(tracker.step(read(1), 1499, true)).toBeNull();
      expect(tracker.step(read(1), 1500, true)).toEqual({ paused: true, atMs: 1500 });
    });
  });

  describe("reset", () => {
    it("ends a pause, reporting the edge, and starts again with nothing read", () => {
      const tracker = new PauseStateTracker();
      tracker.step(read(1), 0, true);
      tracker.step(read(1), 600, true);

      expect(tracker.reset(900)).toEqual({ paused: false, atMs: 900 });
      expect(tracker.read()).toEqual({ paused: false, sinceMs: 900, lastTick: null, lastAdvanceAt: null });
    });

    it("reports nothing when running", () => {
      const tracker = new PauseStateTracker();
      tracker.step(read(1), 0, true);

      expect(tracker.reset(100)).toBeNull();
      expect(tracker.read()).toEqual({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null });
    });

    it("makes the first read after it an advance, whatever tick the sim stands at", () => {
      const tracker = new PauseStateTracker();
      tracker.step(read(5), 0, true);
      tracker.reset(100);

      tracker.step(read(5), 200, true);
      expect(tracker.step(read(5), 699, true)).toBeNull();
      expect(tracker.step(read(5), 700, true)).toEqual({ paused: true, atMs: 700 });
    });
  });
});
