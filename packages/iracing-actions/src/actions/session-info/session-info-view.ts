/**
 * What a Session Info key shows, from the neutral state: the title, the item's
 * value or the few figures its graphic needs, and the colors of a flag or a
 * flash. Every item reads a final answer; which source counts when is the
 * sim's side.
 */
import { formatFuelIn, formatSessionClock, RACE_FLAG_LOOKS, type RaceFlagLook } from "@iracedeck/app-constants";
import type { SimState, TrackWetnessLevel } from "@iracedeck/sim-contract";
import { averageFuelUse } from "@iracedeck/track-data";

import { type GapRow, showGaps } from "./gaps.js";
import { formatReadoutFigure, readoutKindFor, resolveReadoutFigure } from "./readout-request.js";
import type { SessionInfoFlash } from "./session-info-flash.js";
import type { SessionInfoSettings } from "./session-info-settings.js";
import { resolveTireTempsDisplay, type TireTempsDisplay, tireTempsTitle } from "./tire-temps.js";
import { trackWetnessLabel } from "./track-wetness.js";
import { GAIN_COLOR, LOSS_COLOR } from "./value-colors.js";
import { resolveWindDisplay, type WindDisplay } from "./wind.js";

/** An item as its one value, or as what its own graphic draws. */
export type ShownItem =
  | { readonly kind: "value"; readonly text: string; readonly color?: string }
  | { readonly kind: "track-wetness"; readonly level: TrackWetnessLevel | null }
  | { readonly kind: "gaps"; readonly rows: readonly GapRow[] }
  | { readonly kind: "wind"; readonly wind: WindDisplay | null }
  | { readonly kind: "tire-temps"; readonly figures: TireTempsDisplay };

export interface SessionInfoShown {
  /** The title with no text of the user's own. */
  readonly title: string;
  readonly item: ShownItem;
  /** Colors that win over the theme's and the user's: a flag's, or the red of an incident. */
  readonly colors?: { readonly background: string; readonly text?: string };
}

const INCIDENT_COLOR = "#e74c3c";
const NO_VALUE = "--";

const value = (text: string, color?: string): ShownItem => ({ kind: "value", text, ...(color && { color }) });

export function showSessionInfo(
  ird: SimState | null,
  settings: SessionInfoSettings,
  local: SessionInfoFlash | undefined,
): SessionInfoShown {
  switch (settings.mode) {
    case "incidents": {
      const count = ird?.session.incidentCount ?? null;

      return {
        title: "INCIDENTS",
        item: value(count === null ? NO_VALUE : `${count}x`),
        ...(local?.phase === "lit" && { colors: { background: INCIDENT_COLOR } }),
      };
    }
    case "time-remaining":
      return showTimeRemaining(ird);
    case "laps":
      return { title: "LAPS", item: value(lapsText(ird)) };
    case "position":
      return { title: "POSITION", item: value(positionText(ird, settings)) };
    case "irating":
      return { title: "IRATING", item: showRatingChange(ird?.race.ratingChange ?? null) };
    case "gaps":
      return { title: "GAPS", item: { kind: "gaps", rows: showGaps(ird?.race, settings) } };
    case "fuel":
      return showFuel(ird, settings);
    case "flags": {
      const flag = shownFlag(ird);

      return {
        title: "FLAGS",
        item: value(flag?.label ?? (settings.blankWhenNoFlag ? "" : NO_VALUE)),
        ...(flag && local?.phase !== "unlit" && { colors: { background: flag.color, text: flag.textColor } }),
      };
    }
    case "track-wetness": {
      const level = ird?.session.trackWetness ?? null;

      return { title: trackWetnessLabel(level), item: { kind: "track-wetness", level } };
    }
    case "laps-to-empty":
      return { title: "LAPS TO\nEMPTY", item: value(lapsToEmptyText(ird, settings)) };
    case "wind":
      return { title: "WIND", item: { kind: "wind", wind: resolveWindDisplay(ird, settings) } };
    case "track-temp":
      return { title: "TRACK TEMP", item: showReadout(ird, settings) };
    case "air-temp":
      return { title: "AIR TEMP", item: showReadout(ird, settings) };
    case "tire-temps":
      return {
        title: tireTempsTitle(settings.tireTempCorner),
        item: {
          kind: "tire-temps",
          figures: resolveTireTempsDisplay(
            settings,
            ird?.pit.lastStopTireTemperatures ?? null,
            ird?.display.unitSystem ?? "metric",
          ),
        },
      };
  }
}

/** How the flag shown to the driver looks, or `null` with none out. */
export function shownFlag(ird: SimState | null): RaceFlagLook | null {
  const flag = ird?.session.flag ?? null;

  return flag && RACE_FLAG_LOOKS[flag];
}

/**
 * What the key counts down is whatever ends the session (issue #1109): the laps
 * to go, or the clock, or neither. The title follows it.
 */
function showTimeRemaining(ird: SimState | null): SessionInfoShown {
  if (!ird) return { title: "TIME LEFT", item: value("--:--") };

  const { endsOn, lapsRemaining, timeRemaining } = ird.session;

  if (endsOn === "laps" && lapsRemaining !== null) {
    return { title: "LAPS LEFT", item: value(String(lapsRemaining)) };
  }

  if (endsOn === "time" && timeRemaining !== null) {
    return { title: "TIME LEFT", item: value(formatSessionClock(timeRemaining) || "0:00") };
  }

  return { title: "TIME LEFT", item: value("UNLIM") };
}

function lapsText(ird: SimState | null): string {
  if (!ird || ird.session.lap === null) return "-/-";

  return `${ird.session.lap}/${ird.session.lapsTotal ?? "\u221E"}`;
}

function positionText(
  ird: SimState | null,
  { positionType, positionShowTotal }: Pick<SessionInfoSettings, "positionType" | "positionShowTotal">,
): string {
  const isClass = positionType === "class";
  const position = (isClass ? ird?.race.standingClass : ird?.race.standingOverall) ?? null;

  if (position === null) return positionShowTotal ? "P-/-" : "P-";

  if (!positionShowTotal) return `P${position}`;

  const cars = (isClass ? ird?.race.carsClass : ird?.race.carsOverall) ?? null;

  return cars === null ? `P${position}` : `P${position}/${cars}`;
}

/** Green for a gain and red for a loss (issue #268); `--` when there is no estimate. */
function showRatingChange(change: number | null): ShownItem {
  if (change === null) return value(NO_VALUE);

  if (change > 0) return value(`+${change}`, GAIN_COLOR);

  return change < 0 ? value(String(change), LOSS_COLOR) : value("0");
}

function showFuel(ird: SimState | null, settings: SessionInfoSettings): SessionInfoShown {
  const { fuelSubMode, fuelLapWindow, fuelFormat } = settings;

  if (fuelSubMode === "lastLap") return { title: "LAST LAP", item: showReadout(ird, settings) };

  if (fuelSubMode === "avgN") {
    return { title: `AVG ${fuelLapWindow} ${fuelLapWindow === 1 ? "LAP" : "LAPS"}`, item: showReadout(ird, settings) };
  }

  if (fuelFormat === "percentage") {
    const share = ird?.fuel.levelShare ?? null;

    return { title: "FUEL", item: value(share === null ? "--%" : `${Math.round(share * 100)}%`) };
  }

  const level = ird?.fuel.level ?? null;

  return {
    title: "FUEL",
    item: value(ird === null || level === null ? "-- L" : formatFuelIn(level, ird.display.unitSystem)),
  };
}

/**
 * The tank over the same average the average item shows (issue #748), so the two
 * keys always agree. Deliberately not the careful figure the fuel warnings use:
 * a pessimistic variant would be a setting, never a silent difference.
 */
function lapsToEmptyText(ird: SimState | null, { fuelLapWindow }: SessionInfoSettings): string {
  if (!ird || ird.fuel.level === null) return NO_VALUE;

  const { average } = averageFuelUse(ird.fuel.usedPerLap, fuelLapWindow);

  return average === null ? NO_VALUE : (ird.fuel.level / average).toFixed(2);
}

/** The figure a press speaks (issue #466), so the key and the voice never disagree. */
function showReadout(ird: SimState | null, settings: SessionInfoSettings): ShownItem {
  const kind = readoutKindFor(settings);

  return value(formatReadoutFigure(kind && ird && resolveReadoutFigure(kind, settings.fuelLapWindow, ird)));
}
