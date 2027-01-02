/** The mixer of a test that is not about sound: it plays nothing and accepts everything. */
import { initializeAudio } from "@iracedeck/audio-service";
import { silentLogger } from "@iracedeck/logger";

type AudioNative = Parameters<typeof initializeAudio>[1];

/** @param answers - What the mixer's own calls answer, by name; every other one answers `true` */
export function soundless(answers: Readonly<Record<string, (...args: never[]) => unknown>> = {}): AudioNative {
  const known: typeof answers = {
    isChannelPlaying: () => false,
    getAudioDevices: () => [{ index: 0, name: "Default", id: "default", isDefault: true }],
    ...answers,
  };

  return new Proxy({}, { get: (_, name) => known[String(name)] ?? (() => true) }) as AudioNative;
}

/** Ended by `_resetAudio()`. */
export function initializeSilentAudio(): void {
  initializeAudio(silentLogger, soundless());
}
