import {
  ConnectionStateAwareAction,
  type ContextSettingsUpdater,
  type IDeckDialDownEvent,
  type IDeckDialRotateEvent,
  type IDeckDialUpEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckKeyUpEvent,
  type IDeckTouchTapEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  isSimHubReachable,
  type PressShape,
  type SimDialView,
  type SimKeyView,
} from "@iracedeck/deck-core";
import type { PlainIntent, SendOutcome, SimState } from "@iracedeck/sim-contract";

import { showBlackBox } from "../../shared/black-box.js";
import { debugDroppedFields } from "../../shared/keep-valid-settings.js";
import { RepeatController } from "../../shared/repeat-controller.js";
import { FuelDialSurface } from "./fuel-dial-surface.js";
import { type FuelDialLocal, type FuelDialShown, fuelDialView } from "./fuel-dial-view.js";
import { FuelKeyPresses } from "./fuel-key-presses.js";
import { FuelPipeline } from "./fuel-pipeline.js";
import { FUEL_SERVICE_COMMANDS } from "./fuel-service-commands.js";
import { drawFuelServiceKey, type FuelServiceShown, showFuelServiceKey } from "./fuel-service-key.js";
import {
  type FuelServiceMode,
  type FuelServiceSettings,
  type FuelUnit,
  parseFuelServiceSettings,
} from "./fuel-service-settings.js";
import { FuelStepper } from "./fuel-step.js";

/** The modes a held key goes on with. */
const REPEATABLE_MODES: ReadonlySet<FuelServiceMode> = new Set(["add-fuel", "reduce-fuel"]);

/** How long a key is held before it repeats. */
const REPEAT_HOLD_MS = 400;

/**
 * From the end of one repeat to the start of the next. A request takes no time,
 * so this alone sets the pace: about four a second keeps a held key
 * controllable (#759). An Add or Reduce ends when its fuel step check does
 * (#1314), so on a gallon car a held key moves one gallon per repeat.
 */
const REPEAT_GAP_MS = 250;

/** When a held key stops anyway: its release may have been missed. */
const REPEAT_SAFETY_MS = 15_000;

/**
 * @internal Exported for testing
 *
 * The keypad's one-shot `unit` seed (#759), as a seed onto the newest settings
 * (#1794): `null` unless `delivered` (the settings the host delivered with
 * `willAppear`) is an object with no `unit`.
 *
 * The value is decided on `delivered` too. A pre-#759 key (a persisted `mode`)
 * keeps liters, the old default its amounts used; any other key gets the new
 * `auto` default. Persisting a unit on every key closes the ambiguous "mode
 * set, unit absent" shape: the PI persists a control's value only once it is
 * touched, so a post-#759 key whose user picks a mode but never opens the Unit
 * dropdown would otherwise read as a legacy key on a later parse and be coerced
 * to liters (`migrateLegacyUnit`). A fresh key is delivered before its PI can
 * persist anything, so its `auto` is banked before a `mode` can ever be stored
 * alone, and a Mode the PI writes while the key appears must not turn that
 * into `l`: the record the seed runs on may already hold that Mode, which is
 * why the value is not read from it.
 *
 * The updater adds only `unit`, so untouched fields keep tracking future
 * schema defaults, and only while the record has none; a unit the user picked
 * meanwhile is kept, and once one is present it returns `undefined`. A stored
 * `""` is not unset here (the schema reads it as `auto`), so it is never
 * replaced.
 */
export function unitSeed(delivered: unknown): ContextSettingsUpdater | null {
  if (!delivered || typeof delivered !== "object" || Array.isArray(delivered)) return null;

  const raw = delivered as Record<string, unknown>;

  if (raw.unit !== undefined) return null;

  const unit: FuelUnit = raw.mode !== undefined ? "l" : "auto";

  return (current) => (current.unit !== undefined ? undefined : { ...current, unit });
}

export const FUEL_SERVICE_UUID = "com.iracedeck.sd.core.fuel-service" as const;

/**
 * Fuel Service: the fuel of the next pit stop, on a key and on a dial (#759).
 * A key changes the amount, turns fueling or autofuel on and off, or changes
 * the lap margin ({@link FuelKeyPresses}). A dial is turned to the amount to
 * add or the total wanted ({@link FuelDialSurface}). Both change the one
 * request there is, and draw from the neutral state (#714).
 */
export class FuelService extends ConnectionStateAwareAction<FuelServiceSettings> {
  protected override readonly keyView: SimKeyView = {
    readSettings: (stored) => this.parseSettings(stored),
    needs: ({ mode }) => FUEL_SERVICE_COMMANDS[mode],
    onState: (ird, previous) => this.yieldToAutofuel(ird, previous),
    view: showFuelServiceKey,
    draw: drawFuelServiceKey,
  } satisfies SimKeyView<FuelServiceSettings, FuelServiceShown>;

  protected override readonly dialView: SimDialView = {
    readSettings: (stored) => this.parseSettings(stored),
    startingLocal: (contextId, settings) => this.dialSurface.startingLocal(contextId, settings),
    onState: (ird, previous, settings, { contextId }) => {
      this.yieldToAutofuel(ird, previous);
      this.dialSurface.onState(contextId, ird, settings);
    },
    ...fuelDialView,
  } satisfies SimDialView<FuelServiceSettings, FuelDialShown, FuelDialLocal>;

  private readonly repeat = new RepeatController(this.logger);

  /** The one fuel request of the next stop, shared by every key and dial, as the step check is. */
  private readonly pipeline = new FuelPipeline(this.logger, {
    setAmount: (value, contextId) => this.sendIntent("pit.setRefuelAmount", { origin: { contextId }, value }),
    arm: (contextId) => this.send("pit.requestRefuel", contextId),
    cancel: (contextId) => this.send("pit.cancelRefuel", contextId),
  });

  private readonly stepper = new FuelStepper(
    {
      logger: this.logger,
      getState: () => this.simState(),
      onIdle: () => this.dialSurface.reviewAll(),
    },
    this.pipeline,
  );

  private readonly presses = new FuelKeyPresses(
    {
      logger: this.logger,
      getState: () => this.simState(),
      send: (intent, contextId) => this.send(intent, contextId),
    },
    this.pipeline,
    this.stepper,
  );

  /** The dial half of the action; every event of a dial goes to it. */
  private readonly dialSurface = new FuelDialSurface(
    {
      logger: this.logger,
      setDialNameCard: (action, image) => this.setDialNameCard(action, image),
      getState: () => this.simState(),
      send: (intent, contextId) => this.send(intent, contextId),
      setLocal: (contextId, local) => this.setViewLocal(contextId, local),
    },
    this.pipeline,
    this.stepper,
  );

  override async onWillAppear(ev: IDeckWillAppearEvent<FuelServiceSettings>): Promise<void> {
    await super.onWillAppear(ev);

    if (ev.action.isDial()) {
      await this.dialSurface.willAppear(ev.action, this.recordSettings(ev));

      return;
    }

    // The unit a key that has none stands for, stored once (`unitSeed`).
    const seed = unitSeed(ev.payload.settings);

    if (seed) await this.seedSettings(ev, seed);
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<FuelServiceSettings>): Promise<void> {
    this.repeat.clear(ev.action.id);
    this.dialSurface.willDisappear(ev.action.id);
    await super.onWillDisappear(ev);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<FuelServiceSettings>): Promise<void> {
    await super.onDidReceiveSettings(ev);

    if (ev.action.isDial()) {
      // The record, not the payload: a gesture's write parked behind this event has just re-run onto it (#1929).
      await this.dialSurface.didReceiveSettings(ev.action, this.recordSettings(ev));
    } else {
      // The settings can change while the key is held.
      this.repeat.clear(ev.action.id);
    }
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<FuelServiceSettings>): Promise<void> {
    this.logger.info("Key down received");

    const settings = this.parseSettings(ev.payload.settings);
    const { id } = ev.action;

    // Armed before anything is awaited, so that a release meanwhile always finds the timers to clear.
    if (REPEATABLE_MODES.has(settings.mode)) {
      this.repeat.onKeyDown(id, {
        holdMs: REPEAT_HOLD_MS,
        intervalMs: REPEAT_GAP_MS,
        safetyMs: REPEAT_SAFETY_MS,
        execute: async () => {
          const stored = this.getContextSettings(id);

          if (!stored) return false;

          await this.presses.press(this.parseSettings(stored), id);

          return true;
        },
      });
    }

    // The black box and the request are one first press, which the first repeat waits for however slow it
    // is (#1693). The box comes first, so that the driver watches the value change, and not again on a repeat (#818).
    await this.repeat.runFirstPress(id, async () => {
      if (settings.showBlackBox) await this.showFuelBox();

      await this.presses.press(settings, id);
    });
  }

  override async onKeyUp(ev: IDeckKeyUpEvent<FuelServiceSettings>): Promise<void> {
    this.repeat.onKeyUp(ev.action.id);
  }

  override async onDialRotate(ev: IDeckDialRotateEvent<FuelServiceSettings>): Promise<void> {
    const { settings, ticks, pressed } = ev.payload;

    this.dialSurface.rotate(ev.action, this.parseSettings(settings), ticks, pressed === true);
  }

  /** The press shape of a dial press (#269), from the dial surface, which classifies the release. */
  dialPressShape(ev: IDeckDialDownEvent<FuelServiceSettings>): PressShape {
    return this.dialSurface.pressShape(ev.action, this.parseSettings(ev.payload.settings));
  }

  /** The press shape of a touch on the strip (#269), from the dial surface. */
  touchPressShape(ev: IDeckTouchTapEvent<FuelServiceSettings>): PressShape {
    return this.dialSurface.touchShape(ev.action, this.parseSettings(ev.payload.settings), ev.payload.hold === true);
  }

  override async onDialDown(ev: IDeckDialDownEvent<FuelServiceSettings>): Promise<void> {
    this.dialSurface.down(ev.action, this.parseSettings(ev.payload.settings));
  }

  override async onDialUp(ev: IDeckDialUpEvent<FuelServiceSettings>): Promise<void> {
    // A gesture that stores something writes onto the newest settings, never over this event's payload (#1929).
    await this.dialSurface.up(ev.action.id, (update) => this.updateSettings(ev, update));
  }

  override async onTouchTap(ev: IDeckTouchTapEvent<FuelServiceSettings>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings);

    await this.dialSurface.touchTap(ev.action, settings, ev.payload.hold === true, (update) =>
      this.updateSettings(ev, update),
    );
  }

  private parseSettings(settings: unknown): FuelServiceSettings {
    return parseFuelServiceSettings(settings, debugDroppedFields(this.logger));
  }

  /**
   * The context's settings after the lifecycle writes (#1794): the newest
   * settings the plugin holds, never the event's own payload, which lacks
   * those writes; the payload only for a context with no record.
   */
  private recordSettings(
    ev: IDeckWillAppearEvent<FuelServiceSettings> | IDeckDidReceiveSettingsEvent<FuelServiceSettings>,
  ): FuelServiceSettings {
    return this.parseSettings(this.getContextSettings(ev.action.id) ?? ev.payload.settings);
  }

  /**
   * Autofuel has just turned on, by whatever means: the amount is the sim's to
   * set from here, so the running check and the press behind it ask no more. A
   * key pressed later still asks.
   */
  private yieldToAutofuel(ird: SimState | null, previous: SimState | null): void {
    if (ird?.pit.autofuelOn === true && previous?.pit.autofuelOn !== true) this.stepper.cancel("autofuel");
  }

  private send(intent: PlainIntent, contextId: string): Promise<SendOutcome> {
    return this.sendIntent(intent, { origin: { contextId } });
  }

  /** The black box all of a key's values are in (#818). Black boxes are iRacing's own. */
  private async showFuelBox(): Promise<void> {
    await showBlackBox("fuel", {
      isConfigured: (key) => !this.isBindingMissing(key),
      isKeyboardBound: (key) => this.isBindingKeyboardBound(key),
      tapSequence: (keys, holdMs) => this.tapBindingSequence(keys, holdMs),
      tap: (key) => this.tapBinding(key),
      isSimHubReachable,
      logger: this.logger,
    });
  }
}
