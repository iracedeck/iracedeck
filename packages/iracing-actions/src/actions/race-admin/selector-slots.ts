/**
 * Which place in the field each Select Car key on screen stands for (#754):
 * its row-major place among the select-car keys of the same device and page,
 * after the keys of all earlier pages. The action learns how many keys a page
 * has as the user visits it (entry always lands on page 0, and page navigation
 * goes one page at a time), and keeps that only in memory: after a plugin
 * restart in the middle of the pages, a later page stays blank until page 0 is
 * visited again.
 */
import { pageStartSlot, type SelectorKeyPosition, selectorOrdinal } from "./race-admin-selector.js";

/**
 * How long after a select-car key disappears its page's keys are counted
 * again. A page switch takes every key away in a burst: counting at once would
 * record a page half gone. Once it has settled, an empty page is a page switch
 * and a smaller one is a change of the layout.
 *
 * @internal Exported for testing
 */
export const SELECTOR_COUNT_SETTLE_MS = 500;

/** Where a select-car key is. */
export interface SelectorKey extends SelectorKeyPosition {
  /** Empty on a host that reports no device id. */
  readonly deviceId: string;
  readonly page: number;
}

export class SelectorSlots {
  private readonly keys = new Map<string, SelectorKey>();
  /** How many keys each page of a device has, by page. */
  private readonly pageCounts = new Map<string, Map<number, number>>();
  /** The counts still to come, by device and page. */
  private readonly recounts = new Map<string, ReturnType<typeof setTimeout>>();

  /** @param onChange - Called when the slot of any key may have changed */
  constructor(private readonly onChange: () => void) {}

  has(contextId: string): boolean {
    return this.keys.has(contextId);
  }

  /** The select-car keys on screen, with the device each is on. */
  onScreen(): (readonly [contextId: string, key: SelectorKey])[] {
    return [...this.keys];
  }

  /** The key's place in the field, or `null` for no select-car key and while an earlier page hasn't been visited. */
  slotOf(contextId: string): number | null {
    const key = this.keys.get(contextId);

    if (!key) return null;

    const start = pageStartSlot(key.page, this.pageCounts.get(key.deviceId) ?? new Map());

    return start === null ? null : start + selectorOrdinal(key, this.keysOn(key.deviceId, key.page));
  }

  /**
   * A key has appeared or has new settings; `null` for one that is no
   * select-car key (any more). While a page appears its count only grows, so
   * the last one is the whole page. New settings that leave a key on its page
   * count nothing: the other keys may be on their way off the screen.
   */
  place(contextId: string, key: SelectorKey | null): void {
    const previous = this.keys.get(contextId);

    if (key) {
      this.keys.set(contextId, key);

      if (previous?.page !== key.page || previous.deviceId !== key.deviceId) this.count(key.deviceId, key.page);
    } else {
      this.keys.delete(contextId);
    }

    if (previous && previous.page !== key?.page) this.leave(previous);

    if (previous || key) this.onChange();
  }

  /** A key has left the screen. */
  remove(contextId: string): void {
    const key = this.keys.get(contextId);

    if (!key) return;

    this.keys.delete(contextId);
    this.countOnceSettled(key);
    this.onChange();
  }

  /** The settings moved a key off this page. A page whose last key it was is unknown again until it is visited. */
  private leave({ deviceId, page }: SelectorKey): void {
    if (!this.count(deviceId, page)) this.pageCounts.get(deviceId)?.delete(page);
  }

  private keysOn(deviceId: string, page: number): SelectorKey[] {
    return [...this.keys.values()].filter((key) => key.deviceId === deviceId && key.page === page);
  }

  /** Learns how many keys the page has. Returns whether it has any: none teaches nothing. */
  private count(deviceId: string, page: number): boolean {
    const count = this.keysOn(deviceId, page).length;

    if (count === 0) return false;

    const pages = this.pageCounts.get(deviceId) ?? new Map<number, number>();

    this.pageCounts.set(deviceId, pages.set(page, count));

    return true;
  }

  private countOnceSettled({ deviceId, page }: SelectorKey): void {
    const id = `${deviceId}|${page}`;

    clearTimeout(this.recounts.get(id));
    this.recounts.set(
      id,
      setTimeout(() => {
        this.recounts.delete(id);

        if (this.count(deviceId, page)) this.onChange();
      }, SELECTOR_COUNT_SETTLE_MS),
    );
  }
}
