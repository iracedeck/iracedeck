/**
 * What a Fuel Service dial shows and what its values come to (#714): the
 * pure half of the dial, over one {@link FuelReading} of the sim. What a turn
 * or a press does is `fuel-dial-surface.ts`; the drawing is
 * `fuel-dial-render.ts`.
 */
import { fuelFromUnitSystem, fuelToUnitSystem, type UnitSystem } from "@iracedeck/app-constants";
import { type DeckTriggerDescription, type SimDialView, svgToDataUri } from "@iracedeck/deck-core";
import { all, type SimIntent, type SimState } from "@iracedeck/sim-contract";

import { borderColorForState, toggleStateOf } from "../../icons/status-bar.js";
import type { DialPendingPreview } from "../../shared/dial-preview.js";
import { gestureSlots } from "../../shared/dial-surface-base.js";
import { type DialDisplayMode, type FuelFillState, renderFuelCanvasFor, WHITE } from "./fuel-dial-render.js";
import {
  type DialGestureSlot,
  type DialSettings,
  type FuelServiceSettings,
  type FuelUnit,
  resolveUnitSystem,
} from "./fuel-service-settings.js";

/** All a dial knows of the sim's fuel at one moment. */
export interface FuelReading {
  /** Litres in the tank; 0 when the sim doesn't say, so that the bar and the readout still draw. */
  readonly levelLtr: number;
  /** Litres the tank may hold, or undefined when unknown, so that nothing is clamped to a guess. */
  readonly capacityLtr: number | undefined;
  /** The bank: the litres asked for of the next stop as the sim has them, or undefined when it doesn't say. */
  readonly bankLtr: number | undefined;
  readonly refuelRequested: boolean | null;
  readonly autofuelOn: boolean | null;
  readonly autofuelAvailable: boolean | null;
  readonly isServicing: boolean;
  readonly carId: string | null;
  /** The units amounts are shown in and stepped by. */
  readonly units: UnitSystem;
}

/** Reads every value at once, so that whoever asked is told of a change in any of them. */
export function readFuel(ird: SimState | null, unit: FuelUnit): FuelReading {
  return {
    levelLtr: Math.max(0, ird?.fuel.level ?? 0),
    capacityLtr: ird?.fuel.capacity ?? undefined,
    bankLtr: ird?.pit.refuelAmount ?? undefined,
    refuelRequested: ird?.pit.refuelRequested ?? null,
    autofuelOn: ird?.pit.autofuelOn ?? null,
    autofuelAvailable: ird?.pit.autofuelAvailable ?? null,
    isServicing: ird?.pit.isServicing === true,
    carId: ird?.car.id ?? null,
    units: resolveUnitSystem(unit, ird?.display.unitSystem ?? "metric"),
  };
}

/**
 * @internal Exported for testing
 *
 * Whether the driver or the sim decides the fuel. An autofuel that is on but
 * unavailable for this car or series is "autofuel-off", as the toggle key's
 * N/A is.
 */
export function resolveDialDisplayMode({
  autofuelOn,
  autofuelAvailable,
}: Pick<FuelReading, "autofuelOn" | "autofuelAvailable">): DialDisplayMode {
  if (autofuelOn !== true) return "manual";

  return autofuelAvailable === false ? "autofuel-off" : "autofuel";
}

/**
 * @internal Exported for testing
 *
 * Whether fueling is on, for what the dial shows. N/A when there is no fuel
 * request to control (`autofuel-off`) and while the sim doesn't say: unknown
 * must not read as OFF, as on the toggle's key.
 */
export function resolveFuelFillState(
  reading: Pick<FuelReading, "autofuelOn" | "autofuelAvailable" | "refuelRequested">,
): FuelFillState {
  return resolveDialDisplayMode(reading) === "autofuel-off" ? "na" : toggleStateOf(reading.refuelRequested);
}

/**
 * @internal Exported for testing
 *
 * The fuel the next stop adds under autofuel: what autofuel asked for while
 * fueling is on, and 0 while it is off, whatever was asked for. The status band
 * says `AUTOFUEL: ON` in both cases, so this readout is the only place the dial
 * shows that fueling is off (#1226).
 */
export function resolveAutofuelAddLtr({
  refuelRequested,
  bankLtr,
}: Pick<FuelReading, "refuelRequested" | "bankLtr">): number {
  return refuelRequested === true ? Math.max(0, bankLtr ?? 0) : 0;
}

/**
 * @internal Exported for testing
 *
 * Clamps a value (liters) to [0, maxLtr]. When the max is unknown only the
 * lower bound is enforced.
 */
export function clampTargetLtr(targetLtr: number, maxLtr: number | undefined): number {
  const lower = Math.max(0, targetLtr);

  if (maxLtr === undefined) return lower;

  return Math.min(lower, maxLtr);
}

/**
 * @internal Exported for testing
 *
 * Rounds a liters amount so it lands on a whole integer in DISPLAY units, then
 * converts back to liters. Used in fill-to mode so the dialed target is
 * always a whole displayed value (e.g. an integer number of liters/gallons).
 */
export function roundToWholeDisplayLtr(liters: number, units: UnitSystem): number {
  const display = Math.round(fuelToUnitSystem(liters, units));

  return fuelFromUnitSystem(display, units);
}

/**
 * @internal Exported for testing
 *
 * Computes the effective liters to ADD for the next stop from the dialed value,
 * the current fuel level, and the tank capacity.
 *
 * - add-amount: `dialValueLtr` is the requested amount to add. The add is FIXED
 *   — it does not change as fuel burns. the sim clamps at the pump, so here we
 *   only enforce the lower bound (and the upper tank capacity, since the dial
 *   already spans the full tank range `[0, capacity]`).
 * - fill-to: `dialValueLtr` is the desired TOTAL after the stop (kept a
 *   whole integer display value). The add is `max(0, target − current)`, rounded
 *   UP to the next whole DISPLAY unit, so a stop that takes the whole add never
 *   finishes below the (integer) target. The round-up alone does not make the
 *   stop TAKE that much: a sim may bank a request on the car's fuel grid, rounding
 *   to the nearest point, and on a gallon car that point can sit below the add.
 *   So this add is the FLOOR the Target Amount send hands the fuel step check,
 *   which steps up until the bank covers it (#1483). The add is NOT clamped to
 *   the remaining tank space: it is simply the amount needed to reach the target,
 *   and may exceed the CURRENT remaining space because more fuel burns before the
 *   pit stop (the stop only fills up to the tank capacity anyway). Because the add
 *   is recomputed against the LIVE fuel level as it changes (continuous
 *   monitoring), it stays fresh as fuel burns and needs no extra safety buffer.
 *   The unclamped add is always a clean whole display value, so the monitor's
 *   whole-unit key moves at most once per whole unit. When the need is ≤ 0
 *   (target at/below current) the add stays 0 so the "0 → clearFuel" path still
 *   fires (issue #681).
 */
export function computeAddLtr(
  dialMode: DialSettings["mode"],
  dialValueLtr: number,
  currentLtr: number,
  maxLtr: number | undefined,
  units: UnitSystem,
): number {
  if (dialMode === "fill-to") {
    const rawAdd = Math.max(0, dialValueLtr - currentLtr);
    // Round the ADD up to the next whole display unit so current + add is at or
    // just above the integer target; the Target Amount send makes it a floor the
    // bank must reach (#1483), so a stop never finishes under target. The add
    // is the amount NEEDED to reach the target; it is NOT clamped to the current
    // remaining space (more fuel burns before the stop, and the stop fills only up
    // to capacity). A need of ≤ 0 stays 0 so the "0 → clearFuel" path still fires.
    const addDisplay = Math.ceil(fuelToUnitSystem(rawAdd, units));

    return addDisplay > 0 ? fuelFromUnitSystem(addDisplay, units) : 0;
  }

  // add-amount: the dial spans the FULL tank range; clamp to [0, capacity].
  return clampTargetLtr(dialValueLtr, maxLtr);
}

/**
 * @internal Exported for testing
 *
 * The total fuel (liters) in the tank after the stop completes, capped at the
 * tank capacity when known.
 */
export function computeTotalLtr(currentLtr: number, addLtr: number, maxLtr: number | undefined): number {
  const total = currentLtr + addLtr;

  return maxLtr === undefined ? total : Math.min(total, maxLtr);
}

/**
 * @internal Exported for testing
 *
 * The "Toggle Full / No Fuel" side test: whether the dialed value already sits
 * at the tank capacity (within half a litre), so the next invocation is the
 * NO FUEL side. One predicate shared by the press itself and the hold preview
 * (#1120), so the preview can never disagree with what the release does.
 */
export function isAtMaxRequest(dialValueLtr: number, maxLtr: number): boolean {
  return dialValueLtr >= maxLtr - 0.5;
}

/** The litres a dial of this mode and value asks the next stop to add, at this moment. */
export function resolveAddLtr(mode: DialSettings["mode"], dialValueLtr: number, reading: FuelReading): number {
  return computeAddLtr(mode, dialValueLtr, reading.levelLtr, reading.capacityLtr, reading.units);
}

/**
 * What a dial starts from: the request the sim has as the amount to add, or the
 * tank with it as the total, a whole displayed value. Undefined when the sim
 * doesn't say.
 */
export function seedDialValue(mode: DialSettings["mode"], reading: FuelReading): number | undefined {
  const { bankLtr, levelLtr, capacityLtr, units } = reading;

  if (bankLtr === undefined) return undefined;

  return clampTargetLtr(mode === "fill-to" ? roundToWholeDisplayLtr(levelLtr + bankLtr, units) : bankLtr, capacityLtr);
}

/** What the surface remembers for a dial's screen. */
export interface FuelDialLocal {
  /** The dialed litres: the add in Add Amount, the total after the stop in Target Amount. */
  readonly dialValueLtr: number;
  /** What a hold past the threshold will do on release (#1120). */
  readonly preview: DialPendingPreview | null;
}

/** What the dial's screen shows. The litres are whole tenths of the unit shown. */
export interface FuelDialShown {
  readonly mode: DialDisplayMode;
  readonly fillState: FuelFillState;
  readonly currentLtr: number;
  readonly addLtr: number;
  readonly totalLtr: number;
  /** Drawn in Target Amount only, and 0 otherwise: Add Amount shows what the sim banked (#726). */
  readonly targetLtr: number;
  readonly capacityLtr: number | undefined;
  readonly units: UnitSystem;
  readonly preview: DialPendingPreview | null;
}

/** The nearest amount the readout can tell apart, so that burning fuel redraws the dial only when a figure moves. */
const toShownLtr = (litres: number, units: UnitSystem): number =>
  fuelFromUnitSystem(Math.round(fuelToUnitSystem(litres, units) * 10) / 10, units);

/**
 * The add the screen shows. Under autofuel, what the stop adds. In Add Amount
 * the request as the sim has it, never the dialed guess, so the readout agrees
 * with the sim's own (#726), and no more than the tank holds. In Target Amount,
 * what is still missing to the target.
 */
function shownAddLtr(dialMode: DialSettings["mode"], dialValueLtr: number, reading: FuelReading): number {
  switch (resolveDialDisplayMode(reading)) {
    case "autofuel-off":
      return 0;
    case "autofuel":
      return resolveAutofuelAddLtr(reading);
    case "manual":
      return dialMode === "add-amount"
        ? clampTargetLtr(reading.bankLtr ?? 0, reading.capacityLtr)
        : resolveAddLtr(dialMode, dialValueLtr, reading);
  }
}

/** The view of a Fuel Service dial, but for how it parses its settings and what it starts from. */
export const fuelDialView: Required<
  Pick<SimDialView<FuelServiceSettings, FuelDialShown, FuelDialLocal>, "needs" | "view" | "draw">
> = {
  // Asking for an amount needs no binding; turning autofuel's lap margin and the autofuel gesture do (#612).
  needs: ({ dial }, { mode }) => {
    const needed: SimIntent[] = mode === "autofuel" ? ["pit.fuelMargin.increase", "pit.fuelMargin.decrease"] : [];

    // Where the host tells no long press or touch, a slot of theirs has a stored gesture that never runs.
    const gestures = __FEATURE_DIAL_EXTENDED_GESTURES__ ? Object.values(gestureSlots(dial)) : [dial.pressAction];

    if (gestures.includes("toggle-autofuel-mode")) needed.push("pit.toggleAutofuel");

    return needed.length === 0 ? null : all(...needed);
  },

  view: (ird, { dial, unit }, local) => {
    const reading = readFuel(ird, unit);
    const { levelLtr, capacityLtr, units } = reading;
    const mode = resolveDialDisplayMode(reading);
    const dialValueLtr = local?.dialValueLtr ?? 0;
    const addLtr = shownAddLtr(dial.mode, dialValueLtr, reading);

    return {
      mode,
      fillState: resolveFuelFillState(reading),
      currentLtr: toShownLtr(levelLtr, units),
      addLtr: toShownLtr(addLtr, units),
      totalLtr: toShownLtr(computeTotalLtr(levelLtr, addLtr, capacityLtr), units),
      targetLtr: mode === "manual" && dial.mode === "fill-to" ? dialValueLtr : 0,
      capacityLtr,
      units,
      preview: local?.preview ?? null,
    };
  },

  draw: (shown, { dial }, { canvas, bindingMissing }) =>
    svgToDataUri(
      renderFuelCanvasFor(canvas, [
        shown.mode,
        dial.mode,
        shown.fillState,
        shown.currentLtr,
        shown.addLtr,
        shown.totalLtr,
        shown.targetLtr,
        shown.capacityLtr,
        shown.units,
        bindingMissing,
        shown.preview,
      ]),
    ),
};

/** What {@link resolveHoldPreview} needs to know about the dial and the sim. */
export interface HoldPreviewInputs {
  readonly reading: FuelReading;
  readonly dialMode: DialSettings["mode"];
  /** The dialed value (liters): the add in add-amount mode, the target in fill-to. */
  readonly dialValueLtr: number;
  /** Whether the autofuel command has no key binding to go out by (#612). */
  readonly autofuelBindingMissing: boolean;
}

/**
 * @internal Exported for testing
 *
 * The outcome a long-press gesture will have if the dial is released now, as
 * the short text and colour the strip previews once the hold passes the
 * threshold (#1120), or `null` when that outcome is not genuinely knowable,
 * in which case the strip shows nothing and nothing is armed.
 *
 * Each case mirrors `FuelDialSurface.doPress` exactly, including its escape
 * hatches, so the preview is a promise the release keeps:
 *
 * - `toggle-fueling`: fueling ON will be cleared (`FUEL OFF`); fueling OFF will
 *   be armed with the resolved add (`FUEL ON`). An add of 0 clears instead of
 *   arming, so previewing ON there would be a lie, and a press that leaves
 *   fueling off has no change to show. N/A is not readable at all.
 * - `fill-to-max`: with an unknown capacity the press warns and skips, so
 *   nothing. At capacity ({@link isAtMaxRequest}) the NO FUEL side, otherwise
 *   the FULL side, unless the add it would arm resolves to 0, as above.
 * - `toggle-autofuel-mode`: nothing when the command can't go out or autofuel
 *   is unavailable for this car, where the sim ignores it.
 * - `switch-mode`: the dial's own mode, so always knowable, even without a sim.
 *
 * The colours are the band's own tri-state language: green for a state that
 * will be ON, red for one that will be OFF. The mode switch is not a state and
 * stays in the readout's white.
 */
export function resolveHoldPreview(gesture: DialGestureSlot, inputs: HoldPreviewInputs): DialPendingPreview | null {
  const { reading, dialMode, dialValueLtr, autofuelBindingMissing } = inputs;
  const on = borderColorForState("on");
  const off = borderColorForState("off");

  switch (gesture) {
    case "none":
      return null;

    case "switch-mode":
      return { text: dialMode === "fill-to" ? "ADD AMOUNT" : "TARGET", color: WHITE };

    case "toggle-autofuel-mode":
      if (autofuelBindingMissing || reading.autofuelOn === null || reading.autofuelAvailable === false) return null;

      return reading.autofuelOn ? { text: "AUTO OFF", color: off } : { text: "AUTO ON", color: on };

    case "toggle-fueling": {
      const fillState = resolveFuelFillState(reading);

      if (fillState === "na") return null;

      if (fillState === "on") return { text: "FUEL OFF", color: off };

      return resolveAddLtr(dialMode, dialValueLtr, reading) > 0 ? { text: "FUEL ON", color: on } : null;
    }

    case "fill-to-max": {
      const { capacityLtr } = reading;

      if (capacityLtr === undefined || resolveFuelFillState(reading) === "na") return null;

      if (isAtMaxRequest(dialValueLtr, capacityLtr)) return { text: "NO FUEL", color: off };

      return resolveAddLtr(dialMode, capacityLtr, reading) > 0 ? { text: "FULL", color: on } : null;
    }
  }
}

/** Human-readable label for a gesture slot (for trigger descriptions). */
function actionLabel(action: DialGestureSlot): string {
  switch (action) {
    case "toggle-fueling":
      return "Toggle fueling";
    case "fill-to-max":
      return "Toggle full / no fuel";
    case "toggle-autofuel-mode":
      return "Toggle autofuel";
    case "switch-mode":
      return "Switch mode";
    case "none":
      return "None";
  }
}

/**
 * @internal Exported for testing
 *
 * Computes the encoder trigger descriptions from the current dial settings.
 *
 * The Elgato SDK fields describe specific gestures: `rotate` (dial rotation),
 * `push` (dial button press), `touch` (touchscreen tap) and `longTouch`
 * (touchscreen LONG tap). The dial-button LONG PRESS has no dedicated SDK field,
 * so it rides on the `push` label as a "(hold: …)" hint; the touchscreen long
 * tap (Long Touch slot) maps to `longTouch`.
 */
export function buildTriggerDescription(dial: DialSettings): DeckTriggerDescription {
  const description: DeckTriggerDescription = {
    rotate: dial.mode === "fill-to" ? "Adjust target / autofuel margin" : "Adjust fuel / autofuel margin",
  };

  const pushLabel = dial.pressAction === "none" ? undefined : actionLabel(dial.pressAction);
  const holdLabel = dial.longPressAction === "none" ? undefined : actionLabel(dial.longPressAction);

  if (pushLabel && holdLabel) {
    description.push = `${pushLabel} (hold: ${holdLabel})`;
  } else if (pushLabel) {
    description.push = pushLabel;
  } else if (holdLabel) {
    description.push = `Hold: ${holdLabel}`;
  }

  if (dial.tapAction !== "none") {
    description.touch = actionLabel(dial.tapAction);
  }

  if (dial.longTouchAction !== "none") {
    description.longTouch = actionLabel(dial.longTouchAction);
  }

  return description;
}
