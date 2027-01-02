/**
 * What each volume, mute and talk control of Audio Controls asks for (#714),
 * on a key and on a dial, and which pairs of its two selects do anything.
 * Imports no icon, so the generator of `action-comms.json` reads it too.
 */
import { keybindFixed, type ModeNeeds } from "@iracedeck/deck-core";
import { all, bySetting, one, type PlainIntent, type PlainSteppedIntent } from "@iracedeck/sim-contract";

import {
  type AudioControlsSettings,
  type AudioDialSettings,
  type DialCategory,
  type InternalAudioCategory,
  isInternalAudioCategory,
} from "./audio-controls-settings.js";

/** iRaceDeck's own sounds: no sim has a say in them. */
const OWN_SOUND = keybindFixed();

const VOICE_CHAT_KEYS = {
  "volume-up": "voiceChat.volume.increase",
  "volume-down": "voiceChat.volume.decrease",
  mute: "voiceChat.toggleMute",
  "mute-driver": "voiceChat.toggleDriverMute",
} as const;

/** iRacing has no mute of the master volume. */
const MASTER_KEYS = {
  "volume-up": "sound.master.increase",
  "volume-down": "sound.master.decrease",
} as const;

/** What a key asks for, by `category`. */
export const AUDIO_CONTROLS_COMMANDS = {
  "push-to-talk": one("voiceChat.pushToTalk"),
  "voice-chat": bySetting("action", VOICE_CHAT_KEYS),
  master: bySetting("action", MASTER_KEYS),
  "race-engineer": OWN_SOUND,
  radar: OWN_SOUND,
} as const satisfies Record<AudioControlsSettings["category"], ModeNeeds>;

/** The volumes of the sim's own that a dial turns: louder and quieter. */
const SIM_VOLUMES = {
  "voice-chat": ["voiceChat.volume.increase", "voiceChat.volume.decrease"],
  master: ["sound.master.increase", "sound.master.decrease"],
  spotter: ["spotter.volume.increase", "spotter.volume.decrease"],
} as const satisfies Record<
  Exclude<DialCategory, InternalAudioCategory>,
  readonly [PlainSteppedIntent, PlainSteppedIntent]
>;

/**
 * What a dial's press asks for, by `dial.category`: a table per press, since a
 * press that meant something else in another Mode could not be labelled. A Mode
 * missing here does not offer the press. Of the sim's own only voice chat has a
 * mute, and a mute of whoever is talking (#863). The spotter has neither:
 * iRacing can only cut the call that is playing (#1015).
 */
const DIAL_PRESSES = {
  "mute-unmute": { "voice-chat": "voiceChat.toggleMute" },
  "mute-driver": { "voice-chat": "voiceChat.toggleDriverMute" },
  "skip-call": { spotter: "spotter.skipCall" },
} as const satisfies Partial<
  Record<AudioDialSettings["pressAction"], Readonly<Partial<Record<DialCategory, PlainIntent>>>>
>;

/** What a turn of the dial asks for, by `dial.category`, and a press, by `dial.pressAction`. */
export const AUDIO_CONTROLS_DIAL_COMMANDS = {
  "voice-chat": all(...SIM_VOLUMES["voice-chat"]),
  master: all(...SIM_VOLUMES.master),
  spotter: all(...SIM_VOLUMES.spotter),
  "race-engineer": OWN_SOUND,
  radar: OWN_SOUND,
  "push-to-talk": one("voiceChat.pushToTalk"),
  "mute-unmute": bySetting("dial.category", DIAL_PRESSES["mute-unmute"]),
  "mute-driver": bySetting("dial.category", DIAL_PRESSES["mute-driver"]),
  "skip-call": bySetting("dial.category", DIAL_PRESSES["skip-call"]),
} as const satisfies Record<DialCategory | Exclude<AudioDialSettings["pressAction"], "none">, ModeNeeds>;

/** The key's two selects. */
export type AudioKey = Pick<AudioControlsSettings, "category" | "action">;

/** What a press of the key asks the sim for once; `null` for one of iRaceDeck's own sounds, and for a pair that does nothing. */
export function keyIntent({ category, action }: AudioKey): PlainIntent | null {
  const intents: Partial<Record<AudioKey["action"], PlainIntent>> =
    category === "voice-chat" ? VOICE_CHAT_KEYS : category === "master" ? MASTER_KEYS : {};

  return intents[action] ?? null;
}

/**
 * Whether the key does anything when pressed (#1196). The settings page only
 * ever writes pairs that do, so `false` means a stored value it would never
 * write: an edited or imported profile, or one from a different build.
 */
export function isKeyAvailable(key: AudioKey): boolean {
  if (key.category === "push-to-talk") return true;

  if (isInternalAudioCategory(key.category)) return isVolumeStep(key.action);

  return keyIntent(key) !== null;
}

export function isVolumeStep(action: AudioKey["action"]): action is "volume-up" | "volume-down" {
  return action === "volume-up" || action === "volume-down";
}

/** What one step of the dial asks the sim for; `null` for one of iRaceDeck's own sounds. */
export function turnIntent(category: DialCategory, isClockwise: boolean): PlainSteppedIntent | null {
  if (isInternalAudioCategory(category)) return null;

  return SIM_VOLUMES[category][isClockwise ? 0 : 1];
}

/** What a press of the dial asks the sim for once; `null` where it asks for nothing, or its Mode does not offer it. */
export function dialPressIntent({ category, pressAction }: AudioDialSettings): PlainIntent | null {
  if (pressAction === "none" || pressAction === "push-to-talk") return null;

  const intents: Partial<Record<DialCategory, PlainIntent>> = DIAL_PRESSES[pressAction];

  return intents[category] ?? null;
}

/**
 * Whether the dial's press can fire in its Mode (#1196); never for `none`, the
 * absence of a press. What the host can do is the surface's concern: Push to
 * Talk needs a release that a Stream Dock knob never sends.
 */
export function isDialPressAvailable(dial: AudioDialSettings): boolean {
  if (dial.pressAction === "push-to-talk") return true;

  // iRaceDeck's own sounds are muted by their own switch.
  if (dial.pressAction === "mute-unmute" && isInternalAudioCategory(dial.category)) return true;

  return dialPressIntent(dial) !== null;
}

/** Everything the dial asks the sim for, for its missing-binding warning; `null` for nothing. */
export function dialNeeds(dial: AudioDialSettings): ModeNeeds | null {
  const press = dial.pressAction === "push-to-talk" ? "voiceChat.pushToTalk" : dialPressIntent(dial);
  const turns = isInternalAudioCategory(dial.category) ? [] : SIM_VOLUMES[dial.category];
  const intents = press === null ? turns : [...turns, press];

  return intents.length > 0 ? all(...intents) : null;
}
