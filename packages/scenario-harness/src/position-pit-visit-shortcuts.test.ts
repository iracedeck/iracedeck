/**
 * The pit-stop position buttons (issues #1756, #2027), HEARD.
 *
 * The pit-stop line says what the visit cost or gained, "We lost positions
 * during the pit." or "We gained a position during the pit.", and then "We're currently" and the LIVE position,
 * read through the translator's canonical race order when the line is
 * expanded. The harness's telemetry ranks nobody, so each button seeds a race
 * order with the player at the payload's position and deletes it again in its
 * teardown. An event on the bus is not a line on the radio: a line whose
 * number resolves to nothing is never spoken, so this runs the harness's whole
 * stack (`heard-rig.test-util.ts`) and asserts the clips handed to the device.
 */
import { getEventBus } from "@iracedeck/event-bus";
import { SessionState } from "@iracedeck/iracing-sdk";
import { getLatestTelemetry, getLivePosition } from "@iracedeck/sim-events-iracing";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { ALL_EVENT_NAMES } from "./event-names.js";
import { type ClipDurations, shortcutOf, useHeardRig } from "./heard-rig.test-util.js";
import {
  failedRunTeardown,
  IN_CAR_ON_TRACK,
  pitStopListenMs,
  pitStopRaceOrder,
  RACE_PRESET_FIELD_SIZE,
  RACE_PRESET_PLAYER_CAR_IDX,
} from "./scenario-shortcuts.js";

const SESSION_PRESETS = join(dirname(fileURLToPath(import.meta.url)), "..", "presets", "session");

/**
 * Each clip is held long enough that the next one never cuts it; the lap-time
 * clips long enough that a best lap keeps the Voice bus busy for 12 s.
 */
const CLIP_MS: ClipDurations = [
  [/\/lap-time-/, 4000],
  [/./, 1500],
];

/** A best lap, "That was your best lap yet. One twenty three point four five six.", to queue the line behind. */
const BEST_LAP = {
  lap: 5,
  lapTime: 83.456,
  isBest: true,
  isFirstValid: false,
  bestLapTime: 83.456,
  previousBestLapTime: 85.012,
  sessionType: "race",
};
const BEST_LAP_HEARD = ["lap-time-intro/best-lap-yet", "lap-time-clock/1m23", "lap-time-thousandths/456"];

const LOST_ONE = ["position-pit-visit/lost-a-position", "position-intro-worse/currently-after", "position-number/6"];
const LOST_THREE = ["position-pit-visit/lost-positions", "position-intro-worse/currently-after", "position-number/8"];
const GAINED_ONE = [
  "position-pit-visit/gained-a-position",
  "position-intro-worse/currently-after",
  "position-number/5",
];
const GAINED_TWO = ["position-pit-visit/gained-positions", "position-intro-worse/currently-after", "position-number/5"];
const LEVEL = ["position-pit-visit/no-positions-lost", "position-intro-worse/currently-after", "position-number/5"];

/** The pit-stop buttons, with the position each seeds. */
const BUTTONS = [
  ["position-pit-visit-lost-one", 6],
  ["position-pit-visit-lost-three", 8],
  ["position-pit-visit-gained-one", 5],
  ["position-pit-visit-gained-two", 5],
  ["position-pit-visit-level", 5],
  ["position-pit-visit-uncounted-silent", 5],
  ["position-pit-visit-nobody-behind-silent", 5],
] as const;

describe("pitStopRaceOrder", () => {
  it.each(["race", "race-oval"])("is indexed for the %s preset's roster", (preset) => {
    const info = JSON.parse(readFileSync(join(SESSION_PRESETS, `${preset}.json`), "utf8")) as {
      DriverInfo: { DriverCarIdx: number; PaceCarIdx: number; Drivers: unknown[] };
    };

    expect(info.DriverInfo.DriverCarIdx).toBe(RACE_PRESET_PLAYER_CAR_IDX);
    expect(info.DriverInfo.PaceCarIdx).toBe(0);
    expect(info.DriverInfo.Drivers).toHaveLength(RACE_PRESET_FIELD_SIZE);
  });

  it("refuses a position outside the field", () => {
    expect(() => pitStopRaceOrder(0)).toThrow();
    expect(() => pitStopRaceOrder(RACE_PRESET_FIELD_SIZE)).toThrow();
    expect(() => pitStopRaceOrder(1.5)).toThrow();
  });
});

describe("the pit-stop buttons' setup", () => {
  it.each(BUTTONS)("%s puts the car on track, then seeds the player at P%i, ticked", (id, position) => {
    const shortcut = shortcutOf(id);

    expect(shortcut.telemetrySequence).toEqual([
      IN_CAR_ON_TRACK,
      { patch: { SessionState: SessionState.Racing, ...pitStopRaceOrder(position) }, tick: true },
    ]);
  });

  it.each(BUTTONS)("%s listens through the line's queue wait, then deletes the order inside a replay bracket", (id) => {
    const teardown = shortcutOf(id).teardownSequence ?? [];

    expect(teardown).toEqual([
      { patch: {}, holdMs: pitStopListenMs() },
      {
        patch: { IsReplayPlaying: true, CarIdxLapCompleted: null, CarIdxLapDistPct: null, CarIdxClass: null },
        tick: true,
      },
      { patch: { IsReplayPlaying: false }, holdMs: expect.any(Number), tick: true },
      { patch: {}, tick: true },
    ]);
    expect(pitStopListenMs()).toBeGreaterThan(20_000);
    // After a failed run the listening hold goes; the bracket and its settle stay.
    expect(failedRunTeardown(teardown)).toEqual([{ patch: {} }, ...teardown.slice(1)]);
  });
});

describe("what the pit-stop buttons are heard to do (issue #1756)", () => {
  const { boot, apply, publish, press, heard, heardAndCleared } = useHeardRig(CLIP_MS);

  it.each(BUTTONS)("%s refuses to start disconnected or without the race presets' roster", (id) => {
    // A disconnected translator takes no tick, so the seeded order would never be read;
    // and the order is indexed for that roster (#1952).
    expect(shortcutOf(id).requires).toEqual(["race-preset-roster", "sdk-connected"]);
  });

  it.each(["race", "race-oval"])("lost one is heard at its live position, P6, on the %s preset", (preset) => {
    boot(preset, { ticking: false });
    press("position-pit-visit-lost-one");

    expect(heard()).toEqual(LOST_ONE);
  });

  it.each(["race", "race-oval"])("lost three is heard at its live position, P8, on the %s preset", (preset) => {
    boot(preset, { ticking: false });
    press("position-pit-visit-lost-three");

    expect(heard()).toEqual(LOST_THREE);
  });

  it.each([
    ["position-pit-visit-gained-one", GAINED_ONE],
    ["position-pit-visit-gained-two", GAINED_TWO],
    ["position-pit-visit-level", LEVEL],
  ])("%s is heard at its live position, P5", (id, line) => {
    boot("race", { ticking: false });
    press(id);

    expect(heard()).toEqual(line);
  });

  it("lost three is heard with the tick loop running too", () => {
    boot("race");
    press("position-pit-visit-lost-three");

    expect(heard()).toEqual(LOST_THREE);
  });

  it("lost three pressed while another line plays is heard after it, still at P8 — the order outlasts the queue", () => {
    // The line reads its number when it leaves the queue, 12 s after the
    // publish here, so the teardown's listening hold is what keeps it.
    boot("race", { ticking: false });
    publish("lap.completed", BEST_LAP);
    press("position-pit-visit-lost-three");

    expect(heard()).toEqual([...BEST_LAP_HEARD, ...LOST_THREE]);
  });

  it.each([
    "position-pit-visit-uncounted-silent",
    "position-pit-visit-nobody-behind-silent",
  ])("%s says nothing with the order seeded — the live position the line would say is readable", (id) => {
    boot("race", { ticking: false });

    const shortcut = shortcutOf(id);

    apply(shortcut.telemetrySequence);

    // The setup the level button is heard on: what is left is how sure the zero is.
    expect(getLivePosition()?.position).toBe(5);

    press(id);

    expect(heard()).toEqual([]);
  });

  it("control: without the seeded order a loss button says nothing — the number is the line's", () => {
    boot("race", { ticking: false });

    const shortcut = shortcutOf("position-pit-visit-lost-one");

    apply(shortcut.telemetrySequence?.filter((step) => step === IN_CAR_ON_TRACK));
    expect(getLivePosition()).toBeNull();

    // The publish as the press makes it, with the order never seeded.
    getEventBus().publish({
      event: "position.pitVisitSettled",
      timestamp: Date.now(),
      telemetry: null,
      data: shortcut.data,
    } as never);
    apply([{ patch: {}, holdMs: 30_000 }]);

    expect(heard()).toEqual([]);
  });

  it.each(BUTTONS)("%s leaves no race order behind, in the mock or the translator", (id) => {
    boot("race", { ticking: false });
    press(id);

    const telemetry = getLatestTelemetry();

    expect(telemetry).not.toBeNull();
    expect(telemetry).not.toHaveProperty("CarIdxLapCompleted");
    expect(telemetry).not.toHaveProperty("CarIdxLapDistPct");
    expect(getLivePosition()).toBeNull();
  });

  // At speed, where the overtake reactions are allowed, and in the order the
  // page lists them, then round again: nothing one button seeded may reach the
  // next one's line, or publish a pass nobody made.
  it.each([
    ["running", true],
    ["paused", false],
  ])(
    "the buttons pressed one after another each say their own position, with the tick loop %s",
    (_loop, ticking) => {
      boot("race", { ticking });
      apply([{ patch: { Speed: 65 }, tick: true }]);

      const events: string[] = [];
      const unsubscribes = ALL_EVENT_NAMES.map((name) => getEventBus().subscribe(name, (ev) => events.push(ev.event)));

      try {
        for (const [id, line] of [
          ["position-pit-visit-lost-one", LOST_ONE],
          ["position-pit-visit-lost-three", LOST_THREE],
          ["position-pit-visit-gained-one", GAINED_ONE],
          ["position-pit-visit-gained-two", GAINED_TWO],
          ["position-pit-visit-level", LEVEL],
          ["position-pit-visit-uncounted-silent", []],
          ["position-pit-visit-nobody-behind-silent", []],
          ["position-pit-visit-lost-one", LOST_ONE],
        ] as const) {
          press(id);

          expect(heardAndCleared(), id).toEqual(line);
        }
      } finally {
        for (const unsubscribe of unsubscribes) unsubscribe();
      }

      expect(events.filter((name) => name.startsWith("overtake."))).toEqual([]);
      // Eight presses with the tick loop running are minutes of 14 ms ticks: 1.5 s alone, over the 5 s limit on a busy machine.
    },
    20_000,
  );

  it.each(BUTTONS)(
    "%s seeds and deletes its order with no event but the replay bracket's own and the first-on-track one",
    (id) => {
      boot("race", { ticking: false });

      const events: string[] = [];
      const unsubscribes = ALL_EVENT_NAMES.map((name) => getEventBus().subscribe(name, (ev) => events.push(ev.event)));

      try {
        const shortcut = shortcutOf(id);

        apply(shortcut.telemetrySequence);
        apply(shortcut.teardownSequence);
      } finally {
        for (const unsubscribe of unsubscribes) unsubscribe();
      }

      expect(events.filter((name) => name !== "driver.firstOnTrack" && name !== "sim.liveViewChanged")).toEqual([]);
    },
  );
});
