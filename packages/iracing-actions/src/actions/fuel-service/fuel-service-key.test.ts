/**
 * What a Fuel Service key shows of the next stop's fuel. That the images are
 * the recorded ones is `pit-service.replay.test.ts`'s.
 */
import { dataUriToSvg } from "@iracedeck/deck-core";
import { simState } from "@iracedeck/sim-contract/testing";
import { describe, expect, it } from "vitest";

import {
  drawFuelServiceKey,
  formatFuelFillAmount,
  type FuelServiceShown,
  resolveKeypadUnit,
  showFuelServiceKey,
} from "./fuel-service-key.js";
import { FUEL_SERVICE_MODES, parseFuelServiceSettings } from "./fuel-service-settings.js";

type Values = NonNullable<Parameters<typeof simState>[0]>;

/** What the key shows while the sim tells `values`; `null` is no sim. */
const shown = (settings: Record<string, unknown>, values: Values | null): FuelServiceShown =>
  showFuelServiceKey(values && simState(values), parseFuelServiceSettings(settings));

const draw = (settings: Record<string, unknown>, values: Values | null): string =>
  dataUriToSvg(drawFuelServiceKey(shown(settings, values), parseFuelServiceSettings(settings), {} as never));

const METRIC: Values = { display: { unitSystem: "metric" } };
const IMPERIAL: Values = { display: { unitSystem: "imperial" } };

describe("the unit of an amount", () => {
  it.each([
    ["auto", "imperial", "g"],
    ["auto", "metric", "l"],
    ["auto", undefined, "l"],
    ["l", "imperial", "l"],
    ["g", "metric", "g"],
    ["k", "imperial", "k"],
  ] as const)("%s in %s units is %s", (unit, simUnits, expected) => {
    expect(resolveKeypadUnit(unit, simUnits)).toBe(expected);
  });
});

describe("the default titles", () => {
  it.each([
    [{ mode: "add-fuel", amount: 5, unit: "l" }, "ADD FUEL\n+5 L"],
    [{ mode: "reduce-fuel", amount: 3, unit: "g" }, "REDUCE FUEL\n-3 GAL"],
    [{ mode: "set-fuel-amount", amount: 50, unit: "k" }, "SET FUEL\n50 KG"],
    [{ mode: "add-fuel", amount: 2.56, unit: "l" }, "ADD FUEL\n+2.6 L"],
    [{ mode: "clear-fuel" }, "FUEL\nCLEAR"],
    [{ mode: "lap-margin-increase" }, "LAP MARGIN\nINCREASE"],
    [{ mode: "lap-margin-decrease" }, "LAP MARGIN\nDECREASE"],
  ])("%j is %j", (settings, title) => {
    expect(shown(settings, METRIC)).toEqual({ mode: settings.mode, title });
  });

  it("an amount in auto follows the sim's units, litres without a sim", () => {
    const settings = { mode: "add-fuel", amount: 5, unit: "auto" };

    expect(shown(settings, IMPERIAL)).toMatchObject({ title: "ADD FUEL\n+5 GAL" });
    expect(shown(settings, METRIC)).toMatchObject({ title: "ADD FUEL\n+5 L" });
    expect(shown(settings, null)).toMatchObject({ title: "ADD FUEL\n+5 L" });
  });

  it.each(["clear-fuel", "lap-margin-increase", "lap-margin-decrease"])(
    "%s shows nothing of the units, so a change of them draws nothing",
    (mode) => {
      expect(shown({ mode, unit: "auto" }, IMPERIAL)).toEqual(shown({ mode, unit: "auto" }, METRIC));
    },
  );
});

describe("the fueling toggle", () => {
  const settings = { mode: "toggle-fuel-fill" };

  it.each([
    [true, 42.34, "metric", { state: "on", amount: "+42.3 L" }],
    [false, 0, "metric", { state: "off", amount: "+0 L" }],
    [true, 42.34, "imperial", { state: "on", amount: "+11.2 g" }],
    [true, null, "metric", { state: "on", amount: null }],
    // Whether fueling is on is unknown, so the amount says nothing either.
    [null, 20, "metric", { state: "na", amount: null }],
  ] as const)("fueling %s with %s litres in %s units", (refuelRequested, refuelAmount, unitSystem, expected) => {
    expect(shown(settings, { pit: { refuelRequested, refuelAmount }, display: { unitSystem } })).toEqual({
      ...settings,
      ...expected,
    });
  });

  it("shows neither without a sim", () => {
    expect(shown(settings, null)).toEqual({ ...settings, state: "na", amount: null });
  });

  it("draws the amount over its status, and a dash for one the sim doesn't tell", () => {
    const on = draw(settings, { pit: { refuelRequested: true, refuelAmount: 42.34 }, ...METRIC });

    expect(on).toContain(">+42.3 L<");
    expect(on).toContain(">ON<");
    expect(draw(settings, null)).toContain(">--<");
    expect(draw(settings, null)).toContain(">N/A<");
  });
});

describe("the autofuel toggle", () => {
  const settings = { mode: "toggle-autofuel" };

  it.each([
    [{ autofuelAvailable: true, autofuelOn: true }, "on"],
    [{ autofuelAvailable: true, autofuelOn: false }, "off"],
    // Not allowed here: neither on nor off, whatever the box says.
    [{ autofuelAvailable: false, autofuelOn: true }, "na"],
    // The sim doesn't say whether it is allowed.
    [{ autofuelOn: true }, "on"],
    // A car without autofuel.
    [{}, "na"],
  ])("%j is %s", (pit, state) => {
    expect(shown(settings, { pit })).toEqual({ ...settings, state });
  });

  it("is neither without a sim", () => {
    expect(shown(settings, null)).toEqual({ ...settings, state: "na" });
  });

  it("draws the status and no amount", () => {
    const svg = draw(settings, { pit: { autofuelAvailable: true, autofuelOn: true, refuelAmount: 42 }, ...METRIC });

    expect(svg).toContain(">ON<");
    expect(svg).not.toContain("+42");
  });
});

it("every mode has an image of its own", () => {
  const images = FUEL_SERVICE_MODES.map((mode) => draw({ mode, amount: 5, unit: "l" }, METRIC));

  expect(new Set(images).size).toBe(FUEL_SERVICE_MODES.length);
});

it.each([
  [42.34, "metric", "+42.3 L"],
  [42.34, "imperial", "+11.2 g"],
  [0, "metric", "+0 L"],
] as const)("%s litres in %s units is %s", (litres, units, text) => {
  expect(formatFuelFillAmount(litres, units)).toBe(text);
});
