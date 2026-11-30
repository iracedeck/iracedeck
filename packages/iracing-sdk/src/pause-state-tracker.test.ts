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
      tracker.step(read(1), 0),
      tracker.step(read(1), SIM_PAUSE_THRESHOLD_MS - 1),
      tracker.step(null, SIM_PAUSE_THRESHOLD_MS),
      tracker.step(null, SIM_PAUSE_THRESHOLD_MS + 10),
      tracker.step(read(1), 2000),
      tracker.step(read(2), 2010),
      tracker.step(read(3), 2020),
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
    tracker.step(read(1), 0);

    expect(tracker.read().paused).toBe(false);
  });

  it("noteRead records an off-poll advance without an edge; the next step tells the resume", () => {
    const tracker = new PauseStateTracker();
    tracker.step(read(1), 0);
    tracker.step(read(1), 600);
    expect(tracker.read().paused).toBe(true);

    tracker.noteRead(read(2), 700);
    expect(tracker.read().paused).toBe(true);

    expect(tracker.step(null, 710)).toEqual({ paused: false, atMs: 710 });
  });

  it("noteRead keeps a running sim running when the off-poll read took the buffer the poll would have read", () => {
    const tracker = new PauseStateTracker();
    tracker.step(read(1), 0);
    tracker.noteRead(read(2), 400);

    expect(tracker.step(null, 600)).toBeNull();
    expect(tracker.read().paused).toBe(false);
  });

  describe("reset", () => {
    it("ends a pause, reporting the edge, and starts again with nothing read", () => {
      const tracker = new PauseStateTracker();
      tracker.step(read(1), 0);
      tracker.step(read(1), 600);

      expect(tracker.reset(900)).toEqual({ paused: false, atMs: 900 });
      expect(tracker.read()).toEqual({ paused: false, sinceMs: 900, lastTick: null, lastAdvanceAt: null });
    });

    it("reports nothing when running", () => {
      const tracker = new PauseStateTracker();
      tracker.step(read(1), 0);

      expect(tracker.reset(100)).toBeNull();
      expect(tracker.read()).toEqual({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null });
    });

    it("makes the first read after it an advance, whatever tick the sim stands at", () => {
      const tracker = new PauseStateTracker();
      tracker.step(read(5), 0);
      tracker.reset(100);

      tracker.step(read(5), 200);
      expect(tracker.step(read(5), 699)).toBeNull();
      expect(tracker.step(read(5), 700)).toEqual({ paused: true, atMs: 700 });
    });
  });
});
