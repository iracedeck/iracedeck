/**
 * Camera Controls: the camera and the car it is on, live and in a replay, from
 * keys and a dial (#803). They ask the sim for intents and draw from the
 * neutral state (#714): `camera-controls-commands.ts`, `camera-controls-key.ts`
 * and `camera-dial-view.ts`. Kept here is what is not a command: Auto Group,
 * which goes on without its key, the Mode a dial remembers, and the device's
 * list of selector profiles.
 */
import {
  type EffectiveSettingsValues,
  type FirstAppearanceFields,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  type SimDialView,
  type SimKeyView,
} from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import type { SendOptionsFor, SimIntent } from "@iracedeck/sim-contract";

import { DualSurfaceAction, type SettingsEvent } from "../../shared/dual-surface-action.js";
import { pressFocusSelectCar } from "../../shared/focus-select-car.js";
import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { type Press, pressOf } from "../../shared/press.js";
import { selectorGridProfilesUpdate } from "../../shared/profile-entries.js";
import { autoGroupNames, type AutoGroupPick } from "./auto-group-pick.js";
import {
  isAutoGroupOwner,
  onAutoGroupChange,
  stopAutoGroup,
  toggleAutoGroup,
  updateAutoGroupSettings,
} from "./auto-group.js";
import { type CameraKeyLocal, type CameraKeyShown, drawKey, keyNeeds, showKey } from "./camera-controls-key.js";
import { CameraControlsSettings, changeCameraGroupName, getEnabledGroupNames } from "./camera-controls-settings.js";
import type { DialSettings } from "./camera-dial-settings.js";
import {
  type CameraDialHold,
  type CameraDialHost,
  CameraDialSurface,
  dialOffersAutoGroup,
} from "./camera-dial-surface.js";
import { type CameraDialLocal, type CameraDialShown, cameraDialView } from "./camera-dial-view.js";
import { DialModeMemory } from "./dial-mode-memory.js";
import { migrateFocusOnExitingToMostExciting } from "./migrate-focus-on-exiting.js";
import { setCameraState } from "./set-camera-state.js";

/** The UUID from before the action had its name; a stored key is found by it. */
export const CAMERA_FOCUS_UUID = "com.iracedeck.sd.core.camera-focus" as const;

export const CAMERA_CONTROLS_UUID = CAMERA_FOCUS_UUID;

/** What goes with an intent: the groups to step among, and what a key is set to switch to. */
function valueOf(intent: SimIntent, settings: CameraControlsSettings): unknown {
  switch (intent) {
    case "camera.group":
      return changeCameraGroupName(settings);
    case "camera.nextGroup":
    case "camera.previousGroup":
      return getEnabledGroupNames(settings.cameraGroupSubset);
    case "camera.position":
      return settings.position;
    case "camera.carNumber":
      return settings.carNumber;
    default:
      return undefined;
  }
}

/** A dial has no groups of its own to step among: it takes the ones every dial shares. */
const dialValueOf = (intent: SimIntent): unknown =>
  intent === "camera.nextGroup" || intent === "camera.previousGroup" ? getEnabledGroupNames(undefined) : undefined;

const parseCameraControlsSettings = (
  raw: unknown,
  onDropped?: (paths: readonly string[]) => void,
): CameraControlsSettings =>
  parseKeepingValidFields(CameraControlsSettings, migrateFocusOnExitingToMostExciting(raw).migrated, onDropped);

export class CameraControls extends DualSurfaceAction<CameraControlsSettings, CameraDialHold> {
  private readonly dialModes = new DialModeMemory();

  protected override readonly dialSurface = new CameraDialSurface(this.dialHost());

  protected override readonly keyView: SimKeyView = {
    readSettings: (stored) => this.parseSettings(stored),
    startingLocal: (contextId) => this.keyLocal(contextId),
    needs: keyNeeds,
    view: showKey,
    draw: drawKey,
  } satisfies SimKeyView<CameraControlsSettings, CameraKeyShown, CameraKeyLocal>;

  protected override readonly dialView: SimDialView = {
    readSettings: (stored, contextId) => this.parseDialSettings(stored, contextId),
    startingLocal: (contextId) => this.dialLocal(contextId),
    ...cameraDialView,
  } satisfies SimDialView<DialSettings, CameraDialShown, CameraDialLocal>;

  /** The keys and dials on screen, all of which may show whether they run Auto Group. */
  private readonly onScreen = new Map<string, "key" | "dial">();

  /** Which key or dial runs Auto Group is the plugin's, not this instance's: every one hears of a change. */
  private readonly endAutoGroupChanges = onAutoGroupChange(() => {
    for (const [contextId, kind] of this.onScreen) {
      this.setViewLocal(contextId, kind === "key" ? this.keyLocal(contextId) : this.dialLocal(contextId));
    }
  });

  constructor(logger?: ILogger) {
    super({ parse: parseCameraControlsSettings, migrate: migrateFocusOnExitingToMostExciting }, logger);
  }

  /**
   * @internal Exported for testing
   *
   * Ends this instance's part in Auto Group. In the plugin it lives as long as the plugin does.
   */
  _dispose(): void {
    this.endAutoGroupChanges();
  }

  override async onWillAppear(ev: IDeckWillAppearEvent<CameraControlsSettings>): Promise<void> {
    const isDial = ev.action.isDial();

    this.onScreen.set(ev.action.id, isDial ? "dial" : "key");

    if (isDial) this.dialModes.appear(ev.action.id, ev.payload.settings);

    await super.onWillAppear(ev);

    // Last, once the dial's Mode is settled: a settings page left open is told the one it uses (#1864).
    if (isDial) await this.publishEffectiveSettings(ev);
    else await this.pushDeviceProfiles(ev);
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<CameraControlsSettings>): Promise<void> {
    await super.onWillDisappear(ev);
    this.onScreen.delete(ev.action.id);
    this.dialModes.forget(ev.action.id);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<CameraControlsSettings>): Promise<void> {
    const isDial = ev.action.isDial();

    if (isDial) this.dialModes.receive(ev.action.id, ev.payload.settings);

    await super.onDidReceiveSettings(ev);

    if (!isDial) await this.migrate(ev);

    this.followAutoGroupSettings(ev);

    if (isDial) await this.publishEffectiveSettings(ev);
    else await this.pushDeviceProfiles(ev);
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<CameraControlsSettings>): Promise<void> {
    this.logger.info("Key down received");
    const settings = this.parseSettings(ev.payload.settings);
    const { id } = ev.action;

    switch (settings.target) {
      case "focus-select-car":
        // The press Replay Control's key makes too (#1806): it switches the device's profile and asks the sim for nothing.
        await pressFocusSelectCar(ev.action, settings.focusSelectorProfile, this.logger);

        return;
      case "auto-group":
        this.toggleAutoGroupFor(id, settings);

        return;
      case "set-camera-state":
        setCameraState(settings.cameraState, this.logger);

        return;
      default: {
        const press = pressOf(keyNeeds(settings), settings);

        if (press && "intent" in press) await this.ask(press.intent, valueOf(press.intent, settings), id);
      }
    }
  }

  /** What a settings page can't tell from the stored settings (#1864): the Mode the dial rotates by. */
  protected override effectiveSettings(contextId: string): EffectiveSettingsValues {
    return this.dialModes.has(contextId)
      ? { "dial.mode": this.dialModes.read(contextId, this.getContextSettings(contextId)) }
      : {};
  }

  /**
   * An unstamped dial's Mode goes in the stamp's own write (#1840). `dial.mode`
   * may be stored empty, which every reader takes for none, so the write may
   * fill it.
   */
  protected override firstAppearanceUpdate(
    ev: IDeckWillAppearEvent<CameraControlsSettings>,
  ): FirstAppearanceFields | undefined {
    if (!ev.action.isDial()) return undefined;

    return { update: this.dialModes.stampUpdate(ev.action.id, ev.payload.settings), fills: ["dial.mode"] };
  }

  /** A key's old mode is rewritten; a dial that stores no Mode gets the one it has resolved to (#1806). */
  protected override async migrate(ev: SettingsEvent<CameraControlsSettings>): Promise<void> {
    if (!ev.action.isDial()) return super.migrate(ev);

    const update = this.dialModes.appearanceUpdate(ev.action.id);

    if (update) await this.updateSettings(ev, update);
  }

  /**
   * The Mode is put over the parse rather than read from it: a gesture this
   * build doesn't know resets the whole dial in the parse, and must not turn it
   * to another Mode.
   */
  protected override parseDialSettings(settings: unknown, contextId: string): DialSettings {
    return { ...super.parseDialSettings(settings, contextId), mode: this.dialModes.read(contextId, settings) };
  }

  protected override dialHost(): CameraDialHost {
    return {
      ...super.dialHost(),
      send: (press, contextId, steps) => this.sendFromDial(press, contextId, steps),
      setPreview: (contextId) => this.setViewLocal(contextId, this.dialLocal(contextId)),
      toggleAutoGroup: (contextId, dial) => this.toggleAutoGroupFor(contextId, dial),
    };
  }

  private keyLocal(contextId: string): CameraKeyLocal {
    return { runsAutoGroup: isAutoGroupOwner(contextId) };
  }

  private dialLocal(contextId: string): CameraDialLocal {
    return { isHeld: this.dialSurface.isPreviewing(contextId), runsAutoGroup: isAutoGroupOwner(contextId) };
  }

  private async sendFromDial(press: Press, contextId: string, steps?: number): Promise<void> {
    if (!("intent" in press)) return;

    await this.ask(press.intent, dialValueOf(press.intent), contextId, {
      isDial: true,
      ...(steps !== undefined && { isRepeat: true, steps }),
    });
  }

  /** Asks for a switch of the camera, which can have to wait behind a jump: by then the key or dial may be on no screen. */
  private async ask(
    intent: SimIntent,
    value: unknown,
    contextId: string,
    { steps, ...origin }: { readonly isDial?: boolean; readonly isRepeat?: boolean; readonly steps?: number } = {},
  ): Promise<void> {
    // The types of `sendIntent` go by a single intent, and this is one way of asking for any of them.
    await this.sendIntent(intent, {
      origin: { contextId, ...origin },
      isStillWanted: () => this.getContextSettings(contextId) !== undefined,
      ...(value !== undefined && { value }),
      ...(steps !== undefined && { steps }),
    } as unknown as SendOptionsFor<SimIntent>);
  }

  /** Auto Group's press (#1656): off for the key or dial that runs it, and otherwise on with its own list. */
  private toggleAutoGroupFor(
    owner: string,
    {
      autoGroupSubset,
      autoGroupPick,
    }: { readonly autoGroupSubset?: string | Record<string, unknown>; readonly autoGroupPick: AutoGroupPick },
  ): void {
    try {
      toggleAutoGroup({ owner, names: autoGroupNames(autoGroupSubset), pick: autoGroupPick, logger: this.logger });
    } catch (err) {
      this.logger.warn(`Auto group could not start: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * New settings of the key or dial that runs Auto Group apply at once. One
   * that no longer offers it could never stop it, so that stops it.
   */
  private followAutoGroupSettings(ev: SettingsEvent<CameraControlsSettings>): void {
    const { id } = ev.action;

    if (!isAutoGroupOwner(id)) return;

    const record = this.recordSettings(ev);
    const isDial = ev.action.isDial();
    const settings = this.parseSettings(record);
    const offered = isDial ? settings.dial : settings;
    const isOffered = isDial ? dialOffersAutoGroup(settings.dial) : settings.target === "auto-group";

    if (isOffered) {
      updateAutoGroupSettings(id, autoGroupNames(offered.autoGroupSubset), offered.autoGroupPick);

      return;
    }

    this.logger.info(`Auto group stopped: its ${isDial ? "dial" : "key"} no longer offers it`);
    stopAutoGroup();
  }

  /**
   * Lists the device's selector grids for the pick-from-grid mode's dropdown
   * (#790), as Replay Control does (#1806), only while the newest settings are
   * in that mode.
   */
  private async pushDeviceProfiles(ev: SettingsEvent<CameraControlsSettings>): Promise<void> {
    await this.updateSettings(
      ev,
      selectorGridProfilesUpdate(
        ev.action.deviceType,
        (current) => this.parseSettings(current).target === "focus-select-car",
      ),
    );
  }
}

// Backward-compatible alias
export { CameraControls as CameraFocus };
