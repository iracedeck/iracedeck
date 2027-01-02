/**
 * A key that looks the same whatever the sim says (#2146): one icon and title
 * per mode, drawn with the key's own look.
 */
import {
  assembleIcon,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  type KeyLook,
  type ModeNeeds,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveTitleSettings,
  type SimKeyView,
} from "@iracedeck/deck-core";
import { getGlobalColors } from "@iracedeck/settings";

import { unavailableLook } from "./unavailable-look.js";

/** An icon, and the title it has until the user writes another. */
export interface KeyFace {
  readonly iconSvg: string;
  readonly title: string;
  /** A press would do nothing right now, so the key is drawn greyed out. */
  readonly isUnavailable?: boolean;
}

export function drawKeyFace({ iconSvg, title, isUnavailable = false }: KeyFace, look: KeyLook): string {
  const colors = resolveIconColors(iconSvg, getGlobalColors(), look.colorOverrides);
  const border = resolveBorderSettings(iconSvg, getGlobalBorderSettings(), look.borderOverrides);

  return assembleIcon({
    graphicSvg: iconSvg,
    ...(isUnavailable ? unavailableLook(colors, border) : { colors, border }),
    title: resolveTitleSettings(iconSvg, getGlobalTitleSettings(), look.titleOverrides, title),
    graphic: resolveGraphicSettings(getGlobalGraphicSettings(), look.graphicOverrides),
    bindingMissing: look.bindingMissing,
  });
}

/** What an action has to say about such keys. */
export interface StaticKeys<Settings> {
  readonly readSettings: (stored: unknown) => Settings;
  /** What the mode needs of the sim, or `null` for nothing. */
  readonly needs: (settings: Settings) => ModeNeeds | null;
  readonly face: (settings: Settings) => KeyFace;
}

/** The view of an action all of whose keys look the same in every state. */
export function staticKeyView<Settings>({ readSettings, needs, face }: StaticKeys<Settings>): SimKeyView {
  return {
    readSettings,
    needs,
    view: () => null,
    draw: (_shown, settings, look) => drawKeyFace(face(settings), look),
  } satisfies SimKeyView<Settings, null>;
}
