import { simState } from "@iracedeck/sim-contract/testing";
import { describe, expect, it } from "vitest";

import { SessionInfoSettings } from "./session-info-settings.js";
import { showSessionInfo } from "./session-info-view.js";

type State = NonNullable<Parameters<typeof simState>[0]>;

const show = (settings: Record<string, unknown>, state: State | null, local?: Parameters<typeof showSessionInfo>[2]) =>
  showSessionInfo(state && simState(state), SessionInfoSettings.parse(settings), local);

/** The title and the value of an item that is one value. */
const words = (settings: Record<string, unknown>, state: State | null): string => {
  const { title, item } = show(settings, state);

  return `${title.replace("\n", " ")}: ${item.kind === "value" ? item.text : item.kind}`;
};

describe("an item with one value", () => {
  it.each([
    [{ mode: "incidents" }, "INCIDENTS: --"],
    [{ mode: "time-remaining" }, "TIME LEFT: --:--"],
    [{ mode: "laps" }, "LAPS: -/-"],
    [{ mode: "position" }, "POSITION: P-"],
    [{ mode: "position", positionShowTotal: true }, "POSITION: P-/-"],
    [{ mode: "irating" }, "IRATING: --"],
    [{ mode: "fuel" }, "FUEL: -- L"],
    [{ mode: "fuel", fuelFormat: "percentage" }, "FUEL: --%"],
    [{ mode: "fuel", fuelSubMode: "lastLap" }, "LAST LAP: --"],
    [{ mode: "fuel", fuelSubMode: "avgN", fuelLapWindow: 1 }, "AVG 1 LAP: --"],
    [{ mode: "fuel", fuelSubMode: "avgN" }, "AVG 5 LAPS: --"],
    [{ mode: "laps-to-empty" }, "LAPS TO EMPTY: --"],
    [{ mode: "flags" }, "FLAGS: --"],
    [{ mode: "flags", blankWhenNoFlag: true }, "FLAGS: "],
    [{ mode: "track-temp" }, "TRACK TEMP: --"],
    [{ mode: "air-temp" }, "AIR TEMP: --"],
  ])("%o shows its placeholder with no sim, and with one that says nothing", (settings, expected) => {
    expect(words(settings, null)).toBe(expected);

    // With a sim and neither a lap count nor a clock, nothing ends the session.
    if (settings.mode !== "time-remaining") expect(words(settings, {})).toBe(expected);
  });

  it("counts down whatever ends the session, under a title that says which", () => {
    const limits = { lapsRemaining: 7, timeRemaining: 754 };

    expect(words({ mode: "time-remaining" }, { session: { ...limits, endsOn: "laps" } })).toBe("LAPS LEFT: 7");
    expect(words({ mode: "time-remaining" }, { session: { ...limits, endsOn: "time" } })).toBe("TIME LEFT: 12:34");
    expect(words({ mode: "time-remaining" }, { session: { timeRemaining: 0, endsOn: "time" } })).toBe(
      "TIME LEFT: 0:00",
    );
    expect(words({ mode: "time-remaining" }, {})).toBe("TIME LEFT: UNLIM");
  });

  it("shows the lap over the laps, or over no limit", () => {
    expect(words({ mode: "laps" }, { session: { lap: 3, lapsTotal: 15 } })).toBe("LAPS: 3/15");
    expect(words({ mode: "laps" }, { session: { lap: 3 } })).toBe("LAPS: 3/∞");
  });

  it("shows where the driver stands, never their live place", () => {
    const race = { standingOverall: 9, standingClass: 4, positionOverall: 1, positionClass: 1 };

    expect(words({ mode: "position" }, { race })).toBe("POSITION: P4");
    expect(words({ mode: "position", positionType: "overall" }, { race })).toBe("POSITION: P9");
  });

  it("shows the place among the cars entered, when the sim says how many", () => {
    const race = { standingOverall: 9, standingClass: 4, carsOverall: 40 };
    const total = { mode: "position", positionShowTotal: true };

    expect(words({ ...total, positionType: "overall" }, { race })).toBe("POSITION: P9/40");
    expect(words(total, { race })).toBe("POSITION: P4");
    expect(words(total, { race: { ...race, carsClass: 12 } })).toBe("POSITION: P4/12");
    expect(words(total, { race: { carsClass: 12 } })).toBe("POSITION: P-/-");
  });

  it("shows a rating gain in green, a loss in red and none in the text color", () => {
    const item = (ratingChange: number) => show({ mode: "irating" }, { race: { ratingChange } }).item;

    expect(item(31)).toEqual({ kind: "value", text: "+31", color: "#2ecc71" });
    expect(item(-15)).toEqual({ kind: "value", text: "-15", color: "#e74c3c" });
    expect(item(0)).toEqual({ kind: "value", text: "0" });
  });

  it("shows the tank in the driver's units or as a share", () => {
    const fuel = { level: 37.8541, levelShare: 0.456 };

    expect(words({ mode: "fuel" }, { fuel })).toBe("FUEL: 37.9 L");
    expect(words({ mode: "fuel" }, { fuel, display: { unitSystem: "imperial" } })).toBe("FUEL: 10.0 gal");
    expect(words({ mode: "fuel", fuelFormat: "percentage" }, { fuel })).toBe("FUEL: 46%");
  });

  it("divides the tank by the same average the average item shows", () => {
    const fuel = { level: 25, usedPerLap: [9, 2, 3] };

    expect(words({ mode: "fuel", fuelSubMode: "avgN", fuelLapWindow: 2 }, { fuel })).toBe("AVG 2 LAPS: 2.50 L");
    expect(words({ mode: "laps-to-empty", fuelLapWindow: 2 }, { fuel })).toBe("LAPS TO EMPTY: 10.00");
    expect(words({ mode: "laps-to-empty" }, { fuel: { level: 25 } })).toBe("LAPS TO EMPTY: --");
  });
});

describe("the colors of a flag and of an incident", () => {
  it("is the flag's own, but for the half of a flash without it", () => {
    const state = { session: { flag: "yellow" as const } };
    const colors = { background: "#f1c40f", text: "#1a1a1a" };

    expect(show({ mode: "flags" }, state)).toEqual({ title: "FLAGS", item: { kind: "value", text: "YELLOW" }, colors });
    expect(show({ mode: "flags" }, state, { phase: "lit" }).colors).toEqual(colors);
    expect(show({ mode: "flags" }, state, { phase: "unlit" }).colors).toBeUndefined();
    expect(show({ mode: "flags" }, {}, { phase: "lit" }).colors).toBeUndefined();
  });

  it("is red in the half of an incident flash that has it, with the theme's text", () => {
    const state = { session: { incidentCount: 4 } };

    expect(show({ mode: "incidents" }, state, { phase: "lit" })).toEqual({
      title: "INCIDENTS",
      item: { kind: "value", text: "4x" },
      colors: { background: "#e74c3c" },
    });
    expect(show({ mode: "incidents" }, state, { phase: "unlit" }).colors).toBeUndefined();
  });
});

describe("an item with a graphic", () => {
  it("shows the gaps, the wetness, the wind and the tires from the state", () => {
    const state: State = {
      race: { gapAhead: { seconds: 1.2, laps: 0, trend: "closing" } },
      session: { trackWetness: "very-wet", windSpeed: 3, windBearing: 0 },
      car: { heading: 0 },
    };

    expect(show({ mode: "gaps", gapShowBehind: false }, state)).toEqual({
      title: "GAPS",
      item: { kind: "gaps", rows: [{ side: "ahead", text: "1.2", color: "#2ecc71" }] },
    });
    expect(show({ mode: "track-wetness" }, state)).toEqual({
      title: "VERY WET",
      item: { kind: "track-wetness", level: "very-wet" },
    });
    expect(show({ mode: "wind" }, state)).toEqual({
      title: "WIND",
      item: { kind: "wind", wind: { arrowDeg: 180, label: "11 km/h" } },
    });
  });

  it("shows the tires of the last stop in the driver's units", () => {
    const tire = { outside: 100, middle: 100, inside: 100 };
    const pit = { lastStopTireTemperatures: { leftFront: tire, rightFront: tire, leftRear: tire, rightRear: tire } };
    const { title, item } = show(
      { mode: "tire-temps", tireTempCorner: "lf" },
      { pit, display: { unitSystem: "imperial" } },
    );

    expect(title).toBe("LF PIT TEMPS");
    expect(item).toMatchObject({ figures: { corner: "lf", zones: [{ text: "212°" }, {}, {}] } });
  });
});
