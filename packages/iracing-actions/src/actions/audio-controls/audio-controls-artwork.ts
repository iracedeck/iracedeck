/** The icon of every key of Audio Controls. */
import type { KeyLook } from "@iracedeck/deck-core";
import masterMuteIconSvg from "@iracedeck/icons/audio-controls/master-mute.svg";
import masterVolumeDownIconSvg from "@iracedeck/icons/audio-controls/master-volume-down.svg";
import masterVolumeUpIconSvg from "@iracedeck/icons/audio-controls/master-volume-up.svg";
import pushToTalkIconSvg from "@iracedeck/icons/audio-controls/push-to-talk.svg";
import raceEngineerVolumeDownIconSvg from "@iracedeck/icons/audio-controls/race-engineer-volume-down.svg";
import raceEngineerVolumeUpIconSvg from "@iracedeck/icons/audio-controls/race-engineer-volume-up.svg";
import radarVolumeDownIconSvg from "@iracedeck/icons/audio-controls/radar-volume-down.svg";
import radarVolumeUpIconSvg from "@iracedeck/icons/audio-controls/radar-volume-up.svg";
import voiceChatMuteDriverIconSvg from "@iracedeck/icons/audio-controls/voice-chat-mute-driver.svg";
import voiceChatMuteIconSvg from "@iracedeck/icons/audio-controls/voice-chat-mute.svg";
import voiceChatVolumeDownIconSvg from "@iracedeck/icons/audio-controls/voice-chat-volume-down.svg";
import voiceChatVolumeUpIconSvg from "@iracedeck/icons/audio-controls/voice-chat-volume-up.svg";

import { drawKeyFace } from "../../shared/static-key.js";
import { renderVolumeKeyIconOrNull, type VolumeKeyDescription } from "../../shared/volume-key-styles.js";
import { INTERNAL_AUDIO_BUSES } from "./audio-buses.js";
import { type AudioKey, isKeyAvailable, isVolumeStep } from "./audio-controls-commands.js";
import { type AudioControlsSettings, isInternalAudioCategory } from "./audio-controls-settings.js";

/**
 * Flat record mapping "{category}-{action}" keys to imported SVGs.
 */
const AUDIO_ICONS: Record<string, string> = {
  "push-to-talk": pushToTalkIconSvg,
  "voice-chat-volume-up": voiceChatVolumeUpIconSvg,
  "voice-chat-volume-down": voiceChatVolumeDownIconSvg,
  "voice-chat-mute": voiceChatMuteIconSvg,
  "voice-chat-mute-driver": voiceChatMuteDriverIconSvg,
  "master-volume-up": masterVolumeUpIconSvg,
  "master-volume-down": masterVolumeDownIconSvg,
  "master-mute": masterMuteIconSvg,
  "race-engineer-volume-up": raceEngineerVolumeUpIconSvg,
  "race-engineer-volume-down": raceEngineerVolumeDownIconSvg,
  "radar-volume-up": radarVolumeUpIconSvg,
  "radar-volume-down": radarVolumeDownIconSvg,
};

/**
 * Title text for each category + action combination (format: "subLabel\nmainLabel")
 */
const AUDIO_CONTROLS_TITLES: Record<string, string> = {
  "push-to-talk": "TALK",
  "voice-chat-volume-up": "VOL UP\nVOICE",
  "voice-chat-volume-down": "VOL DOWN\nVOICE",
  "voice-chat-mute": "MUTE\nVOICE",
  "voice-chat-mute-driver": "MUTE\nDRIVER",
  "master-volume-up": "VOL UP\nMASTER",
  "master-volume-down": "VOL DOWN\nMASTER",
  "master-mute": "MUTE\nMASTER",
  "race-engineer-volume-up": "VOL UP\nENGINEER",
  "race-engineer-volume-down": "VOL DOWN\nENGINEER",
  "radar-volume-up": "VOL UP\nRADAR",
  "radar-volume-down": "VOL DOWN\nRADAR",
};

/**
 * The glyph for a `{category}-{action}` pair with no entry of its own in
 * {@link AUDIO_ICONS}: a pair the settings page never writes, such as Radar + Mute
 * (#1196). It draws what the stored action is, so the key does not pass for a
 * different control: before #1196 these fell back to the Push to Talk
 * microphone.
 */
const ACTION_GLYPHS: Record<AudioKey["action"], string> = {
  "volume-up": masterVolumeUpIconSvg,
  "volume-down": masterVolumeDownIconSvg,
  mute: masterMuteIconSvg,
  "mute-driver": voiceChatMuteDriverIconSvg,
};

/** Title lines for a pair with no entry in {@link AUDIO_CONTROLS_TITLES}: "{action}\n{category}". */
const ACTION_TITLE_LABELS: Record<AudioKey["action"], string> = {
  "volume-up": "VOL UP",
  "volume-down": "VOL DOWN",
  mute: "MUTE",
  "mute-driver": "MUTE DRIVER",
};

const CATEGORY_TITLE_LABELS: Record<Exclude<AudioKey["category"], "push-to-talk">, string> = {
  "voice-chat": "VOICE",
  master: "MASTER",
  "race-engineer": "ENGINEER",
  radar: "RADAR",
};

/**
 * Which volume a key turns, for its paired +/− style (#1453); `null` for a key
 * that is no volume key. Of iRaceDeck's own sounds it can show the level;
 * iRacing reports none of its own.
 */
function describeVolumeKey({ category, action }: AudioKey): VolumeKeyDescription | null {
  if (category === "push-to-talk" || !isVolumeStep(action)) return null;

  const label = CATEGORY_TITLE_LABELS[category];
  const direction = action === "volume-up" ? "increase" : "decrease";

  if (!isInternalAudioCategory(category)) return { label, direction };

  const bus = INTERNAL_AUDIO_BUSES[category];

  return { label, direction, readLevel: () => ({ level: bus.read(), enabled: bus.isEnabled() }) };
}

/**
 * The image of a key: a volume key in the style the user chose for it (#1453),
 * and any other with its own icon. A pair that does nothing when pressed always
 * carries the warning: no binding can make it work, but it must not pass for a
 * key that does (#1196).
 */
export function drawAudioKey(settings: AudioControlsSettings, look: KeyLook): string {
  const { category, action, keyStyle, pairPosition } = settings;
  const pair = category === "push-to-talk" ? category : `${category}-${action}`;
  const description = describeVolumeKey(settings);
  const styled =
    description &&
    renderVolumeKeyIconOrNull({ description, keyStyle, pairPosition, colorSourceSvg: AUDIO_ICONS[pair], ...look });

  if (styled) return styled;

  const face = {
    iconSvg: AUDIO_ICONS[pair] ?? ACTION_GLYPHS[action],
    title:
      AUDIO_CONTROLS_TITLES[pair] ??
      `${ACTION_TITLE_LABELS[action]}\n${CATEGORY_TITLE_LABELS[category as Exclude<typeof category, "push-to-talk">]}`,
  };

  return drawKeyFace(face, { ...look, bindingMissing: look.bindingMissing || !isKeyAvailable(settings) });
}
