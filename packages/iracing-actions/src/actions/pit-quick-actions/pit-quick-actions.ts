import {
  assembleIcon,
  CommonSettings,
  generateBorderParts,
  generateTitleText,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  type IDeckDialDownEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  migrateLegacyActionToMode,
  migrationUpdate,
  renderIconTemplate,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveTitleSettings,
  svgToDataUri,
} from "@iracedeck/deck-core";
import { getCommands, SimIRacingAction } from "@iracedeck/deck-iracing";
import clearAllCheckboxesIconSvg from "@iracedeck/icons/pit-quick-actions/clear-all-checkboxes.svg";
import pitSummaryIconSvg from "@iracedeck/icons/pit-quick-actions/pit-summary.svg";
import { hasFlag, PitSvFlags, type TelemetryData } from "@iracedeck/iracing-sdk";
import { getGlobalColors } from "@iracedeck/settings";
import z from "zod";

import fastRepairTemplate from "../../../icons/pit-quick-actions-fast-repair.svg";
import windshieldTemplate from "../../../icons/pit-quick-actions-windshield.svg";
import { borderColorForState, statusBarNA, statusBarOff, statusBarOn } from "../../icons/status-bar.js";
import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";

const PIT_QUICK_ACTION_TYPES = [
  "clear-all-checkboxes",
  "windshield-tearoff",
  "request-fast-repair",
  "pit-summary",
] as const;

type PitQuickActionType = (typeof PIT_QUICK_ACTION_TYPES)[number];

/**
 * Modes with telemetry-driven dynamic icons, drawn from the dynamic templates.
 * Keep in sync with getTelemetryState() and buildStateKey().
 */
type TelemetryAwareActionType = "windshield-tearoff" | "request-fast-repair";

const TELEMETRY_AWARE_ACTIONS: ReadonlySet<PitQuickActionType> = new Set<TelemetryAwareActionType>([
  "windshield-tearoff",
  "request-fast-repair",
]);

function isTelemetryAware(actionType: PitQuickActionType): actionType is TelemetryAwareActionType {
  return TELEMETRY_AWARE_ACTIONS.has(actionType);
}

/** Icon (from @iracedeck/icons) and default title of each mode whose key looks the same in every state. */
const STATIC_ACTIONS: Readonly<
  Record<Exclude<PitQuickActionType, TelemetryAwareActionType>, { iconSvg: string; title: string }>
> = {
  "clear-all-checkboxes": { iconSvg: clearAllCheckboxesIconSvg, title: "PIT\nCLEAR ALL" },
  "pit-summary": { iconSvg: pitSummaryIconSvg, title: "PIT\nSUMMARY" },
};

/**
 * @internal Exported for testing
 *
 * Global key binding of each mode iRacing offers no SDK command for (#1970).
 */
export const PIT_QUICK_ACTIONS_GLOBAL_KEYS = {
  "pit-summary": "pitQuickActionsPitSummary",
} as const satisfies Partial<Record<PitQuickActionType, string>>;

/** The binding a mode needs, or undefined for a mode that uses the SDK. */
function bindingKeyFor(actionType: PitQuickActionType): string | undefined {
  return actionType === "pit-summary" ? PIT_QUICK_ACTIONS_GLOBAL_KEYS[actionType] : undefined;
}

/**
 * @internal Exported for testing
 */
export const PitQuickActionsSettings = CommonSettings.extend({
  mode: z.enum(PIT_QUICK_ACTION_TYPES).default("clear-all-checkboxes"),
});

export type PitQuickActionsSettings = z.infer<typeof PitQuickActionsSettings>;

/**
 * @internal Exported for testing
 */
export type PitQuickActionTelemetryState = {
  windshieldOn?: boolean;
  fastRepairOn?: boolean;
  fastRepairAvailable?: boolean;
};

/**
 * @internal Exported for testing
 */
export function isWindshieldOn(telemetry: TelemetryData | null): boolean {
  if (!telemetry || telemetry.PitSvFlags === undefined) return false;

  return hasFlag(telemetry.PitSvFlags, PitSvFlags.WindshieldTearoff);
}

/**
 * @internal Exported for testing
 */
export function isFastRepairOn(telemetry: TelemetryData | null): boolean {
  if (!telemetry || telemetry.PitSvFlags === undefined) return false;

  return hasFlag(telemetry.PitSvFlags, PitSvFlags.FastRepair);
}

/**
 * @internal Exported for testing
 */
export function isFastRepairAvailable(telemetry: TelemetryData | null): boolean {
  if (!telemetry || telemetry.FastRepairAvailable === undefined) return true;

  return telemetry.FastRepairAvailable > 0;
}

const WHITE = "#ffffff";

/**
 * Generates dynamic icon content (text labels + status bar) for telemetry-aware modes.
 */
function pitQuickActionDynamicIcon(
  actionType: PitQuickActionType,
  telemetryState: PitQuickActionTelemetryState,
): string {
  switch (actionType) {
    case "windshield-tearoff":
      if (telemetryState.windshieldOn === undefined) return statusBarNA();

      return telemetryState.windshieldOn ? statusBarOn() : statusBarOff();
    case "request-fast-repair":
      if (telemetryState.fastRepairOn === undefined || telemetryState.fastRepairAvailable === false) {
        return statusBarNA();
      }

      return telemetryState.fastRepairOn ? statusBarOn() : statusBarOff();
    default:
      return "";
  }
}

/**
 * @internal Exported for testing
 *
 * Generates an SVG data URI icon for the pit quick actions action.
 */
export function generatePitQuickActionsSvg(
  settings: PitQuickActionsSettings,
  telemetryState?: PitQuickActionTelemetryState,
  bindingMissing = false,
): string {
  const { mode: actionType } = settings;

  // Static modes (no telemetry)
  if (!isTelemetryAware(actionType)) {
    const { iconSvg, title: defaultTitle } = STATIC_ACTIONS[actionType];
    const colors = resolveIconColors(iconSvg, getGlobalColors(), settings.colorOverrides);
    const title = resolveTitleSettings(iconSvg, getGlobalTitleSettings(), settings.titleOverrides, defaultTitle);

    const border = resolveBorderSettings(iconSvg, getGlobalBorderSettings(), settings.borderOverrides);

    const graphic = resolveGraphicSettings(getGlobalGraphicSettings(), settings.graphicOverrides);

    return assembleIcon({ graphicSvg: iconSvg, colors, title, border, graphic, bindingMissing });
  }

  // Dynamic telemetry-driven modes — each has its own template with <desc> defaults
  const template = actionType === "request-fast-repair" ? fastRepairTemplate : windshieldTemplate;
  const state = telemetryState ?? {};

  const colors = resolveIconColors(template, getGlobalColors(), settings.colorOverrides) as Record<string, string>;
  const statusBarContent = pitQuickActionDynamicIcon(actionType, state);

  const resolvedTitle = resolveTitleSettings(template, getGlobalTitleSettings(), settings.titleOverrides);

  const titleContent = resolvedTitle.showTitle
    ? generateTitleText({
        text: resolvedTitle.titleText,
        fontSize: resolvedTitle.fontSize,
        bold: resolvedTitle.bold,
        position: resolvedTitle.position,
        customPosition: resolvedTitle.customPosition,
        fill: colors.textColor ?? WHITE,
      })
    : "";

  // Determine toggle state for border color
  let toggleState: "on" | "off" | "na";

  if (actionType === "request-fast-repair") {
    if (state.fastRepairOn === undefined || state.fastRepairAvailable === false) {
      toggleState = "na";
    } else {
      toggleState = state.fastRepairOn ? "on" : "off";
    }
  } else if (state.windshieldOn === undefined) {
    toggleState = "na";
  } else {
    toggleState = state.windshieldOn ? "on" : "off";
  }

  const border = resolveBorderSettings(
    template,
    getGlobalBorderSettings(),
    settings.borderOverrides,
    borderColorForState(toggleState),
  );
  const borderSvg = generateBorderParts(border);

  // Status bar is always visible, even when graphics are off
  const svg = renderIconTemplate(template, {
    iconContent: statusBarContent,
    titleContent,
    borderDefs: borderSvg.defs,
    borderContent: borderSvg.rects,
    ...colors,
  });

  return svgToDataUri(svg);
}

/**
 * Pit Quick Actions
 * Provides quick pit stop toggles (clear all, windshield tearoff, fast repair)
 * via iRacing SDK commands, and Pit Summary via a key binding. The tearoff and
 * fast repair modes show live ON/OFF status via telemetry; nothing in telemetry
 * says whether the pit summary is showing, so its key has no state (#1970).
 */
export const PIT_QUICK_ACTIONS_UUID = "com.iracedeck.sd.core.pit-quick-actions" as const;

export class PitQuickActions extends SimIRacingAction<PitQuickActionsSettings> {
  private activeContexts = new Map<string, PitQuickActionsSettings>();
  private lastState = new Map<string, string>();

  override async onWillAppear(ev: IDeckWillAppearEvent<PitQuickActionsSettings>): Promise<void> {
    await super.onWillAppear(ev);
    // The legacy `action` key renamed to `mode` (#1794): decided on the
    // delivered settings, written onto the context's newest record, so it
    // keeps the stamp and any newer Property Inspector change. A failed write
    // is warned there; `parseSettings` migrates every read anyway.
    const update = migrationUpdate(ev.payload.settings, migrateLegacyActionToMode);

    if (update) await this.updateSettings(ev, update);

    const settings = this.parseSettings(this.getContextSettings(ev.action.id) ?? ev.payload.settings);
    this.activeContexts.set(ev.action.id, settings);
    await this.updateDisplay(ev, settings);

    this.sdkController.subscribe(ev.action.id, (telemetry) => {
      const storedSettings = this.activeContexts.get(ev.action.id);

      if (storedSettings) {
        this.updateDisplayFromTelemetry(ev.action.id, telemetry, storedSettings);
      }
    });
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<PitQuickActionsSettings>): Promise<void> {
    await super.onWillDisappear(ev);
    this.sdkController.unsubscribe(ev.action.id);
    this.activeContexts.delete(ev.action.id);
    this.lastState.delete(ev.action.id);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<PitQuickActionsSettings>): Promise<void> {
    await super.onDidReceiveSettings(ev);
    const settings = this.parseSettings(this.getContextSettings(ev.action.id) ?? ev.payload.settings);
    this.activeContexts.set(ev.action.id, settings);
    this.lastState.delete(ev.action.id);
    await this.updateDisplay(ev, settings);
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<PitQuickActionsSettings>): Promise<void> {
    this.logger.info("Key down received");
    const settings = this.parseSettings(ev.payload.settings);
    await this.executeAction(settings.mode);
  }

  override async onDialDown(ev: IDeckDialDownEvent<PitQuickActionsSettings>): Promise<void> {
    this.logger.info("Dial down received");
    const settings = this.parseSettings(ev.payload.settings);
    await this.executeAction(settings.mode);
  }

  private parseSettings(settings: unknown): PitQuickActionsSettings {
    const { migrated } = migrateLegacyActionToMode(settings);

    return parseKeepingValidFields(PitQuickActionsSettings, migrated, debugDroppedFields(this.logger));
  }

  private async executeAction(actionType: PitQuickActionType): Promise<void> {
    const bindingKey = bindingKeyFor(actionType);

    if (bindingKey) {
      await this.tapBinding(bindingKey);

      return;
    }

    const pit = getCommands().pit;

    switch (actionType) {
      case "clear-all-checkboxes": {
        const success = pit.clear();
        this.logger.info("Clear all pit checkboxes executed");
        this.logger.debug(`Result: ${success}`);
        break;
      }
      case "windshield-tearoff": {
        const telemetry = this.sdkController.getCurrentTelemetry();

        if (!telemetry) {
          this.logger.warn("No telemetry available for windshield tearoff toggle");
          break;
        }

        const isSet = isWindshieldOn(telemetry);
        const success = isSet ? pit.clearWindshield() : pit.windshield();
        this.logger.info("Windshield tearoff toggled");
        this.logger.debug(`Action: ${isSet ? "cleared" : "requested"}, result: ${success}`);
        break;
      }
      case "request-fast-repair": {
        const telemetry = this.sdkController.getCurrentTelemetry();

        if (!telemetry) {
          this.logger.warn("No telemetry available for fast repair toggle");
          break;
        }

        const isSet = isFastRepairOn(telemetry);
        const success = isSet ? pit.clearFastRepair() : pit.fastRepair();
        this.logger.info("Fast repair toggled");
        this.logger.debug(`Action: ${isSet ? "cleared" : "requested"}, result: ${success}`);
        break;
      }
    }
  }

  private getTelemetryState(
    telemetry: TelemetryData | null,
    actionType: PitQuickActionType,
  ): PitQuickActionTelemetryState {
    const state: PitQuickActionTelemetryState = {};

    if (!telemetry) {
      return state;
    }

    if (actionType === "windshield-tearoff") {
      state.windshieldOn = isWindshieldOn(telemetry);
    } else if (actionType === "request-fast-repair") {
      state.fastRepairOn = isFastRepairOn(telemetry);
      state.fastRepairAvailable = isFastRepairAvailable(telemetry);
    }

    return state;
  }

  private buildStateKey(settings: PitQuickActionsSettings, telemetryState: PitQuickActionTelemetryState): string {
    const bo = settings.borderOverrides;
    const borderKey = `${bo?.enabled ?? ""}|${bo?.borderWidth ?? ""}|${bo?.borderColor ?? ""}|${bo?.glowEnabled ?? ""}|${bo?.glowWidth ?? ""}`;

    switch (settings.mode) {
      case "windshield-tearoff":
        return `windshield|${telemetryState.windshieldOn ?? "na"}|${borderKey}`;
      case "request-fast-repair":
        return `fast-repair|${telemetryState.fastRepairOn ?? "na"}|${telemetryState.fastRepairAvailable ?? true}|${borderKey}`;
      default:
        return settings.mode;
    }
  }

  private async updateDisplay(
    ev: IDeckWillAppearEvent<PitQuickActionsSettings> | IDeckDidReceiveSettingsEvent<PitQuickActionsSettings>,
    settings: PitQuickActionsSettings,
  ): Promise<void> {
    const telemetry = this.sdkController.getCurrentTelemetry();
    const telemetryState = this.getTelemetryState(telemetry, settings.mode);
    const bindingKey = bindingKeyFor(settings.mode);
    const svgDataUri = generatePitQuickActionsSvg(settings, telemetryState, this.isBindingMissing(bindingKey));
    await ev.action.setTitle("");
    await this.setKeyImage(ev, svgDataUri);
    this.setRegenerateCallback(ev.action.id, () => {
      const currentTelemetry = this.sdkController.getCurrentTelemetry();
      const currentState = this.getTelemetryState(currentTelemetry, settings.mode);

      return generatePitQuickActionsSvg(settings, currentState, this.isBindingMissing(bindingKey));
    });
    const stateKey = this.buildStateKey(settings, telemetryState);
    this.lastState.set(ev.action.id, stateKey);
  }

  private async updateDisplayFromTelemetry(
    contextId: string,
    telemetry: TelemetryData | null,
    settings: PitQuickActionsSettings,
  ): Promise<void> {
    if (!TELEMETRY_AWARE_ACTIONS.has(settings.mode)) return;

    const telemetryState = this.getTelemetryState(telemetry, settings.mode);
    const stateKey = this.buildStateKey(settings, telemetryState);
    const lastStateKey = this.lastState.get(contextId);

    if (lastStateKey !== stateKey) {
      this.lastState.set(contextId, stateKey);
      const svgDataUri = generatePitQuickActionsSvg(settings, telemetryState);
      await this.updateKeyImage(contextId, svgDataUri);
      this.setRegenerateCallback(contextId, () => {
        const currentTelemetry = this.sdkController.getCurrentTelemetry();
        const currentState = this.getTelemetryState(currentTelemetry, settings.mode);

        return generatePitQuickActionsSvg(settings, currentState);
      });
    }
  }
}
