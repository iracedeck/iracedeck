/**
 * The two pitted-cars buttons (issue #943), HEARD.
 *
 * The pitted-cars line says what the pass of the pits gained, "We gained a
 * position by passing a pitted car." or "We gained positions by passing
 * pitted cars.", then "We're currently" and the LIVE position, read through
 * the translator's canonical race order when the line is expanded. The
 * harness's telemetry ranks nobody, so each button seeds a race order with the
 * player at the payload's position, as the pit-stop buttons do (#1756), and
 * deletes it again in its teardown, after the pitted-cars line's own queue
 * wait. An event on the bus is not a line on the radio: a line whose number
 * resolves to nothing is never spoken, so this runs the harness's whole stack
 * (`heard-rig.test-util.ts`) and asserts the clips handed to the device.
 */
import { buildOvertakePittedCarsContract } from "@iracedeck/audio-scenarios/pit-crew";
import { getEventBus } from "@iracedeck/event-bus";
import { SessionState } from "@iracedeck/iracing-sdk";
import { getLatestTelemetry, getLivePosition } from "@iracedeck/sim-events-iracing";
import { describe, expect, it } from "vitest";

import { ALL_EVENT_NAMES } from "./event-names.js";
import { type ClipDurations, shortcutOf, useHeardRig } from "./heard-rig.test-util.js";
import {
  failedRunTeardown,
  IN_CAR_ON_TRACK,
  pitStopListenMs,
  pitStopRaceOrder,
  pittedCarsListenMs,
} from "./scenario-shortcuts.js";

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

const ONE_CAR = ["position-overtake/passed-pitted-car", "position-intro-worse/currently-after", "position-number/5"];
const SEVERAL_CARS = [
  "position-overtake/passed-pitted-cars",
  "position-intro-worse/currently-after",
  "position-number/5",
];

/** The pitted-cars buttons, with the position each seeds and the line each is heard to say. */
const BUTTONS = [
  ["overtake-pitted-car", 5, ONE_CAR],
  ["overtake-pitted-cars", 5, SEVERAL_CARS],
] as const;

/** The pitted-cars line's own queue wait, as its contract schedules it. */
const PITTED_CARS_QUEUE_WAIT_MS = buildOvertakePittedCarsContract().maxQueueWaitMs;

describe("the pitted-cars buttons' setup", () => {
  it.each(BUTTONS)("%s puts the car on track, then seeds the player at P%i, ticked", (id, position) => {
    const shortcut = shortcutOf(id);

    expect((shortcut.data as { position: number }).position).toBe(position);
    expect(shortcut.telemetrySequence).toEqual([
      IN_CAR_ON_TRACK,
      { patch: { SessionState: SessionState.Racing, ...pitStopRaceOrder(position) }, tick: true },
    ]);
  });

  it("holds the order past the pitted-cars line's own queue wait, read from its contract", () => {
    // Vacuity: the contract does set a wait, so the hold is not the engine default's.
    expect(PITTED_CARS_QUEUE_WAIT_MS).toBeGreaterThan(0);
    expect(pittedCarsListenMs()).toBeGreaterThan(PITTED_CARS_QUEUE_WAIT_MS ?? Infinity);
  });

  it.each(BUTTONS)("%s listens through the line's queue wait, then deletes the order inside a replay bracket", (id) => {
    const teardown = shortcutOf(id).teardownSequence ?? [];

    expect(teardown).toEqual([
      { patch: {}, holdMs: pittedCarsListenMs() },
      {
        patch: { IsReplayPlaying: true, CarIdxLapCompleted: null, CarIdxLapDistPct: null, CarIdxClass: null },
        tick: true,
      },
      { patch: { IsReplayPlaying: false }, holdMs: expect.any(Number), tick: true },
      { patch: {}, tick: true },
    ]);
    // After a failed run the listening hold goes; the bracket and its settle stay.
    expect(failedRunTeardown(teardown)).toEqual([{ patch: {} }, ...teardown.slice(1)]);
  });

  it("shares the pit-stop buttons' bracket, so only the hold is the pitted-cars line's own", () => {
    const pitted = shortcutOf("overtake-pitted-car").teardownSequence ?? [];
    const pitStop = shortcutOf("position-pit-visit-gained-one").teardownSequence ?? [];

    expect(pitStop[0]).toEqual({ patch: {}, holdMs: pitStopListenMs() });
    expect(pitted.slice(1)).toEqual(pitStop.slice(1));
  });
});

describe("what the pitted-cars buttons are heard to do (issue #943)", () => {
  const { boot, apply, publish, press, heard, heardAndCleared } = useHeardRig(CLIP_MS);

  it.each(BUTTONS)(
    "%s refuses to start while the mock SDK is disconnected or without the race presets' roster",
    (id) => {
      // A disconnected translator takes no tick, so the seeded order would never
      // be read; and the order is indexed for the race presets' roster.
      expect(shortcutOf(id).requires).toEqual(["race-preset-roster", "sdk-connected"]);
    },
  );

  it.each(["race", "race-oval"])("one pitted car is heard at its live position, P5, on the %s preset", (preset) => {
    boot(preset, { ticking: false });
    press("overtake-pitted-car");

    expect(heard()).toEqual(ONE_CAR);
  });

  it.each(["race", "race-oval"])(
    "several pitted cars are heard at the live position, P5, on the %s preset",
    (preset) => {
      boot(preset, { ticking: false });
      press("overtake-pitted-cars");

      expect(heard()).toEqual(SEVERAL_CARS);
    },
  );

  it("several pitted cars are heard with the tick loop running too", () => {
    boot("race");
    press("overtake-pitted-cars");

    expect(heard()).toEqual(SEVERAL_CARS);
  });

  it("pressed while another line plays, the line is heard after it, still at P5 — the order outlasts the queue", () => {
    // The line reads its number when it leaves the queue, 12 s after the
    // publish here, so the teardown's listening hold is what keeps it.
    boot("race", { ticking: false });
    publish("lap.completed", BEST_LAP);
    press("overtake-pitted-cars");

    expect(heard()).toEqual([...BEST_LAP_HEARD, ...SEVERAL_CARS]);
  });

  it("control: without the seeded order the button says nothing — the number is the line's", () => {
    boot("race", { ticking: false });

    const shortcut = shortcutOf("overtake-pitted-car");

    apply(shortcut.telemetrySequence?.filter((step) => step === IN_CAR_ON_TRACK));
    expect(getLivePosition()).toBeNull();

    // The publish as the press makes it, with the order never seeded.
    getEventBus().publish({
      event: "position.pittedCarsPassed",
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

  // At speed, where the overtake reactions are allowed, and after a pit-stop
  // button that seeds another position: nothing one button seeded may reach
  // the next one's line, or publish a pass nobody made.
  it.each([
    ["running", true],
    ["paused", false],
  ])("the buttons pressed one after another each say their own line, with the tick loop %s", (_loop, ticking) => {
    boot("race", { ticking });
    apply([{ patch: { Speed: 65 }, tick: true }]);

    const events: string[] = [];
    const unsubscribes = ALL_EVENT_NAMES.map((name) => getEventBus().subscribe(name, (ev) => events.push(ev.event)));

    try {
      for (const [id, line] of [
        ["overtake-pitted-car", ONE_CAR],
        ["overtake-pitted-cars", SEVERAL_CARS],
        [
          "position-pit-visit-lost-three",
          ["position-pit-visit/lost-positions", "position-intro-worse/currently-after", "position-number/8"],
        ],
        ["overtake-pitted-car", ONE_CAR],
      ] as const) {
        press(id);

        expect(heardAndCleared(), id).toEqual(line);
      }
    } finally {
      for (const unsubscribe of unsubscribes) unsubscribe();
    }

    expect(events.filter((name) => name.startsWith("overtake."))).toEqual([]);
  });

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
