/**
 * A deck over a replay, for the recordings of what Replay Control's keys and
 * dial send and draw (#2141, #2143). Everything between the telemetry, the
 * image and the broadcast is real, the replay engine and its gate included;
 * iRacing's replay is `fakeReplay`, and a camera switch and a key press are
 * noted.
 */
import { _resetKeyboard, type IKeyboardService, initializeKeyboard, type KeyCombination } from "@iracedeck/deck-core";
import { getCommands, getController } from "@iracedeck/deck-iracing";
import { CAR_CYCLE_BINDING_KEY_LIST } from "@iracedeck/deck-iracing/car-cycle-bindings";
import type { SDKBundle, TelemetryData } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { configureReplayEngine } from "@iracedeck/replay-engine";
import type { ReplaySpeed } from "@iracedeck/replay-engine/testing";
import { type FakeReplay, fakeReplay, resetEngine } from "@iracedeck/replay-engine/testing";
import { raceSessionInfo } from "@iracedeck/sim-events-iracing/testing";
import { createHash } from "node:crypto";
import { vi } from "vitest";

import { type DeckSlot, LiveDeck, type LiveDeckOptions, type SimMemory } from "../../shared/live-deck.test-support.js";
import { _resetReplayBusyIndicator } from "../../shared/replay-busy-indicator.js";

export const SPEEDS: Readonly<Record<string, ReplaySpeed>> = {
  paused: { speed: 0, slowMotion: false },
  "1x": { speed: 1, slowMotion: false },
  "4x": { speed: 4, slowMotion: false },
  "16x": { speed: 16, slowMotion: false },
  "1/2x": { speed: 2, slowMotion: true },
  "1/16x": { speed: 16, slowMotion: true },
  "1/17x": { speed: 17, slowMotion: true },
  "-1x": { speed: -1, slowMotion: false },
  "-16x": { speed: -16, slowMotion: false },
  "-1/4x": { speed: -4, slowMotion: true },
};

export const FRAME = 100_000;
/** Where each of iRacing's searches lands. */
const LANDINGS = {
  nextLap: (from: number) => from + 5_000,
  prevLap: (from: number) => from - 5_000,
  nextIncident: (from: number) => from + 9_000,
  prevIncident: (from: number) => from - 9_000,
  nextSession: (from: number) => from + 90_000,
  prevSession: () => 0,
};
/** An image as a short name of its own. */
export const hash = (image: string): string => createHash("sha256").update(image).digest("hex").slice(0, 12);
/** The replay on screen: `fakeReplay`'s cursor and speed, with a camera on a car of the recorded race. */
export class ReplayMemory implements SimMemory {
  sim!: FakeReplay;
  camCarIdx = 0;
  connected = true;
  /** The `SessionTick` the sim's clock stands at, or null while it runs. */
  stoppedAt: number | null = null;
  session: unknown = raceSessionInfo();
  /** Lays values over the telemetry, of the replay as it reads now. */
  overlay: (telemetry: TelemetryData) => Partial<TelemetryData> = () => ({});

  isConnected(): boolean {
    return this.connected;
  }

  getTelemetry(): TelemetryData | null {
    if (!this.connected) return null;

    const telemetry = this.sim.telemetry();

    return {
      ...telemetry,
      SessionTick: this.stoppedAt ?? telemetry.SessionTick,
      CamCarIdx: this.camCarIdx,
      CamGroupNumber: 9,
      CamCameraNumber: 2,
      PlayerCarIdx: 0,
      CarIdxPosition: Array.from({ length: 64 }, (_, carIdx) => (carIdx < 30 ? carIdx + 1 : 0)),
      ...this.overlay(telemetry),
    } as TelemetryData;
  }

  getSessionInfo(): unknown {
    return this.connected ? this.session : null;
  }
}

/** What went out and what was drawn, from one press on. */
export interface Heard {
  readonly sent: string[];
  readonly drawn: Record<string, string[]>;
}

export class ReplayDeck {
  readonly memory = new ReplayMemory();
  readonly deck: LiveDeck;
  private heard: Heard = { sent: [], drawn: {} };
  /** The image on each key, so that sending the same one again is not taken for a change. */
  private readonly shown = new Map<string, string>();

  constructor(slots: readonly DeckSlot[], boundTo: LiveDeckOptions["boundTo"] = {}) {
    this.deck = new LiveDeck({
      slots,
      advance: (ms) => vi.advanceTimersByTimeAsync(ms),
      memory: this.memory,
      bound: CAR_CYCLE_BINDING_KEY_LIST,
      boundTo,
      onInstalled: (bundle) => this.install(bundle),
      onDraw: (id, image) => {
        const next = hash(image);

        if (this.shown.get(id) === next) return;

        this.shown.set(id, next);
        (this.heard.drawn[id] ??= []).push(next);
      },
    });
  }

  /** Called with each camera command that goes out, before it is noted. */
  onCameraSwitch: (name: string, args: readonly unknown[]) => void = () => {};

  async start(speed: ReplaySpeed): Promise<void> {
    this.load(speed);
    await this.deck.start();
    await this.settle();
  }

  /** Another replay in the sim, at the same frame and at `speed`. */
  load(speed: ReplaySpeed, finds: "landing" | "nothing" = "landing"): void {
    this.memory.sim = fakeReplay({
      frame: FRAME,
      speed,
      minSeekMs: 300,
      speedLagMs: 60,
      searches: finds === "nothing" ? {} : LANDINGS,
    });
  }

  settle(): Promise<unknown> {
    return vi.advanceTimersByTimeAsync(4_000);
  }

  listen(): Heard {
    this.heard = { sent: [], drawn: {} };
    this.memory.sim.calls.length = 0;

    return this.heard;
  }

  /** The sent commands are the replay's, the camera's and the key presses, in one order. */
  private install({ commands }: SDKBundle): void {
    const note = (line: string): true => {
      this.heard.sent.push(line);

      return true;
    };
    const { replay } = fakeReplay();

    for (const name of Object.keys(replay)) {
      Object.assign(commands.replay, {
        [name]: (...args: unknown[]) => {
          note([name, ...args].join(" "));

          return (this.memory.sim.replay[name] as (...args: unknown[]) => boolean)(...args);
        },
      });
    }

    for (const name of ["switchPos", "switchNum", "focusOnLeader", "focusOnIncident", "focusOnMostExciting"]) {
      Object.assign(commands.camera, {
        [name]: (...args: unknown[]) => {
          this.onCameraSwitch(name, args);

          return note(`camera ${name} ${args.join(" ")}`);
        },
      });
    }

    Object.assign(commands.camera, { noteCarKeyTapped: () => note("camera noteCarKeyTapped") });

    const keyboard: IKeyboardService = initializeKeyboard();

    vi.spyOn(keyboard, "sendKeyCombination").mockImplementation(async (keys: KeyCombination) =>
      note(`key ${keys.key}`),
    );
    configureReplayEngine({
      controller: getController(),
      replay: () => getCommands().replay,
      camera: () => getCommands().camera,
      markerCamera: {
        setting: () => undefined,
        groups: () => null,
        showView: () => true,
        isDirectorChoosing: () => false,
      },
      now: () => Date.now(),
      logger: silentLogger,
      settings: { replayJumpPlayback: () => undefined, fastestLapSearchDelayMs: () => undefined },
    });
  }
}

let running: ReplayDeck | null = null;

/** Before each test: the fake clock at one moment, and the engine as at the plugin's start. */
export function beginReplayTest(): void {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 28, 12));
  resetEngine();
}

export async function startReplayDeck(deck: ReplayDeck, speed: ReplaySpeed): Promise<ReplayDeck> {
  running = deck;
  await deck.start(speed);

  return deck;
}

/** After each test: the running deck off the screen, and everything it set up gone. */
export async function endReplayTest(): Promise<void> {
  try {
    await running?.deck.stop();
  } finally {
    running = null;
    resetEngine();
    _resetReplayBusyIndicator();
    _resetKeyboard();
    vi.useRealTimers();
  }
}
