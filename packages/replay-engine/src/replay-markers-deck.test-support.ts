/** The engine over a fake replay and a real marker store, for the tests of what reads and changes the markers. */
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { type ILogger, silentLogger } from "@iracedeck/logger";
import {
  _resetReplaySessionStore,
  initializeReplaySessionStore,
  type ReplayMarker,
  type ReplaySessionStore,
} from "@iracedeck/replay-store";
import { type Mock, vi } from "vitest";

import { fakeReplay, type FakeReplay, type FakeReplayOptions } from "./replay-command-gate.test-support.js";
import type { ReplayCameraGroups } from "./replay-engine-env.js";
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
  /** What the Marker jump camera setting says (#2023). */
  view: "keep" | "car" | "car-camera";
  /** What the camera shows, beside what the fake replay does. */
  camera: Partial<TelemetryData>;
  groups: ReplayCameraGroups | null;
  isDirectorChoosing: boolean;
  isSavedReplay: boolean;
  /** Shows a marker's view: an entry among the replay's own calls. */
  readonly showView: Mock<(carNumberRaw: number, groupNum: number | null) => boolean>;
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
    view: "keep",
    camera: {},
    groups: null,
    isDirectorChoosing: false,
    isSavedReplay: false,
    showView: vi.fn((carNumberRaw, groupNum) => {
      sim.calls.push(`showView ${carNumberRaw} ${groupNum}`);

      return true;
    }),
    frames: () => store.markers.list().map(({ frame }) => frame),
  };
  const telemetry = () => {
    const read: TelemetryData | null = sim.telemetry();

    return read && { ...read, ...made.camera };
  };
  const state = steppedReplayState(telemetry, () => made.sessionInfo);

  store.setActiveSession({ subSessionId: 0, track: "a track", series: "a series" });

  for (const marker of markers) store.markers.add({ frame: 0, sessionNum: 0, sessionTimeMs: 0, ...marker });

  resetEngine({
    replay: () => sim.replay,
    readTelemetry: telemetry,
    inReplay: () => state.getReplayState().inReplay,
    isSavedReplay: () => made.isSavedReplay,
    connected: () => made.connected,
    seekHold: (hold) => state.noteReplaySeekHold(hold),
    now: () => Date.now(),
    logger,
    controller: {
      getSessionInfo: () => made.sessionInfo,
      getReplayState: (nowMs: number) => state.getReplayState(nowMs),
    } as never,
    markerCamera: {
      setting: () => made.view,
      groups: () => made.groups,
      showView: (carNumberRaw, groupNum) => made.showView(carNumberRaw, groupNum),
      isDirectorChoosing: () => made.isDirectorChoosing,
    },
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
