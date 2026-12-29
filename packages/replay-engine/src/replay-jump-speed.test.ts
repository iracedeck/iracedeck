import { beforeEach, describe, expect, it } from "vitest";

import { _configureReplayEngine, _resetReplayEngineEnv } from "./replay-engine-env.js";
import {
  isSameSpeed,
  readReplayJumpPlayback,
  resolveReplayJumpSpeed,
  speedFromMultiplier,
} from "./replay-jump-speed.js";

function setPlayback(value: unknown): void {
  _configureReplayEngine({ settings: { replayJumpPlayback: () => value, fastestLapSearchDelayMs: () => undefined } });
}

describe("replay-jump-speed", () => {
  beforeEach(() => {
    _resetReplayEngineEnv();
  });

  it("reads the Replay jump playback setting through the engine, unreadable as remember", () => {
    setPlayback("play");
    expect(readReplayJumpPlayback()).toBe("play");

    setPlayback(42);
    expect(readReplayJumpPlayback()).toBe("remember");
  });

  it("resolves the speed a jump leaves", () => {
    const captured = { speed: 4, slowMotion: true };

    expect(resolveReplayJumpSpeed("play", captured)).toEqual({ speed: 1, slowMotion: false });
    expect(resolveReplayJumpSpeed("stopped", captured)).toEqual({ speed: 0, slowMotion: false });
    expect(resolveReplayJumpSpeed("remember", captured)).toBe(captured);
  });

  it.each([
    [0, 0, false],
    [1, 1, false],
    [-16, -16, false],
    [0.25, 4, true],
    [-0.5, -2, true],
    [1 / 16, 16, true],
    // Between two speeds, and past the ends.
    [0.9, 1, false],
    [0.7, 2, true],
    [0.3, 3, true],
    [1.5, 2, false],
    [40, 16, false],
    [-0.01, -16, true],
  ])("takes %d as the nearest speed iRacing has", (multiplier, speed, slowMotion) => {
    expect(speedFromMultiplier(multiplier)).toEqual({ speed, slowMotion });
  });

  it("compares speeds by value, the slow-motion flag meaning nothing at 0", () => {
    expect(isSameSpeed({ speed: 0, slowMotion: true }, { speed: 0, slowMotion: false })).toBe(true);
    expect(isSameSpeed({ speed: 4, slowMotion: true }, { speed: 4, slowMotion: false })).toBe(false);
    expect(isSameSpeed({ speed: -4, slowMotion: true }, { speed: -4, slowMotion: true })).toBe(true);
    expect(isSameSpeed({ speed: 2, slowMotion: false }, { speed: 2, slowMotion: false })).toBe(true);
  });
});
