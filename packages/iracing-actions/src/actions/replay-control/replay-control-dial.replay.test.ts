/**
 * Replay Control's dial in a replay: every rotation mode turned and every
 * gesture made, held to what it sent and drew before it went through the
 * neutral contract (#2143).
 *
 * The golden holds, for each input, the commands in the order they went out
 * and what the dial's screen read a moment later and once all was at rest: its
 * texts, and a hash of the whole image. A difference FAILS. After a deliberate
 * change, regenerate it with `DECK_GOLDEN_UPDATE=1 pnpm test <this file>` and
 * say in the pull request what changed.
 */
import { dataUriToSvg } from "@iracedeck/deck-core";
import { CAR_CYCLE_BINDING_KEYS } from "@iracedeck/deck-iracing/car-cycle-bindings";
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import type { ReplaySpeed } from "@iracedeck/replay-engine/testing";
import { _resetReplaySessionStore, initializeReplaySessionStore } from "@iracedeck/replay-store";
import { raceSessionInfo } from "@iracedeck/sim-events-iracing/testing";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REPLAY_DIAL_GESTURES, REPLAY_DIAL_MODES } from "./replay-control-dial-settings.js";
import { ReplayControl } from "./replay-control.js";
import {
  beginReplayTest,
  endReplayTest,
  hash,
  type Heard,
  ReplayDeck,
  SPEEDS,
  startReplayDeck,
} from "./replay-deck.test-support.js";

const GOLDEN_URL = new URL("./__golden__/replay-control-dial.json", import.meta.url);
const UPDATE_GOLDEN = process.env.DECK_GOLDEN_UPDATE === "1";

/** The dials turned, one for each rotation mode. */
const TURNED = REPLAY_DIAL_MODES;
/** The gestures that send something, "mode-default" where it differs from the mode it is on. */
const GESTURES = REPLAY_DIAL_GESTURES.filter((gesture) => gesture !== "none");
const TURNS = [1, -1, 3, -3] as const;

const gestureDial = (gesture: string): string => `gesture ${gesture}`;
const LAP_DIAL = "lap";
const JUMP_KEY = "jump to beginning";

const SESSION_STARTS = [0, 30_000, 60_000];
const RACE_LAP_FRAMES = 5_400;
const RACE_LAPS_RECORDED = 18;
const CAR_COUNT = 30;

/** Practice, qualifying and a race, as the session info lists them. */
function weekendSession(simMode: "full" | "replay"): unknown {
  const session = structuredClone(raceSessionInfo()) as {
    WeekendInfo: { SimMode: string };
    SessionInfo: { Sessions: Record<string, unknown>[] };
  };
  const [race] = session.SessionInfo.Sessions;

  session.WeekendInfo.SimMode = simMode;
  session.SessionInfo.Sessions = [
    { SessionNum: 0, SessionType: "Practice", SessionLaps: "unlimited", SessionTime: "600.0000 sec" },
    { SessionNum: 1, SessionType: "Lone Qualify", SessionLaps: "2", SessionTime: "600.0000 sec" },
    { ...race, SessionNum: 2 },
  ];

  return session;
}

/** Where the replay is, and the cars of the field: number 1 on camera leads, and they run spread round the lap. */
function fieldAt({ ReplayFrameNum: frame = 0, IsReplayPlaying: isReplay }: TelemetryData): Partial<TelemetryData> {
  const perCar = <T>(value: (carIdx: number) => T, none: T): T[] =>
    Array.from({ length: 64 }, (_, carIdx) => (carIdx < CAR_COUNT ? value(carIdx) : none));

  return {
    ReplaySessionNum: isReplay ? SESSION_STARTS.findLastIndex((start) => start <= frame) : 0,
    CarIdxLapDistPct: perCar((carIdx) => ((carIdx * 7) % CAR_COUNT) / CAR_COUNT, -1),
    CarIdxLapCompleted: perCar((carIdx) => 9 - Math.floor(carIdx / 10), -1),
    CarIdxTrackSurface: perCar(() => 3, -1),
  } as Partial<TelemetryData>;
}

/** The session starts, and the camera car's laps of qualifying and the race, as recorded while they were driven. */
function recordWeekend(): void {
  const store = initializeReplaySessionStore({ directory: "/nowhere", logger: silentLogger });
  const car = { sessionUniqueId: 1, carIdx: 0, carNumberRaw: 1, userId: 1000 };

  store.setActiveSession({ subSessionId: 0, track: "a track", series: "a series" });
  SESSION_STARTS.forEach((frame, sessionNum) => store.sessions.record({ sessionNum, sessionUniqueId: 1, frame }));

  for (const lap of [1, 2]) store.laps.recordLapStart({ ...car, sessionNum: 1, lap, frame: 33_000 + lap * 5_000 });

  for (let lap = 1; lap <= RACE_LAPS_RECORDED; lap++) {
    store.laps.recordLapStart({ ...car, sessionNum: 2, lap, frame: 62_000 + (lap - 1) * RACE_LAP_FRAMES });
  }
}

interface Scene {
  /** A replay saved to a file, rather than watched from inside the session. */
  readonly isSaved?: boolean;
  readonly isRecorded?: boolean;
  /** Watching the live session, with no replay on screen. */
  readonly isLive?: boolean;
  /** The speeds the replay is at when the dial is used. */
  readonly speeds: readonly string[];
}

class DialDeck {
  private constructor(
    private readonly live: ReplayDeck,
    private readonly scene: Scene,
  ) {}

  static async start(scene: Scene, speed: ReplaySpeed): Promise<DialDeck> {
    const action = new ReplayControl() as never;
    const dial = (id: string, settings: Record<string, unknown>) =>
      ({ id, action, surface: "dial", settings: { dial: settings } }) as const;

    if (scene.isRecorded) recordWeekend();

    const slots = [
      ...TURNED.map((mode) => dial(mode, { mode })),
      ...GESTURES.map((gesture) =>
        dial(gestureDial(gesture), { mode: "track-order", pressAction: gesture, longPressAction: gesture }),
      ),
      { id: JUMP_KEY, action, settings: { mode: "jump-to-beginning" } },
    ];
    const live = new ReplayDeck(slots, {
      [CAR_CYCLE_BINDING_KEYS.next]: "f5",
      [CAR_CYCLE_BINDING_KEYS.previous]: "f6",
    });

    live.memory.session = weekendSession(scene.isSaved ? "replay" : "full");
    live.memory.overlay = fieldAt;
    live.onCameraSwitch = (name, [target]) => {
      // The number a car is switched by is one more than its index.
      if (name === "switchNum") live.memory.camCarIdx = (target as number) - 1;
    };

    return new DialDeck(await startReplayDeck(live, speed), scene);
  }

  /** The replay as it was at the start, at `speed`, and at rest. */
  async begin(speed: ReplaySpeed, finds: "landing" | "nothing" = "landing"): Promise<Heard> {
    this.live.memory.camCarIdx = 0;
    this.live.load(speed, finds);

    if (this.scene.isLive) this.live.memory.sim.leave();

    await this.live.settle();

    return this.live.listen();
  }

  turn(id: string, ticks: number): Promise<void> {
    return this.live.deck.rotate(id, ticks);
  }

  down(id: string): Promise<void> {
    return this.live.deck.dialDown(id);
  }

  up(id: string): Promise<void> {
    return this.live.deck.dialUp(id);
  }

  async jumpToBeginning(): Promise<void> {
    await this.live.deck.keyDown(JUMP_KEY);
    await this.live.deck.keyUp(JUMP_KEY);
    await wait(50);
  }

  /** The screen's texts in their order, and a hash of all of it. */
  screen(id: string): string {
    const { image } = this.live.deck.outputs.get(id)!;
    const texts = [...dataUriToSvg(image).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(([, text]) => text);

    return `${texts.join(" | ")} #${hash(image)}`;
  }

  /** What an input just made sends and draws until all is at rest. */
  async outcome({ sent }: Heard, id: string, restMs = 4_000): Promise<Record<string, unknown>> {
    await wait(200);

    const soon = this.screen(id);

    await wait(restMs);

    return { sent: [...sent], soon, atRest: this.screen(id) };
  }
}

const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

const SCENES: Readonly<Record<string, Scene>> = {
  "a recorded session's replay": { isRecorded: true, speeds: ["paused", "1x", "-1/4x"] },
  "a replay with no record": { speeds: ["1x"] },
  "a saved replay": { isSaved: true, speeds: ["paused"] },
  "the live session": { isLive: true, speeds: ["paused"] },
};

beforeEach(beginReplayTest);

afterEach(async () => {
  await endReplayTest();
  _resetReplaySessionStore();
});

const seen: Record<string, unknown> = {};

function check(name: string, value: unknown): void {
  seen[name] = value;

  if (UPDATE_GOLDEN) return;

  const golden = JSON.parse(readFileSync(GOLDEN_URL, "utf-8")) as Record<string, unknown>;

  expect(value).toEqual(golden[name]);
}

describe.each(Object.entries(SCENES))("Replay Control's dial in %s", (sceneName, scene) => {
  it.each(scene.speeds)("turned from %s", { timeout: 120_000 }, async (speed) => {
    const deck = await DialDeck.start(scene, SPEEDS[speed]);
    const lines: Record<string, unknown> = {};

    for (const mode of TURNED) {
      for (const ticks of TURNS) {
        const heard = await deck.begin(SPEEDS[speed]);

        await deck.turn(mode, ticks);
        lines[`${mode} ${ticks}`] = await deck.outcome(heard, mode);
      }

      // A quick spin, and one that turns back part of the way.
      for (const turns of [
        [1, 1, 1],
        [2, 2, -1],
      ]) {
        const heard = await deck.begin(SPEEDS[speed]);

        for (const ticks of turns) {
          await deck.turn(mode, ticks);
          await wait(30);
        }

        lines[`${mode} ${turns.join(", ")}`] = await deck.outcome(heard, mode);
      }
    }

    check(`${sceneName}, turned from ${speed}`, lines);
  });

  it.each(scene.speeds)("pressed and held from %s", { timeout: 120_000 }, async (speed) => {
    const deck = await DialDeck.start(scene, SPEEDS[speed]);
    const lines: Record<string, unknown> = {};

    for (const gesture of GESTURES) {
      const id = gestureDial(gesture);
      const pressed = await deck.begin(SPEEDS[speed]);

      await deck.down(id);
      await wait(80);
      await deck.up(id);

      const press = await deck.outcome(pressed, id);
      const held = await deck.begin(SPEEDS[speed]);

      await deck.down(id);
      await wait(700);

      const preview = deck.screen(id);

      await deck.up(id);
      lines[gesture] = { press, hold: { preview, ...(await deck.outcome(held, id)) } };
    }

    check(`${sceneName}, pressed from ${speed}`, lines);
  });
});

describe("Replay Control's dial while the replay is moving", () => {
  it("turned and pressed during a jump", { timeout: 120_000 }, async () => {
    const deck = await DialDeck.start(SCENES["a recorded session's replay"], SPEEDS["1x"]);
    const lines: Record<string, unknown> = {};

    for (const mode of TURNED) {
      const heard = await deck.begin(SPEEDS["1x"]);

      await deck.jumpToBeginning();
      await deck.turn(mode, 2);
      lines[mode] = await deck.outcome(heard, mode);
    }

    for (const gesture of GESTURES) {
      const id = gestureDial(gesture);
      const heard = await deck.begin(SPEEDS["1x"]);

      await deck.jumpToBeginning();
      await deck.down(id);
      await deck.up(id);
      lines[id] = await deck.outcome(heard, id);
    }

    check("during a jump", lines);
  });

  it("turned and pressed during its own search", { timeout: 120_000 }, async () => {
    const deck = await DialDeck.start(SCENES["a replay with no record"], SPEEDS["1x"]);
    const lines: Record<string, unknown> = {};

    for (const mode of TURNED) {
      const heard = await deck.begin(SPEEDS["1x"]);

      await deck.turn(LAP_DIAL, 2);
      await wait(50);
      await deck.turn(mode, 1);
      lines[mode] = await deck.outcome(heard, mode);
    }

    for (const gesture of GESTURES) {
      const id = gestureDial(gesture);
      const heard = await deck.begin(SPEEDS["1x"]);

      await deck.turn(LAP_DIAL, 2);
      await wait(50);
      await deck.down(id);
      await deck.up(id);
      lines[id] = await deck.outcome(heard, id);
    }

    check("during a search", lines);
  });

  it("a search that finds nothing", { timeout: 120_000 }, async () => {
    const deck = await DialDeck.start(SCENES["a replay with no record"], SPEEDS["1x"]);
    const lines: Record<string, unknown> = {};

    for (const mode of ["lap", "session", "incident"]) {
      const heard = await deck.begin(SPEEDS["1x"], "nothing");

      await deck.turn(mode, 2);
      lines[mode] = await deck.outcome(heard, mode, 120_000);
    }

    check("nothing found", lines);
  });
});

it.runIf(UPDATE_GOLDEN)("writes the golden", () => {
  writeFileSync(GOLDEN_URL, `${JSON.stringify(seen, null, 2)}\n`);
});
