import {
  assembleIcon,
  CommonSettings,
  ConnectionStateAwareAction,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  type IDeckDialDownEvent,
  type IDeckKeyDownEvent,
  type IDeckWillAppearEvent,
  type KeyLook,
  migrateLegacyActionToMode,
  migrationUpdate,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveTitleSettings,
  type SimKeyView,
} from "@iracedeck/deck-core";
import clearAllCheckboxesIconSvg from "@iracedeck/icons/pit-quick-actions/clear-all-checkboxes.svg";
import pitSummaryIconSvg from "@iracedeck/icons/pit-quick-actions/pit-summary.svg";
import { getGlobalColors } from "@iracedeck/settings";
import type { PlainIntent, SimState } from "@iracedeck/sim-contract";
import z from "zod";

import fastRepairTemplate from "../../../icons/pit-quick-actions-fast-repair.svg";
import windshieldTemplate from "../../../icons/pit-quick-actions-windshield.svg";
import { generateToggleStateSvg, type ToggleState, toggleStateOf } from "../../icons/status-bar.js";
import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { PIT_QUICK_ACTIONS_COMMANDS } from "./pit-quick-actions-commands.js";

const PIT_QUICK_ACTION_TYPES = [
  "clear-all-checkboxes",
  "windshield-tearoff",
  "request-fast-repair",
  "pit-summary",
] as const;

type PitQuickActionType = (typeof PIT_QUICK_ACTION_TYPES)[number];

/** A mode that turns something of the next stop on and off, and shows which it is. */
interface RequestToggle {
  readonly template: string;
  /** `null` where it can't be asked for, or the sim doesn't say. */
  readonly isRequested: (ird: SimState) => boolean | null;
  readonly request: PlainIntent;
  readonly cancel: PlainIntent;
}

const TOGGLES = {
  "windshield-tearoff": {
    template: windshieldTemplate,
    isRequested: ({ pit }) => pit.tearoffRequested,
    request: "pit.requestTearoff",
    cancel: "pit.cancelTearoff",
  },
  "request-fast-repair": {
    template: fastRepairTemplate,
    isRequested: ({ pit }) => pit.fastRepairRequested,
    request: "pit.requestFastRepair",
    cancel: "pit.cancelFastRepair",
  },
} satisfies Partial<Record<PitQuickActionType, RequestToggle>>;

const isToggle = (mode: PitQuickActionType): mode is keyof typeof TOGGLES => mode in TOGGLES;

/** Icon and default title of each mode whose key looks the same in every state. */
const STATIC_ACTIONS: Readonly<
  Record<Exclude<PitQuickActionType, keyof typeof TOGGLES>, { iconSvg: string; title: string }>
> = {
  "clear-all-checkboxes": { iconSvg: clearAllCheckboxesIconSvg, title: "PIT\nCLEAR ALL" },
  "pit-summary": { iconSvg: pitSummaryIconSvg, title: "PIT\nSUMMARY" },
};

/**
 * @internal Exported for the usage catalog (#1814)
 */
export const PitQuickActionsSettings = CommonSettings.extend({
  mode: z.enum(PIT_QUICK_ACTION_TYPES).default("clear-all-checkboxes"),
});

export type PitQuickActionsSettings = z.infer<typeof PitQuickActionsSettings>;

/** What a key shows of the next stop; nothing says whether the pit summary is showing (#1970). */
interface PitQuickActionsShown {
  readonly toggle?: ToggleState;
}

function showKey(ird: SimState | null, { mode }: PitQuickActionsSettings): PitQuickActionsShown {
  if (!isToggle(mode)) return {};

  const isNoneLeft = mode === "request-fast-repair" && ird?.pit.fastRepairsLeft === 0;

  return { toggle: isNoneLeft || !ird ? "na" : toggleStateOf(TOGGLES[mode].isRequested(ird)) };
}

function drawKey({ toggle }: PitQuickActionsShown, { mode }: PitQuickActionsSettings, look: KeyLook): string {
  if (isToggle(mode))
    return generateToggleStateSvg({ ...look, template: TOGGLES[mode].template, state: toggle ?? "na" });

  const { iconSvg, title } = STATIC_ACTIONS[mode];

  return assembleIcon({
    graphicSvg: iconSvg,
    colors: resolveIconColors(iconSvg, getGlobalColors(), look.colorOverrides),
    title: resolveTitleSettings(iconSvg, getGlobalTitleSettings(), look.titleOverrides, title),
    border: resolveBorderSettings(iconSvg, getGlobalBorderSettings(), look.borderOverrides),
    graphic: resolveGraphicSettings(getGlobalGraphicSettings(), look.graphicOverrides),
    bindingMissing: look.bindingMissing,
  });
}

/**
 * Pit Quick Actions: clears the whole pit service request, turns the windshield
 * tearoff and the fast repair on and off, and shows or hides the pit summary.
 */
export const PIT_QUICK_ACTIONS_UUID = "com.iracedeck.sd.core.pit-quick-actions" as const;

export class PitQuickActions extends ConnectionStateAwareAction<PitQuickActionsSettings> {
  protected override readonly keyView: SimKeyView = {
    readSettings: (stored) => this.parseSettings(stored),
    needs: ({ mode }) => PIT_QUICK_ACTIONS_COMMANDS[mode],
    view: showKey,
    draw: drawKey,
  } satisfies SimKeyView<PitQuickActionsSettings, PitQuickActionsShown>;

  override async onWillAppear(ev: IDeckWillAppearEvent<PitQuickActionsSettings>): Promise<void> {
    await super.onWillAppear(ev);
    // The legacy `action` key renamed to `mode` (#1794): decided on the
    // delivered settings, written onto the context's newest record, so it
    // keeps the stamp and any newer Property Inspector change. A failed write
    // is warned there; `parseSettings` migrates every read anyway.
    const update = migrationUpdate(ev.payload.settings, migrateLegacyActionToMode);

    if (update) await this.updateSettings(ev, update);
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<PitQuickActionsSettings>): Promise<void> {
    this.logger.info("Key down received");
    await this.press(ev);
  }

  override async onDialDown(ev: IDeckDialDownEvent<PitQuickActionsSettings>): Promise<void> {
    this.logger.info("Dial down received");
    await this.press(ev);
  }

  private parseSettings(settings: unknown): PitQuickActionsSettings {
    const { migrated } = migrateLegacyActionToMode(settings);

    return parseKeepingValidFields(PitQuickActionsSettings, migrated, debugDroppedFields(this.logger));
  }

  private async press({
    action: { id: contextId },
    payload,
  }: IDeckKeyDownEvent<PitQuickActionsSettings> | IDeckDialDownEvent<PitQuickActionsSettings>): Promise<void> {
    const { mode } = this.parseSettings(payload.settings);
    const intent = isToggle(mode) ? this.toggleIntent(mode) : PIT_QUICK_ACTIONS_COMMANDS[mode].intent;

    if (intent) await this.sendIntent(intent, { origin: { contextId } });
  }

  /** The other way from what the sim says now, or `null` with no sim to ask. */
  private toggleIntent(mode: keyof typeof TOGGLES): PlainIntent | null {
    const ird = this.simState();

    if (!ird) {
      this.logger.warn("Nothing to turn round, since the sim says nothing");

      return null;
    }

    const { isRequested, request, cancel } = TOGGLES[mode];

    return isRequested(ird) ? cancel : request;
  }
}
