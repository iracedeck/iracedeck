/**
 * What a press of a Fuel Service key does (#759), over the action's one fuel
 * request.
 */
import { gallonsToLiters } from "@iracedeck/app-constants";
import type { ILogger } from "@iracedeck/logger";
import { getGlobalSettings } from "@iracedeck/settings";
import type { PlainIntent, SendOutcome, SimState } from "@iracedeck/sim-contract";

import type { FuelPipeline } from "./fuel-pipeline.js";
import { type KeypadUnit, resolveKeypadUnit } from "./fuel-service-key.js";
import type { FuelServiceSettings } from "./fuel-service-settings.js";
import type { FuelStepper, FuelStepResult } from "./fuel-step.js";

/** What the presses need from the action. */
export interface FuelKeyHost {
  readonly logger: ILogger;
  /** The sim now: a repeat comes from a timer. */
  getState(): SimState | null;
  send(intent: PlainIntent, contextId: string): Promise<SendOutcome>;
}

/**
 * @internal Exported for testing
 *
 * An amount as the user typed it, in litres, or `null` for a weight while the
 * density (kg a litre) isn't known, so that the press can be skipped instead of
 * asking for a wrong amount.
 */
export function amountToLiters(amount: number, unit: KeypadUnit, density: number | null): number | null {
  switch (unit) {
    case "l":
      return amount;
    case "g":
      return gallonsToLiters(amount);
    case "k":
      return density === null ? null : amount / density;
  }
}

/** A change to the request, as the settings of the key ask for it. */
interface Adjustment {
  readonly contextId: string;
  readonly litres: number;
  /** The amount as the key says it, for the log. */
  readonly label: string;
}

export class FuelKeyPresses {
  /**
   * Whether fueling is to be left off by the Add or Reduce press whose fuel
   * step check is running, or null while none is. Every key that asks whether
   * fueling is off goes by it meanwhile: the running check has just turned
   * fueling on and will turn it off again when it ends, so the sim's own
   * answer would wrongly be "on".
   */
  private isRunningKeptOff: boolean | null = null;

  constructor(
    private readonly host: FuelKeyHost,
    private readonly pipeline: FuelPipeline,
    private readonly stepper: FuelStepper,
  ) {}

  /** Resolves once the press is over; for Add and Reduce that is when its check ends (#1314), so that a held key takes one step at a time. */
  async press(settings: FuelServiceSettings, contextId: string): Promise<void> {
    switch (settings.mode) {
      case "add-fuel":
        return this.step(settings, contextId, "add");
      case "reduce-fuel":
        return this.step(settings, contextId, "reduce");
      case "set-fuel-amount":
        return this.setAmount(settings, contextId);
      case "toggle-fuel-fill":
        return this.toggleFueling(contextId);
      case "clear-fuel":
        // Forced: a press always asks, whoever turned fueling on since the last clear.
        await this.pipeline.forceClearFuel(contextId);
        this.host.logger.info("Fueling turned off");

        return;
      case "toggle-autofuel":
        await this.host.send("pit.toggleAutofuel", contextId);

        return;
      case "lap-margin-increase":
        return this.changeMargin("pit.fuelMargin.increase", contextId);
      case "lap-margin-decrease":
        return this.changeMargin("pit.fuelMargin.decrease", contextId);
    }
  }

  /**
   * Whether fueling is off and is to stay off, although asking for an amount
   * or a margin turns it on: "Turn fueling on when a value changes" is off.
   * For keys only (#759): a dial always turns fueling on, and what it shows
   * depends on that. Fueling the last press turned off counts as off
   * while the sim may still tell it as on.
   */
  private isKeptOff(): boolean {
    if (this.isRunningKeptOff !== null) return this.isRunningKeptOff;

    // The settings store "false" as text, which the schema makes a boolean (#1376); only that turns it off.
    return getGlobalSettings().enableFuelingOnChange === false && !this.isFuelingOn();
  }

  /** Off from the moment a press turned it off, though the sim still says "on". */
  private isFuelingOn(): boolean {
    return !this.pipeline.isClearSettling && this.host.getState()?.pit.refuelRequested === true;
  }

  /** The key's amount in litres, or `null` when it can't be worked out. */
  private adjustmentOf({ amount, unit }: FuelServiceSettings, contextId: string): Adjustment | null {
    const state = this.host.getState();

    if (!state) {
      this.host.logger.warn("No sim to ask for fuel");

      return null;
    }

    const keyUnit = resolveKeypadUnit(unit, state.display.unitSystem);
    const litres = amountToLiters(amount, keyUnit, state.fuel.density);

    if (litres === null) {
      this.host.logger.warn("The weight of a liter of fuel is unknown, so an amount in kg can't be asked for");

      return null;
    }

    return { contextId, litres, label: `${amount} ${keyUnit}` };
  }

  /**
   * Add and Reduce go from the amount asked for now, through the fuel step
   * check (#1314): the sim rounds a request to the car's own fuel step (whole
   * gallons on the MX-5), so the check steps further until the amount moves.
   */
  private async step(settings: FuelServiceSettings, contextId: string, direction: "add" | "reduce"): Promise<void> {
    const adjustment = this.adjustmentOf(settings, contextId);

    if (!adjustment) return;

    // Before the first request, which turns fueling on. A press queued behind a running check takes that one's answer.
    const isKeptOff = this.isKeptOff();
    const change = direction === "add" ? adjustment.litres : -adjustment.litres;

    await this.stepper.sendFuelStep(
      contextId,
      (baselineLtr) => {
        this.isRunningKeptOff = isKeptOff;

        return { direction, firstLtr: Math.round(baselineLtr + change) };
      },
      (result) => this.onStepEnd(adjustment, direction, isKeptOff, result),
    );
  }

  /** Turns fueling off again where it is to stay off. Runs before a queued press starts, so between the two. */
  private onStepEnd(
    { contextId, label }: Adjustment,
    direction: "add" | "reduce",
    isKeptOff: boolean,
    result: FuelStepResult,
  ): void {
    const { logger } = this.host;
    const { outcome, firstLtr, sentLtr, extraLtr, baselineLtr } = result;
    const hasStarted = outcome !== "superseded" && !(outcome === "cancelled" && firstLtr === undefined);

    // A press that never started leaves the running one's answer in place.
    if (hasStarted) this.isRunningKeptOff = null;

    switch (outcome) {
      case "emptied":
        logger.info("Fuel request emptied");
        logger.debug(`${direction} ${label}: nothing left to ask for`);

        return;
      case "landed":
      case "unmoved":
      case "unchecked":
        if (isKeptOff) this.pipeline.clearFuel(contextId);

        logger.info("Fuel request sent");
        logger.debug(
          `${direction} ${label}: asked for ${sentLtr}L (baseline ${baselineLtr === undefined ? "unknown" : `${baselineLtr.toFixed(2)}L`}, ${outcome}, +${extraLtr} L)${isKeptOff ? ", fueling left off" : ""}`,
        );

        return;
      default:
        // Another request took over, or this one never went out: fueling is not this press's to turn off.
        logger.debug(`${direction}: press ${outcome}`);
    }
  }

  /** Set Fuel Amount asks once: the amount the car can bank nearest to it is the right one. */
  private setAmount(settings: FuelServiceSettings, contextId: string): void {
    const adjustment = this.adjustmentOf(settings, contextId);

    if (!adjustment) return;

    const { logger } = this.host;
    // Before the request, which turns fueling on.
    const isKeptOff = this.isKeptOff();
    const litres = Math.round(adjustment.litres);

    if (litres <= 0) {
      this.pipeline.sendNoFuel(contextId);
      logger.info("Fuel request emptied");

      return;
    }

    void this.pipeline.fuel(litres, contextId);

    if (isKeptOff) this.pipeline.clearFuel(contextId);

    logger.info("Fuel request sent");
    logger.debug(`Set ${adjustment.label}: asked for ${litres}L${isKeptOff ? ", fueling left off" : ""}`);
  }

  private async toggleFueling(contextId: string): Promise<void> {
    if (!this.host.getState()) {
      this.host.logger.warn("No sim to turn fueling on or off for");

      return;
    }

    // While a check that leaves fueling off runs, fueling is on only because of it, so this press turns it on.
    // That cancels the check, which then doesn't turn it off.
    const isOn = this.isRunningKeptOff !== true && this.isFuelingOn();
    const outcome = await (isOn ? this.pipeline.forceClearFuel(contextId) : this.pipeline.arm(contextId));

    this.host.logger.info("Fueling toggled");
    this.host.logger.debug(`Turned ${isOn ? "off" : "on"}: ${outcome}`);
  }

  /** A changed margin turns fueling on, so it is turned off again where it is to stay off. */
  private async changeMargin(intent: PlainIntent, contextId: string): Promise<void> {
    // Before the margin is sent, which turns fueling on.
    const isKeptOff = this.isKeptOff();

    await this.host.send(intent, contextId);

    if (!isKeptOff) return;

    this.host.logger.debug("Leaving fueling off after the lap margin change");

    // Forced: it was the sim that turned fueling on, which the request here knows nothing of.
    if ((await this.pipeline.forceClearFuel(contextId)) === "not-sent") {
      this.host.logger.warn("Failed to leave fueling off");
    }
  }
}
