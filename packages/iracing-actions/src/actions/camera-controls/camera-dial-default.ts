/**
 * The Mode a Camera Controls dial that never stored one starts on (#1806, spec
 * decision 5).
 *
 * The car picks moved to Replay Control, so a newly placed Camera Controls dial
 * starts on Cycle Camera. A dial placed before that keeps Cycle by Car #, the
 * schema's default it has always read: the persisted-settings contract forbids
 * turning a working dial into something else. The two are told apart the way
 * Tire Service tells its keys apart (`isPreExisting`): every key and dial is
 * stamped with `addedWithVersion` at its first appearance (#315), so
 *
 * - a stamp older than {@link CAMERA_DIAL_DEFAULT_SINCE}, or no stamp beside
 *   other stored keys, is an old dial and reads `car-number`;
 * - settings with nothing in them (a dial at its first appearance, before the
 *   base stamps it), or a stamp at or after the threshold, is a new dial and
 *   reads `camera`.
 *
 * The judgement is made from the settings as the host delivers them at the
 * dial's appearance, before `BaseAction.onWillAppear` stamps them, and the
 * action persists its answer once, only while `dial.mode` is unset
 * ({@link dialModeUpdate}), so a stored Mode is never rewritten and a key's
 * settings are never touched. An unstamped dial gets its answer in the base's
 * stamp write itself (`firstAppearanceUpdate`, #1840): written apart, a host
 * that took the stamp and refused the Mode would leave an old dial stamped
 * with this release, which its next appearance would read as new. A dial that
 * does store a Mode keeps it: the
 * action records the Mode each dial resolved to (its stored one, else this
 * default) and reads that one for later settings that drop the Mode, never
 * this default over a Mode the dial had. Those settings are only read: a
 * settings event never writes the Mode back, so overlapping settings events can
 * never land an older Mode after a newer one. The one write after the
 * appearance is the stamp's (#1794): the base holds the stamp and re-writes it
 * when a Property Inspector's whole-form write from an older view drops it,
 * and the Mode rides with it, the newest Mode the dial was delivered, else its
 * appearance's, and only onto settings that store none. That relaxes #1806's
 * decision 5 for the re-written stamp alone, so an old dial is never left
 * stamped with this release and no Mode; recorded in
 * docs/superpowers/specs/2026-11-29-issue-1794-settings-writes-onto-newest.md. A development build stamps `3.10.0-dev.N`,
 * which semver orders before `3.10.0`: such a dial reads old when its
 * first-appearance write failed, which is intended — the threshold decides
 * only then, since a dial that appeared has its Mode stored.
 *
 * The Property Inspector holds copies of {@link defaultDialMode} and
 * {@link storedDialMode} to draw the same Mode (`camera-focus.ejs`), held to
 * these by its test: for settings that drop the Mode it draws the last one it
 * saw the dial store, as the action reads, and this default only before that.
 */
import type { ContextSettingsUpdater } from "@iracedeck/deck-core";
import { lt, valid } from "semver";

import { DIAL_MODES, type DialMode, DialSettings } from "./camera-dial-settings.js";

/** The first release whose new Camera Controls dials start on Cycle Camera. */
export const CAMERA_DIAL_DEFAULT_SINCE = "3.10.0";

/** The two Modes an unset dial can resolve to. */
export type CameraDialDefaultMode = Extract<DialMode, "camera" | "car-number">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Whether the settings store no dial Mode: `dial` absent, or a `dial` object
 * whose `mode` is absent, `null` or empty. A `dial` that is not an object is
 * junk the schema's catch handles; it counts as storing something, so nothing
 * here writes over it.
 */
export function isDialModeUnset(settings: unknown): boolean {
  if (!isRecord(settings)) return true;

  const dial = settings.dial;

  if (dial === undefined) return true;

  if (!isRecord(dial)) return false;

  return dial.mode === undefined || dial.mode === null || dial.mode === "";
}

/**
 * The Mode a dial with no stored Mode reads, judged from its settings as the
 * host delivered them (see the module doc). A stamp that is not a version reads
 * old, the answer that changes nothing for a dial already placed.
 */
export function defaultDialMode(settings: unknown): CameraDialDefaultMode {
  const raw = isRecord(settings) ? settings : {};
  const stamp = raw.addedWithVersion;

  if (stamp === undefined || stamp === null || stamp === "") {
    return Object.keys(raw).length > 0 ? "car-number" : "camera";
  }

  if (typeof stamp !== "string" || valid(stamp) === null) return "car-number";

  return lt(stamp, CAMERA_DIAL_DEFAULT_SINCE) ? "car-number" : "camera";
}

/**
 * The Mode the settings store, read on its own: `dial.mode` when it is one of
 * this build's Modes (the legacy `car` is `car-number`, as the schema's
 * preprocess reads it), else `undefined` — no Mode, one this build does not
 * know, or a `dial` that is not an object. Read apart from the rest of the
 * `dial` object, so a sibling field this build refuses (a gesture a newer
 * build added) never hides a Mode the dial does store.
 */
export function storedDialMode(settings: unknown): DialMode | undefined {
  if (!isRecord(settings) || !isRecord(settings.dial)) return undefined;

  const mode = settings.dial.mode === "car" ? "car-number" : settings.dial.mode;

  return DIAL_MODES.find((known) => known === mode);
}

/**
 * The Mode a dial reads from settings as the host delivered them at its
 * appearance: the Mode they store ({@link storedDialMode}), else
 * {@link defaultDialMode} when they store none, else — a Mode this build does
 * not know, or a `dial` that is not an object — the schema's default, as the
 * action's own `catch` reads it. What the action records per dial at its
 * appearance, so later settings that drop the Mode read this one.
 */
export function resolvedDialMode(settings: unknown): DialMode {
  if (isDialModeUnset(settings)) return defaultDialMode(settings);

  return storedDialMode(settings) ?? DialSettings.parse({}).mode;
}

/**
 * The Mode a dial's settings read as, put over the parsed `dial.mode` on every
 * read for a dial: the Mode they store ({@link storedDialMode}), else the Mode
 * the dial resolved to (`remembered`: its appearance's default, or the Mode it
 * stored before), else — a dial read before its appearance recorded one —
 * {@link resolvedDialMode}.
 *
 * Put over the parse rather than read from it, because the `dial` schema's
 * whole-subtree `catch` replaces the dial with its defaults when any field in
 * it is one this build refuses (a gesture a newer build added): the parse then
 * says Cycle by Car # whatever Mode the dial stores or resolved to, and the
 * dial would rotate by Car #. The Mode is read on its own here, so such a
 * sibling never moves it; the other dial fields keep the catch's defaults. A
 * Mode this build does not know reads the one the dial had, as the action
 * records it.
 */
export function readDialMode(settings: unknown, remembered: DialMode | undefined): DialMode {
  return storedDialMode(settings) ?? remembered ?? resolvedDialMode(settings);
}

/**
 * The settings with `mode` in `dial` when they store none — the shape
 * {@link dialModeUpdate} writes. Settings that store a Mode, or a junk `dial`,
 * come back as they are. `mode` is the Mode the dial resolved to: the default,
 * or the Mode it stored before.
 */
export function withDialMode(settings: unknown, mode: DialMode): unknown {
  if (!isDialModeUnset(settings)) return settings;

  const raw = isRecord(settings) ? settings : {};
  const dial = isRecord(raw.dial) ? raw.dial : {};

  return { ...raw, dial: { ...dial, mode } };
}

/**
 * The write that stores a dial's resolved Mode, for `BaseAction.updateSettings`:
 * `mode` into `dial` while the settings it runs on still store none, else
 * nothing, so a Mode stored since always wins. Pure, since `updateSettings`
 * may re-run it on newer settings; the Mode is decided by the caller — the
 * default from the appearance's settings, never from the ones it runs on,
 * whose stamp the base has written since, or the Mode the dial stored.
 */
export function dialModeUpdate(mode: DialMode): ContextSettingsUpdater {
  return (current) => {
    if (!isDialModeUnset(current)) return undefined;

    return withDialMode(current, mode) as Record<string, unknown>;
  };
}
