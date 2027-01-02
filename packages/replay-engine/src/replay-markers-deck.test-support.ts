/** The engine over a fake replay and a real marker store, for the tests of what reads and changes the markers. */
import { type ILogger, silentLogger } from "@iracedeck/logger";
import {
  _resetReplaySessionStore,
  initializeReplaySessionStore,
  type ReplayMarker,
  type ReplaySessionStore,
} from "@iracedeck/replay-store";
import { vi } from "vitest";

import { fakeReplay, type FakeReplay, type FakeReplayOptions } from "./replay-command-gate.test-support.js";
import { resetEngine } from "./replay-engine-reset.test-support.js";
import { steppedReplayState } from "./replay-state.test-support.js";

export interface MarkersSim {
  readonly sim: FakeReplay;
  readonly store: ReplaySessionStore;
  /** What the engine logged, by level. */
  readonly logged: { info: string[]; debug: string[]; warn: string[] };
  connected: boolean;
  sessionInfo: unknown;
  /** How the settings say a jump leaves the replay. */
  playback: "remember" | "play" | "stopped";
  readonly frames: () => number[];
}

export function startMarkersSim(options: FakeReplayOptions, ...markers: Partial<ReplayMarker>[]): MarkersSim {
  const sim = fakeReplay(options);
  const store = initializeReplaySessionStore({ directory: "/nowhere", logger: silentLogger });
  const logged = { info: [] as string[], debug: [] as string[], warn: [] as string[] };
  const logger: ILogger = {
    ...silentLogger,
    info: (line) => void logged.info.push(line),
    debug: (line) => void logged.debug.push(line),
    warn: (line) => void logged.warn.push(line),
    createScope: () => logger,
  };
  const made: MarkersSim = {
    sim,
    store,
    logged,
    connected: true,
    sessionInfo: null,
    playback: "remember",
    frames: () => store.markers.list().map(({ frame }) => frame),
  };
  const state = steppedReplayState(
    () => sim.telemetry(),
    () => made.sessionInfo,
  );

  store.setActiveSession({ subSessionId: 0, track: "a track", series: "a series" });

  for (const marker of markers) store.markers.add({ frame: 0, sessionNum: 0, sessionTimeMs: 0, ...marker });

  resetEngine({
    replay: () => sim.replay,
    readTelemetry: () => sim.telemetry(),
    inReplay: () => state.getReplayState().inReplay,
    connected: () => made.connected,
    seekHold: (hold) => state.noteReplaySeekHold(hold),
    now: () => Date.now(),
    logger,
    controller: {
      getSessionInfo: () => made.sessionInfo,
      getReplayState: (nowMs: number) => state.getReplayState(nowMs),
    } as never,
    settings: { replayJumpPlayback: () => made.playback, fastestLapSearchDelayMs: () => undefined },
  });
  state.getReplayState();

  return made;
}

export function endMarkersSim(): void {
  resetEngine();
  _resetReplaySessionStore();
  vi.useRealTimers();
}
