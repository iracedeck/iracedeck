/**
 * Keyboard Service Singleton
 *
 * Provides a lazy-initialized singleton for sending keyboard inputs.
 * Keys are sent one way only: as PS/2 scan codes through SendInput
 * (KEYEVENTF_SCANCODE) via iracing-native, so the same binding presses the
 * same physical key whatever the keyboard layout. A combination is sent when
 * the matching scan-code sender was injected and the combination carries an
 * event.code the scan-code map can build; otherwise nothing is sent and the
 * call returns false (#1495). There is no string-based fallback: a binding
 * this layer cannot send (no `code`, a code or a modifier the scan-code map
 * does not hold) is one the binding dispatcher already reads as unbound, by
 * `canSendByScanCode` over the same map.
 *
 * This is also where the iRacing window is focused before a keystroke (#977):
 * every deck-core keystroke passes this layer, so `focusIRacingBeforeInput()`
 * runs here, immediately before a keystroke's first key goes down — once per
 * emitted keystroke, after every path that would send nothing has returned (a
 * missing sender, a combination with no scan code, an empty or unmappable
 * sequence). Placing it
 * here rather than in the binding dispatcher covers the direct `getKeyboard()`
 * callers too, without them knowing it: Race Admin's Ctrl+V paste into the chat
 * prompt and Car Control's Escape press reach the sim through the same methods
 * a binding does. Releases never focus — a keyup must not pull the window
 * forward, and `SendInput` keyups update the global key state whatever is in
 * front.
 *
 * The same layer follows every Ctrl+Alt chord it completes (a tap, the release
 * of a held combination, a sequence containing one) with an Alt+F24 tap
 * (#1508): iRacing's text input can lock after a Ctrl+Alt chord until some
 * Alt+key arrives, and while it is locked every chat macro fails silently.
 *
 * Nothing here blocks the main thread (#1911): a tap is the presser, a
 * {@link TAP_HOLD_MS} timer and the releaser. What keeps the sends apart instead
 * is one queue for the whole keyboard. Every tap, press, release and sequence is
 * a unit of it, with its focus step and its Alt+F24 inside, and a unit starts
 * only when the one before has settled. One queue rather than one per key,
 * because modifiers are part of the one keyboard state: a key pressed while
 * another tap's Shift is down would be Shift+key.
 *
 * Usage:
 * 1. Call initializeKeyboard() once at plugin startup
 * 2. Use getKeyboard() in your actions to send key combinations
 *
 * @example
 * // At startup (the shared bootstrap: plugin-runtime's phases/input.ts)
 * import { initializeKeyboard } from "@iracedeck/deck-core";
 * import { IRacingNative } from "@iracedeck/iracing-native";
 *
 * const native = new IRacingNative();
 * const keyboard = initializeKeyboard(
 *   logger,
 *   (scanCodes) => native.sendScanKeyDown(scanCodes),
 *   (scanCodes) => native.sendScanKeyUp(scanCodes),
 *   (chords) => native.sendScanKeySequence(chords),
 * );
 * process.on("exit", () => keyboard.releaseAll());
 *
 * // In action files
 * import { getKeyboard } from "@iracedeck/deck-core";
 *
 * const keyboard = getKeyboard();
 * await keyboard.sendKeyCombination({ key: "f3", code: "F3" });
 * await keyboard.sendKeyCombination({ key: "r", code: "KeyR", modifiers: ["shift"] });
 */
import type { ILogger } from "@iracedeck/logger";
import { silentLogger } from "@iracedeck/logger";
import { AsyncResource } from "node:async_hooks";

import type { KeyCombination } from "./keyboard-types.js";
import { getModifierScanCode, getScanCode } from "./scan-code-map.js";
import { focusIRacingBeforeInput } from "./window-focus-service.js";

/**
 * How long a tap holds its key: long enough for the target's input loop to
 * register it. A busy event loop can stretch it, which is harmless, since
 * injected input never auto-repeats.
 */
const TAP_HOLD_MS = 100;

/**
 * How long a Print Screen chord's modifiers are down before the key goes down
 * and after it is up (#2279). Windows gives a program only the release of Print
 * Screen, so a target reads the modifiers then, and with the modifiers released
 * in the same instant iRacing missed Ctrl+Shift.
 */
const PRINT_SCREEN_MODIFIER_MS = 100;

/**
 * The longest hold per chord in a held sequence. The only use of one is
 * surviving a target that samples the keyboard once per frame (~16 ms at
 * 60 Hz), and a bad value must not hold a key for seconds.
 */
const MAX_SEQUENCE_HOLD_MS = 50;

/**
 * Function type for pressing scan codes without releasing (key hold).
 * Takes an array of PS/2 scan codes (modifiers first, then main key).
 * Caller must call the corresponding releaser to release keys.
 */
export type ScanKeyPresser = (scanCodes: number[]) => void;

/**
 * Function type for releasing scan codes without pressing (key release).
 * Takes an array of PS/2 scan codes (modifiers first, then main key).
 * Releases in reverse order. Should follow a prior press call.
 */
export type ScanKeyReleaser = (scanCodes: number[]) => void;

/**
 * Function type for sending a SEQUENCE of distinct scan code chords in one
 * native call (issue #818). Each chord is an array of PS/2 scan codes
 * (modifiers first, then main key); chords fire in order.
 *
 * The whole sequence is one atomic SendInput batch with no sleep, so the target
 * consumes every event in the same frame.
 */
export type ScanKeySequenceSender = (chords: number[][]) => void;

/**
 * Interface for the keyboard service.
 *
 * Every method sends by scan code only. Each returns false, having sent
 * nothing and focused nothing, when its sender was not injected or a
 * combination has no event.code the scan-code map can build (#1495).
 *
 * Every send waits its turn in the keyboard's one queue (#1911), and its promise
 * settles when it has finished, not when it was asked for: a tap's after its key
 * is up again. True means the press went out; what fails after it (the release,
 * the Alt+F24 follow-up) is logged and does not turn the result false.
 */
export interface IKeyboardService {
  /**
   * Send a key combination (key with optional modifiers). Tap behavior: press then release.
   * @param combination - The key combination to send
   * @param isStillWanted - Asked when its turn in the queue comes; false sends nothing
   * @returns true if sent, false if nothing could be sent or an error occurred
   */
  sendKeyCombination(combination: KeyCombination, isStillWanted?: () => boolean): Promise<boolean>;

  /**
   * Press a key combination and hold it down (no release).
   * Caller must call {@link releaseKeyCombination} to release the keys.
   * @param combination - The key combination to press
   * @param isStillWanted - Asked when its turn in the queue comes; false sends nothing
   * @param isReleaseOwed - Asked right after it, and again once the keys are down: true taps the combination
   *   instead, so a hold let go meanwhile is up again before the next unit, and the caller owes no release
   * @returns true if pressed, false if nothing could be pressed or an error occurred
   */
  pressKeyCombination(
    combination: KeyCombination,
    isStillWanted?: () => boolean,
    isReleaseOwed?: () => boolean,
  ): Promise<boolean>;

  /**
   * Release a previously held key combination.
   * Should be called after {@link pressKeyCombination} to release held keys.
   * @param combination - The key combination to release
   * @param notBefore - When its press has lasted as long as it must, on the clock of `performance.now`. The
   *   rest of that time passes in the queue, as a tap's does, so no key goes out with its modifiers meanwhile.
   * @returns true if released, false if nothing could be released or an error occurred
   */
  releaseKeyCombination(combination: KeyCombination, notBefore?: number): Promise<boolean>;

  /**
   * Send a sequence of distinct key combinations as one unit, in one native call by default.
   *
   * The sequence is atomic or skipped: a sequence sent chord by chord defeats
   * the purpose — the caller uses this precisely to avoid an intermediate state
   * being rendered (issue #818). Returns false when the sequence sender was not
   * supplied, the sequence is empty, any combination lacks a scan code mapping,
   * or one is a Print Screen chord with modifiers, which one batch has no time
   * for (#2279). Callers must treat false as "skipped", never as "send it the slow
   * way".
   *
   * @param combinations - The chords to send, in order
   * @param holdMs - Per-chord hold in ms; 0 (default) = one atomic batch, no sleep.
   *   A non-zero value presses and releases chord by chord on a timer, clamped to
   *   50 ms (a few frames). Only raise it for a target that samples keyboard state
   *   per frame and drops a zero-duration press; iRacing does not.
   * @returns true if the sequence was dispatched, false if it was skipped
   */
  sendKeySequence(combinations: KeyCombination[], holdMs?: number): Promise<boolean>;

  /**
   * Release every key this service pressed and has not released, at once: for
   * `process.on("exit")`, where nothing asynchronous runs any more. Bypasses the
   * queue, never focuses and sends no Alt+F24. Keys still down when the process
   * is ended from outside stay down until the user presses them.
   */
  releaseAll(): void;
}

/**
 * The tap iRaceDeck sends after every Ctrl+Alt chord (#1508). iRacing's text
 * input can lock after a Ctrl+Alt chord until some Alt+key arrives, and while
 * it is locked every chat macro fails silently. This is that Alt+key: left Alt
 * and F24, a key no ordinary keyboard has, so the chord does nothing else in
 * iRacing or Windows.
 */
const F24_SCAN_CODE = 0x76;
const CTRL_SCAN_CODE = getModifierScanCode("ctrl")!;
const ALT_SCAN_CODE = getModifierScanCode("alt")!;
const CTRL_ALT_LOCK_RELEASE_SCAN_CODES: readonly number[] = [ALT_SCAN_CODE, F24_SCAN_CODE];

/**
 * Whether a combination is a Ctrl+Alt chord: its modifiers include both Ctrl
 * and Alt, whatever else they hold.
 */
function isCtrlAltChord(combination: KeyCombination): boolean {
  const modifiers = combination.modifiers ?? [];

  return modifiers.includes("ctrl") && modifiers.includes("alt");
}

/**
 * Keys that Windows or the sim's window answers to when Alt or Ctrl is down
 * with them: Alt+F4 closes it, the others leave it or change its size.
 */
const SYSTEM_KEYS: readonly (readonly [modifier: number, keys: readonly number[]])[] = [
  [ALT_SCAN_CODE, ["F4", "Tab", "Escape", "Enter", "NumpadEnter", "Space"].map((code) => getScanCode(code)!)],
  [CTRL_SCAN_CODE, [getScanCode("Escape")!]],
];

/** Whether scan codes (modifiers first) are a Print Screen chord with modifiers: {@link PRINT_SCREEN_MODIFIER_MS}. */
function isPrintScreenChord(scanCodes: number[]): boolean {
  return scanCodes.length > 1 && scanCodes.at(-1) === getScanCode("PrintScreen");
}

/** Render scan codes for a debug line, e.g. `[0x1d, 0x26]`. */
function formatScanCodes(scanCodes: number[]): string {
  return `[${scanCodes.map((sc) => `0x${sc.toString(16)}`).join(", ")}]`;
}

/** Waits on a `setTimeout`, never `node:timers/promises`, so tests drive it on a fake clock (#1818). */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A sequence's hold as sent: whole milliseconds in `[0, MAX_SEQUENCE_HOLD_MS]`, 0 for anything that is no number. */
function clampSequenceHold(holdMs: number): number {
  return holdMs > 0 ? Math.min(Math.trunc(holdMs), MAX_SEQUENCE_HOLD_MS) : 0;
}

/**
 * Keyboard service implementation. Sends by scan code only.
 */
class KeyboardService implements IKeyboardService {
  private logger: ILogger;
  private scanKeyPresser: ScanKeyPresser | null;
  private scanKeyReleaser: ScanKeyReleaser | null;
  private scanKeySequenceSender: ScanKeySequenceSender | null;
  /** The tail of the keyboard's queue (#1911): settles, never rejects, when its last unit has. Null when idle. */
  private queueTail: Promise<void> | null = null;
  /**
   * How many times each scan code was pressed and not yet released, in the order
   * of first press: a modifier that two held keys share is down twice, and goes
   * up with the second of them (#2097). What {@link releaseAll} releases.
   */
  private downCounts = new Map<number, number>();
  /** Whether the sim has had a Ctrl+Alt chord, from one key or from two held together, and no Alt+F24 since. */
  private isLockReleaseOwed = false;

  constructor(
    logger: ILogger,
    scanKeyPresser: ScanKeyPresser | null,
    scanKeyReleaser: ScanKeyReleaser | null,
    scanKeySequenceSender: ScanKeySequenceSender | null,
  ) {
    this.logger = logger;
    this.scanKeyPresser = scanKeyPresser;
    this.scanKeyReleaser = scanKeyReleaser;
    this.scanKeySequenceSender = scanKeySequenceSender;
  }

  /**
   * Tap a key combination by scan code: press, hold for {@link TAP_HOLD_MS} on a
   * timer, release. Sends nothing and returns false without a presser and a
   * releaser, or without a buildable combination.
   */
  async sendKeyCombination(combination: KeyCombination, isStillWanted?: () => boolean): Promise<boolean> {
    if (!this.scanKeyPresser || !this.scanKeyReleaser) {
      this.logger.debug("No scan key presser or releaser configured, skipping key combination");

      return false;
    }

    const scanCodes = this.buildScanCodes(combination);

    if (!scanCodes) {
      return false;
    }

    return this.inOrder(async () => {
      if (isStillWanted?.() === false) {
        this.logger.debug("The key was no longer wanted when its turn came");

        return false;
      }

      return this.isSafeNow(scanCodes) && this.tapNow(combination, scanCodes);
    });
  }

  /** A tap's down, hold, up and any Alt+F24, inside the unit that calls it. */
  private async tapNow(combination: KeyCombination, scanCodes: number[]): Promise<boolean> {
    try {
      this.logger.debug(
        `Sending scan codes: ${formatScanCodes(scanCodes)} (code="${combination.code}", key="${combination.key}")`,
      );

      focusIRacingBeforeInput();
      await this.pressChord(scanCodes);
    } catch (error) {
      this.logger.error(`Failed to send scan codes: ${JSON.stringify(combination)}: ${error}`);

      return false;
    }

    await this.finishTap(scanCodes);

    return true;
  }

  /** The rest of a tap whose key has gone down. */
  private async finishTap(scanCodes: number[]): Promise<void> {
    await delay(TAP_HOLD_MS);

    if (await this.releaseChord(scanCodes)) await this.settleCtrlAltLock();
  }

  /**
   * Press a key combination without releasing it (key hold), by scan code.
   * Sends nothing and returns false without a scan-code presser or a
   * buildable combination.
   */
  async pressKeyCombination(
    combination: KeyCombination,
    isStillWanted?: () => boolean,
    isReleaseOwed?: () => boolean,
  ): Promise<boolean> {
    if (!this.scanKeyPresser) {
      this.logger.debug("No scan key presser configured, skipping key press");

      return false;
    }

    const scanCodes = this.buildScanCodes(combination);

    if (!scanCodes) {
      return false;
    }

    return this.inOrder(async () => {
      if (isStillWanted?.() === false) {
        this.logger.debug("The key was no longer wanted when its turn came");

        return false;
      }

      if (!this.isSafeNow(scanCodes)) return false;

      if (isReleaseOwed?.()) return this.tapNow(combination, scanCodes);

      try {
        this.logger.debug(
          `Pressing scan codes: ${formatScanCodes(scanCodes)} (code="${combination.code}", key="${combination.key}")`,
        );

        focusIRacingBeforeInput();
        await this.pressChord(scanCodes);
      } catch (error) {
        this.logger.error(`Failed to press scan codes: ${JSON.stringify(combination)}: ${error}`);

        return false;
      }

      // Asked again: a Print Screen chord takes time to go down, and a hold let go meanwhile owes its release here.
      if (isReleaseOwed?.()) await this.finishTap(scanCodes);

      return true;
    });
  }

  /**
   * Release a held key combination without pressing it, by scan code. Sends
   * nothing and returns false without a scan-code releaser or a buildable
   * combination. A held Ctrl+Alt chord is complete only once it is released,
   * so the Alt+F24 follow-up (#1508) goes out here, not on the press.
   */
  async releaseKeyCombination(combination: KeyCombination, notBefore = 0): Promise<boolean> {
    if (!this.scanKeyReleaser) {
      this.logger.debug("No scan key releaser configured, skipping key release");

      return false;
    }

    const scanCodes = this.buildScanCodes(combination);

    if (!scanCodes) {
      return false;
    }

    return this.inOrder(async () => {
      const leftMs = notBefore - performance.now();

      if (leftMs > 0) await delay(leftMs);

      this.logger.debug(
        `Releasing scan codes: ${formatScanCodes(scanCodes)} (code="${combination.code}", key="${combination.key}")`,
      );

      // No focus on a release (#977): a keyup must never pull the window forward.
      if (!(await this.releaseChord(scanCodes))) return false;

      this.isLockReleaseOwed ||= isCtrlAltChord(combination);
      await this.settleCtrlAltLock();

      return true;
    });
  }

  async sendKeySequence(combinations: KeyCombination[], holdMs = 0): Promise<boolean> {
    if (combinations.length === 0) {
      return false;
    }

    const chords: number[][] = [];

    for (const combination of combinations) {
      // Atomic or not at all: one chord that cannot be built skips the sequence.
      const scanCodes = this.buildScanCodes(combination);

      if (!scanCodes) {
        this.logger.debug("Skipping key sequence");

        return false;
      }

      chords.push(scanCodes);
    }

    const hold = clampSequenceHold(holdMs);

    if (hold === 0 && chords.some(isPrintScreenChord)) {
      this.logger.debug("A Print Screen chord's modifiers need time of their own, skipping the atomic key sequence");

      return false;
    }

    const canSend = hold === 0 ? this.scanKeySequenceSender : this.scanKeyPresser && this.scanKeyReleaser;

    if (!canSend) {
      this.logger.debug("No scan key sequence sender configured, skipping sequence");

      return false;
    }

    return this.inOrder(async () => {
      if (!chords.every((chord) => this.isSafeNow(chord))) return false;

      let isSent = true;
      let hasPressed = false;

      try {
        const rendered = chords.map(formatScanCodes).join(" -> ");
        this.logger.debug(`Sending scan code sequence: ${rendered} (holdMs=${hold})`);

        // After the loop above, so a sequence that is skipped never focuses.
        focusIRacingBeforeInput();

        if (hold === 0) {
          // The batch lifts every key it presses, so a modifier that is down for a held key stays out of it (#2097).
          this.scanKeySequenceSender?.(
            chords.map((chord) => chord.filter((code, at) => at === chord.length - 1 || !this.downCounts.has(code))),
          );
          this.isLockReleaseOwed ||= chords.some((chord) => this.isCtrlAltDownWith(chord));
        } else {
          await this.sendHeldChords(chords, hold, () => (hasPressed = true));
        }
      } catch (error) {
        this.logger.error(`Failed to send scan code sequence: ${error}`);
        // A held sequence whose later chord failed has gone out in part: not skipped.
        isSent = hasPressed;
      }

      // One follow-up for the whole sequence: an Alt+key after its last
      // Ctrl+Alt chord releases a lock any of them caused (#1508).
      if (isSent) await this.settleCtrlAltLock();

      return isSent;
    });
  }

  /** Resolves once every unit asked for so far has finished, at once when none is under way. */
  async whenQueueEnds(): Promise<void> {
    await this.queueTail;
  }

  releaseAll(): void {
    if (this.downCounts.size === 0 || !this.scanKeyReleaser) return;

    // In order of first press: the releaser releases in reverse.
    const scanCodes = [...this.downCounts.keys()];

    this.downCounts.clear();

    try {
      this.logger.debug(`Releasing every key still down: ${formatScanCodes(scanCodes)}`);
      this.scanKeyReleaser(scanCodes);
    } catch (error) {
      this.logger.error(`Failed to release the keys still down: ${error}`);
    }
  }

  /**
   * Run one unit of the keyboard's queue once every earlier one has settled,
   * whether it succeeded or threw (#1911): the pattern of the dispatcher's
   * SimHub role queue (`inRoleOrder`, #1693). With nothing queued it starts at
   * once, synchronously. The unit is bound to the async context of the press
   * that asked for it, so its focus step reads that key's own window focus
   * setting (#1654) even when it starts after the press's handler returned.
   */
  private inOrder<T>(unit: () => Promise<T>): Promise<T> {
    const run = AsyncResource.bind(unit);
    const result = this.queueTail ? this.queueTail.then(() => run()) : run();
    const tail = result.then(
      () => undefined,
      () => undefined,
    );

    this.queueTail = tail;
    void tail.then(() => {
      if (this.queueTail === tail) this.queueTail = null;
    });

    return result;
  }

  /** Press and hold each chord in turn, releasing it before the next. Throws when a press fails. */
  private async sendHeldChords(chords: number[][], holdMs: number, onPressed: () => void): Promise<void> {
    for (const chord of chords) {
      await this.pressChord(chord);
      onPressed();
      await delay(holdMs);
      await this.releaseChord(chord);
    }
  }

  /** Press a chord: at once, or a Print Screen chord's modifiers ahead of it. Throws, holding nothing, when a press fails. */
  private async pressChord(scanCodes: number[]): Promise<void> {
    if (!isPrintScreenChord(scanCodes)) {
      this.press(scanCodes);

      return;
    }

    const modifiers = scanCodes.slice(0, -1);

    this.press(modifiers);
    await delay(PRINT_SCREEN_MODIFIER_MS);

    try {
      this.press(scanCodes.slice(-1));
    } catch (error) {
      this.tryRelease(modifiers);

      throw error;
    }
  }

  /** Release a chord: at once, or a Print Screen chord's modifiers after it. False when a release fails. */
  private async releaseChord(scanCodes: number[]): Promise<boolean> {
    if (!isPrintScreenChord(scanCodes)) return this.tryRelease(scanCodes);

    const key = scanCodes.slice(-1);

    // A retry after the modifiers' release failed: the key is up, and a second release would act again.
    if (this.downCounts.has(key[0])) {
      if (!this.tryRelease(key)) return false;

      await delay(PRINT_SCREEN_MODIFIER_MS);
    }

    return this.tryRelease(scanCodes.slice(0, -1));
  }

  /** Press scan codes and count them as down. Throws, counting nothing, when the presser does. */
  private press(scanCodes: number[]): void {
    this.scanKeyPresser?.(scanCodes);

    for (const scanCode of scanCodes) {
      this.downCounts.set(scanCode, (this.downCounts.get(scanCode) ?? 0) + 1);
    }

    this.isLockReleaseOwed ||= this.isCtrlAltDownWith(scanCodes);
  }

  /** Whether these keys and those held down make a Ctrl+Alt chord: Alt+W beside a held Ctrl+D does (#2097). */
  private isCtrlAltDownWith(scanCodes: number[]): boolean {
    return [CTRL_SCAN_CODE, ALT_SCAN_CODE].every((code) => scanCodes.includes(code) || this.downCounts.has(code));
  }

  /**
   * Whether these keys still mean what the user bound, as far as it matters: F4
   * with the Alt of a held key would close the sim (#2097). Any other key goes
   * out with that modifier, as on a keyboard.
   */
  private isSafeNow(scanCodes: number[]): boolean {
    const isUnsafe = SYSTEM_KEYS.some(
      ([modifier, keys]) =>
        this.downCounts.has(modifier) &&
        !scanCodes.includes(modifier) &&
        keys.includes(scanCodes[scanCodes.length - 1]),
    );

    if (isUnsafe) this.logger.warn("Key not sent: with the modifier of a held key it would close or leave the sim");

    return !isUnsafe;
  }

  /**
   * Release scan codes, but for those another press still holds down (#2097):
   * with Ctrl+D and Ctrl+W held, letting either go must not take Ctrl from the
   * other. A release that throws is logged and leaves them counted as down, so
   * {@link releaseAll} tries again.
   */
  private tryRelease(scanCodes: number[]): boolean {
    const goingUp = scanCodes.filter((scanCode) => (this.downCounts.get(scanCode) ?? 0) <= 1);

    try {
      if (goingUp.length > 0) this.scanKeyReleaser?.(goingUp);
    } catch (error) {
      this.logger.error(`Failed to release scan codes: ${formatScanCodes(scanCodes)}: ${error}`);

      return false;
    }

    for (const scanCode of scanCodes) {
      const count = this.downCounts.get(scanCode) ?? 0;

      if (count > 1) this.downCounts.set(scanCode, count - 1);
      else this.downCounts.delete(scanCode);
    }

    return true;
  }

  /**
   * Sends the Alt+F24 a Ctrl+Alt chord needs, once no key holds Ctrl down: with
   * Ctrl it would be another Ctrl+Alt chord.
   */
  private async settleCtrlAltLock(): Promise<void> {
    if (!this.isLockReleaseOwed || this.downCounts.has(CTRL_SCAN_CODE)) return;

    this.isLockReleaseOwed = false;
    await this.releaseCtrlAltLock();
  }

  /**
   * The Alt+F24 tap that releases iRacing's text input lock after a Ctrl+Alt
   * chord (#1508); nothing without both a presser and a releaser. Runs inside
   * the unit of the chord it follows, so no other send lands between them, in
   * the shape verified in iRacing: an ordinary tap. Never focuses (the chord
   * already did) and never throws: a failure here must not change the result of
   * the chord it follows.
   */
  private async releaseCtrlAltLock(): Promise<void> {
    if (!this.scanKeyPresser || !this.scanKeyReleaser) return;

    const scanCodes = [...CTRL_ALT_LOCK_RELEASE_SCAN_CODES];

    try {
      this.logger.debug("Sending Alt+F24 after a Ctrl+Alt chord");
      this.press(scanCodes);
    } catch (error) {
      this.logger.warn(`Failed to send Alt+F24 after a Ctrl+Alt chord: ${error}`);

      return;
    }

    await delay(TAP_HOLD_MS);
    this.tryRelease(scanCodes);
  }

  /**
   * Build the scan codes of a key combination: modifiers first, then the main
   * key. Returns null, having logged why, when the combination has no
   * event.code (an empty string counts as none) or a modifier or the code has
   * no scan code; the caller then sends nothing (#1495). It refuses exactly
   * what `canSendByScanCode` refuses — the dispatcher's unbound test, over the
   * same two lookups — and differs only in logging the reason.
   */
  private buildScanCodes(combination: KeyCombination): number[] | null {
    if (!combination.code) {
      this.logger.warn("Key combination has no scan code, nothing sent; re-record the binding");
      this.logger.debug(`Key combination without event.code: ${JSON.stringify(combination)}`);

      return null;
    }

    const scanCodes: number[] = [];

    if (combination.modifiers) {
      for (const modifier of combination.modifiers) {
        const sc = getModifierScanCode(modifier);

        if (sc === undefined) {
          this.logger.warn("Unknown modifier in key combination, nothing sent");
          this.logger.debug(`Unknown modifier "${modifier}" in ${JSON.stringify(combination)}`);

          return null;
        }

        scanCodes.push(sc);
      }
    }

    const mainSc = getScanCode(combination.code);

    if (mainSc === undefined) {
      this.logger.warn("No scan code for the key combination, nothing sent");
      this.logger.debug(`No scan code for event.code="${combination.code}" (key="${combination.key}")`);

      return null;
    }

    scanCodes.push(mainSc);

    // A modifier named twice, in a settings file edited by hand, is one key to count.
    return [...new Set(scanCodes)];
  }
}

// Singleton instance
let keyboardService: KeyboardService | null = null;

/**
 * Initialize the keyboard service singleton.
 * Should be called once at plugin startup.
 *
 * @param logger - Optional logger instance for keyboard service logging
 * @param scanKeyPresser - Optional function for pressing PS/2 scan codes without releasing.
 *   Without it, `pressKeyCombination` sends nothing and returns false.
 * @param scanKeyReleaser - Optional function for releasing PS/2 scan codes without pressing.
 *   Without it, `releaseKeyCombination` sends nothing and returns false. A tap needs both, so without
 *   either `sendKeyCombination` sends nothing and returns false, and no Alt+F24 follow-up (#1508) is sent.
 * @param scanKeySequenceSender - Optional function for sending a sequence of distinct scan code chords in one
 *   atomic native call (issue #818). When omitted, `sendKeySequence` without a hold returns false (skipped).
 * @returns The initialized keyboard service
 * @throws Error if called more than once
 */
export function initializeKeyboard(
  logger: ILogger = silentLogger,
  scanKeyPresser?: ScanKeyPresser,
  scanKeyReleaser?: ScanKeyReleaser,
  scanKeySequenceSender?: ScanKeySequenceSender,
): IKeyboardService {
  if (keyboardService) {
    throw new Error("Keyboard service already initialized. initializeKeyboard() should only be called once.");
  }

  keyboardService = new KeyboardService(
    logger,
    scanKeyPresser ?? null,
    scanKeyReleaser ?? null,
    scanKeySequenceSender ?? null,
  );

  return keyboardService;
}

/**
 * Get the keyboard service for sending key combinations.
 *
 * @returns The keyboard service instance
 * @throws Error if keyboard service hasn't been initialized
 */
export function getKeyboard(): IKeyboardService {
  if (!keyboardService) {
    throw new Error("Keyboard service not initialized. Call initializeKeyboard() first in your plugin entry point.");
  }

  return keyboardService;
}

/** See {@link queuedKeysWaitCount}. */
let queuedKeysWaits = 0;

/**
 * How many times something has asked {@link waitForQueuedKeys}. A source that
 * asks for its taps one by one (the dial's Track Order steps) has taps the
 * queue does not know of: once this changes it drops them, or they would be
 * typed into the chat box.
 */
export function queuedKeysWaitCount(): number {
  return queuedKeysWaits;
}

/**
 * Resolves once every key asked for so far has been sent and released (#1911).
 * For what opens iRacing's chat or types into it past this service (the chat
 * broadcasts, the native chat send): a tap still waiting would otherwise go out
 * into the open chat box as text. Resolves at once without a keyboard service.
 */
export async function waitForQueuedKeys(): Promise<void> {
  queuedKeysWaits++;
  await keyboardService?.whenQueueEnds();
}

/**
 * Check if the keyboard service has been initialized.
 *
 * @returns true if keyboard service is initialized, false otherwise
 */
export function isKeyboardInitialized(): boolean {
  return keyboardService !== null;
}

/**
 * Reset the keyboard service singleton (for testing purposes only).
 * @internal
 */
export function _resetKeyboard(): void {
  keyboardService = null;
}
