/**
 * The small surface of `@iracedeck/settings` the consent state reads and
 * writes through (spec §6.1): the toggle, the asked marker and the consent
 * scope live in the global settings, and the service listens for the toggle.
 * {@link globalSettingsPort} is the real one; the tests pass a fake.
 */
import {
  deleteGlobalSettings,
  getGlobalSettings,
  isSettingsStoreReady,
  onGlobalSettingsChange,
  updateGlobalSettings,
  whenSettingsStoreSettled,
} from "@iracedeck/settings";

export interface UsageSettingsPort {
  /** The global settings as the cache holds them, passthrough keys kept. */
  read(): Readonly<Record<string, unknown>>;
  /** Merge `partial` into the global settings (`updateGlobalSettings`). */
  update(partial: Record<string, unknown>): void;
  /** Remove keys (`deleteGlobalSettings`). */
  remove(keys: readonly string[]): void;
  /** Every change, with the settings after it. Returns the unsubscribe. */
  onChange(listener: (settings: Readonly<Record<string, unknown>>) => void): () => void;
  /** Resolves once the settings load has settled (`whenSettingsStoreSettled`). */
  whenSettled(): Promise<void>;
  /**
   * Whether the cache holds the stored settings (`isSettingsStoreReady`).
   * Settled is not ready: on the store's unreadable-file give-up the cache is
   * schema defaults, which the service must not act on.
   */
  isReady(): boolean;
}

/** The port over `@iracedeck/settings`' global settings. */
export const globalSettingsPort: UsageSettingsPort = {
  // The typed settings widen to a record: the consent keys are read through
  // their app-constants names, and a passthrough key reads as unknown.
  read: () => getGlobalSettings(),
  update: (partial) => updateGlobalSettings(partial),
  remove: (keys) => deleteGlobalSettings(keys),
  onChange: (listener) => onGlobalSettingsChange((settings) => listener(settings)),
  whenSettled: () => whenSettingsStoreSettled(),
  isReady: () => isSettingsStoreReady(),
};
