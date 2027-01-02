/**
 * The two press sound Test buttons of the settings window (#269): the single
 * and the double bleep through the press sound player directly, whatever the
 * Press sound setting and the sim connection say, at the level a real press
 * plays at. The driver can so hear both before choosing, which is exactly
 * while the setting is still `none`.
 *
 * The Race Engineer's own previews are not here: they belong to the engineer.
 */
import type { PressSound } from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";

import { playPressSound } from "./press-sounds.js";

export type PressSoundPreviewKind = "press-tap" | "press-long";

const PREVIEWS: Readonly<Record<PressSoundPreviewKind, { sound: PressSound; name: string }>> = {
  "press-tap": { sound: "tap", name: "tap" },
  "press-long": { sound: "long", name: "long press" },
};

/** Type guard for a page-supplied kind (the window sends it as a string). */
export function isPressSoundPreviewKind(value: unknown): value is PressSoundPreviewKind {
  return typeof value === "string" && Object.hasOwn(PREVIEWS, value);
}

export function runPressSoundPreview(kind: PressSoundPreviewKind, logger: ILogger): void {
  const { sound, name } = PREVIEWS[kind];

  logger.info(`Playing press sound test: ${name}`);
  playPressSound(sound);
}
