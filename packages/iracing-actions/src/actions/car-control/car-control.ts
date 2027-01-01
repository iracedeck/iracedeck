import {
  ConnectionStateAwareAction,
  DualPressTracker,
  getDualPressThresholdMs,
  type IDeckDialDownEvent,
  type IDeckDialUpEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckKeyUpEvent,
  type IDeckWillDisappearEvent,
  isAnyBindingMissing,
  type PressShape,
  type SimKeyView,
} from "@iracedeck/deck-core";
import type { PlainIntent } from "@iracedeck/sim-contract";

import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { CAR_CONTROL_COMMANDS } from "./car-control-commands.js";
import { carControlKeyView, type StarterBadgeLit } from "./car-control-keys.js";
import { CarControlSettings, type CarControlType } from "./car-control-settings.js";
import { enterExitTowState } from "./enter-exit-tow.js";
import { StarterFlashes } from "./starter-flash.js";
import {
  resolveWipersAndVisorCar,
  wipersAndVisorDown,
  wipersAndVisorIntent,
  wipersAndVisorPressShape,
} from "./wipers-and-visor.js";

export { CarControlSettings } from "./car-control-settings.js";

/** The controls that last for as long as the key is held. */
const HELD_CONTROLS: ReadonlySet<CarControlType> = new Set<CarControlType>([
  "starter",
  "headlight-flash",
  "enter-exit-tow",
  "escape",
  "handbrake",
  "second-clutch",
]);

/**
 * The held controls a driver lets go of when the car or the sim has answered.
 * The long-press sound would come before that and read as "let go now" (#2267).
 */
const HELD_UNTIL_ANSWERED: ReadonlySet<CarControlType> = new Set<CarControlType>([
  "starter",
  "enter-exit-tow",
  "escape",
]);

/** How long a press lasts by itself where the user chose auto-hold. */
const AUTO_HOLD_MS = 1500;

/**
 * Car Control: the controls of the car itself (starter, ignition, pit limiter,
 * push to pass, DRS, headlights, visor and wipers, backup driver inputs),
 * getting in and out of it, and the sim's pause and Escape.
 */
export const CAR_CONTROL_UUID = "com.iracedeck.sd.core.car-control" as const;

export class CarControl extends ConnectionStateAwareAction<CarControlSettings> {
  private readonly flashes: StarterFlashes = new StarterFlashes({
    logger: this.logger,
    show: (contextId, isLit) => this.setViewLocal(contextId, isLit),
  });

  /** Tells a tap from a long press of Wipers and Visor in a car with wipers (#1463). */
  private readonly dualPress = new DualPressTracker();

  protected override readonly keyView: SimKeyView = {
    ...carControlKeyView,
    readSettings: (stored) => this.parseSettings(stored),
    onState: (ird, _previous, _settings, { contextId }) => {
      if (ird?.car.engine === "running") this.flashes.endCrank(contextId, "engine running");
    },
  } satisfies SimKeyView<CarControlSettings, unknown, StarterBadgeLit>;

  /** The plugin has let the starter go. */
  protected override onSimGone(): void {
    this.flashes.endCranks("sim gone");
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<CarControlSettings>): Promise<void> {
    this.flashes.forget(ev.action.id);
    this.dualPress.clear(ev.action.id);
    await super.onWillDisappear(ev);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<CarControlSettings>): Promise<void> {
    this.flashes.forget(ev.action.id);
    await super.onDidReceiveSettings(ev);
  }

  /** The press sounds' shape of a key press (#269). */
  keyPressShape(ev: IDeckKeyDownEvent<CarControlSettings>): PressShape {
    return this.pressShape(this.parseSettings(ev.payload.settings));
  }

  /** The same for a dial, which acts on its press as a key does. */
  dialPressShape(ev: IDeckDialDownEvent<CarControlSettings>): PressShape {
    return this.pressShape(this.parseSettings(ev.payload.settings));
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<CarControlSettings>): Promise<void> {
    this.logger.info("Key down received");
    await this.press(ev.action.id, this.parseSettings(ev.payload.settings));
  }

  override async onKeyUp(ev: IDeckKeyUpEvent<CarControlSettings>): Promise<void> {
    this.logger.info("Key up received");
    await this.release(ev.action.id, this.parseSettings(ev.payload.settings));
  }

  override async onDialDown(ev: IDeckDialDownEvent<CarControlSettings>): Promise<void> {
    this.logger.info("Dial down received");
    await this.press(ev.action.id, this.parseSettings(ev.payload.settings));
  }

  override async onDialUp(ev: IDeckDialUpEvent<CarControlSettings>): Promise<void> {
    this.logger.info("Dial up received");
    await this.release(ev.action.id, this.parseSettings(ev.payload.settings));
  }

  private parseSettings(settings: unknown): CarControlSettings {
    return parseKeepingValidFields(CarControlSettings, settings, debugDroppedFields(this.logger));
  }

  private pressShape(settings: CarControlSettings): PressShape {
    const { control, wipersOnTap } = settings;

    if (control === "wipers-and-visor") {
      return wipersAndVisorPressShape(
        resolveWipersAndVisorCar(this.simState()),
        wipersOnTap,
        getDualPressThresholdMs(),
      );
    }

    return HELD_CONTROLS.has(control) && !HELD_UNTIL_ANSWERED.has(control)
      ? { kind: "hold", thresholdMs: getDualPressThresholdMs() }
      : { kind: "tap" };
  }

  /** Getting into the car takes no hold, so it has no auto-hold either. */
  private isAutoHeld({ control, autoHold, autoHoldStates }: CarControlSettings): boolean {
    if (control === "escape") return autoHold;

    if (control !== "enter-exit-tow") return false;

    const state = enterExitTowState(this.simState());

    return state !== "enter-car" && autoHoldStates.includes(state);
  }

  private async press(contextId: string, settings: CarControlSettings): Promise<void> {
    const { control } = settings;

    if (control === "wipers-and-visor") return this.pressWipersAndVisor(contextId, settings);

    const { intent } = CAR_CONTROL_COMMANDS[control];

    if (this.isAutoHeld(settings)) {
      await this.toggleTimedHold(intent, AUTO_HOLD_MS, contextId);
    } else if (HELD_CONTROLS.has(control)) {
      const held = this.sendIntent(intent, { origin: { contextId }, press: "hold" });

      // Not after the hold went out: over a network that takes longer than an engine needs to catch.
      if (control === "starter") this.flashStarter(contextId, settings);

      await held;
    } else {
      await this.tap(intent, contextId);
    }
  }

  /** A hold ends by itself, so what is left is a flash and a press still to be told apart. */
  private async release(contextId: string, settings: CarControlSettings): Promise<void> {
    this.flashes.endCrank(contextId, "released");

    if (settings.control === "wipers-and-visor") await this.releaseWipersAndVisor(contextId, settings);
  }

  private async tap(intent: PlainIntent, contextId: string): Promise<void> {
    await this.sendIntent(intent, { origin: { contextId } });
  }

  /** A Starter without a binding sends nothing, so it doesn't look as if it did. */
  private flashStarter(contextId: string, settings: CarControlSettings): void {
    if (isAnyBindingMissing(CAR_CONTROL_COMMANDS.starter, settings)) return;

    this.flashes.start(contextId, this.simState()?.car.engine === "running" ? "chuk" : "crank");
  }

  private async pressWipersAndVisor(contextId: string, { wipersOnTap }: CarControlSettings): Promise<void> {
    const car = resolveWipersAndVisorCar(this.simState());
    const down = wipersAndVisorDown(car, wipersOnTap);

    if (down.kind === "classify") {
      this.dualPress.recordKeyDown(contextId);

      return;
    }

    this.dualPress.clear(contextId);

    if (down.kind === "send") await this.tap(down.intent, contextId);
    else this.logger.debug(`Wipers and Visor: ${car.kind} car, press ignored`);
  }

  private async releaseWipersAndVisor(contextId: string, { wipersOnTap }: CarControlSettings): Promise<void> {
    const press = this.dualPress.computeOutcome<"tap" | "long">(contextId, "tap", "long");

    if (press === undefined) return;

    const intent = wipersAndVisorIntent(resolveWipersAndVisorCar(this.simState()), press, wipersOnTap);

    if (intent) await this.tap(intent, contextId);
    else this.logger.debug("Wipers and Visor: the car changed during the press, press ignored");
  }
}
