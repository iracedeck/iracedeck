/**
 * The base of the seven setup actions, on the neutral contract (#714): a key
 * that steps or shows one value of the car, and a dial that does both. It asks
 * for intents, reads the neutral state and draws from a view. It knows no sim.
 *
 * An action hands over a {@link SetupActionDefinition}, its tables of modes,
 * icons and names, and adds only what is its own through the hooks at the end.
 */
import {
  DualPressTracker,
  type FirstAppearanceFields,
  getDualPressDirections,
  getDualPressThresholdMs,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckKeyUpEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  type PressShape,
  type SimDialView,
  type SimKeyView,
} from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import type { PlainIntent } from "@iracedeck/sim-contract";

import {
  ADJUST_REPEAT_INTERVAL_MS,
  ADJUST_REPEAT_SAFETY_MS,
  freshKeyStyleFields,
  hasPairedValueSource,
} from "./adjust-styles.js";
import { DualSurfaceAction, type StoredSettings } from "./dual-surface-action.js";
import { seedDialFromLegacySetting } from "./legacy-dial-seed.js";
import { RepeatController } from "./repeat-controller.js";
import {
  type SetupDialDefinition,
  type SetupDialHost,
  type SetupDialPreview,
  type SetupDialSettings,
  type SetupDialShown,
  SetupDialSurface,
  setupDialView,
} from "./setup-dial-surface.js";
import { type SetupKeyDefinition, type SetupKeySettings, type SetupKeyShown, setupKeyView } from "./setup-key-view.js";
import { type AdjustDirection, adjustmentOf } from "./setup-modes.js";
import { isViewSetting, setupKeyPressShape } from "./setup-view.js";

/** What every setup action stores. */
export interface SetupActionSettings extends SetupKeySettings {
  readonly dial: SetupDialSettings;
}

/** What sets one setup action apart. */
export interface SetupActionDefinition<S extends SetupActionSettings> extends Omit<StoredSettings<S>, "seedDial"> {
  readonly key: SetupKeyDefinition;
  readonly dial: SetupDialDefinition;
  /** The modes that last for as long as the key is held. */
  readonly holds?: readonly string[];
}

export abstract class SetupAction<S extends SetupActionSettings> extends DualSurfaceAction<S, SetupDialPreview> {
  protected override readonly keyView: SimKeyView;
  protected override readonly dialView: SimDialView;

  /** Per-context key-down timestamps for dual-press dispatch on View sub-modes (#540). */
  private readonly dualPress = new DualPressTracker();

  /** Hold-to-repeat for paired-style directional keys (always on, spec 2026-07-07). */
  private readonly repeat: RepeatController;

  protected override readonly dialSurface: SetupDialSurface<S["dial"]>;

  protected constructor(
    private readonly its: SetupActionDefinition<S>,
    logger?: ILogger,
  ) {
    super(
      {
        ...its,
        seedDial: (delivered) => seedDialFromLegacySetting(delivered, Object.keys(its.dial.modes)),
      },
      logger,
    );

    this.keyView = {
      readSettings: (stored: unknown) => this.parseSettings(stored),
      ...setupKeyView<S>(its.key),
    } satisfies SimKeyView<S, SetupKeyShown>;
    this.dialView = {
      readSettings: (stored: unknown) => this.parseSettings(stored).dial,
      ...setupDialView<S["dial"]>(its.dial),
    } satisfies SimDialView<S["dial"], SetupDialShown, SetupDialPreview | null>;
    this.repeat = new RepeatController(this.logger);
    this.dialSurface = this.createDialSurface(its.dial, { ...this.dialHost(), getState: () => this.simState() });
  }

  /**
   * A fresh key's Split style, in the `addedWithVersion` stamp's own write
   * (#1928): written apart, it is lost when the appearance ends while the
   * stamp's send is awaited, and the key stays Legacy for good
   * (see `freshKeyStyleSeed`). A dial gets none.
   */
  protected override firstAppearanceUpdate(ev: IDeckWillAppearEvent<S>): FirstAppearanceFields | undefined {
    return ev.action.isDial() ? undefined : freshKeyStyleFields(ev.payload.settings);
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<S>): Promise<void> {
    this.dualPress.clear(ev.action.id);
    this.repeat.clear(ev.action.id);
    await super.onWillDisappear(ev);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<S>): Promise<void> {
    await super.onDidReceiveSettings(ev);

    this.repeat.clear(ev.action.id);
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<S>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings);
    const { setting, direction, keyStyle } = settings;
    const { id } = ev.action;

    if (isViewSetting(setting)) {
      if (settings.dualPressEnabled) {
        this.dualPress.recordKeyDown(id);
      } else {
        this.logger.debug("View sub-mode is read-only (dual-press off), ignoring key press");
      }

      return;
    }

    this.logger.info("Key down received");

    const intent = this.intentOf(setting, direction);

    if (this.isHeld(setting)) {
      await this.sendIntent(intent, { origin: { contextId: id }, press: "hold" });

      return;
    }

    // Hold-to-repeat for paired-style keys: arm SYNCHRONOUSLY before the first
    // press goes out so a racing keyUp always finds timers to clear (fuel-service pattern).
    if (keyStyle !== "legacy" && hasPairedValueSource(setting)) {
      this.repeat.onKeyDown(id, {
        holdMs: getDualPressThresholdMs(),
        intervalMs: ADJUST_REPEAT_INTERVAL_MS,
        safetyMs: ADJUST_REPEAT_SAFETY_MS,
        execute: async () => {
          await this.sendIntent(intent, { origin: { contextId: id, isRepeat: true } });

          return true;
        },
      });
    }

    // The first press goes through the repeat controller, so the first repeat
    // waits for it however slow it is (#1693).
    await this.repeat.runFirstPress(id, async () => {
      await this.beforePress(settings);
      await this.send(intent, id);
    });
  }

  override async onKeyUp(ev: IDeckKeyUpEvent<S>): Promise<void> {
    const { id } = ev.action;

    this.repeat.onKeyUp(id);

    const settings = this.parseSettings(ev.payload.settings);
    const { setting, dualPressEnabled } = settings;

    if (!isViewSetting(setting) || !dualPressEnabled) {
      this.dualPress.clear(id);

      return;
    }

    const tapDir: AdjustDirection = getDualPressDirections() === "tap-increases" ? "increase" : "decrease";
    const longDir: AdjustDirection = tapDir === "increase" ? "decrease" : "increase";
    const direction = this.dualPress.computeOutcome(id, tapDir, longDir);

    if (direction === undefined) return;

    this.logger.info("Dual-press dispatch");
    this.logger.debug(`Dual-press: ${setting} ${direction}`);
    await this.beforePress(settings);
    await this.send(this.intentOf(setting, direction), id);
  }

  /**
   * The press shape of a key press (#269): one that lasts while the key is held
   * is a hold, a View key's comes from its dual-press state
   * (`setupKeyPressShape`), and every other key is a tap.
   */
  keyPressShape(ev: IDeckKeyDownEvent<S>): PressShape {
    const settings = this.parseSettings(ev.payload.settings);

    return this.isHeld(settings.setting)
      ? { kind: "hold", thresholdMs: getDualPressThresholdMs() }
      : setupKeyPressShape(settings);
  }

  /** Runs before a press or a View key's step, not before the repeats of a held key. */
  protected async beforePress(_settings: S): Promise<void> {}

  /** The action's own dial surface. Called while the action is being built, so it reads no field of a subclass. */
  protected createDialSurface(its: SetupDialDefinition, host: SetupDialHost): SetupDialSurface<S["dial"]> {
    return new SetupDialSurface<S["dial"]>(its, host);
  }

  private isHeld(setting: string): boolean {
    return this.its.holds?.includes(setting) === true;
  }

  /** What one press of a mode asks for, in `direction` for one that is stepped. */
  private intentOf(setting: string, direction: AdjustDirection): PlainIntent {
    const { adjustments, commands } = this.its.key;
    const stepped = adjustmentOf(adjustments, setting);

    if (stepped) return stepped.steps[direction];

    const command = commands[setting];

    if (command.kind !== "one") throw new Error(`Setup mode "${setting}" asks for no single thing`);

    return command.intent as PlainIntent;
  }

  /** Asks the sim for one press's worth of `intent`. */
  private async send(intent: PlainIntent, contextId: string): Promise<void> {
    await this.sendIntent(intent, { origin: { contextId } });
  }
}
