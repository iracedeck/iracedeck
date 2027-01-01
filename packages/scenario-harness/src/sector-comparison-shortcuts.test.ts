/**
 * The Sectors buttons (issues #1572, #2251): each composes the comparison its label
 * promises, and the family's own selection (`selectSectorCall`, the one
 * function the contracts' `where:` ask) picks the line it is built for,
 * pressed one after another in the list's order and again in reverse.
 */
import {
  type SectorCallMemory,
  type SectorComparisonInput,
  type SectorLine,
  type SectorPicture,
  selectSectorCall,
  type SpokenSectorPicture,
} from "@iracedeck/audio-scenarios/pit-crew";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { SCENARIO_SHORTCUTS } from "./scenario-shortcuts.js";
import { composeSectorComparison, validateSectorComparison } from "./sector-comparison-snapshot.js";

const SECTORS = SCENARIO_SHORTCUTS.filter((s) => s.category === "Sectors");

const EXPECTED: Readonly<Record<string, Pick<SectorPicture, "line"> & Partial<SectorPicture>>> = {
  "Leader pace, most of it with a gain": {
    line: "leader",
    shape: "slower",
    lossShape: "most",
    lossSector: 1,
    gainSector: 3,
  },
  "Leader pace, the most": { line: "leader", shape: "slower", lossShape: "largest", lossSector: 1 },
  "Leader pace, every sector": {
    line: "leader",
    shape: "slower",
    lossShape: "largest",
    lossSector: 2,
  },
  "Quicker than the leader": { line: "leader", shape: "quicker", lossSector: 3 },
  "Chance on the car ahead": { line: "ahead", gainSector: 1 },
  "Car behind quicker": { line: "behind", lossSector: 2 },
  "Same picture twice": { line: "ahead", gainSector: 3 },
  "Chance on the car ahead, by name": { line: "ahead", gainSector: 2 },
  "Car behind quicker, by name": { line: "behind", lossSector: 1 },
  "Pace, car ahead slower": { line: "pace-ahead", shape: "quicker", gainShape: "most", gainSector: 2 },
  "Pace, car ahead quicker": { line: "pace-ahead", shape: "slower", lossShape: "largest", lossSector: 1 },
  "Pace, car behind quicker": { line: "pace-behind", shape: "slower", lossShape: "most", lossSector: 3 },
  "Pace, car behind slower": { line: "pace-behind", shape: "quicker", gainShape: "largest", gainSector: 2 },
  "Leader pace, the short line": { line: "leader-short", shape: "slower" },
};

type Memory = {
  spoken: Map<SectorLine, SpokenSectorPicture>;
  lastCallLap: number | null;
  lastLeaderAt: number | null;
};

const emptyMemory = (): Memory => ({ spoken: new Map(), lastCallLap: null, lastLeaderAt: null });

const context = (memory: SectorCallMemory) => ({ isSelectable: () => true, memory, now: 0, holds: () => true });

function snapshotOf(label: string): SectorComparisonInput {
  const shortcut = SECTORS.find((s) => s.label === label);

  if (shortcut === undefined || shortcut.sectorComparisonSnapshot === undefined) throw new Error(label);

  return shortcut.sectorComparisonSnapshot;
}

function lapOf(label: string): number {
  const data = SECTORS.find((s) => s.label === label)?.data as { lap: number };

  return data.lap;
}

/** A press: select as the contracts' `where:` would, and record a spoken picture as a gate's claim does. */
function press(label: string, memory: Memory) {
  const lap = lapOf(label);
  const picture = selectSectorCall(snapshotOf(label), lap, context(memory));

  if (picture !== null) {
    memory.spoken.set(picture.line, { picture, lap });
    memory.lastCallLap = lap;

    if (picture.target === "leader") memory.lastLeaderAt = 0;
  }

  return picture;
}

describe("the Sectors shortcuts", () => {
  it("are the ones the voice scripts' test lines name", () => {
    expect(SECTORS.map((s) => s.label)).toEqual(Object.keys(EXPECTED));
  });

  it("publish a counted race lap for the player's newest lap, every lap own and 2+ laps apart", () => {
    const laps = SECTORS.map((s) => (s.data as { lap: number }).lap);

    for (const s of SECTORS) {
      expect(s.event).toBe("lap.completed");
      expect(s.data).toMatchObject({ lapIsValid: true, sessionType: "race" });
      expect(s.data).not.toHaveProperty("wasCaution");
    }

    for (let i = 1; i < laps.length; i++) expect(laps[i] - laps[i - 1]).toBeGreaterThanOrEqual(2);
  });

  it.each(Object.entries(EXPECTED))("%s selects its own picture and only that", (label, expected) => {
    const picture = press(label, emptyMemory());

    expect(picture).toMatchObject({ line: expected.line });
    expect(picture?.shape ?? undefined).toBe(expected.shape);
    expect(picture?.lossShape ?? undefined).toBe(expected.lossShape);
    expect(picture?.lossSector ?? undefined).toBe(expected.lossSector);
    expect(picture?.gainShape ?? undefined).toBe(expected.gainShape);
    expect(picture?.gainSector ?? undefined).toBe(expected.gainSector);
  });

  it("composes the player's newest lap, clean, with five clean laps for every car", () => {
    for (const s of SECTORS) {
      const input = s.sectorComparisonSnapshot as SectorComparisonInput;
      const lap = (s.data as { lap: number }).lap;
      const cars = [input.player, input.leader, input.ahead, input.behind].filter((c) => c !== null);

      expect(input.player.recentLaps.at(-1)).toMatchObject({ lap, clean: true });

      for (const car of cars) {
        // Completed on the player's lap, so the five recorded laps are its last five completed.
        expect(car.lapsCompleted).toBe(lap);
        expect(car.recentLaps.at(-1)?.lap).toBe(lap);
        expect(car.recentLaps).toHaveLength(5);
        expect(car.recentLaps.every((l) => l.clean && l.sectorTimes.length === input.sectorCount)).toBe(true);
      }
    }
  });

  it("puts a neighbour inside the battle range and none in the leader buttons", () => {
    for (const label of ["Chance on the car ahead", "Car behind quicker", "Same picture twice"]) {
      const input = snapshotOf(label);
      const neighbour = input.ahead ?? input.behind;

      expect(Math.abs(neighbour?.gapSeconds ?? 99)).toBeLessThanOrEqual(3);
      expect(input.leader).toBeNull();
    }

    for (const label of Object.keys(EXPECTED).slice(0, 4)) {
      const input = snapshotOf(label);

      expect(input.ahead).toBeNull();
      expect(input.behind).toBeNull();
    }
  });

  it("give every button its own car", () => {
    const cars = SECTORS.map((s) => {
      const input = s.sectorComparisonSnapshot as SectorComparisonInput;

      return (input.leader ?? input.ahead ?? input.behind)?.carIdx;
    });

    expect(new Set(cars).size).toBe(SECTORS.length);
  });

  it("each speak once when pressed one after another, in the list's order and in reverse", () => {
    for (const order of [Object.keys(EXPECTED), Object.keys(EXPECTED).reverse()]) {
      // The short leader line is silent for 15 minutes after another leader button.
      const labels = order[0] === "Leader pace, the short line" ? order : order.slice(0, -1);
      const memory = emptyMemory();
      const heard = labels.map((label) => press(label, memory)?.line ?? null);

      expect(heard).toEqual(labels.map((label) => EXPECTED[label].line));
    }
  });

  it("is silent the second time the same button is pressed", () => {
    for (const label of Object.keys(EXPECTED)) {
      const memory = emptyMemory();

      expect(press(label, memory)).not.toBeNull();
      expect(press(label, memory)).toBeNull();
    }
  });

  it("is silent the second time even once the spacing is out of the way", () => {
    // "Same picture twice": the picture, not only the spacing, silences it.
    const label = "Same picture twice";
    const memory = emptyMemory();
    const first = press(label, memory) as SectorPicture;

    expect(first.line).toBe("ahead");
    expect(selectSectorCall(snapshotOf(label), lapOf(label) + 5, context(memory))).toBeNull();
  });
});

describe("validateSectorComparison", () => {
  const VALID = composeSectorComparison({
    lap: 10,
    sectorCount: 3,
    player: { carIdx: 5, carNumber: "5" },
    ahead: { carIdx: 6, carNumber: "6", gapSeconds: -1, deltas: [0, 0, 0] },
  });

  it("accepts a composed comparison and null (clear)", () => {
    expect(validateSectorComparison(VALID)).toBe(VALID);
    expect(validateSectorComparison(null)).toBeNull();
  });

  it("accepts a car with no completed-lap count (out of the world)", () => {
    const retired = { ...VALID, ahead: { ...VALID.ahead, lapsCompleted: null } };

    expect(validateSectorComparison(retired)).toBe(retired);
  });

  it.each([
    ["a non-object", 42, "body must be an object or null"],
    ["a bad sector count", { ...VALID, sectorCount: -1 }, "sectorCount must be a non-negative integer"],
    ["a bad class position", { ...VALID, classPosition: 0 }, "classPosition must be a positive integer or null"],
    ["a missing player", { ...VALID, player: undefined }, "player must be an object"],
    [
      "a bad car index",
      { ...VALID, ahead: { ...VALID.ahead, carIdx: 1.5 } },
      "ahead.carIdx must be a non-negative integer",
    ],
    [
      "a bad gap",
      { ...VALID, ahead: { ...VALID.ahead, gapSeconds: "1" } },
      "ahead.gapSeconds must be a finite number or null",
    ],
    [
      "a bad completed-lap count",
      { ...VALID, ahead: { ...VALID.ahead, lapsCompleted: -1 } },
      "ahead.lapsCompleted must be a non-negative integer or null",
    ],
    [
      "a bad lap",
      { ...VALID, player: { ...VALID.player, recentLaps: [{ lap: 1, sectorTimes: ["x"], clean: true }] } },
      "player.recentLaps[0].sectorTimes must be an array of finite numbers or null",
    ],
  ])("rejects %s", (_label, body, expected) => {
    expect(validateSectorComparison(body)).toBe(expected);
  });
});

describe("the UI clears the comparison before another shortcut's lap (#1572)", () => {
  // `ui/app.js` has no build and no DOM here, so its shortcut handler is read as text.
  const appJs = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ui", "app.js"), "utf-8");

  it("posts null when a shortcut without a comparison publishes a lap.completed, before it publishes", () => {
    const push = appJs.indexOf('await post("/api/sector-comparison/snapshot", s.sectorComparisonSnapshot);');
    const clear = appJs.indexOf('await post("/api/sector-comparison/snapshot", null);');
    const publish = appJs.indexOf('await post("/api/bus/publish", { event: s.event, data: s.data });');

    expect(push).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(push);
    expect(publish).toBeGreaterThan(clear);

    // The clear is the push's `else`: nothing but the branch and comments between them.
    const between = appJs
      .slice(push, clear)
      .split("\n")
      .slice(1)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("//"));

    expect(between).toEqual(["} else if (publishesLapCompleted) {"]);
  });

  it("clears only for a shortcut that publishes a lap.completed, so an unrelated press cannot silence a pending call", () => {
    // The sector contracts read the comparison 500 ms after their publish
    // (their triggerDelay): a clear from any button pressed in that window
    // would leave them nothing to say.
    const condition = appJs.indexOf("const publishesLapCompleted =");
    const push = appJs.indexOf('await post("/api/sector-comparison/snapshot", s.sectorComparisonSnapshot);');

    expect(condition).toBeGreaterThan(-1);
    expect(condition).toBeLessThan(push);
    expect(appJs.slice(condition, push)).toContain('s.event === "lap.completed"');
    expect(appJs.slice(condition, push)).toContain('e.event === "lap.completed"');
  });
});
