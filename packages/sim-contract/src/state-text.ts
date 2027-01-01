/**
 * A value of the state as text (#2147): what `{{ird.car.speed}}` shows. The
 * field's kind decides, and the driver's units where the kind has any. An
 * expression gets the value itself, so none of this reaches a calculation.
 */
import {
  celsiusToFahrenheit,
  convertWindSpeed,
  formatChangeText,
  formatChoiceText,
  formatFixedText,
  formatFlagText,
  formatGearText,
  formatLapTimeText,
  formatNumberText,
  formatSessionClock,
  fuelToUnitSystem,
  smallLengthToUnitSystem,
  type UnitSystem,
} from "@iracedeck/app-constants";

import type { StateField } from "./state-fields.js";

/** The units of a kind: of the value itself, and of its text for a driver on either system. `null` for none. */
export interface FieldUnits {
  /** What an expression gets. */
  readonly value: string | null;
  readonly metric: string | null;
  readonly imperial: string | null;
}

/** How a duration reads. */
const CLOCK = "M:SS, or H:MM:SS from an hour up";

function same(unit: string | null): FieldUnits {
  return { value: unit, metric: unit, imperial: unit };
}

/** The units a field's value and its text are in, for whoever documents them. */
export function unitsOfField(field: StateField): FieldUnits {
  switch (field.kind) {
    case "speed":
      return { value: "m/s", metric: "km/h", imperial: "mph" };
    case "temperature":
      return { value: "°C", metric: "°C", imperial: "°F" };
    case "volume":
      return { value: "liters", metric: "liters", imperial: "US gallons" };
    case "share":
      return { value: "0 to 1", metric: "%", imperial: "%" };
    case "signed-share":
      return { value: "-1 to 1", metric: "%", imperial: "%" };
    case "duration":
      return { value: "seconds", metric: CLOCK, imperial: CLOCK };
    case "lap-time":
      return { value: "seconds", metric: "M:SS.mmm", imperial: "M:SS.mmm" };
    case "small-length":
      return { value: "meters", metric: "mm", imperial: "inches" };
    case "bearing":
      return same("degrees from north");
    case "engine-speed":
      return same("rpm");
    case "gear":
      return { value: "-1, 0, 1 and up", metric: "R, N, 1 and up", imperial: "R, N, 1 and up" };
    case "setting":
      return same(field.unit);
    case "flag":
      return { value: "true or false", metric: "Yes or No", imperial: "Yes or No" };
    case "change":
    case "choice":
    case "text":
    case "count":
    case "playback-speed":
      return same(null);
  }
}

function numberText(field: StateField, value: number, unitSystem: UnitSystem): string {
  switch (field.kind) {
    case "speed":
      return formatNumberText(convertWindSpeed(value, unitSystem === "metric" ? "kmh" : "mph") ?? 0, 0);
    case "temperature":
      return formatNumberText(unitSystem === "metric" ? value : celsiusToFahrenheit(value), 0);
    case "volume":
      return formatFixedText(fuelToUnitSystem(value, unitSystem), 1);
    case "share":
    case "signed-share":
      return formatNumberText(value * 100, 0);
    case "small-length":
      return unitSystem === "metric"
        ? formatNumberText(smallLengthToUnitSystem(value, unitSystem), 0)
        : formatFixedText(smallLengthToUnitSystem(value, unitSystem), 3);
    case "duration":
      return formatSessionClock(value);
    case "lap-time":
      return formatLapTimeText(value);
    case "gear":
      return formatGearText(value);
    case "change":
      return formatChangeText(value);
    case "setting":
      return formatNumberText(value, field.decimals);
    case "playback-speed":
      return formatNumberText(value, 2);
    default:
      return formatNumberText(value, 0);
  }
}

/** What a template shows for `value`, a field described by `field`. No unit is written. */
export function stateValueText(field: StateField, value: number | string | boolean, unitSystem: UnitSystem): string {
  if (typeof value === "boolean") return formatFlagText(value);

  if (typeof value === "string") return field.kind === "text" ? value : formatChoiceText(value);

  return numberText(field, value, unitSystem);
}
