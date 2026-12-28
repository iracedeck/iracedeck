/**
 * Setup Traction's keys and dials over a recorded race, held to the images
 * they drew before they read the neutral state (#2140), and what drawing a
 * whole deck of them costs.
 *
 * The golden holds, for each key and dial, the image on it at each whole
 * second as a hash, a run of equal ones once. A difference FAILS. After a
 * deliberate change in how one looks, regenerate it with
 * `DECK_GOLDEN_UPDATE=1 pnpm test <this file>` and say in the pull request
 * what changed. `DECK_COST=1` prints the cost of 32 keys.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type DeckSlot, LiveDeck } from "../../shared/live-deck.test-support.js";
import { TelemetryDisplay } from "../telemetry-display/telemetry-display.js";
import { SetupTraction } from "./setup-traction.js";

const GOLDEN_URL = new URL("./__golden__/setup-traction-images.json", import.meta.url);
const UPDATE_GOLDEN = process.env.DECK_GOLDEN_UPDATE === "1";
const PRINT_COST = process.env.DECK_COST === "1";
/** Well into the race, so the speed changes on every tick. */
const RACE_FROM = 300;
const TEMPLATED_TITLE = { titleOverrides: { titleText: "{{telemetry.Speed}} LAP {{telemetry.Lap}}", showTitle: true } };

type Settings = Record<string, unknown>;

function tractionSlots(action: SetupTraction): DeckSlot[] {
  const adjust = [1, 2, 3, 4].flatMap((slot) =>
    ["increase", "decrease"].flatMap((direction) =>
      ["legacy", "edge-chevrons", "split", "joined-pill", "big-glyph"].map((keyStyle) => ({
        setting: `tc-slot-${slot}`,
        direction,
        keyStyle,
      })),
    ),
  );
  const keys: Settings[] = [
    { setting: "tc-toggle" },
    ...[1, 2, 3, 4].map((slot) => ({ setting: `view-tc-slot-${slot}` })),
    { setting: "view-tc-slot-4", dualPressEnabled: false },
    ...adjust,
    { setting: "tc-toggle", ...TEMPLATED_TITLE },
    { setting: "view-tc-slot-1", ...TEMPLATED_TITLE },
    { setting: "tc-slot-2", direction: "increase", keyStyle: "split", ...TEMPLATED_TITLE },
    { setting: "tc-slot-3", direction: "increase", keyStyle: "legacy", ...TEMPLATED_TITLE },
    { setting: "view-tc-slot-1", keyStyle: "pill-middle-horizontal" },
    { setting: "view-tc-slot-2", colorOverrides: { backgroundColor: "#123456" } },
  ];
  const dials: Settings[] = [1, 2, 3, 4].map((slot) => ({ dial: { setting: `tc-slot-${slot}` } }));
  const named = (settings: Settings, surface: "key" | "dial"): DeckSlot => ({
    id: `${surface} ${JSON.stringify(settings)}`,
    action: action as never,
    settings,
    surface,
  });

  return [...keys.map((settings) => named(settings, "key")), ...dials.map((settings) => named(settings, "dial"))];
}

const hash = (image: string): string => createHash("sha256").update(image).digest("hex").slice(0, 12);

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

async function startDeck(slots: DeckSlot[]): Promise<LiveDeck> {
  deck = new LiveDeck({ slots, advance: (ms) => vi.advanceTimersByTimeAsync(ms) });
  await deck.start();

  return deck;
}

describe("Setup Traction over a recorded race", () => {
  it("draws the images it drew before it read the neutral state", { timeout: 120_000 }, async () => {
    const live = await startDeck(tractionSlots(new SetupTraction()));
    const seen: Record<string, string[]> = {};
    const note = (at: string): void => {
      for (const [id, { image }] of live.outputs) {
        const runs = (seen[id] ??= []);
        const image12 = hash(image);

        if (runs.at(-1)?.split(" ")[1] !== image12) runs.push(`${at} ${image12}`);
      }
    };

    note("appeared");
    await live.play(RACE_FROM, RACE_FROM + 30, (second) => note(`${second}`));
    await live.setConnected(false);
    note("gone");
    await live.setConnected(true);
    await live.play(RACE_FROM + 60, RACE_FROM + 70, (second) => note(`${second}`));

    if (UPDATE_GOLDEN) writeFileSync(GOLDEN_URL, `${JSON.stringify(seen, null, 2)}\n`);

    expect(seen).toEqual(JSON.parse(readFileSync(GOLDEN_URL, "utf-8")));
  });

  it("shows what a fresh drawing would, though it draws only what has changed", { timeout: 120_000 }, async () => {
    const live = await startDeck(tractionSlots(new SetupTraction()));
    const stale: string[] = [];
    let compared = 0;

    await live.play(RACE_FROM, RACE_FROM + 30, async (second) => {
      const shown = new Map([...live.outputs].map(([id, output]) => [id, { ...output }]));

      await live.drawAll();

      for (const [id, { image, draws }] of live.outputs) {
        expect(draws, `${id} was drawn afresh`).toBeGreaterThan(shown.get(id)!.draws);
        compared += 1;

        if (image !== shown.get(id)!.image) stale.push(`${second} ${id}`);
      }
    });

    expect(compared).toBeGreaterThan(1000);
    expect(stale).toEqual([]);
  });

  it.runIf(PRINT_COST)("costs", { timeout: 300_000 }, async () => {
    const display = new TelemetryDisplay();
    const slots: DeckSlot[] = [
      ...tractionSlots(new SetupTraction()).filter((slot) => slot.surface === "key" && slot.id.includes("titleOver")),
      ...tractionSlots(new SetupTraction()).filter((slot) => slot.surface === "key" && !slot.id.includes("titleOver")),
    ].slice(0, 26);

    for (let i = 0; i < 6; i++) {
      slots.push({ id: `speed ${i}`, action: display as never, settings: { template: "{{telemetry.Speed}}" } });
    }

    const live = await startDeck(slots);

    await live.play(RACE_FROM, RACE_FROM + 10);

    for (const output of live.outputs.values()) output.draws = 0;

    const before = process.cpuUsage();

    await live.play(RACE_FROM + 10, RACE_FROM + 130);

    const { user, system } = process.cpuUsage(before);
    const draws = [...live.outputs.values()].map((output) => output.draws);

    process.stdout.write(
      `${slots.length} keys, 120 s: ${Math.round((user + system) / 1000)} ms CPU, ` +
        `${draws.reduce((a, b) => a + b, 0)} images; per key ${draws.join(" ")}\n`,
    );
  });
});
