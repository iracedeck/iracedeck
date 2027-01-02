/**
 * Replay Markers' keys and dial in a replay and from the car, held to what they
 * sent, stored and drew before they went through the neutral contract (#2146).
 * Everything between the telemetry, the image and the broadcast is real, the
 * replay engine, its gate and the marker store included; iRacing's replay is
 * `fakeReplay`.
 *
 * The golden holds, for each place in the recording, what every key and dial
 * reads there, and for each input the commands in the order they went out, the
 * markers it left, and what the pressed one read a moment later and once all was
 * at rest: its texts, and a hash of the whole image. A difference FAILS. After a
 * deliberate change, regenerate it with `DECK_GOLDEN_UPDATE=1 pnpm test <this
 * file>` and say in the pull request what changed.
 */
import { dataUriToSvg } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import {
  _resetReplaySessionStore,
  initializeReplaySessionStore,
  MARKER_ORIGIN_INCIDENT,
  type ReplayMarker,
  type ReplaySessionStore,
} from "@iracedeck/replay-store";
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  beginReplayTest,
  endReplayTest,
  FRAME,
  hash,
  ReplayDeck,
  SPEEDS,
  startReplayDeck,
} from "../replay-control/replay-deck.test-support.js";
import { ReplayMarkers } from "./replay-markers.js";

const GOLDEN_URL = new URL("./__golden__/replay-markers.json", import.meta.url);
const UPDATE_GOLDEN = process.env.DECK_GOLDEN_UPDATE === "1";

type Settings = Record<string, unknown>;

const KEYS: readonly Settings[] = [
  { mode: "add" },
  { mode: "add", secondsBack: 0, titleOverrides: { titleText: "MINE" }, colorOverrides: { graphic2Color: "#ffff00" } },
  { mode: "delete" },
  { mode: "delete", deleteWindow: 60 },
  { mode: "add-delete" },
  { mode: "add-delete", secondsBack: 0, deleteWindow: 2 },
  { mode: "next" },
  { mode: "previous" },
];

const DIALS: readonly Settings[] = [
  {},
  { pressAction: "delete", longPressAction: "add", tapAction: "add", longTouchAction: "delete", secondsBack: 0 },
  { pressAction: "none", longPressAction: "delete", deleteWindow: 60 },
];

const seconds = (count: number): number => count * 60;
const marker = (frame: number, more: Partial<ReplayMarker> = {}): ReplayMarker => ({
  frame,
  sessionNum: 0,
  sessionTimeMs: 0,
  ...more,
});
const incident = (frame: number, incidentCount?: unknown): ReplayMarker =>
  marker(frame, { origin: MARKER_ORIGIN_INCIDENT, incidentCount });

/** Around {@link FRAME}, where the replay is. */
const MARKERS: Readonly<Record<string, readonly ReplayMarker[]>> = {
  "no markers": [],
  "one playing": [
    marker(FRAME - seconds(90)),
    incident(FRAME - seconds(1), 4),
    incident(FRAME + seconds(30)),
    marker(FRAME + seconds(90)),
  ],
  "one behind": [incident(FRAME - seconds(40), 2), marker(FRAME - seconds(7)), incident(FRAME + seconds(8), 6)],
  "one of a newer build ahead": [marker(FRAME + seconds(3), { origin: "somewhere else" })],
  "one reached by where it was added": [marker(FRAME - seconds(50), { pressFrame: FRAME - seconds(5) })],
};

interface Scene {
  readonly speed: keyof typeof SPEEDS;
  /** Watching the live session, with no replay on screen. */
  readonly isLive?: boolean;
}

const SCENES: Readonly<Record<string, Scene>> = {
  "a paused replay": { speed: "paused" },
  "a replay playing": { speed: "1x" },
  "the car": { speed: "paused", isLive: true },
};

const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const idOf = (settings: Settings): string => JSON.stringify(settings);
const dialIdOf = (settings: Settings): string => `dial ${idOf(settings)}`;

let store: ReplaySessionStore;

class MarkerDeck {
  private constructor(private readonly live: ReplayDeck) {}

  static async start({ speed, isLive }: Scene): Promise<MarkerDeck> {
    const action = new ReplayMarkers() as never;
    const live = new ReplayDeck([
      ...KEYS.map((settings) => ({ id: idOf(settings), action, settings })),
      ...DIALS.map((dial) => ({ id: dialIdOf(dial), action, surface: "dial", settings: { dial } }) as const),
    ]);

    // The end of the recording is where the car is.
    live.memory.overlay = ({ IsReplayPlaying }) => (IsReplayPlaying ? {} : { ReplayFrameNumEnd: FRAME });
    await startReplayDeck(live, SPEEDS[speed]);

    const deck = new MarkerDeck(live);

    if (isLive) live.memory.sim.leave();

    return deck;
  }

  /** The replay as it was, with these markers alone. */
  async begin({ speed, isLive }: Scene, markers: readonly ReplayMarker[]): Promise<void> {
    // More than a screenful of seconds go by, so it starts over where it was.
    this.live.load(SPEEDS[speed]);

    if (isLive) this.live.memory.sim.leave();

    for (let left = store.markers.list(); left.length > 0; left = store.markers.list()) {
      store.markers.deleteNearest(left[0].frame);
    }

    for (const each of markers) store.markers.add(each);

    await wait(600);
    this.live.listen();
  }

  get deck(): ReplayDeck["deck"] {
    return this.live.deck;
  }

  screen(id: string): string {
    const { image } = this.live.deck.outputs.get(id)!;
    const texts = [...dataUriToSvg(image).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(([, text]) => text);

    return `${texts.join(" | ")} #${hash(image)}`;
  }

  screens(): Record<string, string> {
    return Object.fromEntries([...this.live.deck.outputs.keys()].map((id) => [id, this.screen(id)]));
  }

  /** What `input` sends, stores and draws until all is at rest. */
  async outcome(id: string, input: () => Promise<unknown>): Promise<Record<string, unknown>> {
    const { sent } = this.live.listen();

    await input();
    await wait(200);

    const soon = this.screen(id);

    await wait(1_500);

    const places = store.markers.list().map(({ frame }) => (frame - FRAME) / 60);

    return { sent: [...sent], soon, atRest: this.screen(id), markers: places.join(", ") };
  }
}

beforeEach(() => {
  beginReplayTest();
  store = initializeReplaySessionStore({ directory: "/nowhere", logger: silentLogger });
  store.setActiveSession({ subSessionId: 0, track: "a track", series: "a series" });
});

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

afterAll(() => {
  if (UPDATE_GOLDEN) writeFileSync(GOLDEN_URL, `${JSON.stringify(seen, null, 2)}\n`);
});

describe.each(Object.entries(SCENES))("Replay Markers in %s", (sceneName, scene) => {
  it("shows what each press would do", { timeout: 120_000 }, async () => {
    const deck = await MarkerDeck.start(scene);
    const lines: Record<string, unknown> = {};

    for (const [name, markers] of Object.entries(MARKERS)) {
      await deck.begin(scene, markers);
      lines[name] = deck.screens();
    }

    check(`${sceneName}, shown`, lines);
  });

  it("sends, stores and says what a press does", { timeout: 120_000 }, async () => {
    const deck = await MarkerDeck.start(scene);
    const lines: Record<string, unknown> = {};

    for (const [name, markers] of Object.entries(MARKERS)) {
      for (const id of KEYS.map(idOf)) {
        await deck.begin(scene, markers);
        lines[`${name}: ${id}`] = await deck.outcome(id, async () => {
          await deck.deck.keyDown(id);
          await wait(80);
          await deck.deck.keyUp(id);
        });
      }
    }

    check(`${sceneName}, keys`, lines);
  });

  it("sends, stores and says what a dial does", { timeout: 120_000 }, async () => {
    const deck = await MarkerDeck.start(scene);
    const lines: Record<string, unknown> = {};

    for (const [name, markers] of Object.entries(MARKERS)) {
      const run = async (what: string, id: string, input: () => Promise<unknown>): Promise<void> => {
        await deck.begin(scene, markers);
        lines[`${name}: ${id} ${what}`] = await deck.outcome(id, input);
      };

      const [first] = DIALS.map(dialIdOf);

      for (const turns of [[1], [-1], [3], [1, 1], [2, -1]]) {
        await run(`turned ${turns.join(", ")}`, first, async () => {
          for (const ticks of turns) {
            await deck.deck.rotate(first, ticks);
            await wait(30);
          }
        });
      }

      for (const id of DIALS.map(dialIdOf)) {
        await run("pressed", id, async () => {
          await deck.deck.dialDown(id);
          await wait(80);
          await deck.deck.dialUp(id);
        });

        let held = "";

        await run("held", id, async () => {
          await deck.deck.dialDown(id);
          await wait(900);
          held = deck.screen(id);
          await deck.deck.dialUp(id);
        });
        lines[`${name}: ${id} while held`] = held;
        await run("tapped", id, () => deck.deck.touch(id, false));
        await run("touched for long", id, () => deck.deck.touch(id, true));
      }
    }

    check(`${sceneName}, dials`, lines);
  });
});
