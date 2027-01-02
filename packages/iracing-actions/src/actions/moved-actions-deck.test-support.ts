/**
 * A deck over one moment of a race, with values laid over it, that notes every
 * binding and command its keys and dials ask for (#2146). Everything between
 * the telemetry, the image and the command is real.
 */
import { _resetVolumeTicks } from "@iracedeck/audio-feedback";
import { _resetAudio, initializeAudio } from "@iracedeck/audio-service";
import {
  _resetClipboard,
  _resetKeyboard,
  _resetPressSounds,
  dataUriToSvg,
  getBindingDispatcher,
  type IKeyboardService,
  initializeClipboard,
  initializeKeyboard,
  initPressSounds,
} from "@iracedeck/deck-core";
import type { SDKBundle, TelemetryData } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { configureReplayEngine } from "@iracedeck/replay-engine";
import { resetEngine } from "@iracedeck/replay-engine/testing";
import { raceSessionInfo, raceTicks } from "@iracedeck/sim-events-iracing/testing";
import path from "node:path";
import { vi } from "vitest";

import { type DeckSlot, LiveDeck, type SimMemory } from "../shared/live-deck.test-support.js";
import { soundless } from "../shared/silent-audio.test-support.js";
import { hash, wait } from "./pit-service-deck.test-support.js";

export type Settings = Record<string, unknown>;

/** What the sim says beside the recorded moment. */
export interface Scene {
  readonly telemetry?: Partial<TelemetryData>;
  /** Changes the session info, a copy of the recorded one. */
  readonly session?: (session: Record<string, Record<string, unknown>>) => void;
  /** Whether every key is pressed too, or only looked at. */
  readonly isPressed?: boolean;
}

export interface Outcome {
  readonly sent: string[];
  readonly soon: string;
  readonly atRest: string;
}

/** One frame in six is enough here, and each one costs the translator's whole round. */
const FRAME_MS = 100;
const TICKS_PER_FRAME = 6;
const RACE_MOMENT = 300;

/** Long enough for the slowest press to have gone out and a flash to be over. */
const REST_MS = 1_500;

class Moment implements SimMemory {
  connected = true;
  scene: Scene = {};
  private readonly tick = raceTicks({ from: RACE_MOMENT }).next().value as TelemetryData;
  private readonly startedAt = Date.now();
  private session: unknown = raceSessionInfo();

  show(scene: Scene): void {
    if (scene === this.scene) return;

    const session = structuredClone(raceSessionInfo()) as Record<string, Record<string, unknown>>;

    scene.session?.(session);
    this.scene = scene;
    this.session = session;
  }

  isConnected(): boolean {
    return this.connected;
  }

  getTelemetry(): TelemetryData | null {
    if (!this.connected) return null;

    const frames = Math.floor((Date.now() - this.startedAt) / FRAME_MS);

    return {
      ...this.tick,
      SessionTick: (this.tick.SessionTick as number) + frames * TICKS_PER_FRAME,
      SessionTime: (this.tick.SessionTime as number) + (frames * FRAME_MS) / 1000,
      ...this.scene.telemetry,
    } as TelemetryData;
  }

  getSessionInfo(): unknown {
    return this.connected ? this.session : null;
  }
}

const F_KEY = JSON.stringify({ type: "keyboard", key: "f3", code: "F3", modifiers: [] });

export class SpyDeck {
  private readonly moment = new Moment();
  private sent: string[] = [];
  private readonly live: LiveDeck;

  private constructor(
    slots: readonly DeckSlot[],
    private readonly bound: readonly string[],
  ) {
    this.live = new LiveDeck({
      slots,
      advance: wait,
      memory: this.moment,
      globalSettings: { ...Object.fromEntries(bound.map((binding) => [binding, F_KEY])), pressSound: "both" },
      onInstalled: (bundle) => this.listen(bundle),
    });
  }

  static async start(slots: readonly DeckSlot[], bound: readonly string[]): Promise<SpyDeck> {
    const deck = new SpyDeck(slots, bound);

    try {
      await deck.live.start();
      await wait(500);
    } catch (error) {
      // What failed first is what the test should say, and the next test needs a clean start.
      await deck.stop().catch(() => undefined);

      throw error;
    }

    return deck;
  }

  async stop(): Promise<void> {
    try {
      await this.live.stop();
    } finally {
      resetEngine();
      _resetVolumeTicks();
      _resetPressSounds();
      _resetKeyboard();
      _resetClipboard();
      _resetAudio();
    }
  }

  async show(scene: Scene): Promise<void> {
    const isNew = this.moment.scene !== scene;

    this.moment.show(scene);

    if (isNew) await wait(1_000);

    this.sent = [];
  }

  async setConnected(connected: boolean): Promise<void> {
    this.moment.connected = connected;
    await this.live.setConnected(connected);
  }

  screens(): Record<string, string> {
    return Object.fromEntries([...this.live.outputs.keys()].map((id) => [id, this.screen(id)]));
  }

  press(id: string, heldMs: number): Promise<Outcome> {
    return this.outcomeOf(
      id,
      heldMs,
      () => this.live.keyDown(id),
      () => this.live.keyUp(id),
    );
  }

  pressDial(id: string, heldMs: number): Promise<Outcome> {
    return this.outcomeOf(
      id,
      heldMs,
      () => this.live.dialDown(id),
      () => this.live.dialUp(id),
    );
  }

  turn(id: string, ticks: number): Promise<Outcome> {
    return this.outcomeOf(id, 0, () => this.live.rotate(id, ticks));
  }

  turnWhileDown(id: string, ticks: number): Promise<Outcome> {
    const down = async (): Promise<void> => {
      await this.live.dialDown(id);
      await this.live.rotate(id, ticks, true);
    };

    return this.outcomeOf(id, 80, down, () => this.live.dialUp(id));
  }

  touch(id: string, hold: boolean): Promise<Outcome> {
    return this.outcomeOf(id, 0, () => this.live.touch(id, hold));
  }

  private async outcomeOf(
    id: string,
    lastingMs: number,
    begin: () => Promise<void>,
    end?: () => Promise<void>,
  ): Promise<Outcome> {
    const begun = begin();

    await wait(lastingMs);

    const ended = end?.();

    await wait(120);

    const soon = this.screen(id);

    await wait(REST_MS);
    await Promise.all([begun, ended]);

    const { sent } = this;

    this.sent = [];

    return { sent, soon, atRest: this.screen(id) };
  }

  private screen(id: string): string {
    const { image } = this.live.outputs.get(id)!;

    if (image === "") return "";

    const texts = [...dataUriToSvg(image).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(([, text]) => text);

    return `${texts.join(" | ")} #${hash(image)}`;
  }

  private listen({ commands, controller }: SDKBundle): void {
    const note = (what: string): true => {
      this.sent.push(what);

      return true;
    };

    for (const [group, command] of Object.entries(commands)) {
      for (const name of methodsOf(command)) {
        const isAsync = command[name as keyof typeof command]?.constructor.name === "AsyncFunction";

        Object.assign(command, {
          [name]: (...args: unknown[]) => {
            note([`${group}.${name}`, ...args.map((arg) => JSON.stringify(arg))].join(" "));

            return isAsync ? Promise.resolve(true) : true;
          },
        });
      }
    }

    configureReplayEngine({
      controller,
      replay: () => commands.replay,
      camera: () => commands.camera,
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
    initializeClipboard(silentLogger, (text) => note(`copy ${text}`));
    initializeAudio(
      silentLogger,
      soundless({
        playOnChannel: (channel: number, file: string) => note(`play ${path.basename(file)} on ${channel}`),
      }),
    );

    initPressSounds({ play: (sound) => note(`press sound ${sound}`) });

    // As the dispatcher does: one without a key sends nothing. That it was asked for is still worth knowing.
    const bindings = getBindingDispatcher();
    const isSet = (binding: string): boolean => {
      const hasKey = this.bound.includes(binding);

      if (!hasKey) note(`no key for ${binding}`);

      return hasKey;
    };

    vi.spyOn(bindings, "tap").mockImplementation(async (binding, isStillWanted) =>
      isSet(binding) && isStillWanted?.() !== false ? note(`tap ${binding}`) : false,
    );
    vi.spyOn(bindings, "tapSequence").mockImplementation(async (keys) =>
      keys.length > 0 && keys.every(isSet) ? note(`tap ${keys.join(", ")}`) : false,
    );

    const held = new Map<string, string>();

    vi.spyOn(bindings, "hold").mockImplementation(async (contextId, binding) => {
      if (!isSet(binding)) return false;

      held.set(contextId, binding);

      return note(`hold ${binding}`);
    });
    vi.spyOn(bindings, "release").mockImplementation(async (contextId) => {
      if (held.has(contextId)) note(`release ${held.get(contextId)}`);

      held.delete(contextId);
    });

    const keyboard: IKeyboardService = initializeKeyboard();

    for (const name of methodsOf(keyboard)) {
      if (/^(send|press|release|hold)/.test(name))
        vi.spyOn(keyboard, name as "sendKeyCombination").mockImplementation(async (keys) =>
          note(`${name} ${JSON.stringify(keys)}`),
        );
    }
  }
}

function methodsOf(object: object): string[] {
  const names = Object.getOwnPropertyNames(Object.getPrototypeOf(object) as object);

  return names.filter(
    (name) => name !== "constructor" && typeof (object as Record<string, unknown>)[name] === "function",
  );
}
