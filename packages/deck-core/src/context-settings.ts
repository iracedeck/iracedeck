/**
 * The per-context, write-through settings record an action keeps (#1761).
 *
 * A host stores a context's settings as one whole object, so a plugin write
 * built from an event's snapshot replaces whatever the host holds. Since #1597
 * a Property Inspector change made while a lifecycle handler awaits is queued
 * behind that handler rather than run inside it, so at the moment the handler
 * writes, the plugin holds nothing newer, and a write from the event's own
 * settings reverts the change the user has just made. Two things close that:
 *
 * - **The record.** For each context it holds the newest settings the plugin
 *   knows: what the host last delivered (`willAppear`, `didReceiveSettings`),
 *   or what the plugin last wrote, whichever came last. A write merges onto the
 *   record, never onto the event's payload, so two writes in one handler both
 *   survive.
 * - **The arrival tokens.** Every event carries `isSuperseded` and
 *   `hasAppearanceEnded` from the adapter's `ContextEventOrder` (#1761,
 *   #1824). When a newer settings event has arrived for the context that the
 *   record has not yet taken, a write is not sent; its updater is parked and
 *   re-run on the newer settings when that event's `didReceiveSettings` runs.
 *   The record keeps the `isSuperseded` of the event whose settings it last
 *   took, which is how it knows whether it has taken them.
 *
 * Whether a host echoes the plugin's own write back as a `didReceiveSettings`
 * differs between hosts, and nothing here depends on it: an echo is a newer
 * settings arrival, so a later write in the same handler is parked and re-run
 * on the echo, where its updater returns `undefined` once its change is
 * present, and the exchange stops there.
 *
 * A late write — from a handler the event order abandoned (#1597: one still
 * running 10 s after it started, so the events behind it ran without it), or
 * from a timer an event started — applies onto the newest record, or is
 * dropped when its appearance has ended (#1824):
 *
 * - Its appearance has ended (a `willDisappear` or `willAppear` of the
 *   context arrived after its event): the updater is dropped, never parked.
 *   The appearance it was computed for is gone, and an updater may close over
 *   values only that appearance decided; parked, it would land on the next
 *   appearance, whose `appear` has already run and can no longer clear it.
 * - Its event is superseded, but the settings event that overtook it has
 *   already run its `receive`: the record holds the newest delivered settings,
 *   so the updater runs on it now rather than waiting for a settings event
 *   that may never come.
 * - A write that finds the context disappeared has no record and is not
 *   parked at all.
 *
 * The lifecycle calls follow the same rule (#1824). An action may await
 * before it calls `super.onWillAppear`, `super.onDidReceiveSettings` or
 * `super.onWillDisappear`, so an abandoned handler can reach {@link appear},
 * {@link receive} or {@link disappear} after its appearance has ended and the
 * next one has begun. A late appear or receive is ignored, logged at debug: it
 * would put an ended appearance's settings in the record. A disappear is
 * ignored only when the record belongs to a later appearance that is still
 * current; otherwise it clears, so an ordinary disappear with a re-appear
 * already queued behind it still drops the ended appearance's record.
 *
 * The record keeps a second probe for that: the `hasAppearanceEnded` of the
 * event whose delivered settings it last took. While it reads true, the
 * record is an ended appearance's (its disappear never reached the base, or
 * the next appear has not yet), and {@link update} treats the context as
 * having no record, until an appear or receive of the current appearance
 * replaces it; either drops the writes parked with it, which are the ended
 * appearance's too. {@link get} still returns it, so a handler of the ended
 * appearance that is still running keeps reading its settings to draw, until
 * the next appearance takes the record or a teardown clears it: `get` answers
 * for the context, never for the event that asks.
 *
 * A **seed** ({@link ContextSettings.seed}, #1794) is an updater that only
 * adds keys the record lacks, and returns `undefined` once they are present.
 * It is written like any update, parking included, and then **held** for the
 * rest of its appearance: offered again after every settings event whose
 * `receive` is not superseded, after the parked re-runs, so a Property
 * Inspector that writes its whole form from a view older than the seed has
 * the seed re-added rather than lost. Add-only is enforced, not trusted:
 * every run of a seed (first, parked re-run, held re-offer) is checked against
 * the record, and a result that changes or drops an existing value is refused
 * and warned, never written; the one exemption is a `null` or `""` at a key
 * path the seed declares in `fills`. A hold follows #1824's appearance rules: it is
 * never registered from an ended appearance, it keeps its event's
 * `hasAppearanceEnded` probe and is dropped once that reads true, and an
 * {@link appear} or {@link disappear} drops it with the parked writes.
 *
 * Updaters must be pure: they may run again on newer settings. One that throws
 * on a re-run is logged and skipped, so the others still run.
 *
 * Design records: docs/superpowers/specs/2026-11-28-issue-1761-settings-writes-against-newest.md,
 * docs/superpowers/specs/2026-11-29-issue-1794-settings-writes-onto-newest.md.
 */
import { type ILogger, silentLogger } from "@iracedeck/logger";

import type { IDeckEvent } from "./types.js";

/**
 * What a write computes from the context's newest settings: the whole new
 * object to store, or `undefined` when the record already holds the change and
 * nothing need be written. Receives the record itself, read-only; return a new
 * object. An updater rather than a partial patch, so a migration can delete a
 * key.
 */
export type ContextSettingsUpdater = (
  current: Readonly<Record<string, unknown>>,
) => Record<string, unknown> | undefined;

/**
 * A settings write bound to one event (#1794): it computes the context's new
 * settings with `update` from the newest record, and carries that event's
 * arrival tokens, so it parks behind a newer settings event and is dropped
 * once the event's appearance has ended. Resolves to `true` only when it
 * wrote now. An action builds it from the event it handles as
 * `(update) => this.updateSettings(ev, update)` and hands it to whatever
 * writes on that event's behalf (a dial surface's input member). A write made
 * later, from a timer, goes through the writer of the event that started the
 * timer, whose tokens answer for it however late it fires; a write with no
 * originating event is not allowed.
 */
export type SettingsWriter = (update: ContextSettingsUpdater) => Promise<boolean>;

/**
 * What `BaseAction.firstAppearanceUpdate` returns (#1840, #1794): the fields a
 * subclass adds in the `addedWithVersion` stamp's own write, and the dotted key
 * paths among them it may fill where the record holds `null` or `""` (see
 * {@link SeedOptions.fills}). The stamp's seed is checked add-only with these
 * paths declared, so a subclass whose key stores `null` or `""` for unset
 * declares that path, and only where every reader of the key already reads
 * those as unset.
 */
export type FirstAppearanceFields = {
  readonly update: ContextSettingsUpdater;
  readonly fills?: readonly string[];
};

/** Options for a seed ({@link ContextSettings.seed}, `BaseAction.seedSettings`). */
export type SeedOptions = {
  /**
   * Dotted key paths (`addedWithVersion`, `dial.mode`) at which the seed may
   * replace a current value of exactly `null` or `""` with a set one (neither of
   * those nor `undefined`), the one exemption from the add-only check. Every other value, a declared path's included, must be
   * unchanged, and a declared path exempts neither its parents nor its
   * siblings. Declare a path only where every reader of that key already
   * treats `null` and `""` as unset: the stamp's own test does for
   * `addedWithVersion`, Camera Controls' `isDialModeUnset` for `dial.mode`. A
   * key a user may clear on purpose (a text field) is never declared, or a
   * seed written as `!s.x` would overwrite the user's empty value.
   */
  readonly fills?: readonly string[];
};

/** Whether `value` is a settings object: a non-null object that is not an array. */
function isSettingsObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The settings `delivered` carries, as an object: a payload that is not a
 * settings object (`undefined`, `null`, an array, a primitive) counts as none.
 *
 * @internal
 */
export function deliveredSettings(delivered: unknown): Record<string, unknown> {
  return isSettingsObject(delivered) ? delivered : {};
}

/** The settings a host event carries, as an object; anything else counts as none. */
function settingsOf(ev: IDeckEvent<unknown>): Record<string, unknown> {
  return deliveredSettings(ev.payload.settings);
}

/**
 * Deep equality over settings values: plain objects key by key, arrays
 * element by element, the rest by `Object.is`. A key whose value is
 * `undefined` counts as absent, as it is once the settings are serialised,
 * so a seed that adds only such a key adds nothing and cannot start a write
 * the host's echo would undo and the held seed redo.
 */
function settingsValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;

  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => settingsValuesEqual(item, b[index]))
    );
  }

  if (!isSettingsObject(a) || !isSettingsObject(b)) return false;

  const keys = definedKeys(a);

  return keys.length === definedKeys(b).length && keys.every((key) => settingsValuesEqual(a[key], b[key]));
}

/** The keys of `settings` whose value is not `undefined`. */
function definedKeys(settings: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(settings).filter((key) => settings[key] !== undefined);
}

/**
 * The add-only check a seed's result must pass (#1794): `next` must be a deep
 * superset of `current`, every existing key present with its value unchanged;
 * a key whose value is `undefined` counts as absent, as it is once serialised.
 * Plain objects are compared key by key, recursively, so a seed may add
 * `dial.setting` to a stored `dial`; any other value (an array, a primitive)
 * must be deeply equal. Returns the first key path, dot-joined from the top
 * (`dial.mode`), that `next` changed or dropped, or `undefined` when `next`
 * only adds.
 *
 * The one exemption is `fills` ({@link SeedOptions.fills}): at a path listed
 * there, a current value of exactly `null` or `""` may be replaced by a set
 * value, though not dropped, nor set to `undefined` or the other unset value:
 * two seeds filling one path could otherwise swap `null` and `""` on every
 * echo. A path is matched by its
 * segments, so a top-level key whose own name contains a dot is never taken
 * for a nested one. A listed path holding any other value is checked as every
 * path is, and listing a path exempts neither its parents nor its siblings.
 * With no `fills`, the check is strictly add-only.
 *
 * @internal Exported for testing
 */
export function firstAddOnlyViolation(
  current: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  fills: readonly string[] = [],
): string | undefined {
  return addOnlyViolationAt(current, next, new Set(fills.map((fill) => segmentsKey(fill.split(".")))), []);
}

/**
 * One lookup key per key path, built from its segments rather than their
 * dot-joined spelling, so a fill declared as `dial.mode` matches the key
 * `mode` nested under `dial` and never a top-level key literally named
 * `"dial.mode"`.
 */
function segmentsKey(segments: readonly string[]): string {
  return JSON.stringify(segments);
}

/** Whether `value` is unset at a declared fill path: exactly `null` or `""`, the two a fill replaces. */
function isFillable(value: unknown): boolean {
  return value === null || value === "";
}

/** {@link firstAddOnlyViolation} under the key path `path`, given as its segments. */
function addOnlyViolationAt(
  current: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  fills: ReadonlySet<string>,
  path: readonly string[],
): string | undefined {
  for (const key of definedKeys(current)) {
    const segments = [...path, key];
    const keyPath = segments.join(".");

    if (!Object.prototype.hasOwnProperty.call(next, key)) return keyPath;

    const before = current[key];
    const after = next[key];

    // A fill replaces an unset value with a set one; `undefined` would drop the key once serialised.
    if (fills.has(segmentsKey(segments)) && isFillable(before) && after !== undefined && !isFillable(after)) continue;

    if (isSettingsObject(before) && isSettingsObject(after)) {
      const nested = addOnlyViolationAt(before, after, fills, segments);

      if (nested !== undefined) return nested;
    } else if (!settingsValuesEqual(before, after)) {
      return keyPath;
    }
  }

  return undefined;
}

/** A seed held for the rest of its appearance (#1794), with the probe that says when that appearance ended. */
interface HeldSeed {
  readonly seed: ContextSettingsUpdater;
  /** The registering event's `hasAppearanceEnded`; absent counts as never ended. */
  readonly hasAppearanceEnded: (() => boolean) | undefined;
  /** Whether a throw from this seed has been warned already; later throws are logged at debug. */
  threwBefore: boolean;
}

/**
 * One action's settings record per live context, the writes parked behind a
 * newer settings event, and the seeds held for the rest of their appearance.
 * `BaseAction` keeps one and drives it from its lifecycle handlers; a test
 * double of an action can keep the real one the same way. It is on
 * `@iracedeck/deck-core/testing` only, not the main barrel (#1794): one record
 * per context is the invariant, and a second record built in an action would
 * let that action write around it.
 *
 * ```ts
 * const settings = new ContextSettings(logger);
 * settings.appear(ev);                 // onWillAppear, first
 * await settings.receive(ev);          // onDidReceiveSettings, first
 * settings.disappear(ev);              // onWillDisappear
 * await settings.update(ev, (s) => (s.mode === "a" ? undefined : { ...s, mode: "a" }));
 * await settings.seed(ev, (s) => (s.addedWithVersion ? undefined : { ...s, addedWithVersion: "1.0.0" }));
 * ```
 */
export class ContextSettings {
  private readonly records = new Map<string, Readonly<Record<string, unknown>>>();
  /**
   * Per context, the `isSuperseded` of the event whose settings the record
   * last took (#1824): set by {@link appear} and {@link receive}, never by a
   * plugin write, which changes the record but delivers nothing; dropped with
   * the record. Absent when that event carried none, which counts as not
   * superseded. While it reads `true`, a newer settings event has arrived that
   * the record has not yet taken.
   */
  private readonly probes = new Map<string, () => boolean>();
  /**
   * Per context, the `hasAppearanceEnded` of the event whose settings the
   * record last took from the host (#1824): set by {@link appear} and
   * {@link receive} when they are not ignored (an appear and a receive of one
   * appearance answer alike, so a receive refreshing it is exact, and lets a
   * later receive recover a record left by an ended appearance), never by a
   * plugin write; dropped with the record. Absent when that event carried
   * none, which counts as not ended.
   */
  private readonly appearanceProbes = new Map<string, () => boolean>();
  private readonly parked = new Map<string, ContextSettingsUpdater[]>();
  /**
   * Per context, the seeds held for the rest of their appearance (#1794), in
   * the order they were registered, each already wrapped in the add-only
   * check. Dropped with the parked writes.
   */
  private readonly holds = new Map<string, HeldSeed[]>();
  private readonly logger: () => ILogger;

  /**
   * @param logger - The logger to write to, or a function returning it, read
   *   at each line, for an owner whose logger may be replaced after
   *   construction (`BaseAction.logger` is a protected field).
   */
  constructor(logger: ILogger | (() => ILogger) = silentLogger) {
    this.logger = typeof logger === "function" ? logger : () => logger;
  }

  /**
   * The newest settings the plugin holds for `contextId`: what the host last
   * delivered or what the plugin last wrote, whichever came last;
   * `undefined` for a context that has not appeared or has disappeared.
   * Not scoped to an event: a handler of an ended appearance that reads it
   * after the next appearance took the record gets that appearance's settings.
   */
  get(contextId: string): Readonly<Record<string, unknown>> | undefined {
    return this.records.get(contextId);
  }

  /**
   * The context appeared: its record starts as the settings the host
   * delivered, with `ev`'s `isSuperseded` and `hasAppearanceEnded` as its
   * probes, and any write still parked for it and any seed still held for it
   * are dropped, since they were computed for an earlier appearance. A write
   * an abandoned handler of that earlier appearance makes after this call is
   * dropped by {@link update}, never parked (#1824), and a seed it makes is
   * never held ({@link seed}).
   *
   * Ignored, logged at debug, when `ev`'s appearance has already ended (an
   * abandoned appear reaching here after its disappear): it leaves the record,
   * the probe, the parked writes and the holds as they are.
   *
   * @returns `false` when it was ignored
   */
  appear(ev: IDeckEvent<unknown>): boolean {
    if (this.ignoredAsEnded("appear", ev)) return false;

    this.take(ev);
    this.parked.delete(ev.action.id);
    this.holds.delete(ev.action.id);

    return true;
  }

  /**
   * The host delivered new settings: they replace the record, with `ev`'s
   * `isSuperseded` and `hasAppearanceEnded` as its probes; then the writes
   * parked for the context are re-run against them, and then, while `ev` is
   * not superseded, the seeds held for it are offered again (#1794).
   *
   * The parked writes run through {@link update} with `ev`, one at a time, in
   * the order they were parked (#1824):
   *
   * - Each is taken off the queue only as it runs, so a re-run whose write
   *   never settles holds only itself: the record has already taken its
   *   result, and the rest stay parked for the context's next settings event.
   * - The loop stops as soon as `ev` is superseded, leaving the rest parked in
   *   their order for the newer settings event's own `receive`. That also
   *   keeps a `receive` of an ended appearance, resuming late, from taking the
   *   next appearance's parked writes, since an ended event is always
   *   superseded.
   * - It runs at most as many re-runs as were parked when it started; a write
   *   parked meanwhile waits for the next settings event.
   *
   * The held seeds are offered after the parked re-runs, through
   * {@link update} with `ev`, one at a time, in the order they were
   * registered, and only while `ev` is not superseded: the newer settings
   * event's own `receive` offers them instead (#1824 §4). A hold whose
   * appearance has ended (its probe reads true) is deleted rather than
   * offered. A hold registered or dropped while the loop runs is left to the
   * next settings event. A seed whose keys are present returns `undefined`
   * and writes nothing, so a host that echoes the plugin's writes converges.
   *
   * A re-run or re-offer that throws is warned and the next one still runs.
   * Resolves when they have been sent; never rejects.
   *
   * Ignored, logged at debug, when `ev`'s appearance has already ended: it
   * neither replaces the record nor its probes, and re-runs nothing. When the
   * record it replaces is an ended appearance's (its disappear never reached
   * the base), the writes parked with it and the seeds held with it are that
   * appearance's too: they are dropped first, logged at debug, never re-run
   * on the current one.
   */
  async receive(ev: IDeckEvent<unknown>): Promise<void> {
    const contextId = ev.action.id;

    if (this.ignoredAsEnded("receive", ev)) return;

    if (this.recordFromEndedAppearance(contextId)) {
      const dropped = this.parked.get(contextId)?.length ?? 0;
      const released = this.holds.get(contextId)?.length ?? 0;

      this.parked.delete(contextId);
      this.holds.delete(contextId);

      if (dropped > 0) {
        this.logger().debug(
          `Settings receive for ${contextId} dropped ${dropped} parked write(s) of an appearance that has ended`,
        );
      }

      if (released > 0) {
        this.logger().debug(
          `Settings receive for ${contextId} dropped ${released} held seed(s) of an appearance that has ended`,
        );
      }
    }

    this.take(ev);
    await this.rerunParked(ev);
    await this.offerHeld(ev);
  }

  /** {@link receive}'s re-run of the writes parked for `ev`'s context. */
  private async rerunParked(ev: IDeckEvent<unknown>): Promise<void> {
    const contextId = ev.action.id;
    const count = this.parked.get(contextId)?.length ?? 0;

    if (count === 0) return;

    let replayed = 0;

    while (replayed < count && ev.isSuperseded?.() !== true) {
      const updater = this.takeParked(contextId);

      if (updater === undefined) break;

      replayed += 1;

      try {
        await this.update(ev, updater);
      } catch (err) {
        this.logger().warn(`A parked settings write for ${contextId} failed on its new settings: ${err}`);
      }
    }

    const left = this.parked.get(contextId)?.length ?? 0;

    this.logger().debug(
      `Re-ran ${replayed} parked settings write(s) for ${contextId} on its new settings; ${left} left parked for a newer settings event`,
    );
  }

  /**
   * {@link receive}'s re-offer of the seeds held for `ev`'s context, after
   * the parked re-runs: in registration order, one at a time, while `ev` is
   * not superseded; a hold whose appearance has ended is deleted, not offered.
   */
  private async offerHeld(ev: IDeckEvent<unknown>): Promise<void> {
    const contextId = ev.action.id;
    const offered = [...(this.holds.get(contextId) ?? [])];

    for (const hold of offered) {
      if (ev.isSuperseded?.() === true) return;

      // Dropped meanwhile (an appear or a disappear ran while an earlier offer's write was awaited).
      if (!(this.holds.get(contextId)?.includes(hold) ?? false)) continue;

      if (hold.hasAppearanceEnded?.() === true) {
        this.release(contextId, hold);
        this.logger().debug(`Held settings seed for ${contextId} dropped: its appearance has ended`);

        continue;
      }

      try {
        await this.update(ev, hold.seed);
      } catch (err) {
        const line = `A held settings seed for ${contextId} failed on its new settings: ${err}`;

        // Warned once per hold, like a refusal: a seed that throws keeps throwing on each settings event.
        if (hold.threwBefore) this.logger().debug(line);
        else this.logger().warn(line);

        hold.threwBefore = true;
      }
    }
  }

  /** Deletes `hold` from the seeds held for `contextId`. */
  private release(contextId: string, hold: HeldSeed): void {
    const held = this.holds.get(contextId);

    if (held === undefined) return;

    const remaining = held.filter((other) => other !== hold);

    if (remaining.length === 0) this.holds.delete(contextId);
    else this.holds.set(contextId, remaining);
  }

  /**
   * The context disappeared (`ev` is its `willDisappear`): its record, both
   * probes, any parked write and any held seed are dropped.
   *
   * Ignored, logged at debug, only when `ev`'s appearance has ended **and**
   * the record belongs to a later appearance that is still current: the
   * handler awaited before reaching here, was abandoned, and the next
   * appearance's appear or receive has already run. A disappear whose
   * re-appear has merely arrived (queued behind it, as in an ordinary page
   * flip) finds the record still its own appearance's and clears it.
   *
   * @returns `false` when it was ignored
   */
  disappear(ev: IDeckEvent<unknown>): boolean {
    const contextId = ev.action.id;

    if (this.fromEndedAppearance(ev) && this.records.has(contextId) && !this.recordFromEndedAppearance(contextId)) {
      this.logger().debug(
        `Settings disappear for ${contextId} ignored: the record belongs to a later appearance that is still current`,
      );

      return false;
    }

    this.records.delete(contextId);
    this.probes.delete(contextId);
    this.appearanceProbes.delete(contextId);
    this.parked.delete(contextId);
    this.holds.delete(contextId);

    return true;
  }

  /**
   * Write a **seed** (#1794): an updater that only adds keys the record
   * lacks, returning `undefined` once they are present. It is written exactly
   * as {@link update} writes, parking included, and then held for the rest of
   * its appearance, offered again by every {@link receive} whose event is not
   * superseded, after the parked re-runs. A superseded seed is therefore
   * parked and held: the parked re-run writes it, and the re-offer finds its
   * keys present.
   *
   * - **The hold** is registered in the same synchronous step as #1824's
   *   ended-appearance check, before any await, and keeps `ev`'s
   *   `hasAppearanceEnded` as its probe; it is deleted once that reads true.
   *   Nothing is held when `ev`'s appearance has ended or the context has no
   *   live record (it never appeared, has disappeared, or holds an ended
   *   appearance's record): the write is then dropped or skipped as
   *   {@link update} says. An {@link appear} or {@link disappear} drops it.
   * - **Add-only is enforced.** Every run, first, parked or held, is checked
   *   against the record it ran on ({@link firstAddOnlyViolation}): a result
   *   that changes or drops an existing value, top-level or nested, is
   *   refused, nothing is written and the record is unchanged, with a warning
   *   naming the context and the first key path. A result that adds nothing
   *   counts as `undefined`, so a seed that returns its input unchanged cannot
   *   start a write-and-echo loop.
   * - **Declared fills** (`options.fills`, {@link SeedOptions.fills}) are the
   *   one exemption: at a dotted key path listed there, a current `null` or
   *   `""` may be replaced. Every other path, and a listed one holding any
   *   other value, stays strictly add-only. Declare a path only where every
   *   reader of that key already treats `null` and `""` as unset.
   *
   * Register a seed once per appearance, from the appear handler: its
   * eligibility is decided on the delivered `willAppear` payload, and every
   * call adds a hold of its own, so seeding again on each settings event
   * would grow the holds for the rest of the appearance.
   *
   * The seed must be pure. Resolves as {@link update} does: `true` only when
   * it wrote now.
   */
  seed(ev: IDeckEvent<unknown>, seed: ContextSettingsUpdater, options?: SeedOptions): Promise<boolean> {
    const contextId = ev.action.id;
    const checked = this.addOnly(contextId, seed, options?.fills ?? []);

    if (!this.fromEndedAppearance(ev) && this.records.has(contextId) && !this.recordFromEndedAppearance(contextId)) {
      const hold: HeldSeed = { seed: checked, hasAppearanceEnded: ev.hasAppearanceEnded, threwBefore: false };
      const held = this.holds.get(contextId);

      if (held === undefined) this.holds.set(contextId, [hold]);
      else held.push(hold);
    }

    return this.update(ev, checked);
  }

  /**
   * `seed` wrapped in the add-only check with its declared `fills`, refusing
   * a result that changes or drops a value of the record: warned the first
   * time, logged at debug on every later run of the same seed, so a held seed
   * refused again on each settings event does not repeat its warning.
   */
  private addOnly(contextId: string, seed: ContextSettingsUpdater, fills: readonly string[]): ContextSettingsUpdater {
    let warned = false;

    return (current) => {
      const next = seed(current);

      if (next === undefined) return undefined;

      const changed = firstAddOnlyViolation(current, next, fills);

      if (changed !== undefined) {
        const line = `Settings seed for ${contextId} refused: it would change or drop "${changed}", and a seed may only add keys`;

        if (warned) this.logger().debug(line);
        else this.logger().warn(line);

        warned = true;

        return undefined;
      }

      return settingsValuesEqual(current, next) ? undefined : next;
    };
  }

  /**
   * Write the context's settings as `updater` computes them from the newest
   * record, unless that would overwrite a newer change. Resolves to `true`
   * only when it wrote now; never rejects for the write itself (a throw from
   * `updater` is the caller's).
   *
   * 1. No record — the context never appeared or has disappeared, or the
   *    record is an ended appearance's (its appearance probe reads true: the
   *    disappear never reached the base, or the next appearance's appear has
   *    not yet): nothing is written. Checked before the event's own
   *    appearance, because it is the more basic fact (there is no live
   *    record to write onto, whichever appearance the event belongs to), and
   *    a write for a current event onto that record would send an ended
   *    appearance's settings back to the host.
   * 2. `ev.hasAppearanceEnded?.()` — the appearance `ev` belongs to has ended
   *    (#1824): nothing is written and nothing is parked. The updater is
   *    dropped without being run, logged at debug, since it was computed for
   *    an appearance that is gone. A write whose appearance ended while it ran
   *    lands here at once, and one from an abandoned handler of an earlier
   *    appearance, made after the re-appear, never reaches the new one.
   * 3. `ev.isSuperseded?.()` and the record's own probe also reads true — a
   *    newer settings event of the context has arrived that the record has
   *    not yet taken: nothing is written now, and the updater is parked
   *    without being run, since the record it would read is not the newest.
   *    That newer event's {@link receive} re-runs it, or the next
   *    {@link appear} / {@link disappear} drops it. Parking comes before the
   *    no-change check: a record that already holds the change says nothing
   *    about the newer settings, which may lack it (a Property Inspector
   *    writing its whole form from an older view), so judging `undefined`
   *    there would drop the update for good.
   * 4. Otherwise `next = updater(record)`. That includes a superseded event
   *    whose overtaking settings event has already run its `receive` (the
   *    record's probe reads false): the record holds the newest delivered
   *    settings, and parking would strand the write until a settings event
   *    that may never come. `undefined` means the record already holds the
   *    change: nothing is written.
   * 5. Otherwise the record becomes `next` synchronously, before the write
   *    is awaited, so a write that starts meanwhile merges onto it; then
   *    `ev.action.setSettings(next)` is awaited. A failed write is warned and
   *    the record kept, so the next write carries the change again.
   */
  async update(ev: IDeckEvent<unknown>, updater: ContextSettingsUpdater): Promise<boolean> {
    const contextId = ev.action.id;
    const current = this.records.get(contextId);

    if (current === undefined) {
      this.logger().debug(`Settings write for ${contextId} skipped: it has no settings record (not live)`);

      return false;
    }

    if (this.recordFromEndedAppearance(contextId)) {
      this.logger().debug(
        `Settings write for ${contextId} skipped: its settings record is from an appearance that has ended (not live)`,
      );

      return false;
    }

    if (this.fromEndedAppearance(ev)) {
      this.logger().debug(`Settings write for ${contextId} dropped: it comes from an appearance that has ended`);

      return false;
    }

    if (ev.isSuperseded?.() === true && this.probes.get(contextId)?.() === true) {
      const waiting = this.parked.get(contextId);

      if (waiting === undefined) this.parked.set(contextId, [updater]);
      else waiting.push(updater);

      this.logger().debug(
        `Settings write for ${contextId} parked: newer settings have arrived; re-run on the context's next settings event`,
      );

      return false;
    }

    const next = updater(current);

    if (next === undefined) return false;

    this.records.set(contextId, next);

    try {
      await ev.action.setSettings(next);

      return true;
    } catch (err) {
      this.logger().warn(`Failed to write settings for ${contextId}: ${err}`);

      return false;
    }
  }

  /**
   * Whether `ev` belongs to an appearance of its context that has ended
   * (#1824): a write, a hold or a lifecycle call on its behalf has no home.
   * The one place this rule is read, so {@link seed}'s hold (#1794) applies it
   * exactly as {@link update} and the lifecycle calls do. An event without the
   * token is never from an ended appearance.
   */
  private fromEndedAppearance(ev: IDeckEvent<unknown>): boolean {
    return ev.hasAppearanceEnded?.() === true;
  }

  /**
   * Whether the record of `contextId` holds an ended appearance's settings:
   * its appearance probe reads true. A record without one is current.
   */
  private recordFromEndedAppearance(contextId: string): boolean {
    return this.appearanceProbes.get(contextId)?.() === true;
  }

  /** {@link fromEndedAppearance} for an appear or receive, logging the call it ignores. */
  private ignoredAsEnded(call: "appear" | "receive", ev: IDeckEvent<unknown>): boolean {
    if (!this.fromEndedAppearance(ev)) return false;

    this.logger().debug(`Settings ${call} for ${ev.action.id} ignored: it comes from an appearance that has ended`);

    return true;
  }

  /**
   * The record takes `ev`'s delivered settings, and its probes `ev`'s
   * `isSuperseded` and `hasAppearanceEnded` (or none).
   */
  private take(ev: IDeckEvent<unknown>): void {
    const contextId = ev.action.id;

    this.records.set(contextId, settingsOf(ev));

    if (ev.isSuperseded === undefined) this.probes.delete(contextId);
    else this.probes.set(contextId, ev.isSuperseded);

    if (ev.hasAppearanceEnded === undefined) this.appearanceProbes.delete(contextId);
    else this.appearanceProbes.set(contextId, ev.hasAppearanceEnded);
  }

  /** The first updater parked for `contextId`, taken off its queue; `undefined` when none is. */
  private takeParked(contextId: string): ContextSettingsUpdater | undefined {
    const waiting = this.parked.get(contextId);
    const updater = waiting?.shift();

    if (waiting !== undefined && waiting.length === 0) this.parked.delete(contextId);

    return updater;
  }

  /**
   * The number of contexts with a write parked.
   *
   * @internal
   */
  get parkedCount(): number {
    return this.parked.size;
  }

  /**
   * The number of seeds held for `contextId` (#1794).
   *
   * @internal
   */
  heldCount(contextId: string): number {
    return this.holds.get(contextId)?.length ?? 0;
  }
}
