/**
 * The keys whose own text holds template variables, Telemetry Display and Chat,
 * over a recorded race: the start, a pit stop, a black flag, and the sim gone
 * and back (#2147). Recorded before they were moved onto a key view, over the
 * names iRaceDeck had until then.
 *
 * The golden holds, for each key, what was on it at each whole second as the
 * words drawn and a hash of the whole image, a run of equal ones once. A
 * difference FAILS. After a deliberate change in what a key shows, regenerate
 * it with `DECK_GOLDEN_UPDATE=1 pnpm test <this file>`, read the diff, and say
 * in the pull request what changed.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type DeckSlot, LiveDeck } from "../shared/live-deck.test-support.js";
import { Chat } from "./chat/chat.js";
import { TelemetryDisplay } from "./telemetry-display/telemetry-display.js";

const GOLDEN_URL = new URL("./__golden__/templated-text-images.json", import.meta.url);
const UPDATE_GOLDEN = process.env.DECK_GOLDEN_UPDATE === "1";

type Settings = Record<string, unknown>;

const DISPLAYS: readonly Settings[] = [
  {},
  { title: "SPEED", template: "{{= round(telemetry.Speed * 3.6, 0) }}", fontSize: 30 },
  { title: "P{{self.position}}", template: "{{track_ahead.car_number}}\n{{track_behind.car_number}}" },
  { title: "FUEL", template: "{{telemetry.FuelLevel}} L" },
  { title: "LEFT", template: "{{session.time_remaining}}\n{{session.laps_remaining}}" },
  { title: "PITS", template: '{{= telemetry.OnPitRoad ? "IN" : "OUT" }}' },
  { title: "PLAIN", template: "No template" },
  { title: "NOTHING", template: "{{telemetry.Nope}}" },
  { title: "WRONG", template: "{{= self.position + }}" },
  {
    title: "SET",
    template: "{{self.lap}}",
    titleOverrides: { titleText: "LAP {{telemetry.Lap}}", showTitle: true, position: "top" },
    colorOverrides: { backgroundColor: "#112233", textColor: "#ffee00" },
    borderOverrides: { enabled: true, borderColor: "#00ff00" },
  },
];

const CHATS: readonly Settings[] = [
  {},
  { mode: "send-message", message: "Lap {{self.lap}}, P{{self.position}}" },
  { mode: "send-message", message: "Hello", keyText: "HI {{track_ahead.first_name}}", fontSize: 14 },
  { mode: "send-message", message: "Shown when empty {{self.lap}}", keyText: "{{telemetry.Nope}}" },
  { mode: "macro", macroNumber: 4 },
  { mode: "macro", macroNumber: 4, keyText: "P{{self.position}}" },
  { mode: "reply", keyText: "LAP\n{{self.lap}}" },
  { mode: "whisper" },
  { mode: "toggle", titleOverrides: { titleText: "LAP {{self.lap}}", showTitle: true } },
  { mode: "open-chat", iconColor: "#ff0000", borderOverrides: { enabled: true, borderColor: "#00ff00" } },
  { mode: "cancel" },
];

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
  /** Take the sim away and bring it back at the end. */
  readonly gone?: boolean;
}

const SEGMENTS: readonly Segment[] = [
  { name: "grid and start", from: 138, until: 180 },
  { name: "pit stop", from: 490, until: 530, gone: true },
];

let deck: LiveDeck | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 29, 12));
});

afterEach(async () => {
  await deck?.stop();
  deck = null;
  vi.useRealTimers();
});

async function startDeck(): Promise<LiveDeck> {
  const display = new TelemetryDisplay();
  const chat = new Chat();
  const slots: DeckSlot[] = [
    ...DISPLAYS.map((settings) => ({ id: `display ${JSON.stringify(settings)}`, action: display as never, settings })),
    ...CHATS.map((settings) => ({ id: `chat ${JSON.stringify(settings)}`, action: chat as never, settings })),
  ];

  // Toggle Text Chat keeps its missing-binding warning.
  deck = new LiveDeck({ slots, bound: ["chatWhisper"], advance: (ms) => vi.advanceTimersByTimeAsync(ms) });
  await deck.start();

  return deck;
}

describe("Templated text over a recorded race", () => {
  const golden = UPDATE_GOLDEN ? {} : JSON.parse(readFileSync(GOLDEN_URL, "utf-8"));

  it.each(SEGMENTS)("draws $name as recorded", { timeout: 300_000 }, async (segment) => {
    const live = await startDeck();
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
    await live.play(segment.from, segment.until, (second) => note(`${second}`));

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
});
