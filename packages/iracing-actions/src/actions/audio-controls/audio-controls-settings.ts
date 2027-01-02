/**
 * Audio Controls settings schema (issue #782).
 *
 * One action, two surfaces (the #759 Fuel Service pattern): keypad settings
 * stay FLAT (`category` / `action`, shipped in stable 1.x); dial settings live
 * under the `dial` root object.
 */
import { CommonSettings } from "@iracedeck/deck-core";
import z from "zod";

import { adjustStyleSettingsFields } from "../../shared/adjust-style-settings.js";
import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";

/**
 * The iRaceDeck-internal audio categories, shared by both surfaces: they step
 * plugin-owned volume globals (Race Engineer voice, Radar ticks) and toggle a
 * feature gate instead of sending anything to iRacing.
 */
export const INTERNAL_AUDIO_CATEGORIES = ["race-engineer", "radar"] as const;
export type InternalAudioCategory = (typeof INTERNAL_AUDIO_CATEGORIES)[number];

const INTERNAL_AUDIO_CATEGORY_SET: ReadonlySet<string> = new Set<string>(INTERNAL_AUDIO_CATEGORIES);

/** Type guard: is this (keypad or dial) category one of iRaceDeck's own audio buses? */
export function isInternalAudioCategory(category: string): category is InternalAudioCategory {
  return INTERNAL_AUDIO_CATEGORY_SET.has(category);
}

/**
 * What a dial ROTATION can control. No `push-to-talk` here — on the dial, PTT
 * is a press action, not a rotate category. `spotter` (#809) is the iRacing
 * AI Spotter volume.
 */
export const DIAL_CATEGORIES = ["voice-chat", "master", "spotter", ...INTERNAL_AUDIO_CATEGORIES] as const;
export type DialCategory = (typeof DIAL_CATEGORIES)[number];

/**
 * What the dial's press does. Push to Talk lasts for as long as the press;
 * Mute / Unmute mutes the category, or switches one of iRaceDeck's own sounds
 * off and on; Mute a Driver (#863) and Skip Spotter Call (#1015) belong to
 * voice chat and to the spotter alone. What each asks for, and which category
 * offers it, is in `audio-controls-commands.ts`.
 */
export const DIAL_PRESS_ACTIONS = ["push-to-talk", "mute-unmute", "mute-driver", "skip-call", "none"] as const;
export type DialPressAction = (typeof DIAL_PRESS_ACTIONS)[number];

/**
 * Dial-surface settings, stored under the `dial` root key. All fields default,
 * so a keypad-only instance (or a fresh dial) parses `{}` to a full object.
 */
export const AudioDialSettings = z
  .object({
    // .catch per field, not just .default: an unrecognized value (a dial
    // configured on a newer build, or a hand-edited profile) then degrades
    // only that field instead of failing the whole parse, which would drop the
    // instance to full defaults and silently reset the keypad half too.
    category: z.enum(DIAL_CATEGORIES).default("voice-chat").catch("voice-chat"),
    pressAction: z.enum(DIAL_PRESS_ACTIONS).default("none").catch("none"),
  })
  // prefault (not default): a missing `dial` parses {} THROUGH the schema so
  // the per-field defaults apply — same shape as a partially-persisted object.
  .prefault({});

export type AudioDialSettings = z.infer<typeof AudioDialSettings>;

export const AudioControlsSettings = CommonSettings.extend({
  // Same per-field .catch as the dial fields: the two surfaces share one
  // settings blob, so an unrecognized keypad value must not take the dial's
  // configuration down with it (or vice versa).
  category: z
    .enum(["push-to-talk", "voice-chat", "master", ...INTERNAL_AUDIO_CATEGORIES])
    .default("push-to-talk")
    .catch("push-to-talk"),
  action: z.enum(["volume-up", "volume-down", "mute", "mute-driver"]).default("volume-up").catch("volume-up"),
  // Paired +/- key styles on the keypad volume keys (#1453): `keyStyle` and
  // `pairPosition`, both with `.catch`. Read only by a volume pair; any other
  // keypad pair keeps the stored value and ignores it.
  ...adjustStyleSettingsFields,
  dial: AudioDialSettings,
});

export type AudioControlsSettings = z.infer<typeof AudioControlsSettings>;

/** Parses raw settings, keeping every valid field when one is invalid (#1863). */
export function parseAudioControlsSettings(
  raw: unknown,
  onDropped?: (paths: readonly string[]) => void,
): AudioControlsSettings {
  return parseKeepingValidFields(AudioControlsSettings, raw, onDropped);
}
