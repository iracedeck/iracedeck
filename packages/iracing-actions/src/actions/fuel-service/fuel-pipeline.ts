/**
 * Shared fuel-request pipeline (issue #759).
 *
 * Both Fuel Service surfaces (keypad buttons and the dial) drive the SAME
 * single pit fuel request, so the request-level bookkeeping — "was the last
 * pit command a deliberate clear?" — is action-wide, not per-surface or
 * per-context. One pipeline instance per FuelService action instance.
 */
import type { ILogger } from "@iracedeck/logger";
import type { SendOutcome } from "@iracedeck/sim-contract";

/** The three ways to change the request, asked for on behalf of a key or dial. */
export interface FuelRequests {
  /** Asks for this many litres, which also turns fueling on; 0 empties the request and turns it off. */
  setAmount(litres: number, contextId: string): Promise<SendOutcome>;
  /** Turns fueling on with the amount already set. */
  arm(contextId: string): Promise<SendOutcome>;
  /** Turns fueling off, and keeps the amount. */
  cancel(contextId: string): Promise<SendOutcome>;
}

/**
 * How long after a clear the sim may still tell fueling as on. Longer than any
 * update takes to arrive, and shorter than it takes the user to turn it on again.
 */
export const CLEAR_SETTLE_MS = 1_000;

export class FuelPipeline {
  /**
   * Whether the last pit command this action sent was a clear (dedup guard,
   * and the fill-to monitor's "deliberately cleared" signal — see the dial
   * surface's continuous-monitoring comments).
   */
  private lastClear = false;
  /** When the last command was sent, if it was a clear. An "on" the sim tells after it doesn't change that. */
  private clearedAt: number | null = null;
  /**
   * Last observed fueling state, to detect the OFF→ON edge in
   * {@link observeFuelFill}. When fuel becomes armed (by us OR anything
   * external — the in-sim checkbox, another deck button), the dedup guard is
   * released so a later clear isn't wrongly skipped.
   */
  private lastFuelFillObserved = false;
  /**
   * Told before every command this pipeline sends (#1314). The fuel step check
   * (`FuelStepper` in `fuel-step.ts`) listens so that a command from anywhere else — a Clear
   * Fuel or Set Fuel Amount press, a dial gesture, the fill-to monitor's clear — ends a
   * check still stepping the request, instead of the check's next send undoing it.
   * The stepper's own sends (Target Amount's included, #1483) cancel nothing.
   */
  private commandListener: (() => void) | null = null;

  constructor(
    private readonly logger: ILogger,
    private readonly requests: FuelRequests,
  ) {}

  /** Sets (or, with null, removes) the one listener told before every command. */
  setCommandListener(listener: (() => void) | null): void {
    this.commandListener = listener;
  }

  /** Whether the last pit command this pipeline sent was a clear. */
  get lastPitWasClear(): boolean {
    return this.lastClear;
  }

  /**
   * Whether the last command was a clear the sim may not have caught up with,
   * so that its "on" is an old answer. After that an "on" is the user's own.
   */
  get isClearSettling(): boolean {
    return this.clearedAt !== null && Date.now() - this.clearedAt < CLEAR_SETTLE_MS;
  }

  /** Asks for `litres`, above zero, and records that the last pit command was not a clear. */
  fuel(litres: number, contextId: string): Promise<SendOutcome> {
    return this.send(false, () => this.requests.setAmount(litres, contextId));
  }

  /** Turns fueling on keeping the existing banked amount. */
  arm(contextId: string): Promise<SendOutcome> {
    return this.send(false, () => this.requests.arm(contextId));
  }

  /**
   * Turns fueling off — but never twice in a row. A redundant repeat (e.g. a
   * throttle's trailing flush landing on an already-cleared request) is skipped
   * so the sim isn't sent back-to-back clears.
   */
  clearFuel(contextId: string): void {
    if (!this.lastClear) void this.forceClearFuel(contextId);
  }

  /**
   * Turns fueling off unconditionally. For paths where the arming happened
   * OUTSIDE this pipeline — an explicit Clear Fuel press, or the follow-up
   * clear after a lap-margin change armed fueling — the dedup guard must not
   * suppress the send.
   */
  forceClearFuel(contextId: string): Promise<SendOutcome> {
    return this.send(true, () => this.requests.cancel(contextId));
  }

  /**
   * Sends a fuel request through the single entry point, mapping a resolved
   * add of 0 (or less) to a clear: a computed add of 0 means "don't add
   * anything" (issue #681), and the amount set before stays for a later arm.
   * Any other add turns fueling on, so one under half a litre asks for the least there is.
   */
  sendFuel(addLtr: number, contextId: string): void {
    if (addLtr <= 0) {
      this.clearFuel(contextId);
      this.logger.debug("Resolved add is 0 — cleared fueling instead of requesting 0 L");

      return;
    }

    void this.fuel(Math.max(1, Math.round(addLtr)), contextId);
  }

  /** Empties the pit fuel request: no amount, and fueling off. */
  sendNoFuel(contextId: string): void {
    void this.send(true, () => this.requests.setAmount(0, contextId));
    this.logger.debug("No fuel — emptied the request");
  }

  /**
   * Feeds the live fueling state on every change of it. Releases the
   * no-double-clear guard on the OFF→ON edge: once fuel is armed again (by us
   * OR anything external — the in-sim checkbox, a lap-margin change), a later
   * clear is meaningful and must not be skipped. Edge-triggered so it never
   * fires during the lag after our own clear (fuel reads ON→OFF there, not
   * OFF→ON).
   */
  observeFuelFill(on: boolean): void {
    if (on && !this.lastFuelFillObserved) this.lastClear = false;

    this.lastFuelFillObserved = on;
  }

  private send(isClear: boolean, request: () => Promise<SendOutcome>): Promise<SendOutcome> {
    this.commandListener?.();
    this.lastClear = isClear;
    this.clearedAt = isClear ? Date.now() : null;

    return request();
  }
}
