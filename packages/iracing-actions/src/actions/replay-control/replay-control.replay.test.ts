/**
 * Every key mode of Replay Control pressed in a replay, from each kind of
 * speed, held to what it sent and drew before it went through the neutral
 * contract (#2141). Everything between the telemetry, the image and the
 * broadcast is real, the replay engine and its gate included; iRacing's replay
 * is `fakeReplay`, and a camera switch and a key press are recorded.
 *
 * The golden holds, for each press, the commands in the order they went out
 * and every image the pressed key and the keys that show the speed were given,
 * as hashes, a run of equal ones once. A difference FAILS. After a deliberate
 * change, regenerate it with `DECK_GOLDEN_UPDATE=1 pnpm test <this file>` and
 * say in the pull request what changed.
 */
import { _resetKeyboard, type IKeyboardService, initializeKeyboard, type KeyCombination } from "@iracedeck/deck-core";
import { getCommands, getController } from "@iracedeck/deck-iracing";
import { CAR_CYCLE_BINDING_KEY_LIST } from "@iracedeck/deck-iracing/car-cycle-bindings";
import type { SDKBundle, TelemetryData } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { configureReplayEngine, type ReplaySpeed } from "@iracedeck/replay-engine";
import { type FakeReplay, fakeReplay, resetEngine } from "@iracedeck/replay-engine/testing";
import { raceSessionInfo } from "@iracedeck/sim-events-iracing/testing";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type DeckSlot, LiveDeck, type SimMemory } from "../../shared/live-deck.test-support.js";
import { _resetReplayBusyIndicator } from "../../shared/replay-busy-indicator.js";
import { ReplayControl } from "./replay-control.js";

const GOLDEN_URL = new URL("./__golden__/replay-control-keys.json", import.meta.url);
const UPDATE_GOLDEN = process.env.DECK_GOLDEN_UPDATE === "1";

type Settings = Record<string, unknown>;

/** The keys that follow the speed, whichever key is pressed. */
const FOLLOWERS: readonly Settings[] = [{ mode: "play-pause" }, { mode: "play-backward" }, { mode: "speed-display" }];

const KEYS: readonly Settings[] = [
  ...FOLLOWERS,
  { mode: "stop" },
  { mode: "fast-forward" },
  { mode: "fast-forward", stepRate: 3 },
  { mode: "rewind" },
  { mode: "rewind", stepRate: 3 },
  { mode: "slow-motion" },
  { mode: "slow-motion", stepRate: 15 },
  { mode: "slow-motion-rewind" },
  { mode: "slow-motion-rewind", stepRate: 15 },
  { mode: "frame-forward" },
  { mode: "frame-backward" },
  { mode: "speed-increase" },
  { mode: "speed-decrease" },
  { mode: "set-speed" },
  { mode: "set-speed", speed: "16" },
  { mode: "set-speed", speed: "s4" },
  { mode: "next-session" },
  { mode: "prev-session" },
  { mode: "next-lap" },
  { mode: "prev-lap" },
  { mode: "next-incident" },
  { mode: "prev-incident" },
  { mode: "jump-to-beginning" },
  { mode: "jump-to-live" },
  { mode: "jump-to-my-car" },
  { mode: "jump-to-fastest-lap" },
  { mode: "jump-to-fastest-lap", fastestLapTarget: "always-my-car" },
  { mode: "jump-to-race-start" },
  { mode: "next-car" },
  { mode: "prev-car" },
  { mode: "next-car-number" },
  { mode: "prev-car-number" },
  { mode: "focus-on-leader" },
  { mode: "focus-on-incident" },
  { mode: "focus-on-most-exciting" },
  { mode: "switch-by-position", position: 3 },
  { mode: "switch-by-position", position: 40_000 },
  { mode: "switch-by-car-number", carNumber: "7" },
  { mode: "switch-by-car-number", carNumber: "099" },
  { mode: "focus-select-car" },
];

const SPEEDS: Readonly<Record<string, ReplaySpeed>> = {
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

const FRAME = 100_000;
/** Where each of iRacing's searches lands. */
const LANDINGS = {
  nextLap: (from: number) => from + 5_000,
  prevLap: (from: number) => from - 5_000,
  nextIncident: (from: number) => from + 9_000,
  prevIncident: (from: number) => from - 9_000,
  nextSession: (from: number) => from + 90_000,
  prevSession: () => 0,
};
const idOf = (settings: Settings): string => JSON.stringify(settings);
const hash = (image: string): string => createHash("sha256").update(image).digest("hex").slice(0, 12);

/** The replay on screen: `fakeReplay`'s cursor and speed, with a camera on a car of the recorded race. */
class ReplayMemory implements SimMemory {
  sim!: FakeReplay;
  camCarIdx = 0;
  connected = true;
  /** The `SessionTick` the sim's clock stands at, or null while it runs. */
  stoppedAt: number | null = null;
  session = raceSessionInfo();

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
    } as TelemetryData;
  }

  getSessionInfo(): unknown {
    return this.connected ? this.session : null;
  }
}

/** What went out and what was drawn, from one press on. */
interface Heard {
  readonly sent: string[];
  readonly drawn: Record<string, string[]>;
}

class ReplayDeck {
  readonly memory = new ReplayMemory();
  readonly deck: LiveDeck;
  private heard: Heard = { sent: [], drawn: {} };
  /** The image on each key, so that sending the same one again is not taken for a change. */
  private readonly shown = new Map<string, string>();

  constructor() {
    const action = new ReplayControl();
    const slots: DeckSlot[] = KEYS.map((settings) => ({ id: idOf(settings), action: action as never, settings }));

    this.deck = new LiveDeck({
      slots,
      advance: (ms) => vi.advanceTimersByTimeAsync(ms),
      memory: this.memory,
      bound: CAR_CYCLE_BINDING_KEY_LIST,
      onInstalled: (bundle) => this.install(bundle),
      onDraw: (id, image) => {
        const next = hash(image);

        if (this.shown.get(id) === next) return;

        this.shown.set(id, next);
        (this.heard.drawn[id] ??= []).push(next);
      },
    });
  }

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
      Object.assign(commands.camera, { [name]: (...args: unknown[]) => note(`camera ${name} ${args.join(" ")}`) });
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
      now: () => Date.now(),
      logger: silentLogger,
      settings: { replayJumpPlayback: () => undefined, fastestLapSearchDelayMs: () => undefined },
    });
  }
}

/** One press's record, `speed` first: what went out, and the images of the pressed key and the followers. */
function lineOf({ sent, drawn }: Heard, pressed: string): Record<string, unknown> {
  const shown = [...new Set([pressed, ...FOLLOWERS.map(idOf)])].filter((id) => drawn[id]);

  return { sent, drawn: Object.fromEntries(shown.map((id) => [id, drawn[id].join(" ")])) };
}

let replayDeck: ReplayDeck | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 28, 12));
  resetEngine();
});

afterEach(async () => {
  await replayDeck?.deck.stop();
  replayDeck = null;
  resetEngine();
  _resetReplayBusyIndicator();
  _resetKeyboard();
  vi.useRealTimers();
});

async function startAt(speed: ReplaySpeed): Promise<ReplayDeck> {
  replayDeck = new ReplayDeck();
  await replayDeck.start(speed);

  return replayDeck;
}

const seen: Record<string, unknown> = {};

function check(name: string, value: unknown): void {
  seen[name] = value;

  if (UPDATE_GOLDEN) return;

  const golden = JSON.parse(readFileSync(GOLDEN_URL, "utf-8")) as Record<string, unknown>;

  expect(value).toEqual(golden[name]);
}

describe("Replay Control's keys in a replay", () => {
  it.each(Object.entries(SPEEDS))("press by press from %s", { timeout: 120_000 }, async (name, speed) => {
    const live = await startAt(speed);
    const lines: Record<string, unknown> = {};

    for (const id of KEYS.map(idOf)) {
      live.load(speed);
      await live.settle();

      const heard = live.listen();

      await live.deck.keyDown(id);
      await vi.advanceTimersByTimeAsync(80);
      await live.deck.keyUp(id);
      await live.settle();
      lines[id] = lineOf(heard, id);
    }

    check(`pressed from ${name}`, lines);
  });

  it.each(["paused", "1x"])("held for two seconds from %s", { timeout: 120_000 }, async (name) => {
    const live = await startAt(SPEEDS[name]);
    const lines: Record<string, unknown> = {};

    for (const id of KEYS.map(idOf)) {
      live.load(SPEEDS[name]);
      await live.settle();

      const heard = live.listen();

      await live.deck.keyDown(id);
      await vi.advanceTimersByTimeAsync(2_000);
      await live.deck.keyUp(id);
      await live.settle();
      lines[id] = lineOf(heard, id);
    }

    check(`held from ${name}`, lines);
  });

  it("pressed while a jump is under way", { timeout: 120_000 }, async () => {
    const live = await startAt(SPEEDS["1x"]);
    const lines: Record<string, unknown> = {};

    for (const id of KEYS.map(idOf)) {
      live.load(SPEEDS["1x"]);
      await live.settle();

      const heard = live.listen();

      await live.deck.keyDown(idOf({ mode: "jump-to-beginning" }));
      await vi.advanceTimersByTimeAsync(50);
      await live.deck.keyDown(id);
      await live.deck.keyUp(id);
      await live.settle();
      lines[id] = lineOf(heard, id);
    }

    check("during a jump", lines);
  });

  it.each(["paused", "1x"])("a search that finds nothing, from %s", { timeout: 120_000 }, async (name) => {
    const live = await startAt(SPEEDS[name]);
    const lines: Record<string, unknown> = {};

    for (const mode of ["next-session", "prev-session", "next-lap", "prev-lap", "next-incident", "prev-incident"]) {
      const id = idOf({ mode });

      live.load(SPEEDS[name], "nothing");
      await live.settle();

      const heard = live.listen();

      await live.deck.keyDown(id);
      await live.deck.keyUp(id);
      await vi.advanceTimersByTimeAsync(180_000);
      lines[id] = lineOf(heard, id);
    }

    check(`nothing found from ${name}`, lines);
  });

  it("a key that comes back while its press is worked on has the busy mark in its first image", async () => {
    const live = await startAt(SPEEDS["1x"]);
    const search = idOf({ mode: "next-lap" });
    const waiting = idOf({ mode: "play-pause" });
    const atRest = live.deck.outputs.get(search)!.image;

    await live.deck.keyDown(search);
    await live.deck.keyUp(search);
    await live.deck.keyDown(waiting);
    await live.deck.keyUp(waiting);

    for (const id of [search, waiting]) {
      const marked = live.deck.outputs.get(id)!.image;

      await live.deck.disappear(id);
      await live.deck.appear(id);
      expect(live.deck.outputs.get(id)).toEqual({ image: marked, draws: 1 });
    }

    expect(live.deck.outputs.get(search)!.image).not.toBe(atRest);
    await live.settle();
    expect(live.deck.outputs.get(search)!.image).toBe(atRest);
  });

  it("a pause from iRacing's own bar reaches the keys, though the clock stops with it", async () => {
    const live = await startAt(SPEEDS["1x"]);
    const playPause = idOf({ mode: "play-pause" });
    const playing = live.deck.outputs.get(playPause)!.image;

    // The bar is not the plugin's: the replay is told straight, and the clock stands from the same moment.
    live.memory.stoppedAt = live.memory.sim.telemetry().SessionTick ?? 0;
    live.memory.sim.replay.setPlaySpeed(0, false);
    await live.settle();

    expect(live.deck.outputs.get(playPause)!.image).not.toBe(playing);
  });

  it("what each key shows with no press", async () => {
    const live = await startAt(SPEEDS["4x"]);
    const images = (): Record<string, string> =>
      Object.fromEntries([...live.deck.outputs].map(([id, { image }]) => [id, hash(image)]));

    check("shown at 4x", images());

    const session = raceSessionInfo();
    const { Sessions: sessions } = (session as { SessionInfo: { Sessions: { SessionType: string }[] } }).SessionInfo;

    for (const each of sessions) each.SessionType = "Practice";

    live.memory.session = session;
    await live.settle();
    check("shown with no race in the replay", images());

    live.memory.connected = false;
    // Until the controller has noticed, and the sim has been gone long enough to count as absent.
    await vi.advanceTimersByTimeAsync(12_000);
    check("shown with no sim", images());
  });

  it.runIf(UPDATE_GOLDEN)("writes the golden", () => {
    writeFileSync(GOLDEN_URL, `${JSON.stringify(seen, null, 2)}\n`);
  });
});
