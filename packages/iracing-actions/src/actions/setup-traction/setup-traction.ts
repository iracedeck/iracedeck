import {
  assembleIcon,
  CommonSettings,
  ConnectionStateAwareAction,
  DualPressTracker,
  type FirstAppearanceFields,
  getDualPressDirections,
  getDualPressThresholdMs,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  type IDeckDialDownEvent,
  type IDeckDialRotateEvent,
  type IDeckDialUpEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckKeyUpEvent,
  type IDeckTouchTapEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  type KeyLook,
  type PressShape,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveTitleSettings,
  type SimDialView,
  type SimKeyView,
} from "@iracedeck/deck-core";
import tcSlot1DecreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-1-decrease.svg";
import tcSlot1IncreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-1-increase.svg";
import tcSlot2DecreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-2-decrease.svg";
import tcSlot2IncreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-2-increase.svg";
import tcSlot3DecreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-3-decrease.svg";
import tcSlot3IncreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-3-increase.svg";
import tcSlot4DecreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-4-decrease.svg";
import tcSlot4IncreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-4-increase.svg";
import { getGlobalColors } from "@iracedeck/settings";
import type { ModeCommands, SimIntent, SimState } from "@iracedeck/sim-contract";
import z from "zod";

import tcToggleTemplate from "../../../icons/setup-traction-tc-toggle.svg";
import { generateToggleStateSvg, type ToggleState } from "../../icons/status-bar.js";
import {
  ADJUST_REPEAT_INTERVAL_MS,
  ADJUST_REPEAT_SAFETY_MS,
  adjustStyleSettingsFields,
  freshKeyStyleFields,
  hasPairedValueSource,
  pairedKeyShowsValue,
  renderPairedIconOrNull,
} from "../../shared/adjust-styles.js";
import type { DialPendingPreview } from "../../shared/dial-preview.js";
import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { legacyDialSettingSeed } from "../../shared/legacy-dial-seed.js";
import { RepeatController } from "../../shared/repeat-controller.js";
import {
  generateSetupViewSvg,
  isViewSetting,
  NO_READING,
  setupKeyPressShape,
  type ViewReading,
} from "../../shared/setup-view.js";
import {
  dialCommands,
  DialSettings,
  type DialShown,
  drawDial,
  seedDialFromLegacySetting,
  SetupTractionDialSurface,
  showDial,
  tcToggleState,
} from "./setup-traction-dial-surface.js";
import {
  type AdjustDirection,
  SETUP_TRACTION_COMMANDS,
  SLOT_STEPS,
  slotOf,
  slotReading,
  TC_TOGGLE,
} from "./setup-traction-slots.js";

/**
 * Flat icon lookup record mapping setting + direction keys to standalone SVG templates.
 */
const SETUP_TRACTION_ICONS: Record<string, string> = {
  "tc-slot-1-increase": tcSlot1IncreaseIconSvg,
  "tc-slot-1-decrease": tcSlot1DecreaseIconSvg,
  "tc-slot-2-increase": tcSlot2IncreaseIconSvg,
  "tc-slot-2-decrease": tcSlot2DecreaseIconSvg,
  "tc-slot-3-increase": tcSlot3IncreaseIconSvg,
  "tc-slot-3-decrease": tcSlot3DecreaseIconSvg,
  "tc-slot-4-increase": tcSlot4IncreaseIconSvg,
  "tc-slot-4-decrease": tcSlot4DecreaseIconSvg,
};

/**
 * Title text for each setting + direction combination (format: "subLabel\nmainLabel")
 */
const SETUP_TRACTION_TITLES: Record<string, string> = {
  "tc-slot-1-increase": "TC1",
  "tc-slot-1-decrease": "TC1",
  "tc-slot-2-increase": "TC2",
  "tc-slot-2-decrease": "TC2",
  "tc-slot-3-increase": "TC3",
  "tc-slot-3-decrease": "TC3",
  "tc-slot-4-increase": "TC4",
  "tc-slot-4-decrease": "TC4",
};

/**
 * @internal Exported for the usage catalog (#1814)
 *
 * The schema a context's stored settings parse through; `usage-catalog.ts`
 * hands it to usage data, which reports its leaves by the type rule.
 */
export const SetupTractionSettings = CommonSettings.extend({
  setting: z
    .enum([
      // View sub-modes (read-only live level) — one per TC slot, paired with the
      // matching `tc-slot-N` adjustment entry in the PI dropdown.
      "view-tc-slot-1",
      "view-tc-slot-2",
      "view-tc-slot-3",
      "view-tc-slot-4",
      // Adjustment sub-modes.
      "tc-toggle",
      "tc-slot-1",
      "tc-slot-2",
      "tc-slot-3",
      "tc-slot-4",
    ])
    .default("tc-toggle"),
  direction: z.enum(["increase", "decrease"]).default("increase"),
  ...adjustStyleSettingsFields,
  /**
   * Dual-press opt-in for View sub-modes (issue #540). When `true` (default),
   * a View key fires the global tap direction on a short press and the
   * opposite on a long press (held ≥ `dualPressThresholdMs`). When `false`,
   * the View stays purely read-only. Ignored for adjustment / toggle
   * sub-modes. The tap direction itself is the plugin-wide
   * `dualPressDirections` global setting.
   */
  dualPressEnabled: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === "true")
    .default(true),
  // Dial-surface settings (#795), under the `dial` root so keypad and dial keys
  // can't collide. catch: dial garbage degrades to dial defaults instead of
  // failing the whole parse (which would reset a keypad instance).
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type SetupTractionSettings = z.infer<typeof SetupTractionSettings>;

/**
 * @internal Exported for testing
 *
 * Parses raw settings, keeping every valid field when one is invalid (#1863).
 */
export function parseSetupTractionSettings(
  raw: unknown,
  onDropped?: (paths: readonly string[]) => void,
): SetupTractionSettings {
  return parseKeepingValidFields(SetupTractionSettings, raw, onDropped);
}

/** What a key shows of the car. A mode that shows nothing of it has neither, and is not drawn again for it. */
export interface KeyShown {
  /** Whether traction control is on, for the TC Toggle key. */
  readonly toggle?: ToggleState;
  /** The slot's level, for a View key and a paired style with a value. */
  readonly reading?: ViewReading;
}

/** What the key's mode asks the sim for; `null` for a View key a press does nothing on. */
export function keyCommands({ setting, dualPressEnabled }: SetupTractionSettings): ModeCommands | null {
  return isViewSetting(setting) && !dualPressEnabled ? null : SETUP_TRACTION_COMMANDS[setting];
}

export function showKey(ird: SimState | null, settings: SetupTractionSettings): KeyShown {
  const slot = slotOf(settings.setting);

  if (!slot) return { toggle: tcToggleState(ird) };

  return isViewSetting(settings.setting) || pairedKeyShowsValue(settings) ? { reading: slotReading(ird, slot) } : {};
}

/** The key's image: the tri-state toggle, a value in one of the paired styles, a View, or the mode's own icon. */
export function drawKey(
  { toggle, reading = NO_READING }: KeyShown,
  settings: SetupTractionSettings,
  look: KeyLook,
): string {
  // The DRS pattern (#827): a big locked "TC" title above a full-width
  // ON/OFF/N-A status bar, with the key border tracking the same state color.
  if (toggle) return generateToggleStateSvg({ template: tcToggleTemplate, state: toggle, ...look });

  const inputs = { ...look, reading, colorSourceSvg: tcSlot1IncreaseIconSvg };
  const paired = renderPairedIconOrNull({ ...settings, ...inputs });

  if (paired) return paired;

  return isViewSetting(settings.setting)
    ? generateSetupViewSvg({ viewId: settings.setting, ...inputs })
    : drawIcon(settings, look);
}

/** The mode's own icon, with nothing of the car on it. */
function drawIcon({ setting, direction }: SetupTractionSettings, look: KeyLook): string {
  const iconKey = `${setting}-${direction}`;
  const graphicSvg = SETUP_TRACTION_ICONS[iconKey];

  return assembleIcon({
    graphicSvg,
    colors: resolveIconColors(graphicSvg, getGlobalColors(), look.colorOverrides),
    title: resolveTitleSettings(
      graphicSvg,
      getGlobalTitleSettings(),
      look.titleOverrides,
      SETUP_TRACTION_TITLES[iconKey],
    ),
    border: resolveBorderSettings(graphicSvg, getGlobalBorderSettings(), look.borderOverrides),
    graphic: resolveGraphicSettings(getGlobalGraphicSettings(), look.graphicOverrides),
    bindingMissing: look.bindingMissing,
  });
}

/**
 * Setup Traction Action
 * Provides traction control in-car adjustments (TC Toggle, TC1–TC4).
 *
 * The first action on the neutral contract (#714): it asks for intents, reads
 * the neutral state and draws from a view. It knows no sim.
 */
export const SETUP_TRACTION_UUID = "com.iracedeck.sd.core.setup-traction" as const;

export class SetupTraction extends ConnectionStateAwareAction<SetupTractionSettings> {
  protected override readonly keyView: SimKeyView = {
    readSettings: (stored) => this.parseSettings(stored),
    needs: keyCommands,
    view: showKey,
    draw: drawKey,
  } satisfies SimKeyView<SetupTractionSettings, KeyShown>;

  protected override readonly dialView: SimDialView = {
    readSettings: (stored) => this.parseSettings(stored).dial,
    needs: dialCommands,
    view: (ird, dial, preview) => showDial(ird, dial, preview ?? null),
    draw: drawDial,
  } satisfies SimDialView<DialSettings, DialShown, DialPendingPreview | null>;

  /** Per-context key-down timestamps for dual-press dispatch on View sub-modes (#540). */
  private readonly dualPress = new DualPressTracker();

  /** Hold-to-repeat for paired-style directional keys (always on, spec 2026-07-07). */
  private readonly repeat = new RepeatController(this.logger);

  /**
   * The dial half of the action; all IDeck dial events route here (#795).
   */
  private readonly dialSurface = new SetupTractionDialSurface({
    logger: this.logger,
    setDialNameCard: (action, image) => this.setDialNameCard(action, image),
    getState: () => this.simState(),
    send: (intent, contextId) => this.send(intent, contextId),
    setPreview: (contextId, preview) => this.setViewLocal(contextId, preview),
  });

  /**
   * A fresh key's Split style, in the `addedWithVersion` stamp's own write
   * (#1928): written apart, it is lost when the appearance ends while the
   * stamp's send is awaited, and the key stays Legacy for good
   * (see `freshKeyStyleSeed`). A dial gets none.
   */
  protected override firstAppearanceUpdate(
    ev: IDeckWillAppearEvent<SetupTractionSettings>,
  ): FirstAppearanceFields | undefined {
    return ev.action.isDial() ? undefined : freshKeyStyleFields(ev.payload.settings);
  }

  override async onWillAppear(ev: IDeckWillAppearEvent<SetupTractionSettings>): Promise<void> {
    await super.onWillAppear(ev);

    if (!ev.action.isDial()) return;

    // #795 dial migration: a pre-dial-surface encoder placement drove the flat
    // keypad `setting` — carry a valid rotation value over to `dial.setting`.
    const seed = legacyDialSettingSeed(seedDialFromLegacySetting(ev.payload.settings));

    if (seed) await this.seedSettings(ev, seed);

    await this.dialSurface.willAppear(ev.action, this.recordSettings(ev).dial);
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<SetupTractionSettings>): Promise<void> {
    this.dialSurface.willDisappear(ev.action.id);
    this.dualPress.clear(ev.action.id);
    this.repeat.clear(ev.action.id);
    await super.onWillDisappear(ev);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<SetupTractionSettings>): Promise<void> {
    await super.onDidReceiveSettings(ev);

    if (ev.action.isDial()) {
      // The record, after `super` re-ran any parked write and re-offered the held seeds (#1794).
      await this.dialSurface.didReceiveSettings(ev.action, this.recordSettings(ev).dial);
    } else {
      this.repeat.clear(ev.action.id);
    }
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<SetupTractionSettings>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings);

    if (isViewSetting(settings.setting)) {
      if (settings.dualPressEnabled) {
        this.dualPress.recordKeyDown(ev.action.id);
      } else {
        this.logger.debug("View sub-mode is read-only (dual-press off), ignoring key press");
      }

      return;
    }

    this.logger.info("Key down received");

    const { setting, direction, keyStyle } = settings;
    const { id } = ev.action;
    const slot = slotOf(setting);
    const intent = slot ? SLOT_STEPS[slot][direction] : TC_TOGGLE;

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
    await this.repeat.runFirstPress(id, () => this.send(intent, id));
  }

  override async onKeyUp(ev: IDeckKeyUpEvent<SetupTractionSettings>): Promise<void> {
    this.repeat.onKeyUp(ev.action.id);
    const { setting, dualPressEnabled } = this.parseSettings(ev.payload.settings);
    const slot = slotOf(setting);

    if (!slot || !isViewSetting(setting) || !dualPressEnabled) {
      this.dualPress.clear(ev.action.id);

      return;
    }

    const tapDir: AdjustDirection = getDualPressDirections() === "tap-increases" ? "increase" : "decrease";
    const longDir: AdjustDirection = tapDir === "increase" ? "decrease" : "increase";
    const direction = this.dualPress.computeOutcome(ev.action.id, tapDir, longDir);

    if (direction === undefined) return;

    this.logger.info("Dual-press dispatch");
    this.logger.debug(`Dual-press: ${slot} ${direction}`);
    await this.send(SLOT_STEPS[slot][direction], ev.action.id);
  }

  override async onDialRotate(ev: IDeckDialRotateEvent<SetupTractionSettings>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings);
    await this.dialSurface.rotate(ev.action, settings.dial, ev.payload.ticks, ev.payload.pressed === true);
  }

  /**
   * The press shape of a key press (#269): a View key's from its dual-press
   * state (`setupKeyPressShape`, from the settings `onKeyDown` reads), every
   * other key a tap.
   */
  keyPressShape(ev: IDeckKeyDownEvent<SetupTractionSettings>): PressShape {
    return setupKeyPressShape(this.parseSettings(ev.payload.settings));
  }

  /**
   * The press shape of a dial press (#269), from the dial surface, which
   * classifies the release.
   */
  dialPressShape(ev: IDeckDialDownEvent<SetupTractionSettings>): PressShape {
    return this.dialSurface.pressShape(ev.action, this.parseSettings(ev.payload.settings).dial);
  }

  /** The press shape of a touch on the strip (#269), from the dial surface. */
  touchPressShape(ev: IDeckTouchTapEvent<SetupTractionSettings>): PressShape {
    return this.dialSurface.touchShape(
      ev.action,
      this.parseSettings(ev.payload.settings).dial,
      ev.payload.hold === true,
    );
  }

  override async onDialDown(ev: IDeckDialDownEvent<SetupTractionSettings>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings);
    this.dialSurface.down(ev.action, settings.dial);
  }

  override async onDialUp(ev: IDeckDialUpEvent<SetupTractionSettings>): Promise<void> {
    await this.dialSurface.up(ev.action.id);
  }

  override async onTouchTap(ev: IDeckTouchTapEvent<SetupTractionSettings>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings);
    await this.dialSurface.touchTap(ev.action, settings.dial, ev.payload.hold === true);
  }

  /**
   * The context's settings after the lifecycle writes (#1794): the newest
   * settings the plugin holds, the delivered ones with the stamp and the seeds
   * written onto them, never the event's own payload, which lacks those
   * writes; the payload only for a context with no record.
   */
  private recordSettings(
    ev: IDeckWillAppearEvent<SetupTractionSettings> | IDeckDidReceiveSettingsEvent<SetupTractionSettings>,
  ): SetupTractionSettings {
    return this.parseSettings(this.getContextSettings(ev.action.id) ?? ev.payload.settings);
  }

  private parseSettings(settings: unknown): SetupTractionSettings {
    return parseSetupTractionSettings(settings, debugDroppedFields(this.logger));
  }

  /** Asks the sim for one press's worth of `intent`. */
  private async send(intent: SimIntent, contextId: string): Promise<void> {
    await this.sendIntent(intent, { origin: { contextId } });
  }
}
