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

/** An icon, and the title it has until the user writes another. */
export interface KeyFace {
  readonly iconSvg: string;
  readonly title: string;
}

export function drawKeyFace({ iconSvg, title }: KeyFace, look: KeyLook): string {
  return assembleIcon({
    graphicSvg: iconSvg,
    colors: resolveIconColors(iconSvg, getGlobalColors(), look.colorOverrides),
    title: resolveTitleSettings(iconSvg, getGlobalTitleSettings(), look.titleOverrides, title),
    border: resolveBorderSettings(iconSvg, getGlobalBorderSettings(), look.borderOverrides),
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
