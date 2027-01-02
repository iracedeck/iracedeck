/**
 * Race Admin Action
 *
 * Sends iRacing session admin chat commands from the Stream Deck.
 * Single action with 28 modes organized via optgroups: 27 admin chat commands
 * plus a car selector (select-car, #732) that picks the shared admin target.
 */
// ── Icon Imports ────────────────────────────────────────────────
import {
  assembleIcon,
  CommonSettings,
  type FirstAppearanceFields,
  getClipboard,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  getKeyboard,
  getSimCommander,
  type IDeckActionContext,
  type IDeckDialDownEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  type KeyLook,
  migrationUpdate,
  requestProfileSwitch,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveProfileNameForDevice,
  resolveTitleSettings,
  type SimKeyView,
  waitForQueuedKeys,
} from "@iracedeck/deck-core";
import { getCommands, SimIRacingAction } from "@iracedeck/deck-iracing";
import advanceSessionIconSvg from "@iracedeck/icons/race-admin/advance-session.svg";
import blackFlagIconSvg from "@iracedeck/icons/race-admin/black-flag.svg";
import clearAllIconSvg from "@iracedeck/icons/race-admin/clear-all.svg";
import clearPenaltiesIconSvg from "@iracedeck/icons/race-admin/clear-penalties.svg";
import disableChatAllIconSvg from "@iracedeck/icons/race-admin/disable-chat-all.svg";
import disableChatDriverIconSvg from "@iracedeck/icons/race-admin/disable-chat-driver.svg";
import doubleFileRestartIconSvg from "@iracedeck/icons/race-admin/double-file-restart.svg";
import dqDriverIconSvg from "@iracedeck/icons/race-admin/dq-driver.svg";
import enableChatAllIconSvg from "@iracedeck/icons/race-admin/enable-chat-all.svg";
import enableChatDriverIconSvg from "@iracedeck/icons/race-admin/enable-chat-driver.svg";
import eolIconSvg from "@iracedeck/icons/race-admin/eol.svg";
import grantAdminIconSvg from "@iracedeck/icons/race-admin/grant-admin.svg";
import gridSetIconSvg from "@iracedeck/icons/race-admin/grid-set.svg";
import gridStartIconSvg from "@iracedeck/icons/race-admin/grid-start.svg";
import messageAllIconSvg from "@iracedeck/icons/race-admin/message-all.svg";
import paceLapsIconSvg from "@iracedeck/icons/race-admin/pace-laps.svg";
import pitCloseIconSvg from "@iracedeck/icons/race-admin/pit-close.svg";
import pitOpenIconSvg from "@iracedeck/icons/race-admin/pit-open.svg";
import rcMessageIconSvg from "@iracedeck/icons/race-admin/rc-message.svg";
import removeDriverIconSvg from "@iracedeck/icons/race-admin/remove-driver.svg";
import revokeAdminIconSvg from "@iracedeck/icons/race-admin/revoke-admin.svg";
import showDqsDriverIconSvg from "@iracedeck/icons/race-admin/show-dqs-driver.svg";
import showDqsFieldIconSvg from "@iracedeck/icons/race-admin/show-dqs-field.svg";
import singleFileRestartIconSvg from "@iracedeck/icons/race-admin/single-file-restart.svg";
import trackStateIconSvg from "@iracedeck/icons/race-admin/track-state.svg";
import waveAroundIconSvg from "@iracedeck/icons/race-admin/wave-around.svg";
import yellowIconSvg from "@iracedeck/icons/race-admin/yellow.svg";
import { classifyCarNumberTarget, getPlayerCarNumberFromSessionInfo } from "@iracedeck/iracing-sdk";
import { getGlobalColors, getGlobalSettings, updateGlobalSettings } from "@iracedeck/settings";
import type { SessionEntry, SimState } from "@iracedeck/sim-contract";
import z from "zod";

import { confirmSelectIntent, getSelectIntent, onSelectIntentChange } from "../../shared/car-select-intent.js";
import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { availableProfilesForDevice, deviceProfilesUpdate } from "../../shared/profile-entries.js";
import { migrateUseViewedCarToDriverTarget, unstampedLegacyDriverTargetFields } from "./migrate-use-viewed-car.js";
import { buildAdminCommand, buildAdminCommandPrefix, resolveDriverTarget } from "./race-admin-commands.js";
import { RACE_ADMIN_MODE_META, RACE_ADMIN_MODES, type RaceAdminMode } from "./race-admin-modes.js";
import {
  DEFAULT_SELECTOR_TARGET_PROFILE,
  generateSelectorSvg,
  LEGACY_SELECTED_CAR_KEY,
  parseSelectorPage,
  resolveSelectedCar,
  resolveSlotCar,
  SELECTED_CAR_KEY,
  type SelectorDisplayCar,
} from "./race-admin-selector.js";
import { type SelectorKey, SelectorSlots } from "./selector-slots.js";

/**
 * How long the select-car keys wait before they are looked at again after one
 * came or went. A page's keys come and go in a burst, each moving the slots of
 * those after it.
 *
 * @internal Exported for testing
 */
export const SELECTOR_REFRESH_MS = 100;

// ── Settings Schema ─────────────────────────────────────────────

/**
 * @internal Exported for the usage catalog (#1814)
 *
 * The schema a context's stored settings parse through; `usage-catalog.ts`
 * hands it to usage data, which reports its leaves by the type rule.
 */
export const RaceAdminSettings = CommonSettings.extend({
  mode: z.enum(RACE_ADMIN_MODES).default("yellow"),
  driverTarget: z.enum(["viewed-car", "specific", "type-in-chat", "selected-car"]).default("type-in-chat"),
  carNumber: z.string().default(""),
  message: z.string().default(""),
  penaltyType: z.enum(["time", "laps", "drivethrough"]).default("time"),
  penaltyValue: z.string().default("30"),
  paceLapsOperation: z.enum(["+", "-", "="]).default("+"),
  paceLapsValue: z.string().default("1"),
  gridSetMinutes: z.string().default("5"),
  trackStatePercent: z.string().default("50"),
  // Car selector (select-car mode, #732). Which page of the selector this button
  // is on (0-based); the field slot is derived from the grid position + page.
  // Stored as a string like every other numeric textfield here — a coercing
  // number schema would fail the WHOLE settings parse on stray non-digit input
  // and silently reset the button to the default "yellow" mode.
  selectorPage: z.string().default("0"),
  // Bundled profile to switch to after a car is picked ("" = the default).
  // May hold a device-suffixed manifest name, a legacy pre-#753 unsuffixed
  // name, or a name suffixed for another device — resolved at press time.
  selectorTargetProfile: z.string().default(DEFAULT_SELECTOR_TARGET_PROFILE),
  /**
   * Runtime-populated list of profiles available for this button's device,
   * pushed for the Target Profile PI dropdown as `{ name, label }` entries
   * (manifest name + clean display label, #753). Plain strings are the legacy
   * pre-#753 shape, tolerated so old persisted settings still parse. Not
   * user-editable.
   */
  _deviceProfiles: z.array(z.union([z.string(), z.object({ name: z.string(), label: z.string() })])).optional(),
});

type RaceAdminSettings = z.infer<typeof RaceAdminSettings>;

/**
 * Static per-mode icons. The `select-car` mode renders a dynamic big-number
 * icon (see `generateSelectorSvg`) instead, so it is excluded here.
 *
 * @internal Exported for testing
 */
export const RACE_ADMIN_ICONS: Record<Exclude<RaceAdminMode, "select-car">, string> = {
  yellow: yellowIconSvg,
  "black-flag": blackFlagIconSvg,
  "dq-driver": dqDriverIconSvg,
  "show-dqs-field": showDqsFieldIconSvg,
  "show-dqs-driver": showDqsDriverIconSvg,
  "clear-penalties": clearPenaltiesIconSvg,
  "clear-all": clearAllIconSvg,
  "wave-around": waveAroundIconSvg,
  eol: eolIconSvg,
  "pit-close": pitCloseIconSvg,
  "pit-open": pitOpenIconSvg,
  "pace-laps": paceLapsIconSvg,
  "single-file-restart": singleFileRestartIconSvg,
  "double-file-restart": doubleFileRestartIconSvg,
  "advance-session": advanceSessionIconSvg,
  "grid-set": gridSetIconSvg,
  "grid-start": gridStartIconSvg,
  "track-state": trackStateIconSvg,
  "grant-admin": grantAdminIconSvg,
  "revoke-admin": revokeAdminIconSvg,
  "remove-driver": removeDriverIconSvg,
  "enable-chat-all": enableChatAllIconSvg,
  "enable-chat-driver": enableChatDriverIconSvg,
  "disable-chat-all": disableChatAllIconSvg,
  "disable-chat-driver": disableChatDriverIconSvg,
  "message-all": messageAllIconSvg,
  "rc-message": rcMessageIconSvg,
};

// ── Icon Generation ─────────────────────────────────────────────

/**
 * Penalty-aware default main label for the black-flag mode (#792). The penalty
 * preset is what tells black-flag keys apart on a page of them, so it's baked
 * into the default label — a static Title Text override would also replace the
 * dynamic car-number sub-label. Falls back to plain `BLACK` when the penalty
 * value is empty or not a number.
 */
function blackFlagMainLabel(settings: RaceAdminSettings): string {
  if (settings.penaltyType === "drivethrough") return "BLACK DT";

  const value = settings.penaltyValue?.trim();

  if (!value || !/^\d+(\.\d+)?$/.test(value)) return "BLACK";

  return settings.penaltyType === "laps" ? `BLACK ${value}L` : `BLACK ${value}S`;
}

/**
 * @internal Exported for testing
 */
export function generateRaceAdminSvg(
  mode: RaceAdminMode,
  settings: RaceAdminSettings,
  resolvedCar: SelectorDisplayCar | null = null,
  highlighted = false,
  look: Pick<KeyLook, "borderOverrides" | "colorOverrides" | "graphicOverrides" | "titleOverrides"> = settings,
): string {
  // The select-car mode renders a dynamic selector icon; the resolved car is
  // the one occupying this button's slot (null → blank black key).
  if (mode === "select-car") {
    return generateSelectorSvg(resolvedCar, look, highlighted);
  }

  const meta = RACE_ADMIN_MODE_META[mode];
  const iconSvg = RACE_ADMIN_ICONS[mode];

  // Build default title from meta labels (subLabel on top, mainLabel on bottom)
  let subLabel = meta.subLabel;

  // When a specific car number is configured, show it on the icon instead of the
  // generic subLabel. For the "viewed-car" and "type-in-chat" targets there's no
  // fixed number to display, so fall through to the default subLabel.
  if (meta.needsDriver && settings.driverTarget === "specific" && settings.carNumber?.trim()) {
    subLabel = `#${settings.carNumber.trim()}`;
  } else if (meta.needsDriver && settings.driverTarget === "selected-car") {
    // The shared admin target, resolved to the current session number.
    subLabel = resolvedCar ? `#${resolvedCar.carNumber}` : "NO CAR";
  }

  const mainLabel = mode === "black-flag" ? blackFlagMainLabel(settings) : meta.mainLabel;
  const defaultTitle = subLabel ? `${subLabel}\n${mainLabel}` : mainLabel;

  const colors = resolveIconColors(iconSvg, getGlobalColors(), look.colorOverrides);
  const title = resolveTitleSettings(iconSvg, getGlobalTitleSettings(), look.titleOverrides, defaultTitle);

  const border = resolveBorderSettings(iconSvg, getGlobalBorderSettings(), look.borderOverrides);

  const graphic = resolveGraphicSettings(getGlobalGraphicSettings(), look.graphicOverrides);

  return assembleIcon({ graphicSvg: iconSvg, colors, title, border, graphic });
}

// ── Action Class ────────────────────────────────────────────────

export const RACE_ADMIN_UUID = "com.iracedeck.sd.core.race-admin" as const;

/** What the action itself knows about a select-car key. */
interface SelectorLocal {
  /** The key's place in the field, `null` while that isn't known. */
  readonly slot: number | null;
  /** Whether a press puts the camera on the car. */
  readonly isFocusing: boolean;
}

/** What a key shows of the sim. */
interface Shown {
  /** The car in a select-car key's slot. */
  readonly car: SelectorDisplayCar | null;
  /** Whether the camera is on that car while a press would put it there (#790). */
  readonly isHighlighted: boolean;
  /** The cars the Selected Car target can name; `null` for every other key. */
  readonly entries: readonly Pick<SessionEntry, "id" | "number">[] | null;
}

const NOTHING_LIVE: Shown = { car: null, isHighlighted: false, entries: null };

/** Whether the key's command goes to the car picked last. */
function targetsSelectedCar({ mode, driverTarget }: RaceAdminSettings): boolean {
  return driverTarget === "selected-car" && RACE_ADMIN_MODE_META[mode].needsDriver;
}

/** The number of the car picked last, or `null` with none picked or once the session has another car there. */
function selectedCarNumber(entries: Parameters<typeof resolveSelectedCar>[1]): string | null {
  const settings = getGlobalSettings();

  return resolveSelectedCar(settings[SELECTED_CAR_KEY] ?? settings[LEGACY_SELECTED_CAR_KEY], entries);
}

export class RaceAdmin extends SimIRacingAction<RaceAdminSettings> {
  private readonly typeInChatInFlight = new Set<string>();
  private readonly slots = new SelectorSlots(() => this.refreshSelectorSoon());
  private selectorRefresh: ReturnType<typeof setTimeout> | undefined;
  private endIntentUpdates: (() => void) | undefined;
  /** The keys whose camera switch waits for a jump to land, to say so on the key if it fails then. */
  private readonly waitingFocus = new Map<string, IDeckActionContext>();
  private endProgress: (() => void) | undefined;

  protected override readonly keyView: SimKeyView = {
    readSettings: (stored: unknown) => this.parseSettings(stored),
    startingLocal: (contextId: string) => this.selectorLocal(contextId),
    view: (ird: SimState | null, settings: RaceAdminSettings, local: SelectorLocal | undefined): Shown => {
      if (settings.mode === "select-car") {
        const entry = resolveSlotCar(ird?.session.entries, local?.slot ?? null);

        return entry
          ? {
              car: { carNumber: entry.number, lastName: entry.lastName },
              isHighlighted: local?.isFocusing === true && ird?.camera.carNumber === entry.number,
              entries: null,
            }
          : NOTHING_LIVE;
      }

      if (!targetsSelectedCar(settings)) return NOTHING_LIVE;

      return { ...NOTHING_LIVE, entries: ird?.session.entries?.map(({ id, number }) => ({ id, number })) ?? [] };
    },
    draw: ({ car, isHighlighted, entries }: Shown, settings: RaceAdminSettings, look: KeyLook) => {
      const selected = entries && selectedCarNumber(entries);

      return generateRaceAdminSvg(
        settings.mode,
        settings,
        selected ? { carNumber: selected } : car,
        isHighlighted,
        look,
      );
    },
  } satisfies SimKeyView<RaceAdminSettings, Shown, SelectorLocal>;

  private parseSettings(raw: unknown): RaceAdminSettings {
    const { migrated } = migrateUseViewedCarToDriverTarget(raw);

    return parseKeepingValidFields(RaceAdminSettings, migrated, debugDroppedFields(this.logger));
  }

  /**
   * Persist the `useViewedCar` → `driverTarget` migration (#491), so the
   * legacy key is permanently dropped, through `migrationUpdate` (#1794):
   * whether it applies is decided on the settings this event delivered, and
   * the result is applied onto the context's newest record, so it keeps the
   * stamp, the profile-list write after it merges onto the migrated record,
   * and a newer change is never reverted. A failed write is warned by
   * `updateSettings` and never thrown: the runtime always reads through
   * `parseSettings`, which migrates too.
   *
   * Deciding on the delivered settings is what keeps a new key on the
   * `type-in-chat` default (#1817): the record already holds this
   * appearance's stamp, which a pre-#491 stamp rule must not read as legacy,
   * and the PI never stores a `driverTarget`.
   *
   * The one case the stamp cannot decide, a key made before the stamp
   * existed, is not a migration: its `viewed-car` backfill rides the stamp's
   * own write ({@link firstAppearanceUpdate}).
   */
  private async migrateSettings(
    ev: IDeckWillAppearEvent<RaceAdminSettings> | IDeckDidReceiveSettingsEvent<RaceAdminSettings>,
  ): Promise<void> {
    const update = migrationUpdate(ev.payload.settings, migrateUseViewedCarToDriverTarget);

    if (update) await this.updateSettings(ev, update);
  }

  // ── Lifecycle ───────────────────────────────────────────────

  /**
   * A key made before the stamp existed gets its `driverTarget: "viewed-car"`
   * backfill in the `addedWithVersion` stamp's own write (#1817, #1928,
   * {@link unstampedLegacyDriverTargetFields}): it is judged by the stamp, so
   * written apart it would be lost when the appearance ends during the
   * stamp's send, and the stamped key would read Type in Chat for good.
   */
  protected override firstAppearanceUpdate(
    ev: IDeckWillAppearEvent<RaceAdminSettings>,
  ): FirstAppearanceFields | undefined {
    return unstampedLegacyDriverTargetFields(ev.payload.settings);
  }

  override async onWillAppear(ev: IDeckWillAppearEvent<RaceAdminSettings>): Promise<void> {
    // A select-car key appearing is the evidence that a Focus Car switch
    // reached the grid: it confirms the device's pending focus intent (#1840).
    // Decided before any await, so a slow base appear cannot push it past the
    // intent's window. A settings change never confirms: that is a PI edit,
    // not a profile arriving.
    if (this.parseSettings(ev.payload.settings).mode === "select-car") {
      confirmSelectIntent(ev.action.deviceId);
    }

    // Before the view opens: the first image needs the key's slot.
    this.placeKey(ev);

    // The base's stamp write carries the unstamped-legacy backfill
    // (firstAppearanceUpdate); the rename is the only migration.
    await super.onWillAppear(ev);
    await this.migrateSettings(ev);
    await this.pushDeviceProfiles(ev);
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<RaceAdminSettings>): Promise<void> {
    this.slots.remove(ev.action.id);
    this.listenForIntents();
    this.typeInChatInFlight.delete(ev.action.id);
    this.stopWaiting(ev.action.id);
    await super.onWillDisappear(ev);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<RaceAdminSettings>): Promise<void> {
    this.placeKey(ev);
    await super.onDidReceiveSettings(ev);
    await this.migrateSettings(ev);
    await this.pushDeviceProfiles(ev);
  }

  // ── Key/Dial Handlers ───────────────────────────────────────

  override async onKeyDown(ev: IDeckKeyDownEvent<RaceAdminSettings>): Promise<void> {
    this.logger.info("Key down received");
    const settings = this.parseSettings(ev.payload.settings);

    // The car selector needs the key's grid coordinates, so it's handled from
    // the event rather than the coordinate-less executeMode path.
    if (settings.mode === "select-car") {
      await this.executeSelect(ev, settings);

      return;
    }

    await this.executeMode(ev.action, settings);
  }

  override async onDialDown(ev: IDeckDialDownEvent<RaceAdminSettings>): Promise<void> {
    this.logger.info("Dial down received");
    const settings = this.parseSettings(ev.payload.settings);
    await this.executeMode(ev.action, settings);
  }

  // ── Command Execution ───────────────────────────────────────

  private async executeMode(action: IDeckActionContext, settings: RaceAdminSettings): Promise<void> {
    const contextId = action.id;
    const { mode } = settings;

    // select-car is keypad-only (needs grid coordinates) and is handled in
    // onKeyDown; ignore it here (e.g. a dial press) — it has no chat command.
    if (mode === "select-car") return;

    const meta = RACE_ADMIN_MODE_META[mode];

    // "Type in chat" only applies to driver-targeted modes — for non-driver
    // modes a leftover `driverTarget: "type-in-chat"` setting is ignored and
    // the command is dispatched normally via the SDK.
    if (meta.needsDriver && settings.driverTarget === "type-in-chat") {
      await this.executeTypeInChat(contextId, mode);

      return;
    }

    const ird = this.simState();
    const viewed = ird?.camera.carNumber ?? null;
    const selected = selectedCarNumber(ird?.session.entries);

    // User-management commands (grant/revoke admin, per-driver chat, remove)
    // act on USERS; iRacing has been observed to apply them to the SENDER when
    // the target matches no user — revoking your own admin can end the session
    // (issue #747). Refuse AI/pace-car and not-in-session targets outright,
    // and refuse the sender's own car for modes that must never self-target
    // (revoke-admin — an easy slip with the viewed-car / selected-car targets).
    if (meta.needsDriver && (meta.targetsUser || meta.refusesSelfTarget)) {
      const target = resolveDriverTarget(settings, viewed, meta, selected);

      if (target) {
        const sessionInfo = this.sdkController.getSessionInfo();

        if (meta.targetsUser) {
          const targetClass = classifyCarNumberTarget(sessionInfo, target);

          if (targetClass !== "user") {
            const reason = targetClass === "ai" ? "an AI/pace car, not a user" : "not in the session";
            this.logger.warn(`Refusing ${mode}: target #${target} is ${reason}`);
            await action.showAlert?.();

            return;
          }
        }

        if (meta.refusesSelfTarget) {
          const ownNumber = getPlayerCarNumberFromSessionInfo(sessionInfo);

          if (ownNumber !== null && ownNumber === target.replace(/[^0-9]/g, "")) {
            this.logger.warn(`Refusing ${mode}: target #${target} is your own car`);
            await action.showAlert?.();

            return;
          }
        }
      }
    }

    const command = buildAdminCommand(mode, settings, viewed, this.sdkController, selected);

    if (!command) {
      this.logger.warn(`Could not build command for mode: ${mode}`);

      return;
    }

    const chat = getCommands().chat;
    const success = await chat.sendMessage(command);

    if (success) {
      this.logger.info("Admin command executed");
    } else {
      this.logger.warn("Failed to send admin command");
    }

    this.logger.debug(`Command: "${command}", result: ${success}`);
  }

  /**
   * "Type in chat" driver-target mode (issue #491).
   *
   * Writes the command prefix (e.g. `"!clear "` with trailing space) to the
   * OS clipboard, opens iRacing chat via the SDK, waits ~100ms for the input
   * box to focus, and sends Ctrl+V to paste. **Does NOT send Enter** — the
   * admin types the driver number themselves and submits manually.
   *
   * Re-entrancy: a per-context guard drops back-to-back fires while one is
   * still in flight, preventing the second fire from clobbering the clipboard
   * before the first paste lands.
   */
  private async executeTypeInChat(contextId: string, mode: RaceAdminMode): Promise<void> {
    if (this.typeInChatInFlight.has(contextId)) {
      this.logger.debug(`type-in-chat: dropping concurrent fire for ${contextId}`);

      return;
    }

    this.typeInChatInFlight.add(contextId);

    try {
      const prefix = buildAdminCommandPrefix(mode);

      if (!prefix) {
        this.logger.warn(`type-in-chat: no command prefix for mode: ${mode}`);

        return;
      }

      // A key still waiting its turn would be typed into the chat box (#1911).
      await waitForQueuedKeys();

      if (!getClipboard().setClipboardText(prefix)) {
        this.logger.warn(`type-in-chat: clipboard write failed, aborting (mode: ${mode})`);

        return;
      }

      const opened = getCommands().chat.beginChat();

      if (!opened) {
        this.logger.warn("type-in-chat: chat.beginChat() failed, aborting");

        return;
      }

      // Give iRacing a couple frames to actually focus the chat input box
      // before pasting. Without this, Ctrl+V lands on an empty viewport. The
      // wait is the shared `chatOpenToPasteDelayMs` global setting (issue
      // #581) so every paste-into-chat flow tunes from one place; Race Admin
      // doesn't press Enter, so the paste→enter delay doesn't apply here.
      const openToPasteDelayMs = getGlobalSettings().chatOpenToPasteDelayMs ?? 200;
      await new Promise<void>((resolve) => setTimeout(resolve, openToPasteDelayMs));

      await getKeyboard().sendKeyCombination({ key: "v", code: "KeyV", modifiers: ["ctrl"] });

      this.logger.info("Type-in-chat prefix pasted");
      this.logger.debug(`Prefix: "${prefix}" (${prefix.length} chars)`);
    } finally {
      this.typeInChatInFlight.delete(contextId);
    }
  }

  // ── Car Selector (issue #732) ───────────────────────────────

  /** Notes where the key is, or that it is no select-car key. */
  private placeKey(
    ev: IDeckWillAppearEvent<RaceAdminSettings> | IDeckDidReceiveSettingsEvent<RaceAdminSettings>,
  ): void {
    const { mode, selectorPage } = this.parseSettings(ev.payload.settings);
    const key: SelectorKey = {
      column: ev.payload.coordinates?.column ?? 0,
      row: ev.payload.coordinates?.row ?? 0,
      deviceId: ev.action.deviceId ?? "",
      page: parseSelectorPage(selectorPage),
    };

    this.slots.place(ev.action.id, mode === "select-car" ? key : null);
    this.listenForIntents();
  }

  /** What a press on a select-car key means can change while its keys are on screen, and with it their highlight. */
  private listenForIntents(): void {
    if (this.slots.onScreen().length > 0) {
      this.endIntentUpdates ??= onSelectIntentChange(() => this.refreshSelectorSoon());

      return;
    }

    this.endIntentUpdates?.();
    this.endIntentUpdates = undefined;
  }

  private selectorLocal(contextId: string): SelectorLocal | undefined {
    const key = this.slots.onScreen().find(([id]) => id === contextId)?.[1];

    return (
      key && {
        slot: this.slots.slotOf(contextId),
        isFocusing: getSelectIntent(key.deviceId)?.action === "focus-camera",
      }
    );
  }

  private refreshSelectorSoon(): void {
    this.selectorRefresh ??= setTimeout(() => {
      this.selectorRefresh = undefined;

      for (const [contextId] of this.slots.onScreen()) this.setViewLocal(contextId, this.selectorLocal(contextId));
    }, SELECTOR_REFRESH_MS);
  }

  /**
   * Push the device-filtered profile list for the Target Profile PI dropdown
   * (select-car mode only), through `updateSettings` (#1761): the list is
   * merged onto the context's newest settings, never the event's, and only
   * while those settings are still in select-car, so a Mode change that
   * arrived after this event is never reverted, and the `useViewedCar`
   * migration written just before stays written. Nothing is written when the
   * list is already stored; a failed write is warned there and never thrown.
   */
  private async pushDeviceProfiles(
    ev: IDeckWillAppearEvent<RaceAdminSettings> | IDeckDidReceiveSettingsEvent<RaceAdminSettings>,
  ): Promise<void> {
    await this.updateSettings(
      ev,
      deviceProfilesUpdate(ev.action.deviceType, (current) => this.parseSettings(current).mode === "select-car"),
    );
  }

  /**
   * select-car press: resolve the car occupying this key's slot, store its
   * CarIdx as the shared admin target, and switch to the per-car commands
   * profile. An empty slot is a no-op. With a pending focus intent for the
   * key's device the press instead focuses the camera on the car and stays on
   * the grid (see executeFocusSelect, #790).
   */
  private async executeSelect(ev: IDeckKeyDownEvent<RaceAdminSettings>, settings: RaceAdminSettings): Promise<void> {
    const car = resolveSlotCar(this.simState()?.session.entries, this.slots.slotOf(ev.action.id));

    if (!car) {
      this.logger.info("Select car pressed on an empty slot");

      return;
    }

    // A pending focus intent (set by the entry key that opened the selector,
    // #790) redefines the press: focus the camera on this car and stay on the
    // grid — no selection write, no profile switch. The admin flow below is
    // the no-intent default, so plain navigation into the selector behaves
    // exactly as before.
    if (getSelectIntent(ev.action.deviceId)?.action === "focus-camera") {
      await this.executeFocusSelect(ev, car);

      return;
    }

    // A cleared PI textfield persists "" (bypassing the Zod default) — fall
    // back to the bundled per-car profile, mirroring SwitchProfile's guard.
    // The stored name is then resolved to this device's manifest name (#753):
    // an exact match passes through, a legacy pre-#753 name maps to this
    // device's variant, and a name with no variant here falls back to the
    // default per-car profile resolved the same way.
    const stored = settings.selectorTargetProfile.trim() || DEFAULT_SELECTOR_TARGET_PROFILE;
    const available = availableProfilesForDevice(ev.action.deviceType);
    const targetProfile =
      resolveProfileNameForDevice(stored, ev.action.deviceType, available) ??
      resolveProfileNameForDevice(DEFAULT_SELECTOR_TARGET_PROFILE, ev.action.deviceType, available);

    this.logger.info("Admin target car selected");
    this.logger.debug(`Selected car ${car.id} (#${car.number}); switching to "${targetProfile}"`);
    updateGlobalSettings({ [SELECTED_CAR_KEY]: { carIdx: car.id, carNumber: car.number } });

    // The selection is stored either way, but with no per-car profile bundled
    // for this device a switch to a guessed name could only fail in the app —
    // skip it rather than pollute the profile history (#753).
    if (!targetProfile) {
      this.logger.warn(
        `No bundled per-car profile available for device ${ev.action.deviceId ?? "(unknown)"}; car selected without a profile switch`,
      );

      return;
    }

    // Page 0 so re-entering the selector's own profile always starts the
    // page-count learning from a known page (#754).
    await requestProfileSwitch(ev.action.deviceId, targetProfile, 0);
  }

  /**
   * Puts the camera on a picked car (#790), live or in a replay, with the
   * camera group it has. Behind a replay jump the switch waits for the landing
   * and is dropped if the key has left the screen by then. A switch that fails
   * alerts on the key when it goes out, not at the press, so nothing waits for
   * one that waits.
   */
  private async executeFocusSelect(ev: IDeckKeyDownEvent<RaceAdminSettings>, car: SessionEntry): Promise<void> {
    const contextId = ev.action.id;

    this.stopWaiting(contextId);

    const outcome = await this.sendIntent("camera.carNumber", {
      value: car.number,
      origin: { contextId },
      isStillWanted: () => this.slots.has(contextId),
    });

    if (outcome === "sent") this.logger.info("Camera focused on selected car");
    else if (outcome === "waiting") this.alertIfItFails(ev.action);
    else await this.alertFocusFailed(ev.action);
  }

  private async alertFocusFailed(action: IDeckActionContext): Promise<void> {
    this.logger.warn("Focus select: camera switch failed");
    await action.showAlert?.();
  }

  private alertIfItFails(action: IDeckActionContext): void {
    this.waitingFocus.set(action.id, action);
    this.endProgress ??= getSimCommander().onProgress(({ contextId, hasFailed }) => {
      const waiting = hasFailed ? this.waitingFocus.get(contextId) : undefined;

      if (!waiting) return;

      this.stopWaiting(contextId);
      this.alertFocusFailed(waiting).catch((error: unknown) => this.logger.debug(`Alert failed: ${String(error)}`));
    });
  }

  private stopWaiting(contextId: string): void {
    this.waitingFocus.delete(contextId);

    if (this.waitingFocus.size > 0) return;

    this.endProgress?.();
    this.endProgress = undefined;
  }
}
