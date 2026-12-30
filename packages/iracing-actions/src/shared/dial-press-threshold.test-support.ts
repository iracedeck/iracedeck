/**
 * The mid-hold threshold cases of every dial surface with a hold preview
 * (#1912, #1840), run from each surface's own test file so they use that file's
 * mocks against the real surface.
 *
 * The long-press threshold is read once, at the press (`beginPress` in
 * `dial-surface-base.ts`). A user can change the setting while a dial is held,
 * and the strip must still show the long-press outcome exactly when letting go
 * would fire it.
 *
 * Call it inside a `describe` that runs under fake timers with the extended
 * gestures compiled in, as a hold preview's own cases do.
 */
import { expect, it, vi } from "vitest";

export interface PressThresholdSuite {
  /** Sets the plugin-wide "Long-press threshold" the surface reads. */
  setThresholdMs(ms: number): void;
  /**
   * Puts a dial on the deck whose long press previews and fires something, and
   * whose short press fires nothing, then presses it and holds.
   */
  press(): Promise<void>;
  /** Lets go of the dial `press` is holding. */
  release(): Promise<void>;
  /** The dial's last frame, decoded back to SVG. */
  lastFrame(): string;
  /** Whether the long-press gesture has fired. */
  longFired(): boolean;
}

export function describePressThreshold(suite: PressThresholdSuite): void {
  it.each<[string, number, number, boolean]>([
    ["a longer threshold set mid-hold leaves a release past the press's threshold long", 500, 1000, true],
    ["a shorter threshold set mid-hold leaves a release before the press's threshold short", 1000, 500, false],
  ])("%s, and the preview agrees (shared, #1912)", async (_name, atPress, later, long) => {
    suite.setThresholdMs(atPress);
    await suite.press();
    suite.setThresholdMs(later);
    await vi.advanceTimersByTimeAsync(600);

    expect(suite.lastFrame().includes("data-pending-bar"), "the preview shows").toBe(long);
    expect(suite.longFired(), "a hold fires nothing").toBe(false);

    await suite.release();
    await vi.advanceTimersByTimeAsync(0);

    expect(suite.longFired(), "the long press fired").toBe(long);
    expect(suite.lastFrame()).not.toContain("data-pending-bar");
  });
}
