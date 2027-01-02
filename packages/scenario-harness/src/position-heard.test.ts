/**
 * What the position buttons are HEARD to do once they put the car on track
 * (issue #1722).
 *
 * No position readout starts while the player is on pit road or out of the
 * car, and the mock boots out of it, so the position and race-status buttons
 * put the car on track first (`inCarOnTrack`). An event on the bus is not a
 * line on the radio — the check is asked again at speak time — so this runs
 * the harness's whole stack (`heard-rig.test-util.ts`) and asserts the clips
 * handed to the device.
 *
 * Every lap these buttons complete carries a lap time, so the every-lap call
 * reads it first; that call does not read pit road, which is what makes it
 * the control for the position line after it.
 */
import { canAnnouncePosition, POSITION_READOUT_COOLDOWN_MS } from "@iracedeck/audio-scenarios/pit-crew";
import { getEventBus } from "@iracedeck/event-bus";
import { getLatestTelemetry, getLivePosition } from "@iracedeck/sim-events-iracing";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { ALL_EVENT_NAMES } from "./event-names.js";
import { type ClipDurations, shortcutOf, useHeardRig } from "./heard-rig.test-util.js";

/** Each readout clip is held long enough that the next one never cuts it. */
const CLIP_MS: ClipDurations = [[/\/(position|race-status|lap-time)[a-z-]*\//, 2000]];

/** The every-lap call for the buttons' 1:24.200 lap. */
const LAP_TIME = ["lap-time-last/intro", "lap-time-clock/1m24", "lap-time-thousandths/200"];

/** The race buttons that seed a live position (issue #1952), and what each is heard to say after its lap time. */
const STATUS = [...LAP_TIME, "position-intro-worse/currently", "position-number/5"];
const LEADER = [
  "lap-time-last/intro",
  "lap-time-clock/1m23",
  "lap-time-thousandths/500",
  "race-status/still-leading",
];
const RACE_IMPROVED = [...LAP_TIME, "position-intro-worse/currently", "position-number/3"];
const RACE_BUTTONS: readonly (readonly [id: string, line: readonly string[]])[] = [
  ["race-status-cadence-hit", STATUS],
  ["race-status-leader", LEADER],
  ["position-race-improved", RACE_IMPROVED],
];

/** A telemetry preset, as the UI applies one: one patch. */
function telemetryPreset(name: string): Record<string, unknown> {
  const path = join(dirname(fileURLToPath(import.meta.url)), "..", "presets", "telemetry", `${name}.json`);

  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

const HOT_LAP = telemetryPreset("hot-lap");
const ON_GRID = telemetryPreset("on-grid");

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

describe("what the position buttons are heard to do on track (issue #1722)", () => {
  const { boot, apply, publish, press, heard, heardAndCleared } = useHeardRig(CLIP_MS);

  it("a qualifying position change is read out after the lap time", () => {
    boot("qualifying");
    press("position-improved");

    expect(heard()).toEqual([...LAP_TIME, "position-intro-better/that-puts-us-to", "position-number/3"]);
  });

  it("a qualifying lap that held the place is read out as the status line", () => {
    boot("qualifying");
    press("position-unchanged-non-pb");

    expect(heard().slice(-2)).toEqual(["position-intro-worse/currently", "position-number/5"]);
  });

  it("control: the same position change is silent with the car parked on pit road — the step leaves pit road alone", () => {
    boot("qualifying");
    apply([{ patch: { OnPitRoad: true }, tick: true }]);
    press("position-improved");

    expect(heard()).toEqual(LAP_TIME);
  });

  it("a position line still being spoken when the car turns onto pit road is cut there — its number never said", () => {
    // The real path: the translator sees OnPitRoad turn true and publishes
    // pitLane.entered, which ends the readout mid-line (#1722).
    boot("qualifying");

    const shortcut = shortcutOf("position-improved");

    apply(shortcut.telemetrySequence);
    publish("lap.completed", shortcut.data);

    for (let ms = 0; ms < 20_000 && !heard().includes("position-intro-better/that-puts-us-to"); ms += 100) {
      vi.advanceTimersByTime(100);
    }

    expect(heard()).toEqual([...LAP_TIME, "position-intro-better/that-puts-us-to"]);

    apply([{ patch: { OnPitRoad: true }, tick: true }]);
    vi.advanceTimersByTime(10_000);

    expect(heard()).not.toContain("position-number/3");
  });

  it.each(
    (["race", "race-oval"] as const).flatMap((preset) => RACE_BUTTONS.map(([id, line]) => ({ preset, id, line }))),
  )("$id is heard at the position it seeds, on the $preset preset", ({ preset, id, line }) => {
    boot(preset, { ticking: false });
    press(id);

    expect(heard()).toEqual(line);
  });

  // At speed, where the overtake reactions are allowed: nothing one button
  // seeded may reach the next one's line, or publish a pass nobody made.
  it.each([
    ["running", true],
    ["paused", false],
  ])("the race buttons pressed one after another each say their own position, tick loop %s", (_loop, ticking) => {
    boot("race", { ticking });
    apply([{ patch: { Speed: 65 }, tick: true }]);

    const events = eventsDuring(() => {
      for (const [id, line] of [...RACE_BUTTONS, RACE_BUTTONS[0]]) {
        press(id);

        expect(heardAndCleared(), id).toEqual(line);
        expect(getLivePosition(), id).toBeNull();
        expect(getLatestTelemetry(), id).not.toHaveProperty("CarIdxLapDistPct");
        vi.advanceTimersByTime(POSITION_READOUT_COOLDOWN_MS);
      }
    });

    expect(events.filter((name) => name.startsWith("overtake."))).toEqual([]);
  });

  // Before the green the canonical order is the qualifying grid, whatever the cars' lap progress says.
  it.each(RACE_BUTTONS)(
    "%s says the position it seeds from a session left before the green, grid and all",
    (id, line) => {
      boot("race", {
        sessionInfo: (preset) =>
          ({ ...preset, QualifyResultsInfo: { Results: [{ CarIdx: 7, Position: 0 }] } }) as typeof preset,
      });
      apply([{ patch: ON_GRID, tick: true }]);
      expect(getLivePosition()?.position).toBe(1);

      const events = eventsDuring(() => press(id));

      expect(heard()).toEqual(line);
      expect(events.filter((name) => name.startsWith("overtake.") || name.startsWith("flag."))).toEqual([]);
    },
  );

  it("control: a race button pressed inside the shared position window would be silent, which its precondition refuses", () => {
    boot("race");
    press("race-status-cadence-hit");

    expect(heardAndCleared()).toEqual(STATUS);
    // What `position-readout-free` asks on the next start.
    expect(canAnnouncePosition()).toBe(false);

    press("race-status-leader");

    expect(heardAndCleared()).toEqual(LEADER.slice(0, 3));
  });

  it.each<readonly [id: string, line: readonly string[]]>([
    ["position-improved", [...LAP_TIME, "position-intro-better/that-puts-us-to", "position-number/3"]],
    ...RACE_BUTTONS,
  ])('%s is heard after "Limiter off on pit road", and no pit exit is announced (issue #1952)', (id, line) => {
    boot("race");
    apply([{ patch: HOT_LAP, tick: true }]);

    const events = eventsDuring(() => {
      press("limiter-missing");

      expect(heardAndCleared()).toEqual(["pit-limiter/missing"]);

      press(id);
    });

    expect(heardAndCleared()).toEqual(line);
    expect(events).not.toContain("pitLane.exited");
  });

  // The caution buttons seed an order with the player 7th; deleted live, it
  // stayed the translator's last one, and P5 after it was two places gained.
  it.each([
    "flag-caution-restart",
    "flag-caution-lineup-change",
    "flag-caution-extra-lap",
    "flag-caution-catch-up",
    "flag-caution-leader-caught",
    "incident-crash-into-full-course-caution",
  ])(
    '"Pit stop changed nothing" says P5, with no overtake, after %s, at speed with the tick loop running',
    (caution) => {
      boot("race");
      apply([{ patch: HOT_LAP, tick: true }]);
      press(caution);

      expect(heardAndCleared().length).toBeGreaterThan(0);

      apply([{ patch: { Speed: 65 }, tick: true }]);

      const events = eventsDuring(() => press("position-pit-visit-level"));

      expect(events.filter((name) => name.startsWith("overtake."))).toEqual([]);
      expect(heard()).toEqual([
        "position-pit-visit/no-positions-lost",
        "position-intro-worse/currently-after",
        "position-number/5",
      ]);
    },
  );
});
