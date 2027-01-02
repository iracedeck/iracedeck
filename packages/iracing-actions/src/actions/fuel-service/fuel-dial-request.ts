/**
 * One Fuel Service dial's fuel request (#714): the dialed value, and keeping
 * what the sim is asked for matched to it. A turn, an arming press and, in
 * Target Amount, the burning fuel all ask through here; what the dial shows is
 * `fuel-dial-view.ts`.
 */
import { fuelFromUnitSystem, fuelToUnitSystem, type UnitSystem } from "@iracedeck/app-constants";
import type { ILogger } from "@iracedeck/logger";

import {
  clampTargetLtr,
  type FuelReading,
  isAtMaxRequest,
  resolveAddLtr,
  resolveDialDisplayMode,
  roundToWholeDisplayLtr,
  seedDialValue,
} from "./fuel-dial-view.js";
import type { FuelPipeline } from "./fuel-pipeline.js";
import type { DialSettings } from "./fuel-service-settings.js";
import type { FuelStepper, FuelStepResult } from "./fuel-step.js";

type FuelDialMode = DialSettings["mode"];

/**
 * How long after a turn's first request the turns that follow are gathered
 * into one, which also keeps the dial's screen to ten images a second.
 */
export const THROTTLE_WINDOW_MS = 100;

/** How long after a turn the sim's own request doesn't take the dialed value's place, so that it can't fight one under way. */
const USER_ACTIVITY_GRACE_MS = 3000;

/**
 * The fuel step the Target Amount monitor assumes while the car's is unknown
 * (#1483): a whole litre, the finest step a request can resolve. A bank this
 * far above the need is asked for again, so a whole-litre car is asked exactly
 * when the rounded-up need differs from its bank.
 */
const UNKNOWN_FUEL_STEP_LTR = 1;

/** A difference in the bank smaller than this is float noise (as in the fuel step check). */
const BANK_EPSILON_LTR = 0.01;

/** The amount as a whole number of the shown unit, or null for no request. */
const wholeKeyOf = (addLtr: number, units: UnitSystem): number | null =>
  addLtr <= 0 ? null : Math.round(fuelToUnitSystem(addLtr, units));

/** Whether the amount is a dial's to follow and keep up, and not autofuel's, which can be on without fueling this car. */
const isManual = (reading: FuelReading): boolean => resolveDialDisplayMode(reading) === "manual";

/** What a dial's request works with. */
export interface FuelDialRequestHost {
  readonly logger: ILogger;
  readonly contextId: string;
  /** The action's one fuel request, shared by every key and dial. */
  readonly pipeline: FuelPipeline;
  /**
   * The action's fuel step check (#1314), shared with the keys: Add Amount
   * asks through its move rule, Target Amount through its floor rule (#1483).
   */
  readonly stepper: FuelStepper;
  /** The sim now. */
  read(): FuelReading;
  /** The dialed value has changed and may be drawn. Never called more than ten times a second for turns. */
  onChange(): void;
}

export class FuelDialRequest {
  /** Dialed litres: the amount to ADD in Add Amount, the TOTAL after the stop in Target Amount. */
  private dialValueLtr = 0;
  /** Whether the dialed value is a user's or came from the sim's request, and not only a stand-in until the sim tells one. */
  private isValueKnown = false;
  /** When the dial was last turned. */
  private lastUserActivity = 0;
  /** Open while the turns after a request are gathered. */
  private sendWindow: ReturnType<typeof setTimeout> | null = null;
  /** The add last asked for by a turn, so that the same one isn't asked for twice. */
  private lastSentLtr: number | null = null;
  /**
   * Whole-unit key of the add at the last request or review, or null while
   * none is armed. The monitor weighs the bank anew only when the live add's
   * key moves off this one, so at most once per whole unit: the add is rounded
   * UP to a whole unit, so its key moves only when the need crosses one, never
   * for a sub-litre burn (#681).
   */
  private lastSentWholeAdd: number | null = null;
  /** The unit that key counts, which the user or the sim can change. */
  private keyUnits: UnitSystem | null = null;
  /**
   * The bank a Target Amount step ended at when it could not reach its floor
   * (`unmoved`), or null (#1483). Within the same key the monitor doesn't ask
   * again for a bank still equal to this, instead of repeating a nine-request
   * burst. Forgotten when the bank moves, when the need's key changes (so a
   * bank stuck by a passing cause, such as requests ignored out of the car, is
   * retried once per whole unit) and by every new Target Amount request.
   */
  private unreachableBankLtr: number | null = null;
  /** Counts Target Amount requests, so only the latest one's end sets {@link unreachableBankLtr}. */
  private fillToSends = 0;
  /**
   * The floor the bank was last checked against: set when a Target Amount step
   * starts and when the monitor finds the bank covering a new key, null while
   * nothing is armed (#1483). A bank short of it is acted on at once. This
   * recorded value and not the live floor, which moves with every bit of burn
   * once it is capped at the space left, and would ask for each.
   */
  private checkedFloorLtr: number | null = null;

  constructor(
    private readonly host: FuelDialRequestHost,
    private currentMode: FuelDialMode,
  ) {}

  get mode(): FuelDialMode {
    return this.currentMode;
  }

  get valueLtr(): number {
    return this.dialValueLtr;
  }

  /** The dialed value as a press would act on it now. */
  freshValueLtr(): number {
    this.followBank(this.host.read());

    return this.dialValueLtr;
  }

  /**
   * Takes the dial's mode. A new one starts from its own value: carried over,
   * an Add Amount of a few litres became a Target Amount TOTAL below the fuel
   * in the tank, so the request was cleared and every detent moved a target
   * still under the tank's level, as if the choice were ignored (#1483).
   */
  takeMode(mode: FuelDialMode): void {
    if (mode === this.currentMode) return;

    this.currentMode = mode;
    this.forgetBaselines();
    this.seed();
  }

  /**
   * Starts from what the sim has asked for of the next stop. Where it doesn't
   * say, from no fuel to add, until it does ({@link review}): the value of
   * another mode would be a wrong total, or a wrong add.
   */
  seed(): void {
    const reading = this.host.read();

    this.isValueKnown = reading.bankLtr !== undefined;
    this.dialValueLtr = seedDialValue(this.currentMode, { ...reading, bankLtr: reading.bankLtr ?? 0 }) ?? 0;
  }

  /** Ends the gathering of turns, without asking for them. */
  dispose(): void {
    if (this.sendWindow !== null) clearTimeout(this.sendWindow);

    this.sendWindow = null;
  }

  /**
   * Turns the dialed value by `ticks` steps of `stepSize` shown units and asks
   * for it, which turns fueling on. Both modes span the whole tank; Target
   * Amount snaps to a whole shown value.
   */
  turn(ticks: number, stepSize: number): void {
    const reading = this.host.read();
    this.followBank(reading);

    const stepLtr = fuelFromUnitSystem(stepSize, reading.units);
    const nextLtr = this.dialValueLtr + ticks * stepLtr;

    this.dialValueLtr = clampTargetLtr(
      this.currentMode === "fill-to" ? roundToWholeDisplayLtr(nextLtr, reading.units) : nextLtr,
      reading.capacityLtr,
    );
    this.isValueKnown = true;
    this.lastUserActivity = Date.now();

    // Turned off from elsewhere since: a turn turns fueling on, also where it ends on the amount asked for last.
    // Not while turns are gathered, when the sim may not have taken the last request yet.
    if (this.sendWindow === null && reading.refuelRequested === false) this.lastSentLtr = null;

    this.host.logger.debug(
      `Dial=${this.dialValueLtr.toFixed(2)}L (${this.currentMode}), ticks=${ticks}, step=${stepLtr.toFixed(2)}L`,
    );
    this.scheduleSend();
  }

  /** Turns fueling off when it is on, and otherwise on with the dialed amount. */
  toggle(): void {
    const reading = this.host.read();
    this.followBank(reading);

    if (reading.refuelRequested === true) {
      // Turns gathered before the press would turn it on again.
      this.dispose();
      this.host.pipeline.clearFuel(this.host.contextId);
      this.record(null, reading.units);
      this.host.logger.debug("Toggle: cleared fueling");
    } else {
      this.host.logger.debug(`Toggle: requested ${this.arm(reading).toFixed(2)}L`);
    }

    this.host.onChange();
  }

  /** Fills the tank, or empties the request when the dial already asks for a full one. */
  toggleFull(): void {
    const reading = this.host.read();
    this.followBank(reading);

    if (reading.capacityLtr === undefined) {
      this.host.logger.warn("Toggle full/no fuel: tank capacity unknown, skipping");
    } else if (isAtMaxRequest(this.dialValueLtr, reading.capacityLtr)) {
      this.empty();
    } else {
      this.fill();
    }
  }

  /** Asks for a full tank. */
  fill(): void {
    const reading = this.host.read();

    if (reading.capacityLtr === undefined) {
      this.host.logger.warn("Fill the tank: tank capacity unknown, skipping");

      return;
    }

    this.dialValueLtr = reading.capacityLtr;
    this.isValueKnown = true;
    this.host.logger.debug(`Full tank: requested ${this.arm(reading).toFixed(2)}L`);
    this.host.onChange();
  }

  /** Empties the request, and parks the dialed value at 0, so that the next full/no-fuel press fills again. */
  empty(): void {
    this.dialValueLtr = 0;
    this.isValueKnown = true;
    this.host.pipeline.sendNoFuel(this.host.contextId);
    this.record(null, this.host.read().units);
    this.host.onChange();
  }

  /**
   * Weighs the request against the sim's state, whenever a value of it has
   * changed: Add Amount follows the bank, Target Amount keeps the bank matched
   * to the burning fuel ({@link monitorTarget}). Under autofuel the sim owns
   * the request, so neither runs.
   */
  review(reading: FuelReading): void {
    if (!this.isValueKnown && reading.bankLtr !== undefined) {
      this.seed();
      this.host.onChange();
    }

    this.followBank(reading);

    if (this.currentMode === "fill-to" && isManual(reading)) this.monitorTarget(reading);
  }

  /**
   * Add Amount's dialed value follows the sim's own request, but for a while
   * after a turn, and while a fuel step check runs (#1314): the check's own
   * requests move the bank, and its end re-bases the value on what was banked.
   *
   * Never in Target Amount: there the value is the TOTAL the user chose, and
   * following the bank would lower it as fuel burns (#681).
   */
  private followBank(reading: FuelReading): void {
    if (this.currentMode !== "add-amount" || !isManual(reading) || this.host.stepper.busy) return;

    if (Date.now() - this.lastUserActivity < USER_ACTIVITY_GRACE_MS) return;

    this.dialValueLtr = seedDialValue("add-amount", reading) ?? this.dialValueLtr;
  }

  /**
   * Keeps a Target Amount request matched to the fuel in the tank (#681), about
   * once per whole unit burned. Never while fueling is off, so that turning it
   * off is respected.
   *
   * It asks only when the live bank doesn't cover the add (#1483), through the
   * fuel step check, which steps up until the bank is at least the add. On a
   * gallon car the bank then moves only when the burn takes the need past it,
   * instead of a request per litre that the sim rounds back to the same
   * gallon; a bank a step or more above the need (the target lowered, or a stop
   * that left early) is lowered once per key.
   *
   * Between keys a SHORT bank is acted on at once: a lowering request that
   * showed only after its step's watch had ended, or a request lowered in the
   * sim. The too-high check stays per key, and a bank the sim doesn't report
   * never asks.
   *
   * Four guards hold it off:
   *
   * - an open window of a turn, at whose end what was turned is asked for.
   * - `lastPitWasClear`: right after a clear the sim goes on reporting
   *   fueling as on for a moment, and asking then would turn on again what the
   *   user just turned off. It lifts when a real request exists again. It is
   *   the whole action's on purpose: every key and dial drives the ONE request
   *   of the sim, so with two Target Amount dials a clear on either holds the
   *   other off too, instead of the two fighting over it.
   * - `isServicing` (#831): during the stop the pump raises the level by
   *   litres a second, so every add would be smaller, and asking for those
   *   mid-fueling stops the fueling short of the target. The first change after
   *   the stop weighs what is still missing.
   * - a running fuel step check, whose own requests move the bank; the surface
   *   has every dial reviewed again when it ends.
   */
  private monitorTarget(reading: FuelReading): void {
    const { pipeline, stepper, logger, contextId } = this.host;

    if (reading.refuelRequested !== true || reading.isServicing || pipeline.lastPitWasClear || stepper.busy) return;

    if (this.sendWindow !== null) return;

    if (this.lastSentWholeAdd !== null && this.keyUnits !== reading.units) this.forgetBaselines();

    const addLtr = this.addLtr(reading);
    const wholeKey = wholeKeyOf(addLtr, reading.units);

    if (wholeKey === this.lastSentWholeAdd) {
      if (wholeKey !== null && this.isBankShort(reading)) {
        logger.debug(`Continuous fill-to: the bank fell short, requesting ${addLtr.toFixed(2)}L`);
        this.sendTarget(reading, addLtr, "monitor");
      }

      return;
    }

    // A new key: retry a bank a step could not raise (at most once per unit).
    this.unreachableBankLtr = null;

    if (wholeKey === null) {
      pipeline.sendFuel(addLtr, contextId);
      this.forgetBaselines();
      logger.debug("Continuous fill-to: target reached, cleared the request");
    } else if (this.bankCovers(addLtr, reading)) {
      this.record(addLtr, reading.units);
      this.checkedFloorLtr = this.floorOf(addLtr, reading);
      logger.debug(`Continuous fill-to: the bank covers ${addLtr.toFixed(2)}L, nothing sent`);
    } else {
      logger.debug(`Continuous fill-to: requesting ${addLtr.toFixed(2)}L`);
      this.sendTarget(reading, addLtr, "monitor");
    }
  }

  /**
   * Whether the bank covers a Target Amount add (#1483): at or above its floor,
   * and less than one fuel step of the car above the add, so the smallest
   * amount the car can bank for it. While the car's step is unknown a whole
   * litre stands in: a whole-litre car is then asked exactly when its bank
   * differs from the need, and a coarser car's bank a litre or more above it is
   * asked for once more, which lowers nothing below the need and teaches the
   * step when it has to step up. A bank the sim doesn't report covers nothing.
   */
  private bankCovers(addLtr: number, { bankLtr, carId, ...reading }: FuelReading): boolean {
    if (bankLtr === undefined || bankLtr < this.floorOf(addLtr, reading) - BANK_EPSILON_LTR) return false;

    const stepLtr = (carId === null ? undefined : this.host.stepper.fuelStepFor(carId)) ?? UNKNOWN_FUEL_STEP_LTR;

    return bankLtr < addLtr + stepLtr - BANK_EPSILON_LTR;
  }

  /**
   * Whether, within the same key, the bank has fallen short of the floor it was
   * last checked against. One still equal to what a step could not raise is not
   * short: asking again would repeat the step's burst. One that has moved off
   * that drops the memory of it.
   */
  private isBankShort({ bankLtr }: FuelReading): boolean {
    if (bankLtr === undefined || this.checkedFloorLtr === null) return false;

    if (this.unreachableBankLtr !== null) {
      if (Math.abs(bankLtr - this.unreachableBankLtr) <= BANK_EPSILON_LTR) return false;

      this.unreachableBankLtr = null;
    }

    return bankLtr < this.checkedFloorLtr - BANK_EPSILON_LTR;
  }

  /**
   * The floor a Target Amount add is checked against (#1483): the add, but no
   * more than the space left in the tank. The add is rounded up to a whole
   * unit, so it can exceed that space by up to one (10 L asked for a 40 L tank
   * holding 30.4); if the sim caps the request there, no bank reaches the add,
   * and the step would end short of a fill the stop could have made. The target
   * is never above the capacity, so the capped floor still covers the need.
   */
  private floorOf(addLtr: number, { capacityLtr, levelLtr }: Pick<FuelReading, "capacityLtr" | "levelLtr">): number {
    return capacityLtr === undefined ? addLtr : Math.min(addLtr, Math.max(0, capacityLtr - levelLtr));
  }

  /** The litres to ADD for the dialed value. */
  private addLtr(reading: FuelReading): number {
    return resolveAddLtr(this.currentMode, this.dialValueLtr, reading);
  }

  /** Asks for the turns gathered so far, at once for the first and once per window for the rest. */
  private scheduleSend(): void {
    if (this.sendWindow !== null) return;

    this.sendTurned();
    this.sendWindow = setTimeout(() => {
      this.sendWindow = null;

      // Autofuel turned on meanwhile: the amount is the sim's to set now.
      if (isManual(this.host.read())) this.sendTurned();

      // What the sim did meanwhile was left alone.
      this.review(this.host.read());
    }, THROTTLE_WINDOW_MS);
  }

  /** Asks for the dialed value, unless it is what a turn asked for last. */
  private sendTurned(): void {
    const reading = this.host.read();
    const addLtr = this.addLtr(reading);

    if (addLtr !== this.lastSentLtr) {
      if (addLtr <= 0) {
        this.record(addLtr, reading.units);
        this.host.pipeline.sendFuel(addLtr, this.host.contextId);
        this.host.logger.info("Fuel request sent");
      } else if (this.currentMode === "add-amount") {
        this.sendAdd(reading, addLtr);
      } else {
        this.sendTarget(reading, addLtr);
      }
    }

    this.host.onChange();
  }

  /** A press's request: turns fueling on with the dialed amount. Returns the litres asked for. */
  private arm(reading: FuelReading): number {
    const addLtr = this.addLtr(reading);

    if (this.currentMode === "fill-to" && addLtr > 0) {
      this.sendTarget(reading, addLtr);
    } else {
      this.host.pipeline.sendFuel(addLtr, this.host.contextId);
      this.record(addLtr > 0 ? addLtr : null, reading.units);
    }

    return addLtr;
  }

  /**
   * Asks for a Target Amount add (#1483), from a turn, a press or the monitor.
   * The fuel step check is given a FLOOR, which the stop must at least add, and
   * steps a whole litre up while the bank is below it, so that a car whose fuel
   * step is coarser than a litre can't round the request down to under the
   * target.
   *
   * The floor is worked out when the step STARTS, since one asked for while
   * another check runs waits its turn. One that has dropped to zero by then, or
   * a dial switched to Add Amount, asks for nothing, and the monitor clears at
   * its next review. A step that ends `unmoved` leaves the bank it ended at in
   * {@link unreachableBankLtr}, but only the latest one, not an older one that
   * ends late.
   */
  private sendTarget(reading: FuelReading, addLtr: number, source: "user" | "monitor" = "user"): void {
    this.record(addLtr, reading.units);
    this.unreachableBankLtr = null;
    this.fillToSends += 1;

    const send = this.fillToSends;

    // Debug only: the step may yet be replaced before it asks for anything.
    this.host.logger.debug(`Target Amount ${addLtr.toFixed(2)}L handed to the fuel step check`);
    void this.host.stepper.sendFuelStep(
      this.host.contextId,
      () => {
        if (this.currentMode !== "fill-to") return null;

        const now = this.host.read();
        const floorLtr = this.floorOf(this.addLtr(now), now);

        // Kept for a floor of 0 as well: no bank is short of it, so the review
        // that follows the step's end doesn't ask for the same again.
        this.checkedFloorLtr = floorLtr;

        if (!(floorLtr > 0)) return null;

        return { floorLtr };
      },
      (result) => {
        if (result.outcome === "unmoved" && result.endLtr !== undefined && send === this.fillToSends) {
          this.unreachableBankLtr = result.endLtr;
        }

        this.logStepEnd("Target Amount", result, source === "monitor");
      },
    );
  }

  /**
   * Asks for an Add Amount turn through the fuel step check (#1314): a detent
   * smaller than the car's fuel step is rounded back by the sim, so the check
   * steps further. The request is worked out when the step STARTS, since one
   * asked for while another check runs must go from the amount that check left.
   * The direction is the request's side of it in whole litres, which is what
   * is sent: a request that rounds to the banked amount is sent once without a
   * check, so a turn still turns fueling on.
   */
  private sendAdd(reading: FuelReading, addLtr: number): void {
    this.record(addLtr, reading.units);
    this.host.logger.debug(`Add Amount ${addLtr.toFixed(2)}L handed to the fuel step check`);

    // Kept fractional: the detents turned meanwhile are measured from it.
    let startLtr: number | null = null;

    void this.host.stepper.sendFuelStep(
      this.host.contextId,
      (baselineLtr) => {
        startLtr = this.addLtr(this.host.read());

        const firstLtr = Math.round(startLtr);
        const bankLtr = Math.round(baselineLtr);

        return { direction: firstLtr > bankLtr ? "add" : firstLtr < bankLtr ? "reduce" : null, firstLtr };
      },
      (result) => this.onAddEnd(startLtr, result),
    );
  }

  /**
   * Re-bases the dialed value on what an Add Amount step left banked (#1314).
   * After a step that went further the bank is past the dialed value (on the
   * MX-5 a one-litre detent banks a whole gallon), and without this the next
   * clockwise detent would sit BELOW the bank and lower the request. Detents
   * turned while the check ran are kept on top. What a turn last asked for
   * moves to the settled value only when none were; otherwise the gathered ones
   * are still to be sent.
   *
   * A step whose own request landed leaves the value alone, with its fraction:
   * a gallon a detent on a litre car still adds 3.785 L each over a spin, not
   * the whole litres each rounded request banks.
   */
  private onAddEnd(startLtr: number | null, result: FuelStepResult): void {
    this.logStepEnd("Add Amount", result);

    // Switched to Target Amount while the check ran: the value is a TOTAL now.
    if (this.currentMode !== "add-amount" || startLtr === null) return;

    const isEmptied = result.outcome === "emptied";
    const isPastRequest = result.outcome === "landed" && result.extraLtr > 0;

    if (!isPastRequest && !isEmptied && result.outcome !== "unmoved") return;

    const reading = this.host.read();
    const turnedSinceLtr = this.dialValueLtr - startLtr;
    const bankedLtr = isEmptied ? 0 : (result.endLtr ?? result.baselineLtr ?? 0);

    this.dialValueLtr = clampTargetLtr(bankedLtr + turnedSinceLtr, reading.capacityLtr);

    if (turnedSinceLtr !== 0) return;

    this.record(isEmptied ? null : this.addLtr(reading), reading.units);
  }

  /**
   * Remembers what was asked for, so that neither a turn nor the monitor asks
   * for the same again; null for a press that left fueling off, after which any
   * turn asks.
   */
  private record(addLtr: number | null, units: UnitSystem): void {
    this.lastSentLtr = addLtr;
    this.lastSentWholeAdd = addLtr === null ? null : wholeKeyOf(addLtr, units);
    this.keyUnits = units;
  }

  /**
   * Forgets what was asked for. Left in place at a change of mode (#1483), a new
   * Target Amount need on the same key would read as already weighed.
   */
  private forgetBaselines(): void {
    this.checkedFloorLtr = null;
    this.unreachableBankLtr = null;
    this.lastSentWholeAdd = null;
    this.lastSentLtr = null;
  }

  /**
   * Logs what a step asked for, at info only when it did, as a key does. The
   * monitor asks as fuel burns, so its line is `quiet`.
   */
  private logStepEnd(label: "Add Amount" | "Target Amount", result: FuelStepResult, quiet = false): void {
    const { logger } = this.host;

    switch (result.outcome) {
      case "landed":
      case "unmoved":
      case "unchecked": {
        const floor = result.floorLtr === undefined ? "" : `, floor ${result.floorLtr.toFixed(2)}L`;

        if (quiet) logger.debug("Fuel request sent (continuous fill-to)");
        else logger.info("Fuel request sent");

        logger.debug(
          `${label}: asked for ${result.sentLtr}L (${result.outcome}, +${result.extraLtr} L${floor}, baseline ${result.baselineLtr?.toFixed(2) ?? "unknown"}L)`,
        );

        return;
      }

      case "emptied":
        logger.info("Fuel request emptied");

        return;

      default:
        logger.debug(`${label} step ${result.outcome}`);
    }
  }
}
