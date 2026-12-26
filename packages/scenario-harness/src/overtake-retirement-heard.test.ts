/**
 * What the two "readout only" overtake buttons are HEARD to do (issue #1874).
 *
 * A place gained on a retirement has no reaction, only the position readout,
 * and that says the LIVE position: overall in a single-class race, in class in
 * a multi-class one. The harness's own telemetry ranks nobody, so each button
 * seeds a race order and takes it away again. An event on the bus is not a
 * line on the radio, so this runs the harness's whole stack
 * (`heard-rig.test-util.ts`) and asserts the clips handed to the device.
 */
import { POSITION_READOUT_COOLDOWN_MS } from "@iracedeck/audio-scenarios/pit-crew";
import { getEventBus } from "@iracedeck/event-bus";
import { getLatestTelemetry, getLivePosition, type LivePosition } from "@iracedeck/sim-events-iracing";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { ALL_EVENT_NAMES } from "./event-names.js";
import { type ClipDurations, shortcutOf, useHeardRig } from "./heard-rig.test-util.js";
import { gainedReadoutListenMs, MULTI_CLASS_CAR_CLASSES } from "./scenario-shortcuts.js";

const SESSION_PRESETS = join(dirname(fileURLToPath(import.meta.url)), "..", "presets", "session");

const CLIP_MS: ClipDurations = [[/\/(position|lap-time)[a-z-]*\//, 2000]];

const OVERALL = "overtake-gained-retirement";
const IN_CLASS = "overtake-gained-class-retirement";
const OVERALL_LINE = ["position-intro-worse/currently", "position-number/13"];
const CLASS_LINE = ["position-intro-worse/currently", "position-number/5"];

/** Each button with the presets it runs on, and the line it is heard to say there. */
const CASES = [
  { id: OVERALL, preset: "race", line: OVERALL_LINE },
  { id: OVERALL, preset: "race-oval", line: OVERALL_LINE },
  { id: IN_CLASS, preset: "race-multi-class", line: CLASS_LINE },
] as const;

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

type Driver = { CarIdx: number; CarClassID: number; CarIsPaceCar: number };
type SessionPreset = { DriverInfo: { DriverCarIdx: number; PaceCarIdx: number; Drivers: Driver[] } };

function readSessionPreset(name: string): SessionPreset {
  return JSON.parse(readFileSync(join(SESSION_PRESETS, `${name}.json`), "utf8")) as SessionPreset;
}

/** Every event `run` puts on the bus, by name. */
function eventsDuring(run: () => void): string[] {
  const events: string[] = [];
  const unsubscribes = ALL_EVENT_NAMES.map((name) => getEventBus().subscribe(name, (ev) => events.push(ev.event)));

  try {
    run();
  } finally {
    for (const unsubscribe of unsubscribes) unsubscribe();
  }

  return events;
}

describe('the "race-multi-class" session preset (issue #1874)', () => {
  const { DriverInfo: multi } = readSessionPreset("race-multi-class");
  const { DriverInfo: single } = readSessionPreset("race");

  it("is the race preset's roster, so what is indexed for one is indexed for the other", () => {
    expect(multi.DriverCarIdx).toBe(single.DriverCarIdx);
    expect(multi.PaceCarIdx).toBe(single.PaceCarIdx);
    expect(multi.Drivers.map((d) => d.CarIdx)).toEqual(single.Drivers.map((d) => d.CarIdx));
  });

  it("gives every car the class the button seeds for it, in two classes", () => {
    const racing = multi.Drivers.filter((d) => d.CarIsPaceCar !== 1);

    expect(racing.map((d) => d.CarClassID)).toEqual(racing.map((d) => MULTI_CLASS_CAR_CLASSES[d.CarIdx]));
    expect(new Set(racing.map((d) => d.CarClassID)).size).toBe(2);
    expect(MULTI_CLASS_CAR_CLASSES).toHaveLength(multi.Drivers.length);
  });
});

describe('what the "readout only" overtake buttons are heard to do (issue #1874)', () => {
  const { boot, apply, publish, press, heard, heardAndCleared } = useHeardRig(CLIP_MS);

  it.each(CASES.flatMap((c) => [true, false].map((ticking) => ({ ...c, ticking }))))(
    "$id is heard as the position readout alone on the $preset preset (tick loop running: $ticking)",
    ({ id, preset, line, ticking }) => {
      boot(preset, { ticking });
      press(id);

      expect(heard()).toEqual(line);
    },
  );

  it.each<readonly [id: string, preset: string, live: LivePosition]>([
    [OVERALL, "race", { position: 13, classPosition: 0, isMultiClass: false }],
    [IN_CLASS, "race-multi-class", { position: 14, classPosition: 5, isMultiClass: true }],
  ])("%s seeds the live position its payload names", (id, preset, live) => {
    boot(preset, { ticking: false });
    apply(shortcutOf(id).telemetrySequence);

    expect(getLivePosition()).toEqual(live);

    const data = shortcutOf(id).data as { position: number; classPosition?: number };

    expect(data.position).toBe(live.position);
    expect(data.classPosition ?? 0).toBe(live.classPosition);
  });

  it("pressed while another line plays, the readout is heard after it — the order outlasts the queue", () => {
    boot("race-multi-class", { ticking: false });
    publish("lap.completed", BEST_LAP);
    press(IN_CLASS);

    expect(heard()).toEqual([...BEST_LAP_HEARD, ...CLASS_LINE]);
    expect(shortcutOf(IN_CLASS).teardownSequence?.[0]).toEqual({ patch: {}, holdMs: gainedReadoutListenMs() });
  });

  it("control: without the cars' classes the class button says nothing", () => {
    boot("race-multi-class", { ticking: false });

    const shortcut = shortcutOf(IN_CLASS);

    apply(shortcut.telemetrySequence);
    apply([{ patch: { CarIdxClass: null }, tick: true }]);
    publish("overtake.completed", shortcut.data);
    apply([{ patch: {}, holdMs: 30_000 }]);

    expect(heard()).toEqual([]);
  });

  it.each(CASES)(
    "$id on $preset leaves nothing behind, pressed twice, and no pass nobody made",
    ({ id, preset, line }) => {
      boot(preset);

      const events = eventsDuring(() => {
        for (let i = 0; i < 2; i++) {
          press(id);

          expect(heardAndCleared()).toEqual(line);
          expect(getLivePosition()).toBeNull();

          for (const key of ["CarIdxLapCompleted", "CarIdxLapDistPct", "CarIdxClass"]) {
            expect(getLatestTelemetry()).not.toHaveProperty(key);
          }

          vi.advanceTimersByTime(POSITION_READOUT_COOLDOWN_MS);
        }
      });

      // The two the buttons publish themselves, and no other.
      expect(events.filter((name) => name.startsWith("overtake."))).toEqual([
        "overtake.completed",
        "overtake.completed",
      ]);
    },
  );
});
