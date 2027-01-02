/**
 * Global-settings migrations, in seven shapes: the one-shot key renames of
 * issue #953, the idempotent qualification of the Race Engineer voice id of
 * #1144, the seed-if-absent binding defaults of #1277, the marker-free
 * deletion of the retired keys (#1599, `cleanupRetiredSettings`,
 * documented on the function), the move of a changed default's exact old
 * value (#1679, `migrateFuelMarginDefault`), the same for a pair of binding
 * defaults that had each other's key (#2192, `migrateSwappedBindingDefaults`,
 * documented on the function), and the return of a binding default that could
 * not be read (#2279, `restoreUnreadableBindingDefaults`, likewise).
 *
 * **Renames.** When a persisted global-settings key is renamed (e.g. the Setup
 * Chassis spring binding keys, `setupChassisLeftSpring*` →
 * `setupChassisLrSpring*`), existing users still have their value stored under
 * the old key. `migrateGlobalSettingsKeys` copies each stored old-key value to
 * its new key (unless the new key already holds a value — a newer write wins)
 * and deletes the old key, exactly once.
 *
 * Timing: before the settings store has loaded the cache is pure schema
 * defaults with no passthrough keys, so absence of an old key proves
 * nothing. The migration therefore runs only once the stored settings are in
 * (`isSettingsStoreReady`), subscribing to settings changes until then.
 * All writes go through `updateGlobalSettings`/`deleteGlobalSettings`, so they
 * land in the plugin-owned store like every other write (#993).
 *
 * PASSTHROUGH KEYS ONLY. Both the "old key stored?" and "new key already
 * set?" checks read the parsed cache, where a `GlobalSettingsSchema`-declared
 * field ALWAYS holds at least its schema default — so for a schema-backed
 * rename the old value would never be copied (the default at the new key
 * counts as "already set") while the old key would still be deleted. Renaming
 * a schema-backed field needs a bespoke migration that reads the raw host
 * payload instead.
 *
 * **The voice id.** `migrateRaceEngineerVoiceId` is the other shape: not a
 * one-shot, and with no marker to say it ran. A stored `raceEngineerVoice`
 * from before voice ids were namespaced by pack (#1144) is a bare id; the
 * rule that maps it to the composite it meant is `qualifyVoiceId`, and a
 * composite value is never rewritten — so running it again is free, and a
 * marker would only add a second thing that can be wrong. It re-runs after
 * every voice-pack scan and every settings arrival because the answer can
 * change: a fresh launch still downloading `default` has no pack to qualify
 * against yet, and the value must be left as it is (never replaced by a
 * fallback the user did not choose) until the scan that installs it.
 *
 * It persists NOTHING until the managed pack is among the available voices.
 * The rule is managed-first, so before `default` has arrived the alphabetical
 * half would decide alone — and a leftover sideload declaring a voice called
 * `default` (refused before 3.3.0, never deleted) at the first 3.3.0 scan
 * would then have `<sideload>::default` written down for good, a voice the
 * user never heard. Waiting costs nothing: the resolver applies the same rule
 * at read time, so the engineer speaks meanwhile, and the scan that installs
 * `default` re-runs this and persists the right answer.
 *
 * **Binding defaults.** `seedBindingDefaultsIfAbsent` is the third shape: a
 * key binding an existing feature starts to need (#1277: Camera Controls'
 * Cycle by Track Order now taps iRacing's Next / Previous Car) has only ever
 * been written by its Property Inspector field, which saves its default when
 * it mounts over nothing. A user who never opened that panel has nothing
 * stored, so the feature would show the #612 missing-binding warning and do
 * nothing. The seed writes each given key's default, in exactly the value the
 * field would have saved (`defaultBindingStoredValue`), when the key has NEVER
 * been stored. Any stored value is left alone — a deliberately cleared `""`
 * included — so it is idempotent without a marker and runs at every start.
 *
 * It needs more than readiness. On a store that has not read the deck host (a
 * fresh start, the pending countdown, an abandoned migration, a file that
 * failed to parse) absence proves nothing — the user's binding may sit in the
 * host copy — and a later host answer is merged with the file winning for
 * passthrough keys, so a seeded default would permanently override it. The
 * seed therefore waits for `isSettingsStoreHostDerived()` too, and on such a
 * store simply does nothing that start; for a store not read YET (fresh, or
 * the countdown) the start whose host answer lands seeds. An ABANDONED store
 * (#1041) is excluded for good: its marker clears only when a later upgrade's
 * retry gets a real host answer, so it may never be seeded, and those users
 * see the #612 warning until they open a panel with the binding field.
 * Accepted (spec, 2026-09-28): seeding them would mean letting the host win
 * over the file for seeded keys in the migration merge — a change to the
 * settings write path for a small group.
 *
 * **A changed default.** `migrateFuelMarginDefault` is the fifth shape: a
 * schema default that changed (`fuelCalloutMarginLaps`, 0.3 → 0) reaches new
 * installs only, because every start persists the whole parsed cache, so every
 * existing install has the old default written down whether or not anyone
 * chose it. The migration moves a stored value of EXACTLY the old default to
 * the new one, once, and records that it ran in a durable marker written in the
 * same call. Unlike the seed it runs on an abandoned store; like the seed it
 * waits on a store not read from the host yet. The function says why.
 */
import {
  defaultBindingStoredValue,
  ENSURED_VOICE_PACK_ID,
  keyForCode,
  parseDefaultKeyBinding,
} from "@iracedeck/app-constants";
import { qualifyVoiceId, splitVoiceId } from "@iracedeck/callout-script";
import type { ILogger } from "@iracedeck/logger";

import {
  deleteGlobalSettings,
  getGlobalSettings,
  getSettingsStoreHostDerivation,
  isSettingsStoreReady,
  KeyBindingValueSchema,
  onGlobalSettingsChange,
  runOnceSettingsStoreReady,
  type SettingsStoreHostDerivation,
  updateGlobalSettings,
} from "./global-settings.js";

/**
 * Migrate renamed global-settings keys, now or as soon as the first real
 * settings payload arrives.
 *
 * @param renames - Map of old key → new key
 * @param logger - Optional logger for migration reporting
 * @returns A disposer that cancels a still-pending migration (for tests)
 */
export function migrateGlobalSettingsKeys(renames: Record<string, string>, logger?: ILogger): () => void {
  return runOnceSettingsStoreReady(() => {
    const settings = getGlobalSettings();
    const writes: Record<string, unknown> = {};
    const deletes: string[] = [];
    const migrated: string[] = [];

    for (const [oldKey, newKey] of Object.entries(renames)) {
      const oldValue = settings[oldKey];

      if (oldValue === undefined) continue;

      if (settings[newKey] === undefined) {
        writes[newKey] = oldValue;
      }

      deletes.push(oldKey);
      migrated.push(`${oldKey} -> ${newKey}`);
    }

    if (Object.keys(writes).length > 0) updateGlobalSettings(writes);

    if (deletes.length > 0) deleteGlobalSettings(deletes);

    if (migrated.length > 0) {
      logger?.info("Migrated renamed global settings keys");
      logger?.debug(`Migrated: ${migrated.join(", ")}`);
    }
  });
}

/**
 * Persist the qualified form of a bare stored `raceEngineerVoice` (#1144):
 * `default::<id>` when the managed pack provides it, else the alphabetically
 * first pack that does — the read `resolveActiveRaceEngineerVoice` already
 * makes, written down. No-op (returns `false`) before the store is ready,
 * since the cache then holds the schema default rather than the user's value;
 * before the managed pack is among `availableVoices` (see the module comment
 * for the sideload it protects against); and whenever qualification changes
 * nothing: an empty value, a composite, or a bare id no available voice
 * provides yet. Idempotent — safe to call after every scan and every settings
 * arrival.
 *
 * @param availableVoices - The composite ids currently available (`_raceEngineerVoices`)
 * @returns whether a write was made
 */
export function migrateRaceEngineerVoiceId(availableVoices: readonly string[], logger?: ILogger): boolean {
  if (!isSettingsStoreReady()) return false;

  if (!availableVoices.some((id) => splitVoiceId(id)?.packId === ENSURED_VOICE_PACK_ID)) return false;

  const stored = getGlobalSettings().raceEngineerVoice ?? "";
  const qualified = qualifyVoiceId(stored, availableVoices, ENSURED_VOICE_PACK_ID);

  if (qualified === stored) return false;

  updateGlobalSettings({ raceEngineerVoice: qualified });
  logger?.info("Qualified the Race Engineer voice with its pack");
  logger?.debug(`${stored} -> ${qualified}`);

  return true;
}

/**
 * The global settings retired for good, each once it left
 * `GlobalSettingsSchema`. A name here is never reused: a copy brought back by
 * an older page or a late host merge must stay meaningless.
 *
 * - `disableWhenDisconnected` (#1599) promised that presses are ignored while
 *   iRacing is not connected; nothing ever ignored them. NOTHING CARRIES OVER
 *   to its successor `showDisconnectedState`, off for everyone: an old `false`
 *   would only restate the new default, and an old `true` was never a choice,
 *   since every install persisted the schema default `true`.
 * - `calloutEnabledFlagTenToGo` and `calloutEnabledFlagFiveToGo` (#1975)
 *   switched the calls iRacing's own flags raised. The laps-to-go marks that
 *   replace them have a setting each, 10 and 5 on by default as this pair was,
 *   and nothing carries over: someone who had switched the pair off starts
 *   from the new defaults (epic #939).
 */
export const RETIRED_SETTING_KEYS: readonly string[] = [
  "disableWhenDisconnected",
  "calloutEnabledFlagTenToGo",
  "calloutEnabledFlagFiveToGo",
];

/**
 * Delete every retired key ({@link RETIRED_SETTING_KEYS}) from the settings
 * file, now or as soon as the stored settings are in.
 *
 * A retired key's old value decides nothing, so it is simply deleted. Left in
 * the file it would read as a live setting to anyone editing
 * `global-settings.json` by hand.
 *
 * Marker-free: done and not-done are told apart by the key being in the cache
 * or not, so it runs at every start once the store is ready
 * (`runOnceSettingsStoreReady`) and writes only when a key is there. A copy
 * brought back later (a whole-snapshot frame from an older page, a late
 * `mergeMigration` on a `_migrationPending` store, a downgrade to an older
 * version writing its default back) is deleted at the next start, which is
 * harmless because nothing reads it. It needs no
 * `isSettingsStoreHostDerived()` gate, unlike `seedBindingDefaultsIfAbsent`:
 * it decides nothing on the ABSENCE of a key and destroys nothing anyone
 * reads.
 *
 * Only correct once a key has left `GlobalSettingsSchema`: a declared field
 * always holds its default in the cache and would come straight back.
 *
 * @param logger - Optional logger for cleanup reporting
 * @returns A disposer that cancels a still-pending cleanup (for tests)
 */
export function cleanupRetiredSettings(logger?: ILogger): () => void {
  return runOnceSettingsStoreReady(() => {
    const storedKeys = (): string[] => RETIRED_SETTING_KEYS.filter((key) => key in getGlobalSettings());
    const stored = storedKeys();

    if (stored.length === 0) return;

    deleteGlobalSettings(stored);

    // `deleteGlobalSettings` reports nothing: a delete whose result fails to
    // parse is skipped with its own error line. Read back rather than claim it.
    const left = storedKeys();

    if (left.length > 0) {
      logger?.warn("Retired global settings could not be deleted");
      logger?.debug(`Still stored: ${left.join(", ")}`);

      return;
    }

    logger?.info("Deleted retired global settings");
    logger?.debug(`Deleted: ${stored.join(", ")}`);
  });
}

/** What the seed logs when the store is not host-derived, per reason. */
const NOT_SEEDED: Readonly<Record<Exclude<SettingsStoreHostDerivation, "host-derived">, string>> = {
  "not-ready": "Binding defaults not seeded: the settings store is not ready",
  "not-read-yet":
    "Binding defaults not seeded: the stored settings have not been read from the deck host yet; a start whose host answer lands will seed them",
  abandoned:
    "Binding defaults not seeded: the migration from the deck host was given up on; binding defaults are left to the user",
  unparseable: "Binding defaults not seeded: the stored settings could not be parsed",
};

/**
 * Store each binding's default under its key when that key has never been
 * stored (#1277), now or as soon as the stored settings are in.
 *
 * "Never stored" is `undefined` in the cache. The keys this is for are
 * passthrough bindings, absent from `GlobalSettingsSchema`, so once the store
 * is ready a missing key really is one the user never wrote — the reason the
 * header gives for renames holds here too: a schema-declared key always holds
 * at least its default, so seeding one would do nothing. Any stored value,
 * `""` and `null` included, is kept: a cleared binding is the user's choice.
 * The Property Inspector field keeps to the same rule (#967).
 *
 * Each default is the short string of `key-bindings.json` (`"V"`,
 * `"Shift+V"`), written as the JSON the binding field saves for it
 * (`defaultBindingStoredValue`, the field's own parser). A default naming no
 * recordable key is skipped with a warning. Nothing is stored,
 * by the field neither, because a stored `""` reads as a binding the user
 * cleared, and a key that is no longer absent would never be seeded again once
 * the default is fixed.
 *
 * Runs once per start, at the first moment the store is ready
 * (`runOnceSettingsStoreReady`). It writes only when the store is host-derived
 * (`isSettingsStoreHostDerived`, see the module comment), and otherwise logs
 * why not and does nothing this start. A store not read from the host yet is
 * seeded by the start whose host answer lands; an ABANDONED store (#1041) is
 * excluded for good — its users see the #612 warning until they open a panel
 * with the binding field. The success line is logged only for keys the write
 * actually stored (re-read from the cache); a write the settings parse
 * rejected is reported as a warning.
 *
 * @param defaults - Map of global-settings key → default binding string
 * @param logger - Optional logger for seed reporting
 * @returns A disposer that cancels a still-pending seed (for tests)
 */
export function seedBindingDefaultsIfAbsent(defaults: Readonly<Record<string, string>>, logger?: ILogger): () => void {
  return runOnceSettingsStoreReady(() => {
    const derivation = getSettingsStoreHostDerivation();

    if (derivation !== "host-derived") {
      logger?.info(NOT_SEEDED[derivation]);

      return;
    }

    const settings = getGlobalSettings();
    const writes: Record<string, string> = {};

    for (const [key, text] of Object.entries(defaults)) {
      if (settings[key] !== undefined) continue;

      const value = defaultBindingStoredValue(text);

      if (value === undefined) {
        logger?.warn("Binding default names no key; not seeded");
        logger?.debug(`${key}: ${JSON.stringify(text)}`);
        continue;
      }

      writes[key] = value;
    }

    const keys = Object.keys(writes);

    if (keys.length === 0) return;

    updateGlobalSettings(writes);

    // `updateGlobalSettings` reports nothing: a write whose parse fails is
    // dropped with its own error line, and salvage can drop single keys. Read
    // back what landed rather than claiming the seed.
    const stored = getGlobalSettings();
    const landed = keys.filter((key) => stored[key] === writes[key]);
    const rejected = keys.filter((key) => stored[key] !== writes[key]);

    if (landed.length > 0) {
      logger?.info("Seeded default key bindings");
      logger?.debug(`Seeded: ${landed.join(", ")}`);
    }

    if (rejected.length > 0) {
      logger?.warn("Binding default seed write was rejected");
      logger?.debug(`Not stored: ${rejected.join(", ")}`);
    }
  });
}

/**
 * Passthrough marker recording that {@link migrateFuelMarginDefault} has run
 * (#1679). Holds the plugin version that ran it (`true` when that version is
 * unknown), the `_migrationAbandoned` shape (#1047). Durable and never
 * run-scoped: without it the next start would move a 0.3 the user chose again
 * once the migration had run.
 */
export const FUEL_MARGIN_DEFAULT_MIGRATED_KEY = "_fuelMarginDefaultMigrated";

/**
 * The `fuelCalloutMarginLaps` schema default before #1679. Every install that
 * started under it persisted it, so a stored 0.3 says nothing about a choice.
 * Compared exactly (`===`) against the parsed cache: any other value, 0.2 or
 * 0.4 included, can only have been set on the slider.
 */
const OLD_FUEL_MARGIN_DEFAULT_LAPS = 0.3;

/** The `fuelCalloutMarginLaps` default since #1679, which the old one moves to. */
const NEW_FUEL_MARGIN_DEFAULT_LAPS = 0;

/**
 * Whether a done-marker ({@link FUEL_MARGIN_DEFAULT_MIGRATED_KEY},
 * {@link SWAPPED_BINDING_DEFAULTS_MIGRATED_KEY},
 * {@link UNREADABLE_BINDING_DEFAULTS_RESTORED_KEY}) records a run: `true`, or a
 * non-blank version string other than `"false"` — the shape the migration
 * writes. Any other stored value (`false`, `""`, `0`, `null`) is a marker
 * nobody wrote as a record of a run, so the migration runs again.
 */
function isMarkedMigrated(marker: unknown): boolean {
  if (marker === true) return true;

  return typeof marker === "string" && marker.trim() !== "" && marker.trim().toLowerCase() !== "false";
}

/** What the fuel-margin migration logs (debug) when the store's state makes it wait, per reason. */
const FUEL_MARGIN_NOT_MIGRATED: Readonly<Record<"not-ready" | "not-read-yet" | "unparseable", string>> = {
  "not-ready": "Fuel margin default migration skipped: the settings store is not ready",
  "not-read-yet":
    "Fuel margin default migration skipped: the stored settings have not been read from the deck host yet; a start whose host answer lands will run it",
  unparseable:
    "Fuel margin default migration skipped: the stored settings could not be parsed; a start with a readable file will run it",
};

/**
 * Move a stored `fuelCalloutMarginLaps` of exactly the old default 0.3 to the
 * new default 0, once (#1679), now or as soon as the stored settings are in.
 *
 * **What it moves.** Only the number 0.3 as the parsed cache holds it. A
 * schema default reaches new installs only — every start writes the whole
 * parsed cache back to the file — so every existing install has 0.3 stored
 * whether or not anyone chose it, and #1599's rule applies: a value every
 * install persisted as a default is not a user's choice. Any other value is
 * one, and is left alone; never widen this to a range (`≤ 0.3`), which would
 * overwrite a deliberate 0.1 or 0.2. A user who picked 0.3 on purpose cannot be
 * told apart from one who never touched the slider and is moved too; the
 * changelog says so, and the slider puts it back.
 *
 * **Marked done.** {@link FUEL_MARGIN_DEFAULT_MIGRATED_KEY}, holding
 * `pluginVersion` (`true` when blank or unknown), is written in the SAME
 * `updateGlobalSettings` call as the value, and written even when nothing
 * moved, so a user who sets 0.3 again once it has run keeps it at every later
 * start. Before then, on a store that has not read the deck host yet, a 0.3
 * set on the slider counts as the former default and yields to the host's
 * value when its answer lands (`FORMER_SCHEMA_DEFAULTS` in `mergeMigration`):
 * the same premise that already lets any default-valued key in such a file
 * yield to the host. Done is the shape its writer leaves, `true` or a version
 * string ({@link isMarkedMigrated}); anything else under the key (a
 * hand-edited `false`, `""`, `0`) counts as not run, so it is run and the
 * marker rewritten, and the snapshot, which keeps only that shape, never shows
 * an install as unmarked while the migration treats it as done.
 *
 * **When it runs.** Once per start, at the first moment the store is ready
 * (`runOnceSettingsStoreReady`), until marked. It reads
 * `getSettingsStoreHostDerivation()` first:
 *
 * - `host-derived` — runs.
 * - `abandoned` (#1041) — runs, unlike the #1277 seed. Its file is the
 *   settings, and a later upgrade's re-ask merges the host UNDER the file
 *   (`{ ...host, ...file }`), so the moved 0 survives it.
 * - `not-read-yet` (the `_migrationPending` countdown, or a fresh start whose
 *   host read timed out) — writes nothing, marker included. When the host's
 *   answer lands, `mergeMigration` lets the host's value win over the file's
 *   default, whether the file was born under the new default 0 or, written by
 *   an older build, under the old 0.3 (`FORMER_SCHEMA_DEFAULTS`); a
 *   default-valued file key loses either way. A passthrough marker survives
 *   the merge, so a marker written now would leave a host's 0.3 in place for
 *   good. The start whose host answer lands runs it.
 * - `unparseable` — writes nothing, marker included. The cache is then only
 *   schema defaults (already 0) and the real file is left untouched on disk; a
 *   marker over defaults would mark done an install whose file still holds 0.3.
 *   The next start with a readable file runs it.
 *
 * `updateGlobalSettings` reports nothing — a write whose parse fails is dropped
 * with its own error line — so the result is read back: info when the value
 * moved, debug when only the marker was written, and a warning when either did
 * not land.
 *
 * @param pluginVersion - The running plugin version (`getPluginVersion()`); the settings package cannot read it
 * @param logger - Optional logger for migration reporting
 * @returns A disposer that cancels a still-pending migration (for tests)
 */
export function migrateFuelMarginDefault(pluginVersion: string | undefined, logger?: ILogger): () => void {
  return runOnceSettingsStoreReady(() => {
    if (isMarkedMigrated(getGlobalSettings()[FUEL_MARGIN_DEFAULT_MIGRATED_KEY])) return;

    const derivation = getSettingsStoreHostDerivation();

    if (derivation !== "host-derived" && derivation !== "abandoned") {
      logger?.debug(FUEL_MARGIN_NOT_MIGRATED[derivation]);

      return;
    }

    const before = getGlobalSettings().fuelCalloutMarginLaps;
    const move = before === OLD_FUEL_MARGIN_DEFAULT_LAPS;
    const marker = pluginVersion?.trim() || true;

    updateGlobalSettings(
      move
        ? { fuelCalloutMarginLaps: NEW_FUEL_MARGIN_DEFAULT_LAPS, [FUEL_MARGIN_DEFAULT_MIGRATED_KEY]: marker }
        : { [FUEL_MARGIN_DEFAULT_MIGRATED_KEY]: marker },
    );

    const stored = getGlobalSettings();
    const markerLanded = stored[FUEL_MARGIN_DEFAULT_MIGRATED_KEY] === marker;
    const valueLanded = !move || stored.fuelCalloutMarginLaps === NEW_FUEL_MARGIN_DEFAULT_LAPS;

    if (!markerLanded || !valueLanded) {
      logger?.warn("Fuel margin default migration write was rejected");
      logger?.debug(
        `Stored after the write: fuelCalloutMarginLaps=${JSON.stringify(stored.fuelCalloutMarginLaps)}, ${FUEL_MARGIN_DEFAULT_MIGRATED_KEY}=${JSON.stringify(stored[FUEL_MARGIN_DEFAULT_MIGRATED_KEY] ?? null)}`,
      );

      return;
    }

    if (move) {
      logger?.info("Fuel margin moved from the old default 0.3 to 0");
      logger?.debug(`Marked ${FUEL_MARGIN_DEFAULT_MIGRATED_KEY}: ${JSON.stringify(marker)}`);

      return;
    }

    logger?.debug(
      `Fuel margin default migration marked done; nothing to move (stored ${JSON.stringify(before)}, marked ${JSON.stringify(marker)})`,
    );
  });
}

/** Two opposite bindings whose defaults had each other's key (#2192). */
export interface SwappedBindingPair {
  /** Global-settings key of the first binding, and the wrong default it used to have. */
  first: { setting: string; oldDefault: string };
  /** Global-settings key of the opposite binding, and the wrong default it used to have. */
  second: { setting: string; oldDefault: string };
}

/**
 * Passthrough marker recording that {@link migrateSwappedBindingDefaults} has
 * run (#2192). Same shape and lifetime as {@link FUEL_MARGIN_DEFAULT_MIGRATED_KEY}:
 * without it a pair the user swapped back on purpose would move again.
 */
export const SWAPPED_BINDING_DEFAULTS_MIGRATED_KEY = "_swappedBindingDefaultsMigrated";

/** What the swapped-defaults migration logs (debug) when the store's state makes it wait, per reason. */
const SWAPPED_BINDINGS_NOT_MIGRATED: Readonly<Record<"not-ready" | "not-read-yet" | "unparseable", string>> = {
  "not-ready": "Swapped binding defaults migration skipped: the settings store is not ready",
  "not-read-yet":
    "Swapped binding defaults migration skipped: the stored settings have not been read from the deck host yet; a start whose host answer lands will run it",
  unparseable:
    "Swapped binding defaults migration skipped: the stored settings could not be parsed; a start with a readable file will run it",
};

/**
 * Whether a stored value is the keyboard binding a default string names: the
 * same physical key and the same set of modifiers. Both stored forms count, the
 * JSON string and the object (#1037), and `displayKey` is ignored, as #967
 * defines equality with a default. A value without a `code` is compared by its
 * `key`.
 */
function isStoredDefault(stored: unknown, defaultText: string): boolean {
  const expected = parseDefaultKeyBinding(defaultText);

  if (expected === undefined) return false;

  let raw = stored;

  if (typeof stored === "string") {
    try {
      raw = JSON.parse(stored);
    } catch {
      return false;
    }
  }

  const parsed = KeyBindingValueSchema.safeParse(raw);

  if (!parsed.success) return false;

  const { code, key, modifiers } = parsed.data;
  const storedKey = code ? keyForCode(code) : key.toLowerCase();
  const held = new Set<string>(modifiers);

  return (
    storedKey === expected.key &&
    held.size === expected.modifiers.length &&
    expected.modifiers.every((modifier) => held.has(modifier))
  );
}

/**
 * Exchange the stored keys of each pair whose defaults were the wrong way
 * round, once (#2192), now or as soon as the stored settings are in.
 *
 * A binding field stores its default when its panel first opens, so an existing
 * user has the wrong pair written down and a corrected default never reaches
 * them. A pair is exchanged only when BOTH stored values are exactly its old
 * defaults ({@link isStoredDefault}); a SimHub role, another key, a cleared or
 * absent binding, or a pair already corrected leaves the whole pair alone.
 * Someone who made up for the wrong default elsewhere, in the sim or by picking
 * the opposite direction on the key, cannot be told apart and is moved too; the
 * changelog says so.
 *
 * The marker, when it runs and why it waits on a store not read from the host
 * are {@link migrateFuelMarginDefault}'s, with one difference. A binding can be
 * absent from the file, unlike a schema field, and on an `abandoned` store it
 * may still sit in the host's copy, which a later upgrade's re-ask merges in
 * (#1047). So such a store is left alone, unmarked, until it holds every
 * binding. Opening Key Bindings in the settings window stores them all; an
 * action's panel cannot write to an abandoned store.
 *
 * @param pairs - The pairs, each with the wrong defaults it had
 * @param pluginVersion - The running plugin version (`getPluginVersion()`)
 * @param logger - Optional logger for migration reporting
 * @returns A disposer that cancels a still-pending migration (for tests)
 */
export function migrateSwappedBindingDefaults(
  pairs: readonly SwappedBindingPair[],
  pluginVersion: string | undefined,
  logger?: ILogger,
): () => void {
  return runOnceSettingsStoreReady(() => {
    const settings = getGlobalSettings();

    if (isMarkedMigrated(settings[SWAPPED_BINDING_DEFAULTS_MIGRATED_KEY])) return;

    const derivation = getSettingsStoreHostDerivation();

    if (derivation !== "host-derived" && derivation !== "abandoned") {
      logger?.debug(SWAPPED_BINDINGS_NOT_MIGRATED[derivation]);

      return;
    }

    if (
      derivation === "abandoned" &&
      pairs.some(({ first, second }) => settings[first.setting] === undefined || settings[second.setting] === undefined)
    ) {
      logger?.debug(
        "Swapped binding defaults migration skipped: the migration from the deck host was given up on and a binding is not stored; the host may still hold it",
      );

      return;
    }

    const writes: Record<string, unknown> = {
      [SWAPPED_BINDING_DEFAULTS_MIGRATED_KEY]: pluginVersion?.trim() || true,
    };
    const moved: string[] = [];

    for (const { first, second } of pairs) {
      const firstStored = settings[first.setting];
      const secondStored = settings[second.setting];

      if (!isStoredDefault(firstStored, first.oldDefault) || !isStoredDefault(secondStored, second.oldDefault)) {
        continue;
      }

      writes[first.setting] = secondStored;
      writes[second.setting] = firstStored;
      moved.push(first.setting, second.setting);
    }

    updateGlobalSettings(writes);

    // `updateGlobalSettings` reports nothing: read back what landed.
    const stored = getGlobalSettings();
    const rejected = Object.keys(writes).filter((key) => JSON.stringify(stored[key]) !== JSON.stringify(writes[key]));

    if (rejected.length > 0) {
      logger?.warn("Swapped binding defaults migration write was rejected");
      logger?.debug(`Not stored: ${rejected.join(", ")}`);

      return;
    }

    if (moved.length > 0) logger?.info("Corrected key bindings stored from swapped defaults");

    logger?.debug(`Swapped binding defaults migration marked done; moved: ${moved.join(", ") || "none"}`);
  });
}

/**
 * Passthrough marker recording that {@link restoreUnreadableBindingDefaults} has
 * run (#2279). Same shape and lifetime as {@link FUEL_MARGIN_DEFAULT_MIGRATED_KEY}:
 * without it a binding the user clears would get its default back at every start.
 */
export const UNREADABLE_BINDING_DEFAULTS_RESTORED_KEY = "_unreadableBindingDefaultsRestored";

/**
 * Store the default of each binding whose default named a key iRaceDeck did not
 * know, once (#2279), now or as soon as the stored settings are in.
 *
 * The binding field stored `""` for such a default when its panel opened, and
 * went on doing so at every later opening. Since #967 a stored `""` is a binding
 * the user cleared, so these would stay empty for good although their default can
 * be read now. No user's choice is lost: until #967 a cleared binding never
 * lasted past the next opening of its panel. Only exactly `""` is replaced. A
 * binding never stored gets its default from its field, as always.
 *
 * The marker is {@link migrateFuelMarginDefault}'s. When it runs differs: once
 * every binding is stored, whatever the store's state, since a binding in the
 * file wins over anything the host still sends. An absent one may yet arrive from
 * the host as `""`, so it waits. If the binding is stored while it waits, this
 * version's field stored it, and an empty one was cleared by the user: the
 * migration is then marked done and restores only what was empty at the start.
 *
 * A panel without a settings channel saves a Clear to the host alone, where it
 * looks like the old field's `""`. The field therefore stores the marker with an
 * empty value (`cleared-marker` on `<ird-key-binding>`).
 *
 * @param defaults - Map of global-settings key → default binding string
 * @param pluginVersion - The running plugin version (`getPluginVersion()`)
 * @param logger - Optional logger for migration reporting
 * @returns A disposer that cancels a still-pending migration (for tests)
 */
export function restoreUnreadableBindingDefaults(
  defaults: Readonly<Record<string, string>>,
  pluginVersion: string | undefined,
  logger?: ILogger,
): () => void {
  const bindings = Object.entries(defaults);
  let stopWaiting: (() => void) | undefined;

  const finish = (emptyKeys: ReadonlySet<string>): void => {
    const settings = getGlobalSettings();
    const restored: Record<string, string> = {};

    for (const [key, text] of bindings) {
      const value = defaultBindingStoredValue(text);

      if (emptyKeys.has(key) && settings[key] === "" && value !== undefined) restored[key] = value;
    }

    const writes: Record<string, unknown> = {
      ...restored,
      [UNREADABLE_BINDING_DEFAULTS_RESTORED_KEY]: pluginVersion?.trim() || true,
    };

    updateGlobalSettings(writes);

    // `updateGlobalSettings` reports nothing: read back what landed.
    const stored = getGlobalSettings();
    const rejected = Object.keys(writes).filter((key) => stored[key] !== writes[key]);

    if (rejected.length > 0) {
      logger?.warn("Unreadable binding defaults write was rejected");
      logger?.debug(`Not stored: ${rejected.join(", ")}`);

      return;
    }

    const keys = Object.keys(restored);

    if (keys.length > 0) logger?.info("Restored key binding defaults that could not be read before");

    logger?.debug(`Unreadable binding defaults marked done; restored: ${keys.join(", ") || "none"}`);
  };

  const cancel = runOnceSettingsStoreReady(() => {
    const settings = getGlobalSettings();

    if (isMarkedMigrated(settings[UNREADABLE_BINDING_DEFAULTS_RESTORED_KEY])) return;

    const emptyKeys = new Set(bindings.map(([key]) => key).filter((key) => settings[key] === ""));
    const allStored = (): boolean => bindings.every(([key]) => getGlobalSettings()[key] !== undefined);

    if (allStored()) {
      finish(emptyKeys);

      return;
    }

    logger?.debug("Unreadable binding defaults not restored yet: a binding has not been stored");
    stopWaiting = onGlobalSettingsChange(() => {
      if (!allStored()) return;

      stopWaiting?.();
      finish(emptyKeys);
    });
  });

  return () => {
    cancel();
    stopWaiting?.();
  };
}
