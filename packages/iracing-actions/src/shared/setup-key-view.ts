/**
 * What a setup action's key shows and how it is drawn (#714), for all of them:
 * a toggle's state, a value in one of the paired styles, a View, or the mode's
 * own icon.
 */
import {
  assembleIcon,
  type CommonSettings,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  type KeyLook,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveTitleSettings,
  type SimKeyView,
} from "@iracedeck/deck-core";
import { getGlobalColors } from "@iracedeck/settings";
import type { ModeCommands, SimState } from "@iracedeck/sim-contract";
import z from "zod";

import { generateToggleStateSvg, type ToggleState } from "../icons/status-bar.js";
import { adjustStyleSettingsFields, renderPairedIconOrNull, shownValueOf } from "./adjust-styles.js";
import {
  type AdjustDirection,
  adjustmentOf,
  readingOf,
  type SetupAdjustments,
  type UnitsPreference,
} from "./setup-modes.js";
import { generateSetupViewSvg, isViewSetting } from "./setup-view.js";

/** The settings of a key that every setup action has beside its mode. */
export const setupKeySettingsFields = {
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
};

export interface SetupKeySettings
  extends z.infer<typeof CommonSettings>, z.infer<z.ZodObject<typeof setupKeySettingsFields>> {
  readonly setting: string;
  readonly direction: AdjustDirection;
  /** The units of a value that has any; the sim's own where the action has no such setting. */
  readonly units?: UnitsPreference;
}

/** A mode that turns something on and off, and shows which it is. */
export interface SetupToggle {
  readonly state: (ird: SimState | null) => ToggleState;
  readonly template: string;
  /** Drawn above the status bar, in the key's own colours. */
  readonly artwork?: string;
}

/** What sets one setup action's keys apart. */
export interface SetupKeyDefinition {
  readonly adjustments: SetupAdjustments;
  /** What each mode asks for. */
  readonly commands: Readonly<Record<string, ModeCommands>>;
  /** The icon of each mode, `<mode>-<direction>` for one that is stepped. */
  readonly icons: Readonly<Record<string, string>>;
  /** The title of each of those icons. */
  readonly titles: Readonly<Record<string, string>>;
  /** The icon that lends a value its colours. */
  readonly colorSource: string;
  readonly toggles?: Readonly<Record<string, SetupToggle>>;
}

/** What a key shows of the car. A mode that shows nothing of it is not drawn again for it. */
export interface SetupKeyShown {
  /** For a mode that turns something on and off. */
  readonly toggle?: ToggleState;
  /** The value as it is shown, for a View key and a paired style with a value; `null` on every other key. */
  readonly value: string | null;
}

export type SetupKeyView<S extends SetupKeySettings> = Required<
  Pick<SimKeyView<S, SetupKeyShown>, "needs" | "view" | "draw">
>;

/** The mode's own icon, with nothing of the car on it. */
function drawIcon(its: SetupKeyDefinition, { setting, direction }: SetupKeySettings, look: KeyLook): string {
  const icon = adjustmentOf(its.adjustments, setting) ? `${setting}-${direction}` : setting;
  const graphicSvg = its.icons[icon];

  return assembleIcon({
    graphicSvg,
    colors: resolveIconColors(graphicSvg, getGlobalColors(), look.colorOverrides),
    title: resolveTitleSettings(graphicSvg, getGlobalTitleSettings(), look.titleOverrides, its.titles[icon]),
    border: resolveBorderSettings(graphicSvg, getGlobalBorderSettings(), look.borderOverrides),
    graphic: resolveGraphicSettings(getGlobalGraphicSettings(), look.graphicOverrides),
    bindingMissing: look.bindingMissing,
  });
}

/** The view of an action's keys, but for how it parses its settings. */
export function setupKeyView<S extends SetupKeySettings>(its: SetupKeyDefinition): SetupKeyView<S> {
  return {
    /** `null` for a View key a press does nothing on. */
    needs: ({ setting, dualPressEnabled }) =>
      isViewSetting(setting) && !dualPressEnabled ? null : its.commands[setting],

    view: (ird, settings) => {
      const toggle = its.toggles?.[settings.setting];

      if (toggle) return { toggle: toggle.state(ird), value: null };

      const reading = readingOf(ird, adjustmentOf(its.adjustments, settings.setting), settings.units);

      return { value: shownValueOf(settings, reading) };
    },

    draw: ({ toggle: state, value }, settings, look) => {
      const toggle = its.toggles?.[settings.setting];

      if (toggle && state) {
        return generateToggleStateSvg({ template: toggle.template, artwork: toggle.artwork, state, ...look });
      }

      const inputs = { ...look, value, colorSourceSvg: its.colorSource };
      const paired = renderPairedIconOrNull({ ...settings, ...inputs });

      if (paired) return paired;

      return isViewSetting(settings.setting)
        ? generateSetupViewSvg({ viewId: settings.setting, ...inputs })
        : drawIcon(its, settings, look);
    },
  };
}
