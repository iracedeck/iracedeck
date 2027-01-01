/**
 * The base of the seven setup actions, on the neutral contract (#714): a key
 * that steps or shows one value of the car, and a dial that does both. It asks
 * for intents, reads the neutral state and draws from a view. It knows no sim.
 *
 * An action hands over a {@link SetupActionDefinition}, its tables of modes,
 * icons and names, and adds only what is its own through the hooks at the end.
 */
import {
  ConnectionStateAwareAction,
  DualPressTracker,
  type FirstAppearanceFields,
  getDualPressDirections,
  getDualPressThresholdMs,
  type IDeckDialDownEvent,
  type IDeckDialRotateEvent,
  type IDeckDialUpEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckKeyUpEvent,
  type IDeckTouchTapEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  migrationUpdate,
  type PressShape,
  type SettingsMigration,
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
import { debugDroppedFields } from "./keep-valid-settings.js";
import { legacyDialSettingSeed } from "./legacy-dial-seed.js";
import { RepeatController } from "./repeat-controller.js";
import {
  seedDialFromLegacySetting,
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
export interface SetupActionDefinition<S extends SetupActionSettings> {
  /** Parses stored settings, keeping every valid field when one is invalid (#1863). */
  readonly parse: (raw: unknown, onDropped?: (paths: readonly string[]) => void) => S;
  readonly key: SetupKeyDefinition;
  readonly dial: SetupDialDefinition;
  /** The modes that last for as long as the key is held. */
  readonly holds?: readonly string[];
  /** Rewrites settings an older version stored, once per appearance. */
  readonly migrate?: SettingsMigration;
}

export abstract class SetupAction<S extends SetupActionSettings> extends ConnectionStateAwareAction<S> {
  protected override readonly keyView: SimKeyView;
  protected override readonly dialView: SimDialView;

  /** Per-context key-down timestamps for dual-press dispatch on View sub-modes (#540). */
  private readonly dualPress = new DualPressTracker();

  /** Hold-to-repeat for paired-style directional keys (always on, spec 2026-07-07). */
  private readonly repeat: RepeatController;

  /** The dial half of the action; every event of a dial goes to it. */
  private readonly dialSurface: SetupDialSurface<S["dial"]>;

  protected constructor(
    private readonly its: SetupActionDefinition<S>,
    logger?: ILogger,
  ) {
    super(logger);

    this.keyView = {
      readSettings: (stored: unknown) => this.parseSettings(stored),
      ...setupKeyView<S>(its.key),
    } satisfies SimKeyView<S, SetupKeyShown>;
    this.dialView = {
      readSettings: (stored: unknown) => this.parseSettings(stored).dial,
      ...setupDialView<S["dial"]>(its.dial),
    } satisfies SimDialView<S["dial"], SetupDialShown, SetupDialPreview | null>;
    this.repeat = new RepeatController(this.logger);
    this.dialSurface = this.createDialSurface(its.dial, {
      logger: this.logger,
      setDialNameCard: (action, image) => this.setDialNameCard(action, image),
      getState: () => this.simState(),
      send: (intent, contextId) => this.send(intent, contextId),
      setPreview: (contextId, preview) => this.setViewLocal(contextId, preview),
    });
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

  override async onWillAppear(ev: IDeckWillAppearEvent<S>): Promise<void> {
    await super.onWillAppear(ev);

    const { migrate } = this.its;
    const migration = migrate && migrationUpdate(ev.payload.settings, migrate);

    if (migration) await this.updateSettings(ev, migration);

    if (!ev.action.isDial()) return;

    // Decided on what the host delivered, migrated, so that it seeds a current mode.
    const delivered = migrate ? migrate(ev.payload.settings).migrated : ev.payload.settings;
    const seed = legacyDialSettingSeed(seedDialFromLegacySetting(delivered, Object.keys(this.its.dial.modes)));

    if (seed) await this.seedSettings(ev, seed);

    await this.dialSurface.willAppear(ev.action, this.recordSettings(ev).dial);
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<S>): Promise<void> {
    this.dialSurface.willDisappear(ev.action.id);
    this.dualPress.clear(ev.action.id);
    this.repeat.clear(ev.action.id);
    await super.onWillDisappear(ev);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<S>): Promise<void> {
    await super.onDidReceiveSettings(ev);

    if (ev.action.isDial()) {
      // The record, after `super` re-ran any parked write and re-offered the held seeds (#1794, #1929).
      await this.dialSurface.didReceiveSettings(ev.action, this.recordSettings(ev).dial);
    } else {
      this.repeat.clear(ev.action.id);
    }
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

  override async onDialRotate(ev: IDeckDialRotateEvent<S>): Promise<void> {
    const { dial } = this.parseSettings(ev.payload.settings);

    await this.dialSurface.rotate(ev.action, dial, ev.payload.ticks, ev.payload.pressed === true);
  }

  override async onDialDown(ev: IDeckDialDownEvent<S>): Promise<void> {
    this.dialSurface.down(ev.action, this.parseSettings(ev.payload.settings).dial);
  }

  override async onDialUp(ev: IDeckDialUpEvent<S>): Promise<void> {
    await this.dialSurface.up(ev.action.id, (update) => this.updateSettings(ev, update));
  }

  override async onTouchTap(ev: IDeckTouchTapEvent<S>): Promise<void> {
    const { dial } = this.parseSettings(ev.payload.settings);

    await this.dialSurface.touchTap(ev.action, dial, ev.payload.hold === true, (update) =>
      this.updateSettings(ev, update),
    );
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

  /** The press shape of a dial press (#269), from the dial surface, which classifies the release. */
  dialPressShape(ev: IDeckDialDownEvent<S>): PressShape {
    return this.dialSurface.pressShape(ev.action, this.parseSettings(ev.payload.settings).dial);
  }

  /** The press shape of a touch on the strip (#269), from the dial surface. */
  touchPressShape(ev: IDeckTouchTapEvent<S>): PressShape {
    const { dial } = this.parseSettings(ev.payload.settings);

    return this.dialSurface.touchShape(ev.action, dial, ev.payload.hold === true);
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

  /**
   * The context's settings after the lifecycle writes (#1794): the newest
   * settings the plugin holds, the delivered ones with the stamp, a migration
   * and the seeds written onto them, never the event's own payload, which lacks
   * those writes; the payload only for a context with no record.
   */
  private recordSettings(ev: IDeckWillAppearEvent<S> | IDeckDidReceiveSettingsEvent<S>): S {
    return this.parseSettings(this.getContextSettings(ev.action.id) ?? ev.payload.settings);
  }

  private parseSettings(settings: unknown): S {
    return this.its.parse(settings, debugDroppedFields(this.logger));
  }

  /** Asks the sim for one press's worth of `intent`. */
  private async send(intent: PlainIntent, contextId: string): Promise<void> {
    await this.sendIntent(intent, { origin: { contextId } });
  }
}
