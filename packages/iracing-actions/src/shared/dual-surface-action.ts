/**
 * The base of an action with a key and a dial, on the neutral contract (#2146):
 * hands every event of a dial to its surface, on the settings the plugin holds
 * after the writes an appearance makes, and sends what either asks for. What
 * the two show is the action's `keyView` and `dialView`. It knows no sim.
 */
import {
  ConnectionStateAwareAction,
  type IDeckDialDownEvent,
  type IDeckDialRotateEvent,
  type IDeckDialUpEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckTouchTapEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  migrationUpdate,
  type PressShape,
  type SettingsMigration,
} from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import type { PlainSteppedIntent } from "@iracedeck/sim-contract";

import type { CommandDialHost, CommandDialSettings, CommandDialSurface } from "./command-dial-surface.js";
import { debugDroppedFields } from "./keep-valid-settings.js";
import { legacyDialSettingSeed } from "./legacy-dial-seed.js";
import type { Press } from "./press.js";
import { tapTimes } from "./tap-times.js";

/**
 * How long a held key of iRacing's own lasts at least, as long as a tap: a
 * finger can be quicker, and the step would then be smaller (#2097). An intent
 * has it on its route.
 */
const MIN_HOLD_MS = 100;

/** What every action with a key and a dial stores. */
export interface DualSurfaceSettings {
  readonly dial: CommandDialSettings;
}

/** How one action reads what is stored for it. */
export interface StoredSettings<S> {
  /** Parses stored settings, keeping every valid field when one is invalid (#1863). */
  readonly parse: (raw: unknown, onDropped?: (paths: readonly string[]) => void) => S;
  /** Rewrites settings an older version stored, once per appearance. */
  readonly migrate?: SettingsMigration;
  /** The settings with those of a dial placed before dials had their own carried over, or `null` for none to carry. */
  readonly seedDial?: (delivered: unknown) => Record<string, unknown> | null;
}

/** An event that brings a context's settings. */
export type SettingsEvent<S> = IDeckWillAppearEvent<S> | IDeckDidReceiveSettingsEvent<S>;

export abstract class DualSurfaceAction<
  S extends DualSurfaceSettings,
  Preview = never,
> extends ConnectionStateAwareAction<S> {
  /** The dial half of the action; every event of a dial goes to it. */
  protected abstract readonly dialSurface: CommandDialSurface<S["dial"], Preview>;

  protected constructor(
    private readonly stored: StoredSettings<S>,
    logger?: ILogger,
  ) {
    super(logger);
  }

  override async onWillAppear(ev: IDeckWillAppearEvent<S>): Promise<void> {
    await super.onWillAppear(ev);
    await this.migrate(ev);

    if (!ev.action.isDial()) return;

    const { migrate, seedDial } = this.stored;

    if (seedDial) {
      // Decided on what the host delivered, migrated, so that it seeds a current mode.
      const delivered = migrate ? migrate(ev.payload.settings).migrated : ev.payload.settings;
      const seed = legacyDialSettingSeed(seedDial(delivered));

      if (seed) await this.seedSettings(ev, seed);
    }

    await this.dialSurface.willAppear(ev.action, this.recordDialSettings(ev));
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<S>): Promise<void> {
    this.dialSurface.willDisappear(ev.action.id);
    await super.onWillDisappear(ev);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<S>): Promise<void> {
    await super.onDidReceiveSettings(ev);

    // The record, after `super` re-ran any parked write and re-offered the held seeds (#1794, #1929).
    if (ev.action.isDial()) await this.dialSurface.didReceiveSettings(ev.action, this.recordDialSettings(ev));
  }

  override async onDialRotate(ev: IDeckDialRotateEvent<S>): Promise<void> {
    const dial = this.parseDialSettings(ev.payload.settings, ev.action.id);

    await this.dialSurface.rotate(ev.action, dial, ev.payload.ticks, ev.payload.pressed === true);
  }

  override async onDialDown(ev: IDeckDialDownEvent<S>): Promise<void> {
    this.dialSurface.down(ev.action, this.parseDialSettings(ev.payload.settings, ev.action.id));
  }

  override async onDialUp(ev: IDeckDialUpEvent<S>): Promise<void> {
    await this.dialSurface.up(ev.action.id, (update) => this.updateSettings(ev, update));
  }

  override async onTouchTap(ev: IDeckTouchTapEvent<S>): Promise<void> {
    const dial = this.parseDialSettings(ev.payload.settings, ev.action.id);

    await this.dialSurface.touchTap(ev.action, dial, ev.payload.hold === true, (update) =>
      this.updateSettings(ev, update),
    );
  }

  /** The press shape of a dial press (#269), from the dial surface, which classifies the release. */
  dialPressShape(ev: IDeckDialDownEvent<S>): PressShape {
    return this.dialSurface.pressShape(ev.action, this.parseDialSettings(ev.payload.settings, ev.action.id));
  }

  /** The press shape of a touch on the strip (#269), from the dial surface. */
  touchPressShape(ev: IDeckTouchTapEvent<S>): PressShape {
    const dial = this.parseDialSettings(ev.payload.settings, ev.action.id);

    return this.dialSurface.touchShape(ev.action, dial, ev.payload.hold === true);
  }

  /** What a dial surface needs from its action. */
  protected dialHost(): CommandDialHost<Preview> {
    return {
      logger: this.logger,
      setDialNameCard: (action, image) => this.setDialNameCard(action, image),
      send: (press, contextId, steps) => this.sendPress(press, contextId, { steps }),
      setPreview: (contextId, preview) => this.setViewLocal(contextId, preview),
    };
  }

  /** Sends what one press or turn asks for. Whether any of it went out. */
  protected async sendPress(
    press: Press,
    contextId: string,
    {
      steps = 1,
      isRepeat,
      isHeld = false,
    }: { readonly steps?: number; readonly isRepeat?: boolean; readonly isHeld?: boolean } = {},
  ): Promise<boolean> {
    if ("binding" in press && isHeld) return this.holdBinding(contextId, press.binding, MIN_HOLD_MS);

    if ("binding" in press) return tapTimes(steps, () => this.tapBinding(press.binding));

    const origin = isRepeat ? { contextId, isRepeat } : { contextId };

    // The end of the press lets it go again: the plugin sees to that for every action.
    if (isHeld) return (await this.sendIntent(press.intent, { origin, press: "hold" })) === "sent";

    if (steps === 1) return (await this.sendIntent(press.intent, { origin })) === "sent";

    // Only a turn takes several steps, and the commands of a turn are steps.
    return (await this.sendIntent(press.intent as PlainSteppedIntent, { origin, steps })) === "sent";
  }

  /** Rewrites what an older version stored, onto the newest settings. */
  protected async migrate(ev: SettingsEvent<S>): Promise<void> {
    const { migrate } = this.stored;
    const migration = migrate && migrationUpdate(ev.payload.settings, migrate);

    if (migration) await this.updateSettings(ev, migration);
  }

  protected parseSettings(settings: unknown): S {
    return this.stored.parse(settings, debugDroppedFields(this.logger));
  }

  /** A dial's own settings. An action whose dials remember something its settings may lack puts it in here. */
  protected parseDialSettings(settings: unknown, _contextId: string): S["dial"] {
    return this.parseSettings(settings).dial;
  }

  /**
   * The context's settings after the lifecycle writes (#1794): the newest
   * settings the plugin holds, the delivered ones with the stamp, a migration
   * and the seeds written onto them, never the event's own payload, which lacks
   * those writes; the payload only for a context with no record.
   */
  protected recordSettings(ev: SettingsEvent<S>): unknown {
    return this.getContextSettings(ev.action.id) ?? ev.payload.settings;
  }

  private recordDialSettings(ev: SettingsEvent<S>): S["dial"] {
    return this.parseDialSettings(this.recordSettings(ev), ev.action.id);
  }
}
