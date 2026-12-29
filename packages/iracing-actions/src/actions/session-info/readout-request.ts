import { celsiusToFahrenheit, fuelToUnitSystem, type UnitSystem } from "@iracedeck/app-constants";
import type { TelemetryReadoutKind, TelemetryReadoutRequest } from "@iracedeck/event-bus";
import type { SimState } from "@iracedeck/sim-contract";
import { averageFuelUse } from "@iracedeck/track-data";

import type { SessionInfoSettings } from "./session-info-settings.js";

/** The Session Info settings that name an item's readout: the item and its fuel sub-mode. */
export type ReadoutItem = Pick<SessionInfoSettings, "mode" | "fuelSubMode">;

/**
 * The readout a Session Info item speaks on a press (issue #466), or `null`
 * for an item with no speech yet — Fuel → Now among them. The return type is
 * left to inference on purpose: the check below reads it.
 */
export function readoutKindFor(item: ReadoutItem) {
  switch (item.mode) {
    case "fuel":
      if (item.fuelSubMode === "lastLap") return "fuel-last-lap";

      if (item.fuelSubMode === "avgN") return "fuel-average";

      return null;
    case "track-temp":
      return "track-temp";
    case "air-temp":
      return "air-temp";
    default:
      return null;
  }
}

// Compile-time: the items speak exactly the catalog's kinds — none left without
// an item, and no kind the catalog does not define.
type Spoken = NonNullable<ReturnType<typeof readoutKindFor>>;
const _allKinds: [Exclude<TelemetryReadoutKind, Spoken> | Exclude<Spoken, TelemetryReadoutKind>] extends [never]
  ? true
  : never = true;
void _allKinds;

/**
 * The figure a speaking Session Info item shows on its key AND speaks on a
 * press (issue #466). One source for both surfaces, so the key and the voice
 * read the same value with the same missing-reading rule and the same unit
 * conversion; only the precision is each surface's own (the key rounds for
 * its face, the audio layer for speech). The result is the
 * `telemetryReadout.requested` payload, in the driver's units.
 *
 * A fuel item with no valid lap yet has a `null` value: the key shows `--`
 * and the engineer says there is no reading. A temperature the sim does not
 * report is `null` outright: the key shows `--` and nothing is published,
 * never "zero degrees".
 */
export function resolveReadoutFigure(
  kind: TelemetryReadoutKind,
  fuelLapWindow: number,
  { display: { unitSystem }, fuel, session }: Pick<SimState, "display" | "fuel" | "session">,
): TelemetryReadoutRequest | null {
  switch (kind) {
    case "fuel-last-lap":
      return fuelFigure(kind, fuel.usedPerLap.at(-1) ?? null, null, unitSystem);
    case "fuel-average": {
      const { average, laps } = averageFuelUse(fuel.usedPerLap, fuelLapWindow);

      // The laps actually averaged — fewer than the window early in a stint.
      return fuelFigure(kind, average, laps, unitSystem);
    }
    case "track-temp":
      return temperatureFigure(kind, session.trackTemperature, unitSystem);
    case "air-temp":
      return temperatureFigure(kind, session.airTemperature, unitSystem);
  }
}

function fuelFigure(
  kind: "fuel-last-lap" | "fuel-average",
  liters: number | null,
  laps: number | null,
  unitSystem: UnitSystem,
): TelemetryReadoutRequest {
  const unit = unitSystem === "metric" ? "liters" : "gallons";

  if (liters === null) return { kind, value: null, unit, laps: null };

  return { kind, value: fuelToUnitSystem(liters, unitSystem), unit, laps };
}

function temperatureFigure(
  kind: "track-temp" | "air-temp",
  celsius: number | null,
  unitSystem: UnitSystem,
): TelemetryReadoutRequest | null {
  if (celsius === null) return null;

  return unitSystem === "metric"
    ? { kind, value: celsius, unit: "celsius", laps: null }
    : { kind, value: celsiusToFahrenheit(celsius), unit: "fahrenheit", laps: null };
}

/**
 * Formats a speaking item's figure for its key (issue #466) — the same figure
 * a press speaks, from `resolveReadoutFigure`. The precision is the key's own:
 * fuel consumption to two decimals, since a tenth of a liter (let alone a
 * tenth of a gallon) is too coarse for stint planning, and temperatures to a
 * whole degree. No figure, or no value yet, shows `--` — never a zero.
 */
export function formatReadoutFigure(figure: TelemetryReadoutRequest | null): string {
  if (figure === null || figure.value === null) return "--";

  switch (figure.unit) {
    case "liters":
      return `${figure.value.toFixed(2)} L`;
    case "gallons":
      return `${figure.value.toFixed(2)} gal`;
    case "celsius":
      return `${Math.round(figure.value)}°C`;
    case "fahrenheit":
      return `${Math.round(figure.value)}°F`;
  }
}
