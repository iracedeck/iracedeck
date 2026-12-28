/**
 * The race code held to the same events across a move (#2108): a recorded race
 * goes through the real translator tick by tick, and every event it publishes,
 * with its payload and its tick, is compared with a committed file (all but the
 * replay recorders' own, which have a check of theirs). The live
 * gaps the Session Info key shows are compared too, every five seconds.
 *
 * The golden is `__golden__/race-replay.jsonl`: per tape a header line, then one
 * line per event (`tick`, `event`, `data`) and per reading (`tick`, `gaps`).
 * A difference FAILS. After a deliberate change in behaviour, regenerate it with
 * `RACE_GOLDEN_UPDATE=1 pnpm test <this file>`, read the diff and list what
 * changed in the pull request.
 *
 * What the recording is, and what is laid over it, is in
 * `race-replay.test-support.ts`.
 */
import { _resetEventBus, getEventBus, type IEventBus, initializeEventBus } from "@iracedeck/event-bus";
import { silentLogger } from "@iracedeck/logger";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeSdkController } from "./fake-sdk-controller.test-support.js";
import { raceSessionInfo, type RaceTapeOptions, raceTicks } from "./race-replay.test-support.js";
import { _resetSimEventsIracing, getLiveGaps, initializeSimEventsIracing } from "./translator.js";

const GOLDEN_URL = new URL("./__golden__/race-replay.jsonl", import.meta.url);
const UPDATE_GOLDEN = process.env.RACE_GOLDEN_UPDATE === "1";
const BASE_MS = Date.UTC(2026, 11, 25, 12, 0, 0);
const GAP_READING_EVERY_S = 5;
/** 5 readings a second, the rate a sim such as Le Mans Ultimate reports at. */
const SLOW_EVERY_NTH = 12;
/** A tape runs 15 to 20 s alone: some 40,000 ticks of 30 cars. */
const TAPE_TIMEOUT_MS = 120_000;

const TAPES: Array<{ name: string; options: RaceTapeOptions }> = [
  // The grid, the start, the player's first stop, every kind of gap call and a black flag.
  { name: "one class, the grid to lap 7", options: { until: 700 } },
  // The player's last three stops, a caution between two of them, the restart and the finish.
  {
    name: "two classes and a caution, to the finish",
    options: { twoClasses: true, from: 700, caution: { from: 1100, to: 1200 } },
  },
];

type Line =
  | { tape: string }
  | { tick: number; time: number; event: string; data: unknown }
  | { tick: number; time: number; gaps: unknown };

/**
 * What a golden line holds of an event. The replay recorders' events are left
 * out: `replay-recorder.equivalence.test.ts` holds them. A learned pit-lane
 * landmark repeats a summary of its whole window, half the file, so it is held
 * by a hash.
 */
function goldenData(event: string, data: unknown): unknown {
  if (event !== "pitLane.landmarkLearned") return data;

  return createHash("sha256").update(serialise(data)).digest("hex").slice(0, 16);
}

/** Plays one tape and returns its lines, header first. */
function play(name: string, options: RaceTapeOptions): Line[] {
  const lines: Line[] = [{ tape: name }];
  const bus = getEventBus();
  let tick = 0;
  let time = 0;
  const recording: IEventBus = Object.create(bus) as IEventBus;

  recording.publish = (event) => {
    if (!event.event.startsWith("replay.")) {
      lines.push({ tick, time, event: event.event, data: goldenData(event.event, event.data) });
    }

    bus.publish(event);
  };

  const controller = new FakeSdkController();
  const sessionInfo = raceSessionInfo(options);
  let nextReading = 0;

  initializeSimEventsIracing(recording, controller, silentLogger, { onStepError: "rethrow", trafficRejoin: true });

  for (const telemetry of raceTicks(options)) {
    tick = telemetry.SessionTick as number;
    time = Math.round((telemetry.SessionTime as number) * 1000) / 1000;
    vi.setSystemTime(BASE_MS + Math.round(time * 1000));
    controller.deliver(telemetry, sessionInfo);

    if (time < nextReading) continue;

    nextReading = time + GAP_READING_EVERY_S;
    lines.push({ tick, time, gaps: getLiveGaps() });
  }

  // As the file holds them: rounded, and without what JSON drops.
  return JSON.parse(serialise(lines)) as Line[];
}

/** Floats to nine digits so the last bits of a platform's math never decide. */
function serialise(value: unknown): string {
  return JSON.stringify(value, (_key, held: unknown) =>
    typeof held === "number" && !Number.isInteger(held) ? Number(held.toPrecision(9)) : held,
  );
}

/** The calls of one family: when, and what the driver would hear, without the figures that move between readings. */
function callsOf(family: string, lines: readonly Line[]): { time: number; call: string }[] {
  return lines.flatMap((line) => {
    if (!("event" in line) || !line.event.startsWith(family)) return [];

    const { side, relation, carIdx, direction } = line.data as Record<string, string | number | undefined>;

    return [{ time: line.time, call: [line.event, side, relation, carIdx, direction].join(" ") }];
  });
}

function readGolden(): Map<string, Line[]> {
  const golden = new Map<string, Line[]>();
  let current: Line[] = [];

  for (const text of readFileSync(GOLDEN_URL, "utf-8").split("\n")) {
    if (text === "") continue;

    const line = JSON.parse(text) as Line;

    if ("tape" in line) golden.set(line.tape, (current = []));

    current.push(line);
  }

  return golden;
}

describe("a recorded race through the translator (#2108)", () => {
  const golden = UPDATE_GOLDEN ? new Map<string, Line[]>() : readGolden();
  const played = new Map<string, Line[]>();

  beforeEach(() => {
    vi.useFakeTimers();
    initializeEventBus(silentLogger);
  });

  afterEach(() => {
    _resetSimEventsIracing();
    _resetEventBus();
    vi.useRealTimers();
  });

  afterAll(() => {
    if (!UPDATE_GOLDEN) return;

    if (played.size !== TAPES.length) throw new Error("RACE_GOLDEN_UPDATE: not written, a tape did not run");

    const lines = [...played.values()].flat().map((line) => JSON.stringify(line));

    writeFileSync(GOLDEN_URL, `${lines.join("\n")}\n`, "utf-8");
  });

  for (const { name, options } of TAPES) {
    it(
      `publishes the same events: ${name}`,
      () => {
        const lines = play(name, options);

        played.set(name, lines);

        if (UPDATE_GOLDEN) return;

        expect(lines).toEqual(golden.get(name));
      },
      TAPE_TIMEOUT_MS,
    );
  }

  it(
    "makes the same gap and pit entry calls at 5 readings a second, within half a second",
    () => {
      const full = UPDATE_GOLDEN ? played.get(TAPES[0]!.name)! : golden.get(TAPES[0]!.name)!;
      const slow = play("5 a second", { ...TAPES[0]!.options, everyNth: SLOW_EVERY_NTH });

      // Per family: two of different ones within half a second may change places.
      for (const family of ["gap.", "opponentPit."]) {
        const expected = callsOf(family, full);
        const calls = callsOf(family, slow);

        expect(expected.length, family).toBeGreaterThan(0);
        expect(calls.map(({ call }) => call)).toEqual(expected.map(({ call }) => call));
        calls.forEach(({ time }, at) => expect(Math.abs(time - expected[at]!.time)).toBeLessThanOrEqual(0.5));
      }
    },
    TAPE_TIMEOUT_MS,
  );
});
