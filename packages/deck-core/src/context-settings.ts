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
 * Updaters must be pure: they may run again on newer settings. One that throws
 * on a re-run is logged and skipped, so the others still run.
 *
 * Design record: docs/superpowers/specs/2026-11-28-issue-1761-settings-writes-against-newest.md.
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

/** The settings a host event carries, as an object; anything else counts as none. */
function settingsOf(ev: IDeckEvent<unknown>): Record<string, unknown> {
  const settings = ev.payload.settings;

  return settings !== null && typeof settings === "object" && !Array.isArray(settings)
    ? (settings as Record<string, unknown>)
    : {};
}

/**
 * One action's settings record per live context, and the writes parked behind
 * a newer settings event. `BaseAction` keeps one and drives it from its
 * lifecycle handlers; a test double of an action can keep the real one the
 * same way (it is on `@iracedeck/deck-core/testing` as well as the barrel):
 *
 * ```ts
 * const settings = new ContextSettings(logger);
 * settings.appear(ev);                 // onWillAppear, first
 * await settings.receive(ev);          // onDidReceiveSettings, first
 * settings.disappear(ev);              // onWillDisappear
 * await settings.update(ev, (s) => (s.addedWithVersion ? undefined : { ...s, addedWithVersion: "1.0.0" }));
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
   * probes, and any write still
   * parked for it is dropped, since it was computed for an earlier
   * appearance. A write an abandoned handler of that earlier appearance makes
   * after this call is dropped by {@link update}, never parked (#1824).
   *
   * Ignored, logged at debug, when `ev`'s appearance has already ended (an
   * abandoned appear reaching here after its disappear): it leaves the record,
   * the probe and the parked writes as they are.
   */
  appear(ev: IDeckEvent<unknown>): void {
    if (this.ignoredAsEnded("appear", ev)) return;

    this.take(ev);
    this.parked.delete(ev.action.id);
  }

  /**
   * The host delivered new settings: they replace the record, with `ev`'s
   * `isSuperseded` and `hasAppearanceEnded` as its probes, then the writes
   * parked for the context are re-run against them through {@link update}
   * with `ev`, one at a time, in the order they were parked (#1824):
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
   * A re-run that throws is warned and the next one still runs. Resolves when
   * the re-runs have been sent; never rejects.
   *
   * Ignored, logged at debug, when `ev`'s appearance has already ended: it
   * neither replaces the record nor its probes, and re-runs nothing. When the
   * record it replaces is an ended appearance's (its disappear never reached
   * the base), the writes parked with it are that appearance's too: they are
   * dropped first, logged at debug, never re-run on the current one.
   */
  async receive(ev: IDeckEvent<unknown>): Promise<void> {
    const contextId = ev.action.id;

    if (this.ignoredAsEnded("receive", ev)) return;

    if (this.recordFromEndedAppearance(contextId)) {
      const dropped = this.parked.get(contextId)?.length ?? 0;

      this.parked.delete(contextId);

      if (dropped > 0) {
        this.logger().debug(
          `Settings receive for ${contextId} dropped ${dropped} parked write(s) of an appearance that has ended`,
        );
      }
    }

    this.take(ev);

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
   * The context disappeared (`ev` is its `willDisappear`): its record, both
   * probes and any parked write are dropped.
   *
   * Ignored, logged at debug, only when `ev`'s appearance has ended **and**
   * the record belongs to a later appearance that is still current: the
   * handler awaited before reaching here, was abandoned, and the next
   * appearance's appear or receive has already run. A disappear whose
   * re-appear has merely arrived (queued behind it, as in an ordinary page
   * flip) finds the record still its own appearance's and clears it.
   */
  disappear(ev: IDeckEvent<unknown>): void {
    const contextId = ev.action.id;

    if (this.fromEndedAppearance(ev) && this.records.has(contextId) && !this.recordFromEndedAppearance(contextId)) {
      this.logger().debug(
        `Settings disappear for ${contextId} ignored: the record belongs to a later appearance that is still current`,
      );

      return;
    }

    this.records.delete(contextId);
    this.probes.delete(contextId);
    this.appearanceProbes.delete(contextId);
    this.parked.delete(contextId);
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
   * (#1824): a write or a lifecycle call on its behalf has no home. The one
   * place this rule is read, so a hold #1794 adds applies it exactly as
   * {@link update} and the lifecycle calls do. An event without the token is
   * never from an ended appearance.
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
}
