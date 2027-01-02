import {
  ConnectionStateAwareAction,
  type FirstAppearanceFields,
  type IDeckDialDownEvent,
  type IDeckKeyDownEvent,
  type IDeckWillAppearEvent,
  migrateLegacyActionToMode,
  migrationUpdate,
  type SimKeyView,
} from "@iracedeck/deck-core";
import { getCommands } from "@iracedeck/deck-iracing";
import type { CommandOrigin, PitState } from "@iracedeck/sim-contract";

import { debugDroppedFields } from "../../shared/keep-valid-settings.js";
import {
  buildTireToggleMacro,
  coerceTireRequest,
  doCurrentTiresMatch,
  requestedTires,
  sameTireSet,
} from "./tire-request.js";
import { TIRE_SERVICE_COMMANDS } from "./tire-service-commands.js";
import { drawTireServiceKey, showTireServiceKey, type TireServiceShown } from "./tire-service-key.js";
import {
  migrateTireSettings,
  resolveToggleMode,
  tireDefaultsSeed,
  type TireServiceSettings,
  tireToggleModeFields,
} from "./tire-service-settings.js";

/**
 * Tire Service
 * Manages tire pit service: toggle tire changes, change compound, or clear tire selections.
 * Toggle mode: dynamic icon shows car with tire colors based on what the next stop changes now.
 * Green = will be changed, Red = configured but not active, Black = not configured.
 * The configured set is expanded to the car's tire-change granularity (a side, or
 * all four) before the macro is sent and the icon is drawn (#954).
 */
export const TIRE_SERVICE_UUID = "com.iracedeck.sd.core.tire-service" as const;

export class TireService extends ConnectionStateAwareAction<TireServiceSettings> {
  protected override readonly keyView: SimKeyView = {
    readSettings: (stored) => this.parseSettings(stored),
    needs: ({ mode }) => TIRE_SERVICE_COMMANDS[mode],
    view: showTireServiceKey,
    draw: drawTireServiceKey,
  } satisfies SimKeyView<TireServiceSettings, TireServiceShown>;

  /**
   * An unstamped key's `toggleMode` default, in the `addedWithVersion`
   * stamp's own write (#1928, {@link tireToggleModeFields}).
   */
  protected override firstAppearanceUpdate(
    ev: IDeckWillAppearEvent<TireServiceSettings>,
  ): FirstAppearanceFields | undefined {
    return tireToggleModeFields(ev.payload.settings);
  }

  override async onWillAppear(ev: IDeckWillAppearEvent<TireServiceSettings>): Promise<void> {
    await super.onWillAppear(ev);

    // The action -> mode rename for a legacy key, then the defaults the PI
    // shows, each decided on the delivered settings and written onto the
    // newest record (#1794): the rename as a migration, the defaults as a seed
    // held for the appearance. An unstamped key's `toggleMode` went in the
    // stamp's write (firstAppearanceUpdate).
    const migration = migrationUpdate(ev.payload.settings, migrateLegacyActionToMode);

    if (migration) await this.updateSettings(ev, migration);

    const seed = tireDefaultsSeed(ev.payload.settings);

    if (seed) await this.seedSettings(ev, seed.update, { fills: seed.fills });
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<TireServiceSettings>): Promise<void> {
    this.logger.info("Key down received");
    await this.press(ev);
  }

  override async onDialDown(ev: IDeckDialDownEvent<TireServiceSettings>): Promise<void> {
    this.logger.info("Dial down received");
    await this.press(ev);
  }

  private parseSettings(settings: unknown): TireServiceSettings {
    return migrateTireSettings(settings, debugDroppedFields(this.logger));
  }

  private async press({
    action,
    payload,
  }: IDeckKeyDownEvent<TireServiceSettings> | IDeckDialDownEvent<TireServiceSettings>): Promise<void> {
    const pit = this.simState()?.pit;

    if (!pit) {
      this.logger.info("No sim to ask for tires");

      return;
    }

    const settings = this.parseSettings(payload.settings);
    const origin: CommandOrigin = { contextId: action.id };

    switch (settings.mode) {
      case "change-all-tires":
        return this.sendMacro("#t");
      case "clear-tires":
        await this.sendIntent("pit.clearTires", { origin });

        return;
      case "change-compound":
        return this.requestNextCompound(pit, origin);
      case "toggle-tires":
        return this.toggleTires(settings, pit, origin);
    }
  }

  /** The compound after the one asked for now, and the first after the last. */
  private async requestNextCompound({ tireCompound, tireCompounds }: PitState, origin: CommandOrigin): Promise<void> {
    const current = tireCompound === null ? -1 : tireCompounds.indexOf(tireCompound);
    const value = tireCompounds[(current + 1) % tireCompounds.length];

    if (value === undefined) {
      this.logger.warn("The sim names no tires for this car");

      return;
    }

    await this.sendIntent("pit.setTireCompound", { origin, value });
  }

  private async toggleTires(settings: TireServiceSettings, pit: PitState, origin: CommandOrigin): Promise<void> {
    const granularity = pit.tireChangeGranularity;
    // The request expanded to what the car can change (#954); the macro AND
    // the select-mode match check both use it, so a coarse car's key doesn't
    // clear and re-send on every press.
    const tires = coerceTireRequest(settings.tires, granularity);
    const macro = buildTireToggleMacro({ tires });

    if (!macro) {
      this.logger.warn("No tires configured");

      return;
    }

    if (!sameTireSet(settings.tires, tires)) {
      this.logger.info("Tire request expanded to the car's tire-change granularity");
      this.logger.debug(
        `Tire request expanded (granularity=${granularity}): requested [${settings.tires.join(",")}] -> sent [${tires.join(",")}]`,
      );
    }

    if (resolveToggleMode(settings) === "select" && !doCurrentTiresMatch({ tires }, requestedTires(pit))) {
      this.logger.debug("Current tires don't match configured — clearing first");

      if ((await this.sendIntent("pit.clearTires", { origin })) === "not-sent") {
        this.logger.warn("Failed to clear tire selection before applying configured set");

        return;
      }
    }

    await this.sendMacro(macro);
  }

  /** The pit macros are iRacing's own, typed into its chat. */
  private async sendMacro(macro: string): Promise<void> {
    this.logger.debug(`Sending pit macro: ${macro}`);

    if (await getCommands().chat.sendMessage(macro)) this.logger.info("Pit macro sent");
    else this.logger.warn("Failed to send pit macro");
  }
}
