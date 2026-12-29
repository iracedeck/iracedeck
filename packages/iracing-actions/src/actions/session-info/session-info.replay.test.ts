/**
 * Every Session Info item over a recorded race: the grid, the start, a pit
 * stop, the flags and the finish, and the sim gone and back (#2142).
 *
 * The golden holds, for each key, what was on it at each whole second as the
 * words drawn and a hash of the whole image, a run of equal ones once. A
 * difference FAILS. After a deliberate change in what a key shows, regenerate
 * it with `DECK_GOLDEN_UPDATE=1 pnpm test <this file>`, read the diff, and say
 * in the pull request what changed.
 *
 * The recording is one class and has no wind, fuel share, tire temperatures,
 * incidents or results, so {@link laidOver} and {@link sessionWith} add them.
 */
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { raceSessionInfo } from "@iracedeck/sim-events-iracing/testing";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type DeckSlot, LiveDeck, type LiveDeckOptions } from "../../shared/live-deck.test-support.js";
import { SessionInfo } from "./session-info.js";

const GOLDEN_URL = new URL("./__golden__/session-info-images.json", import.meta.url);
const UPDATE_GOLDEN = process.env.DECK_GOLDEN_UPDATE === "1";

type Settings = Record<string, unknown>;
type Overlay = NonNullable<LiveDeckOptions["overlay"]>;

const KEYS: readonly Settings[] = [
  { mode: "incidents" },
  { mode: "time-remaining" },
  { mode: "laps" },
  { mode: "position", positionType: "class", positionShowTotal: true },
  { mode: "position", positionType: "overall" },
  { mode: "position", positionType: "overall", positionShowTotal: true },
  { mode: "irating" },
  { mode: "gaps" },
  { mode: "gaps", gapShowBehind: false },
  { mode: "fuel" },
  { mode: "fuel", fuelFormat: "percentage" },
  { mode: "fuel", fuelSubMode: "lastLap" },
  { mode: "fuel", fuelSubMode: "avgN", fuelLapWindow: 3 },
  { mode: "laps-to-empty" },
  { mode: "flags" },
  { mode: "flags", blankWhenNoFlag: true },
  { mode: "track-wetness" },
  { mode: "wind" },
  { mode: "wind", windDirectionMode: "absolute", windSpeedUnit: "ms" },
  { mode: "track-temp" },
  { mode: "air-temp" },
  { mode: "tire-temps" },
  { mode: "tire-temps", tireTempCorner: "lf", tireTempMethod: "max" },
];

/** The items that flash. */
const FLASHING = /"mode":"(incidents|flags)"/;

/** What the recording lacks, stepping every few seconds. */
function laidOver(tick: TelemetryData, seconds: number): Partial<TelemetryData> {
  const step = Math.floor(seconds / 7);
  const stopped = seconds >= 508;
  const carcass = (base: number): number => base + (stopped ? 25 : 0);

  return {
    FuelLevelPct: Math.min(1, ((tick.FuelLevel as number | undefined) ?? 0) / 60),
    WindVel: 2 + (step % 4),
    WindDir: (step % 6) * 0.8,
    YawNorth: (step % 5) * 1.1,
    TrackWetness: 1 + (Math.floor(seconds / 15) % 5),
    AirTemp: 20 + (step % 3) * 0.6,
    TrackTempCrew: 31 + (step % 4) * 0.4,
    PlayerCarMyIncidentCount: seconds < 497 ? 0 : seconds < 518 ? 1 : 3,
    ...Object.fromEntries(
      ["LF", "RF", "LR", "RR"].flatMap((corner, i) =>
        ["L", "M", "R"].map((zone, j) => [`${corner}tempC${zone}`, carcass(62 + i * 4 + j * 2)]),
      ),
    ),
  } as Partial<TelemetryData>;
}

/** The recorded session, with a grid, and with the player's row in the results once there is one. */
function sessionWith(changes: { type?: string; results?: { position: number; laps: number }; twoClasses?: boolean }) {
  const session = structuredClone(raceSessionInfo({ twoClasses: changes.twoClasses })) as Record<string, any>;
  const [race] = session.SessionInfo.Sessions;

  race.SessionType = changes.type ?? "Race";
  session.QualifyResultsInfo = {
    Results: Array.from({ length: 30 }, (_, carIdx) => ({ CarIdx: carIdx, Position: (carIdx + 11) % 30 })),
  };

  if (changes.results) {
    race.ResultsPositions = [
      {
        CarIdx: 0,
        Position: changes.results.position,
        ClassPosition: changes.results.position - 1,
        LapsComplete: changes.results.laps,
      },
    ];
  }

  return session;
}

/** The words of a key's image, in the order drawn, and a hash of all of it. */
function described(image: string): string {
  const [header, data = ""] = image.split(/,(.*)/s);
  const svg = header!.includes(";base64") ? Buffer.from(data, "base64").toString("utf-8") : decodeURIComponent(data);
  const words = [...svg.replace(/<desc>.*?<\/desc>/s, "").matchAll(/>([^<>]*\S[^<>]*)</g)].map((match) =>
    match[1]!.trim(),
  );

  return `${createHash("sha256").update(image).digest("hex").slice(0, 8)} ${words.join(" | ")}`;
}

interface Segment {
  readonly name: string;
  readonly from: number;
  readonly until: number;
  readonly overlay?: Overlay;
  readonly twoClasses?: boolean;
  readonly type?: string;
  /** When the sim has the player's result, and what it is. */
  readonly result?: { at: number; position: number; laps: number };
  /** Take the sim away and bring it back at the end. */
  readonly gone?: boolean;
}

const SEGMENTS: readonly Segment[] = [
  { name: "grid and start", from: 138, until: 210 },
  {
    name: "pit stop",
    from: 480,
    until: 540,
    gone: true,
    // iRacing's own counter waits for the line, so in the pits it still holds an older place.
    overlay: () => ({ PlayerCarPosition: 7, PlayerCarClassPosition: 7 }),
  },
  { name: "blue and black flag", from: 725, until: 760 },
  { name: "finish", from: 1370, until: 1486, result: { at: 1465, position: 4, laps: 15 } },
  { name: "two classes", from: 480, until: 535, twoClasses: true },
  {
    name: "practice on a clock, in US units",
    from: 480,
    until: 505,
    type: "Practice",
    overlay: (_, seconds) => ({
      DisplayUnits: 0,
      SessionLapsRemainEx: 32767,
      SessionLapsTotal: 32767,
      SessionTimeRemain: 495 - seconds,
    }),
  },
  {
    name: "race on both limits",
    from: 480,
    until: 500,
    overlay: (_, seconds) => ({ SessionTimeRemain: 4090 - seconds * 7 }),
  },
  { name: "replay", from: 494, until: 500, overlay: () => ({ IsReplayPlaying: true, ReplayFrameNum: 100 }) },
];

let deck: LiveDeck | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 28, 12));
});

afterEach(async () => {
  await deck?.stop();
  deck = null;
  vi.useRealTimers();
});

async function startDeck({ overlay, twoClasses, type }: Segment): Promise<LiveDeck> {
  const action = new SessionInfo();
  const slots: DeckSlot[] = KEYS.map((settings) => ({
    id: JSON.stringify(settings),
    action: action as never,
    settings,
  }));

  deck = new LiveDeck({
    slots,
    twoClasses,
    overlay: (tick, seconds) => ({ ...laidOver(tick, seconds), ...overlay?.(tick, seconds) }),
    advance: (ms) => vi.advanceTimersByTimeAsync(ms),
  });
  deck.setSession(sessionWith({ type, twoClasses }));
  await deck.start();

  return deck;
}

describe("Session Info over a recorded race", () => {
  const golden = UPDATE_GOLDEN ? {} : JSON.parse(readFileSync(GOLDEN_URL, "utf-8"));

  it.each(SEGMENTS)("draws $name as recorded", { timeout: 300_000 }, async (segment) => {
    const live = await startDeck(segment);
    const seen: Record<string, string[]> = {};
    const last = new Map<string, string>();
    const note = (at: string): void => {
      for (const [id, { image }] of live.outputs) {
        const shown = described(image);

        if (last.get(id) === shown) continue;

        last.set(id, shown);
        (seen[id] ??= []).push(`${at} ${shown}`);
      }
    };

    note("appeared");
    await live.play(segment.from, segment.until, (second) => {
      note(`${second}`);

      if (second === segment.result?.at) {
        live.setSession(sessionWith({ twoClasses: segment.twoClasses, results: segment.result }));
      }
    });

    if (segment.gone) {
      await live.setConnected(false);
      note("gone");
      await live.setConnected(true);
      await live.play(segment.until + 20, segment.until + 24, (second) => note(`${second}`));
    }

    if (UPDATE_GOLDEN) {
      golden[segment.name] = seen;
      writeFileSync(GOLDEN_URL, `${JSON.stringify(golden, null, 2)}\n`);
    }

    expect(seen).toEqual(golden[segment.name]);
  });

  it.each(SEGMENTS)("shows of $name what a fresh drawing would", { timeout: 300_000 }, async (segment) => {
    const live = await startDeck(segment);
    const stale: string[] = [];
    let compared = 0;

    await live.play(segment.from, segment.until, async (second) => {
      const shown = new Map([...live.outputs].map(([id, output]) => [id, { ...output }]));

      await live.drawAll();

      for (const [id, { image, draws }] of live.outputs) {
        // New settings end a flash, so in the middle of one the two differ by design.
        if (FLASHING.test(id)) continue;

        expect(draws, `${id} was drawn afresh`).toBeGreaterThan(shown.get(id)!.draws);
        compared += 1;

        if (image !== shown.get(id)!.image) stale.push(`${second} ${id}`);
      }
    });

    expect(compared).toBeGreaterThanOrEqual(100);
    expect(stale).toEqual([]);
  });
});
