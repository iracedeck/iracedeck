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
import type { ReplaySpeed } from "@iracedeck/replay-engine/testing";
import { raceSessionInfo } from "@iracedeck/sim-events-iracing/testing";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const idOf = (settings: Settings): string => JSON.stringify(settings);

/** One press's record, `speed` first: what went out, and the images of the pressed key and the followers. */
function lineOf({ sent, drawn }: Heard, pressed: string): Record<string, unknown> {
  const shown = [...new Set([pressed, ...FOLLOWERS.map(idOf)])].filter((id) => drawn[id]);

  return { sent, drawn: Object.fromEntries(shown.map((id) => [id, drawn[id].join(" ")])) };
}

beforeEach(beginReplayTest);
afterEach(endReplayTest);

function startAt(speed: ReplaySpeed): Promise<ReplayDeck> {
  const action = new ReplayControl() as never;

  return startReplayDeck(new ReplayDeck(KEYS.map((settings) => ({ id: idOf(settings), action, settings }))), speed);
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
