import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetKeyboard,
  getKeyboard,
  type IKeyboardService,
  initializeKeyboard,
  isKeyboardInitialized,
  queuedKeysWaitCount,
  waitForQueuedKeys,
} from "./keyboard-service.js";
import type { KeyCombination } from "./keyboard-types.js";

// Mock the logger
vi.mock("@iracedeck/logger", () => ({
  silentLogger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// The focus call the keyboard service makes before every emitted keystroke
// (#977), mocked by the same relative path the service imports it from; the
// rest of the module stays real.
const { mockFocusBeforeInput } = vi.hoisted(() => ({ mockFocusBeforeInput: vi.fn() }));

vi.mock("./window-focus-service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  focusIRacingBeforeInput: mockFocusBeforeInput,
}));

/** Runs every hold timer out, then hands back what the send answered. */
async function finished<T>(sending: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();

  return sending;
}

/** A keyboard whose senders and focus step write what they do into one log, in order. */
function recordingKeyboard() {
  const log: string[] = [];
  const name = (scanCodes: number[]) => scanCodes.map((sc) => sc.toString(16)).join("+");
  const logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const presser = vi.fn((scanCodes: number[]): void => void log.push(`down ${name(scanCodes)}`));
  const releaser = vi.fn((scanCodes: number[]): void => void log.push(`up ${name(scanCodes)}`));
  const sequenceSender = vi.fn((chords: number[][]): void => void log.push(`batch ${chords.map(name).join(" ")}`));

  mockFocusBeforeInput.mockImplementation(() => void log.push("focus"));

  const keyboard = initializeKeyboard(
    logger as unknown as Parameters<typeof initializeKeyboard>[0],
    presser,
    releaser,
    sequenceSender,
  );

  return { keyboard, log, logger, presser, releaser, sequenceSender };
}

describe("Keyboard Service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFocusBeforeInput.mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    _resetKeyboard();
    vi.useRealTimers();
  });

  describe("isKeyboardInitialized", () => {
    it("should return false before initialization", () => {
      expect(isKeyboardInitialized()).toBe(false);
    });

    it("should return true after initialization", () => {
      initializeKeyboard();

      expect(isKeyboardInitialized()).toBe(true);
    });
  });

  describe("initializeKeyboard", () => {
    it("should return the keyboard service", () => {
      const service = initializeKeyboard();

      expect(service).toHaveProperty("sendKeyCombination");
      expect(service).toHaveProperty("pressKeyCombination");
      expect(service).toHaveProperty("releaseKeyCombination");
      expect(service).toHaveProperty("sendKeySequence");
      expect(service).not.toHaveProperty("sendKey");
    });

    it("should throw if called twice", () => {
      initializeKeyboard();

      expect(() => initializeKeyboard()).toThrow("Keyboard service already initialized");
    });
  });

  describe("getKeyboard", () => {
    it("should throw if not initialized", () => {
      expect(() => getKeyboard()).toThrow("Keyboard service not initialized");
    });

    it("should return the keyboard service after initialization", () => {
      initializeKeyboard();
      const service = getKeyboard();

      expect(service).toHaveProperty("sendKeyCombination");
    });
  });

  describe("sendKeyCombination - scan code path", () => {
    it.each<[string, KeyCombination, number[]]>([
      ["a plain key", { key: "-", code: "Minus" }, [0x0c]],
      ["a letter", { key: "a", code: "KeyA" }, [0x1e]],
      ["a modifier before the main key", { key: "-", code: "Minus", modifiers: ["shift"] }, [0x2a, 0x0c]],
      ["Ctrl+Shift+key", { key: "'", code: "Quote", modifiers: ["ctrl", "shift"] }, [0x1d, 0x2a, 0x28]],
      ["an extended key with the 0x100 flag", { key: "up", code: "ArrowUp" }, [0x148]],
    ])("presses and releases %s by scan code", async (_label, combination, scanCodes) => {
      const { keyboard, presser, releaser } = recordingKeyboard();

      expect(await finished(keyboard.sendKeyCombination(combination))).toBe(true);
      expect(presser).toHaveBeenCalledExactlyOnceWith(scanCodes);
      expect(releaser).toHaveBeenCalledExactlyOnceWith(scanCodes);
    });

    it("returns false when the press fails, and releases nothing", async () => {
      const { keyboard, presser, releaser } = recordingKeyboard();

      presser.mockImplementation(() => {
        throw new Error("Test error");
      });

      expect(await finished(keyboard.sendKeyCombination({ key: "a", code: "KeyA" }))).toBe(false);
      expect(releaser).not.toHaveBeenCalled();
    });
  });

  // --- A tap holds its key on a timer, through one queue (#1911) ---

  describe("a tap that does not block, in one queue (issue #1911)", () => {
    const A: KeyCombination = { key: "a", code: "KeyA" }; // 1e
    const B: KeyCombination = { key: "b", code: "KeyB" }; // 30
    const SHIFT_A: KeyCombination = { key: "a", code: "KeyA", modifiers: ["shift"] }; // 2a+1e
    const CTRL_ALT_L: KeyCombination = { key: "l", code: "KeyL", modifiers: ["ctrl", "alt"] }; // 1d+38+26

    it("returns to the event loop with the key down, and releases it after 100 ms", async () => {
      const { keyboard, log } = recordingKeyboard();
      const settled = vi.fn();
      const tap = keyboard.sendKeyCombination(A).then(settled);

      expect(log).toEqual(["focus", "down 1e"]);

      await vi.advanceTimersByTimeAsync(99);
      expect(log).toEqual(["focus", "down 1e"]);
      expect(settled).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(log).toEqual(["focus", "down 1e", "up 1e"]);
      await tap;
      expect(settled).toHaveBeenCalledExactlyOnceWith(true);
    });

    it("runs two taps asked for together one after the other, never both down", async () => {
      const { keyboard, log } = recordingKeyboard();

      await finished(Promise.all([keyboard.sendKeyCombination(SHIFT_A), keyboard.sendKeyCombination(B)]));

      expect(log).toEqual(["focus", "down 2a+1e", "up 2a+1e", "focus", "down 30", "up 30"]);
    });

    it("makes a press, its release and a sequence wait for a tap's up, in the order asked for", async () => {
      const { keyboard, log } = recordingKeyboard();
      const all = Promise.all([
        keyboard.sendKeyCombination(SHIFT_A),
        keyboard.pressKeyCombination(B),
        keyboard.releaseKeyCombination(B),
        keyboard.sendKeySequence([A, B]),
      ]);

      await vi.advanceTimersByTimeAsync(99);
      expect(log).toEqual(["focus", "down 2a+1e"]);

      expect(await finished(all)).toEqual([true, true, true, true]);
      expect(log).toEqual([
        "focus",
        "down 2a+1e",
        "up 2a+1e",
        "focus",
        "down 30",
        "up 30",
        "focus",
        "batch 1e 30",
      ]);
    });

    it("taps a press whose release is owed by its turn, so the next tap goes out without its modifiers", async () => {
      const { keyboard, log } = recordingKeyboard();
      let isReleased = false;
      const all = Promise.all([
        keyboard.sendKeyCombination(A),
        keyboard.pressKeyCombination(SHIFT_A, undefined, () => isReleased),
        keyboard.sendKeyCombination(B),
      ]);

      isReleased = true;

      expect(await finished(all)).toEqual([true, true, true]);
      expect(log).toEqual([
        ...["focus", "down 1e", "up 1e"],
        ...["focus", "down 2a+1e", "up 2a+1e"],
        ...["focus", "down 30", "up 30"],
      ]);
    });

    it("starts at once again after the queue has emptied", async () => {
      const { keyboard, log } = recordingKeyboard();

      await finished(keyboard.sendKeyCombination(A));
      log.length = 0;
      void keyboard.sendKeyCombination(B);

      expect(log).toEqual(["focus", "down 30"]);
    });

    it("goes on after a unit whose press throws", async () => {
      const { keyboard, log, logger, presser } = recordingKeyboard();

      presser.mockImplementationOnce(() => {
        throw new Error("press failed");
      });

      const taps = Promise.all([keyboard.sendKeyCombination(A), keyboard.sendKeyCombination(B)]);

      expect(await finished(taps)).toEqual([false, true]);
      expect(log).toEqual(["focus", "focus", "down 30", "up 30"]);
      expect(logger.error).toHaveBeenCalledOnce();
    });

    it("goes on after a unit whose focus step throws, having pressed nothing for it", async () => {
      const { keyboard, log } = recordingKeyboard();

      mockFocusBeforeInput.mockImplementationOnce(() => {
        throw new Error("focus failed");
      });

      const taps = Promise.all([keyboard.sendKeyCombination(A), keyboard.sendKeyCombination(B)]);

      expect(await finished(taps)).toEqual([false, true]);
      expect(log).toEqual(["focus", "down 30", "up 30"]);
    });

    it("logs a release that throws, still answers true, sends no Alt+F24, and goes on", async () => {
      const { keyboard, log, logger, releaser } = recordingKeyboard();

      releaser.mockImplementationOnce(() => {
        throw new Error("release failed");
      });

      const taps = Promise.all([keyboard.sendKeyCombination(CTRL_ALT_L), keyboard.sendKeyCombination(B)]);

      expect(await finished(taps)).toEqual([true, true]);
      expect(log).toEqual(["focus", "down 1d+38+26", "focus", "down 30", "up 30"]);
      expect(logger.error).toHaveBeenCalledOnce();
    });

    it("runs each unit's focus step in the async context of the press that asked for it", async () => {
      const { keyboard } = recordingKeyboard();
      const scope = new AsyncLocalStorage<string>();
      const seen: (string | undefined)[] = [];

      mockFocusBeforeInput.mockImplementation(() => void seen.push(scope.getStore()));

      const taps = Promise.all([
        scope.run("global", () => keyboard.sendKeyCombination(A)),
        scope.run("no-focus", () => keyboard.sendKeyCombination(B)),
        keyboard.pressKeyCombination(B),
      ]);

      await finished(taps);
      expect(seen).toEqual(["global", "no-focus", undefined]);
    });

    it.each<[string, (keyboard: IKeyboardService) => Promise<unknown>, string[]]>([
      ["tap", (keyboard) => keyboard.sendKeyCombination(CTRL_ALT_L), ["focus", "down 1d+38+26", "up 1d+38+26"]],
      ["release", (keyboard) => keyboard.releaseKeyCombination(CTRL_ALT_L), ["up 1d+38+26"]],
      ["sequence", (keyboard) => keyboard.sendKeySequence([CTRL_ALT_L]), ["focus", "batch 1d+38+26"]],
    ])("lets nothing between a Ctrl+Alt %s and its Alt+F24", async (_label, send, chord) => {
      const { keyboard, log } = recordingKeyboard();

      await finished(Promise.all([send(keyboard), keyboard.sendKeyCombination(B)]));

      expect(log).toEqual([...chord, "down 38+76", "up 38+76", "focus", "down 30", "up 30"]);
    });

    describe("a sequence with a hold", () => {
      it("presses and releases chord by chord on the timer, as one unit with one focus", async () => {
        const { keyboard, log, sequenceSender } = recordingKeyboard();
        const all = Promise.all([keyboard.sendKeySequence([A, B], 16), keyboard.sendKeyCombination(A)]);

        expect(log).toEqual(["focus", "down 1e"]);
        await vi.advanceTimersByTimeAsync(16);
        expect(log).toEqual(["focus", "down 1e", "up 1e", "down 30"]);

        expect(await finished(all)).toEqual([true, true]);
        expect(log.slice(4)).toEqual(["up 30", "focus", "down 1e", "up 1e"]);
        expect(sequenceSender).not.toHaveBeenCalled();
      });

      it("holds a chord for 50 ms at most", async () => {
        const { keyboard, log } = recordingKeyboard();

        void keyboard.sendKeySequence([A], 5_000);
        await vi.advanceTimersByTimeAsync(49);
        expect(log).toEqual(["focus", "down 1e"]);
        await vi.advanceTimersByTimeAsync(1);
        expect(log).toEqual(["focus", "down 1e", "up 1e"]);
      });

      it.each([-1, Number.NaN, 0.4])("sends one batch for a hold of %s", async (holdMs) => {
        const { keyboard, log } = recordingKeyboard();

        await finished(keyboard.sendKeySequence([A, B], holdMs));

        expect(log).toEqual(["focus", "batch 1e 30"]);
      });

      it("answers false when a chord's press fails", async () => {
        const { keyboard, presser } = recordingKeyboard();

        presser.mockImplementation(() => {
          throw new Error("press failed");
        });

        expect(await finished(keyboard.sendKeySequence([A], 16))).toBe(false);
      });

      it("sends nothing without a presser and a releaser", async () => {
        const sequenceSender = vi.fn();
        const keyboard = initializeKeyboard(undefined, undefined, undefined, sequenceSender);

        expect(await finished(keyboard.sendKeySequence([A], 16))).toBe(false);
        expect(sequenceSender).not.toHaveBeenCalled();
        expect(mockFocusBeforeInput).not.toHaveBeenCalled();
      });
    });

    it("asks whether a tap or a press is still wanted when its turn comes, not before", async () => {
      const { keyboard, log } = recordingKeyboard();
      let isWanted = true;
      const first = keyboard.sendKeyCombination(SHIFT_A);
      const later = [
        keyboard.sendKeyCombination(SHIFT_A, () => isWanted),
        keyboard.pressKeyCombination(SHIFT_A, () => isWanted),
      ];

      isWanted = false;

      expect(await finished(Promise.all([first, ...later]))).toEqual([true, false, false]);
      expect(log).toEqual(["focus", "down 2a+1e", "up 2a+1e"]);
    });

    it("a held sequence whose later chord fails has gone out, its Alt+F24 included", async () => {
      const { keyboard, log, presser } = recordingKeyboard();

      presser
        .mockImplementationOnce(() => void log.push("first chord"))
        .mockImplementationOnce(() => {
          throw new Error("press failed");
        });

      expect(await finished(keyboard.sendKeySequence([CTRL_ALT_L, A], 16))).toBe(true);
      expect(log).toEqual(["focus", "first chord", "up 1d+38+26", "down 38+76", "up 38+76"]);
    });

    it("a held sequence that fails before its Ctrl+Alt chord sends no Alt+F24", async () => {
      const { keyboard, log, presser } = recordingKeyboard();

      presser
        .mockImplementationOnce(() => void log.push("first chord"))
        .mockImplementationOnce(() => {
          throw new Error("press failed");
        });

      expect(await finished(keyboard.sendKeySequence([A, CTRL_ALT_L], 16))).toBe(true);
      expect(log).toEqual(["focus", "first chord", "up 1e"]);
    });

    describe("waitForQueuedKeys", () => {
      it("counts how often it was asked, for a source with taps of its own to drop", async () => {
        const before = queuedKeysWaitCount();

        await waitForQueuedKeys();
        expect(queuedKeysWaitCount()).toBe(before + 1);
      });

      it("resolves once the last tap asked for before it is released", async () => {
        const { keyboard, log } = recordingKeyboard();

        void keyboard.sendKeyCombination(SHIFT_A);
        void keyboard.sendKeyCombination(SHIFT_A);
        log.length = 0;
        await finished(waitForQueuedKeys().then(() => void log.push("ended")));

        expect(log).toEqual(["up 2a+1e", "focus", "down 2a+1e", "up 2a+1e", "ended"]);
      });

      it("resolves at once on an idle keyboard, and without one", async () => {
        await waitForQueuedKeys();
        recordingKeyboard();
        await waitForQueuedKeys();
        expect(vi.getTimerCount()).toBe(0);
      });
    });

    describe("releaseAll", () => {
      it("releases a tap's key mid-hold, at once and without focusing", () => {
        const { keyboard, log } = recordingKeyboard();

        void keyboard.sendKeyCombination(SHIFT_A);
        log.length = 0;
        keyboard.releaseAll();

        expect(log).toEqual(["up 2a+1e"]);
      });

      it("hands the releaser each code still down once, in order of first press", async () => {
        const { keyboard, releaser } = recordingKeyboard();

        await keyboard.pressKeyCombination(SHIFT_A);
        // Its Shift is down twice, and stays down once when the tap ends.
        await finished(keyboard.sendKeyCombination({ key: "b", code: "KeyB", modifiers: ["shift"] }));
        await keyboard.pressKeyCombination(B);
        releaser.mockClear();
        keyboard.releaseAll();

        // The releaser releases in reverse: B, then A, then Shift.
        expect(releaser).toHaveBeenCalledExactlyOnceWith([0x2a, 0x1e, 0x30]);
      });

      it("tries again for a key whose release threw", async () => {
        const { keyboard, releaser } = recordingKeyboard();

        releaser.mockImplementationOnce(() => {
          throw new Error("release failed");
        });
        await finished(keyboard.sendKeyCombination(A));
        releaser.mockClear();
        keyboard.releaseAll();

        expect(releaser).toHaveBeenCalledExactlyOnceWith([0x1e]);
      });

      it("releases nothing with no key down, and nothing twice", async () => {
        const { keyboard, releaser } = recordingKeyboard();

        await finished(keyboard.sendKeyCombination(A));
        releaser.mockClear();
        keyboard.releaseAll();
        expect(releaser).not.toHaveBeenCalled();

        await keyboard.pressKeyCombination(A);
        keyboard.releaseAll();
        keyboard.releaseAll();
        expect(releaser).toHaveBeenCalledOnce();
      });

      it("does not throw when the releaser does", async () => {
        const { keyboard, releaser } = recordingKeyboard();

        await keyboard.pressKeyCombination(A);
        releaser.mockImplementation(() => {
          throw new Error("release failed");
        });

        expect(() => keyboard.releaseAll()).not.toThrow();
      });
    });
  });

  describe("a Print Screen chord, whose release is what Windows reports (issue #2279)", () => {
    const A: KeyCombination = { key: "a", code: "KeyA" }; // 1e
    const PRINT: KeyCombination = { key: "printscreen", code: "PrintScreen" }; // 137
    const SHOT: KeyCombination = { ...PRINT, modifiers: ["ctrl", "shift"] }; // 1d+2a+137

    it("has its modifiers down 100 ms before the key and 100 ms after it, at a tap", async () => {
      const { keyboard, log } = recordingKeyboard();
      const tap = keyboard.sendKeyCombination(SHOT);

      await vi.advanceTimersByTimeAsync(99);
      expect(log).toEqual(["focus", "down 1d+2a"]);
      await vi.advanceTimersByTimeAsync(1);
      expect(log.slice(2)).toEqual(["down 137"]);
      await vi.advanceTimersByTimeAsync(100);
      expect(log.slice(3)).toEqual(["up 137"]);
      await vi.advanceTimersByTimeAsync(99);
      expect(log).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(log.slice(4)).toEqual(["up 1d+2a"]);
      expect(await tap).toBe(true);
    });

    it("does the same at a hold and its release", async () => {
      const { keyboard, log } = recordingKeyboard();

      expect(await finished(keyboard.pressKeyCombination(SHOT))).toBe(true);
      expect(log).toEqual(["focus", "down 1d+2a", "down 137"]);

      expect(await finished(keyboard.releaseKeyCombination(SHOT))).toBe(true);
      expect(log.slice(3)).toEqual(["up 137", "up 1d+2a"]);
    });

    it.each([
      ["the key", 1, ["up 137", "up 1d+2a"]],
      ["the modifiers", 2, ["up 137", "up 1d+2a"]],
    ])("releases each part once when the release of %s fails and is retried", async (_name, failing, released) => {
      const { keyboard, log, releaser } = recordingKeyboard();
      await finished(keyboard.pressKeyCombination(SHOT));
      const release = releaser.getMockImplementation()!;
      let call = 0;
      releaser.mockImplementation((scanCodes) => {
        if (++call === failing) throw new Error("refused");

        release(scanCodes);
      });

      expect(await finished(keyboard.releaseKeyCombination(SHOT))).toBe(false);
      expect(await finished(keyboard.releaseKeyCombination(SHOT))).toBe(true);
      expect(log.slice(3)).toEqual(released);
    });

    it("leaves the modifier it shares with a held key down (issue #2097)", async () => {
      const { keyboard, log } = recordingKeyboard();
      const held: KeyCombination = { key: "d", code: "KeyD", modifiers: ["ctrl"] }; // 1d+20
      await finished(keyboard.pressKeyCombination(held));

      expect(await finished(keyboard.sendKeyCombination(SHOT))).toBe(true);
      expect(log.slice(2)).toEqual(["focus", "down 1d+2a", "down 137", "up 137", "up 2a"]);

      await finished(keyboard.releaseKeyCombination(held));
      expect(log.slice(7)).toEqual(["up 1d+20"]);
    });

    it("finishes as a tap a hold let go while its modifiers were ahead, before the next key", async () => {
      const { keyboard, log } = recordingKeyboard();
      let isLetGo = false;
      const all = Promise.all([
        keyboard.pressKeyCombination(SHOT, undefined, () => isLetGo),
        keyboard.sendKeyCombination(A),
      ]);

      await vi.advanceTimersByTimeAsync(50);
      isLetGo = true;

      expect(await finished(all)).toEqual([true, true]);
      expect(log).toEqual([
        "focus",
        "down 1d+2a",
        "down 137",
        "up 137",
        "up 1d+2a",
        "focus",
        "down 1e",
        "up 1e",
      ]);
    });

    it("skips an atomic sequence that holds one, which one native call has no time for", async () => {
      const { keyboard, log } = recordingKeyboard();

      expect(await finished(keyboard.sendKeySequence([A, SHOT]))).toBe(false);
      expect(log).toEqual([]);
    });

    it("goes out with its own timing in a sequence sent chord by chord", async () => {
      const { keyboard, log } = recordingKeyboard();

      expect(await finished(keyboard.sendKeySequence([A, SHOT], 50))).toBe(true);
      expect(log).toEqual(["focus", "down 1e", "up 1e", "down 1d+2a", "down 137", "up 137", "up 1d+2a"]);
    });

    it("is an ordinary tap without modifiers", async () => {
      const { keyboard, log } = recordingKeyboard();
      const tap = keyboard.sendKeyCombination(PRINT);

      expect(log).toEqual(["focus", "down 137"]);
      await vi.advanceTimersByTimeAsync(100);
      expect(log).toEqual(["focus", "down 137", "up 137"]);
      await tap;
    });

    it("releases the modifiers when the key cannot be pressed", async () => {
      const { keyboard, log, presser, logger } = recordingKeyboard();
      presser.mockImplementationOnce(() => void log.push("down 1d+2a"));
      presser.mockImplementationOnce(() => {
        throw new Error("refused");
      });

      expect(await finished(keyboard.sendKeyCombination(SHOT))).toBe(false);
      expect(log).toEqual(["focus", "down 1d+2a", "up 1d+2a"]);
      expect(logger.error).toHaveBeenCalledTimes(1);
    });
  });

  describe("pressKeyCombination - scan code path", () => {
    it("should press via scan codes when code and presser are configured", async () => {
      const mockPresser = vi.fn();
      initializeKeyboard(undefined, mockPresser);
      const keyboard = getKeyboard();

      const result = await keyboard.pressKeyCombination({
        key: "-",
        code: "Minus",
      });

      expect(result).toBe(true);
      expect(mockPresser).toHaveBeenCalledWith([0x0c]);
    });

    it("should include modifier scan codes when pressing", async () => {
      const mockPresser = vi.fn();
      initializeKeyboard(undefined, mockPresser);
      const keyboard = getKeyboard();

      const result = await keyboard.pressKeyCombination({
        key: "a",
        code: "KeyA",
        modifiers: ["ctrl", "shift"],
      });

      expect(result).toBe(true);
      expect(mockPresser).toHaveBeenCalledWith([0x1d, 0x2a, 0x1e]);
    });

    it("should return false on presser error", async () => {
      const mockPresser = vi.fn(() => {
        throw new Error("Test error");
      });
      initializeKeyboard(undefined, mockPresser);
      const keyboard = getKeyboard();

      const result = await keyboard.pressKeyCombination({
        key: "a",
        code: "KeyA",
      });

      expect(result).toBe(false);
    });
  });

  describe("releaseKeyCombination - scan code path", () => {
    it("should release via scan codes when code and releaser are configured", async () => {
      const mockReleaser = vi.fn();
      initializeKeyboard(undefined, undefined, mockReleaser);
      const keyboard = getKeyboard();

      const result = await keyboard.releaseKeyCombination({
        key: "-",
        code: "Minus",
      });

      expect(result).toBe(true);
      expect(mockReleaser).toHaveBeenCalledWith([0x0c]);
    });

    it("should include modifier scan codes when releasing", async () => {
      const mockReleaser = vi.fn();
      initializeKeyboard(undefined, undefined, mockReleaser);
      const keyboard = getKeyboard();

      const result = await keyboard.releaseKeyCombination({
        key: "a",
        code: "KeyA",
        modifiers: ["shift"],
      });

      expect(result).toBe(true);
      expect(mockReleaser).toHaveBeenCalledWith([0x2a, 0x1e]);
    });

    it("should return false on releaser error", async () => {
      const mockReleaser = vi.fn(() => {
        throw new Error("Test error");
      });
      initializeKeyboard(undefined, undefined, mockReleaser);
      const keyboard = getKeyboard();

      const result = await keyboard.releaseKeyCombination({
        key: "a",
        code: "KeyA",
      });

      expect(result).toBe(false);
    });
  });

  describe("sendKeySequence", () => {
    it("should return false when no sequence sender is configured", async () => {
      const keyboard = initializeKeyboard();

      const result = await keyboard.sendKeySequence([{ key: "f1", code: "F1" }]);

      expect(result).toBe(false);
    });

    it("should return false for an empty sequence", async () => {
      const mockSequenceSender = vi.fn();
      const keyboard = initializeKeyboard(undefined, undefined, undefined, mockSequenceSender);

      const result = await keyboard.sendKeySequence([]);

      expect(result).toBe(false);
      expect(mockSequenceSender).not.toHaveBeenCalled();
    });

    it("should send one chord per combination, modifiers first", async () => {
      const mockSequenceSender = vi.fn();
      const keyboard = initializeKeyboard(undefined, undefined, undefined, mockSequenceSender);

      const result = await keyboard.sendKeySequence([
        { key: "f1", code: "F1" },
        { key: "f4", code: "F4" },
      ]);

      expect(result).toBe(true);
      // F1 = 0x3b, F4 = 0x3e (PS/2 Set 1)
      expect(mockSequenceSender).toHaveBeenCalledWith([[0x3b], [0x3e]]);
    });

    it("should include modifier scan codes before the main key", async () => {
      const mockSequenceSender = vi.fn();
      const keyboard = initializeKeyboard(undefined, undefined, undefined, mockSequenceSender);

      await keyboard.sendKeySequence([{ key: "f1", code: "F1", modifiers: ["ctrl"] }]);

      // ctrl = 0x1d, F1 = 0x3b
      expect(mockSequenceSender).toHaveBeenCalledWith([[0x1d, 0x3b]]);
    });

    it("should skip when a combination has no event.code", async () => {
      const mockSequenceSender = vi.fn();
      const keyboard = initializeKeyboard(undefined, undefined, undefined, mockSequenceSender);

      const result = await keyboard.sendKeySequence([{ key: "f1" }, { key: "f4", code: "F4" }]);

      expect(result).toBe(false);
      expect(mockSequenceSender).not.toHaveBeenCalled();
    });

    it("should skip when a combination's event.code has no scan code", async () => {
      const mockSequenceSender = vi.fn();
      const keyboard = initializeKeyboard(undefined, undefined, undefined, mockSequenceSender);

      const result = await keyboard.sendKeySequence([{ key: "f1", code: "TotallyNotAKey" }]);

      expect(result).toBe(false);
      expect(mockSequenceSender).not.toHaveBeenCalled();
    });

    it("should skip when a combination's event.code is empty", async () => {
      const mockSequenceSender = vi.fn();
      const keyboard = initializeKeyboard(undefined, undefined, undefined, mockSequenceSender);

      const result = await keyboard.sendKeySequence([{ key: "f1", code: "" }]);

      expect(result).toBe(false);
      expect(mockSequenceSender).not.toHaveBeenCalled();
    });
  });

  // --- Scan codes are the only sending path (#1495) ---
  //
  // A tap, press or release whose sender was not injected, or whose
  // combination has no event.code the scan-code map can build, sends nothing,
  // focuses nothing and returns false — the contract sendKeySequence has.

  describe("sends nothing without a scan code (issue #1495)", () => {
    type Method = "sendKeyCombination" | "pressKeyCombination" | "releaseKeyCombination";

    const logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    /** Initialize with both single-combination senders and return them. */
    const withSenders = () => {
      const senders = { press: vi.fn(), release: vi.fn() };
      const keyboard = initializeKeyboard(
        logger as unknown as Parameters<typeof initializeKeyboard>[0],
        senders.press,
        senders.release,
      );

      return { keyboard, senders };
    };

    const expectNothingSent = (senders: ReturnType<typeof withSenders>["senders"]) => {
      expect(senders.press).not.toHaveBeenCalled();
      expect(senders.release).not.toHaveBeenCalled();
      expect(mockFocusBeforeInput).not.toHaveBeenCalled();
    };

    const methods: Method[] = ["sendKeyCombination", "pressKeyCombination", "releaseKeyCombination"];

    describe.each(methods)("%s", (method) => {
      it("returns false and sends nothing for a combination with no event.code", async () => {
        const { keyboard, senders } = withSenders();

        expect(await keyboard[method]({ key: "f1" })).toBe(false);
        expectNothingSent(senders);
        expect(logger.warn).toHaveBeenCalledWith(
          "Key combination has no scan code, nothing sent; re-record the binding",
        );
      });

      it("returns false and sends nothing for a combination with an empty event.code", async () => {
        const { keyboard, senders } = withSenders();

        expect(await keyboard[method]({ key: "f1", code: "", modifiers: ["shift"] })).toBe(false);
        expectNothingSent(senders);
        expect(logger.warn).toHaveBeenCalledOnce();
      });

      it("returns false and sends nothing for an event.code with no scan code", async () => {
        const { keyboard, senders } = withSenders();

        expect(await keyboard[method]({ key: "a", code: "UnknownCode" })).toBe(false);
        expectNothingSent(senders);
        expect(logger.warn).toHaveBeenCalledWith("No scan code for the key combination, nothing sent");
      });

      it("returns false and sends nothing when its scan-code sender was not injected", async () => {
        const keyboard = initializeKeyboard(logger as unknown as Parameters<typeof initializeKeyboard>[0]);

        expect(await keyboard[method]({ key: "a", code: "KeyA" })).toBe(false);
        expect(mockFocusBeforeInput).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
        expect(logger.debug).toHaveBeenCalledOnce();
      });
    });

    it.each([
      ["presser", undefined, vi.fn()],
      ["releaser", vi.fn(), undefined],
    ])("a tap without a %s sends nothing: it could not finish", async (_label, press, release) => {
      const keyboard = initializeKeyboard(undefined, press, release);

      expect(await keyboard.sendKeyCombination({ key: "a", code: "KeyA" })).toBe(false);
      expect(press ?? release).not.toHaveBeenCalled();
      expect(mockFocusBeforeInput).not.toHaveBeenCalled();
    });
  });

  // --- Focus before keystrokes (#977) ---
  //
  // The keyboard service is the one layer every deck-core keystroke passes, so
  // it is where the iRacing window is focused: once per emitted keystroke,
  // immediately before the native send, never on a release, and never on a
  // path that sends nothing.

  describe("focus before keystrokes (issue #977)", () => {
    const orderOf = (fn: { mock: { invocationCallOrder: number[] } }): number => fn.mock.invocationCallOrder[0];

    it("sendKeyCombination via scan codes focuses once, before the key goes down", async () => {
      const { keyboard, log } = recordingKeyboard();

      await finished(keyboard.sendKeyCombination({ key: "a", code: "KeyA" }));

      expect(log).toEqual(["focus", "down 1e", "up 1e"]);
    });

    // A tap, press or release that sends nothing (no sender, no event.code, an
    // unmapped one) never focuses either: see "sends nothing without a scan
    // code" above.

    it("pressKeyCombination via scan codes focuses once, before the press; the release never focuses", async () => {
      const mockPresser = vi.fn();
      const mockReleaser = vi.fn();
      const keyboard = initializeKeyboard(undefined, mockPresser, mockReleaser);

      await keyboard.pressKeyCombination({ key: "a", code: "KeyA" });

      expect(mockFocusBeforeInput).toHaveBeenCalledOnce();
      expect(orderOf(mockFocusBeforeInput)).toBeLessThan(orderOf(mockPresser));

      await keyboard.releaseKeyCombination({ key: "a", code: "KeyA" });

      expect(mockReleaser).toHaveBeenCalledOnce();
      expect(mockFocusBeforeInput).toHaveBeenCalledOnce();
    });

    it("sendKeySequence focuses once, before the batch", async () => {
      const mockSequenceSender = vi.fn();
      const keyboard = initializeKeyboard(undefined, undefined, undefined, mockSequenceSender);

      const sent = await keyboard.sendKeySequence([
        { key: "f1", code: "F1" },
        { key: "f4", code: "F4" },
      ]);

      expect(sent).toBe(true);
      expect(mockFocusBeforeInput).toHaveBeenCalledOnce();
      expect(orderOf(mockFocusBeforeInput)).toBeLessThan(orderOf(mockSequenceSender));
    });

    it("sendKeySequence does not focus when no sequence sender is configured", async () => {
      const keyboard = initializeKeyboard();

      expect(await keyboard.sendKeySequence([{ key: "f1", code: "F1" }])).toBe(false);
      expect(mockFocusBeforeInput).not.toHaveBeenCalled();
    });

    it("sendKeySequence does not focus for an empty sequence", async () => {
      const mockSequenceSender = vi.fn();
      const keyboard = initializeKeyboard(undefined, undefined, undefined, mockSequenceSender);

      expect(await keyboard.sendKeySequence([])).toBe(false);
      expect(mockFocusBeforeInput).not.toHaveBeenCalled();
    });

    it("sendKeySequence does not focus when a chord has no event.code", async () => {
      const mockSequenceSender = vi.fn();
      const keyboard = initializeKeyboard(undefined, undefined, undefined, mockSequenceSender);

      expect(await keyboard.sendKeySequence([{ key: "f1", code: "F1" }, { key: "f4" }])).toBe(false);
      expect(mockSequenceSender).not.toHaveBeenCalled();
      expect(mockFocusBeforeInput).not.toHaveBeenCalled();
    });

    it("sendKeySequence does not focus when a chord's event.code has no scan code", async () => {
      const mockSequenceSender = vi.fn();
      const keyboard = initializeKeyboard(undefined, undefined, undefined, mockSequenceSender);

      expect(await keyboard.sendKeySequence([{ key: "f1", code: "TotallyNotAKey" }])).toBe(false);
      expect(mockSequenceSender).not.toHaveBeenCalled();
      expect(mockFocusBeforeInput).not.toHaveBeenCalled();
    });
  });

  describe("a modifier that two keys hold (issue #2097)", () => {
    const CTRL_D: KeyCombination = { key: "d", code: "KeyD", modifiers: ["ctrl"] }; // 1d+20
    const CTRL_W: KeyCombination = { key: "w", code: "KeyW", modifiers: ["ctrl"] }; // 1d+11
    const CTRL_A: KeyCombination = { key: "a", code: "KeyA", modifiers: ["ctrl"] }; // 1d+1e

    it.each([
      [CTRL_D, CTRL_W, ["up 20", "up 1d+11"]],
      [CTRL_W, CTRL_D, ["up 11", "up 1d+20"]],
    ])("goes up with the second of them, whichever is let go first", async (first, second, ups) => {
      const { keyboard, log } = recordingKeyboard();

      await keyboard.pressKeyCombination(CTRL_D);
      await keyboard.pressKeyCombination(CTRL_W);
      log.length = 0;
      await keyboard.releaseKeyCombination(first);
      await keyboard.releaseKeyCombination(second);

      expect(log).toEqual(ups);
    });

    it("stays down through a tap that has it too", async () => {
      const { keyboard, log } = recordingKeyboard();

      await keyboard.pressKeyCombination(CTRL_D);
      log.length = 0;
      await finished(keyboard.sendKeyCombination(CTRL_A));

      expect(log).toEqual(["focus", "down 1d+1e", "up 1e"]);
    });

    it("sends nothing for a key that a second press still holds whole", async () => {
      const { keyboard, releaser } = recordingKeyboard();

      await keyboard.pressKeyCombination(CTRL_D);
      await keyboard.pressKeyCombination(CTRL_D);

      expect(await keyboard.releaseKeyCombination(CTRL_D)).toBe(true);
      expect(releaser).not.toHaveBeenCalled();
      await keyboard.releaseKeyCombination(CTRL_D);
      expect(releaser.mock.calls).toEqual([[[0x1d, 0x20]]]);
    });

    it("holds the Alt+F24 of a Ctrl+Alt chord back until no key holds Ctrl, then sends it once", async () => {
      const { keyboard, log } = recordingKeyboard();

      await keyboard.pressKeyCombination(CTRL_D);
      log.length = 0;
      await finished(keyboard.sendKeyCombination({ key: "l", code: "KeyL", modifiers: ["ctrl", "alt"] }));
      expect(log).toEqual(["focus", "down 1d+38+26", "up 38+26"]);

      log.length = 0;
      await finished(keyboard.releaseKeyCombination(CTRL_D));
      await finished(keyboard.sendKeyCombination(CTRL_A));
      expect(log).toEqual(["up 1d+20", "down 38+76", "up 38+76", "focus", "down 1d+1e", "up 1d+1e"]);
    });

    it("sends the Alt+F24 after two held keys that make a Ctrl+Alt chord together", async () => {
      const { keyboard, log } = recordingKeyboard();
      const ALT_W: KeyCombination = { key: "w", code: "KeyW", modifiers: ["alt"] }; // 38+11

      await keyboard.pressKeyCombination(ALT_W);
      await keyboard.pressKeyCombination(CTRL_D);
      log.length = 0;
      await finished(keyboard.releaseKeyCombination(ALT_W));
      expect(log).toEqual(["up 38+11"]);

      await finished(keyboard.releaseKeyCombination(CTRL_D));
      expect(log).toEqual(["up 38+11", "up 1d+20", "down 38+76", "up 38+76"]);
    });

    it("sends the Alt+F24 after an atomic sequence that makes one with a held key", async () => {
      const { keyboard, log } = recordingKeyboard();

      await keyboard.pressKeyCombination(CTRL_D);
      await keyboard.sendKeySequence([{ key: "f1", code: "F1", modifiers: ["alt"] }]);
      log.length = 0;
      await finished(keyboard.releaseKeyCombination(CTRL_D));

      expect(log).toEqual(["up 1d+20", "down 38+76", "up 38+76"]);
    });

    it.each([
      ["Alt", "KeyW", "alt", "F4"],
      ["Alt", "KeyW", "alt", "Tab"],
      ["Ctrl", "KeyD", "ctrl", "Escape"],
    ] as const)(
      "sends no key that the %s of a held %s (%s) would turn into a way out of the sim: %s",
      async (...row) => {
        const [, heldCode, modifier, code] = row;
        const { keyboard, log } = recordingKeyboard();
        const held: KeyCombination = { key: "w", code: heldCode, modifiers: [modifier] };
        const key: KeyCombination = { key: "f4", code };

        await keyboard.pressKeyCombination(held);
        log.length = 0;
        expect(await keyboard.sendKeyCombination(key)).toBe(false);
        expect(await keyboard.pressKeyCombination(key)).toBe(false);
        expect(await keyboard.sendKeySequence([CTRL_A, key])).toBe(false);
        expect(log).toEqual([]);

        await finished(keyboard.releaseKeyCombination(held));
        expect(await finished(keyboard.sendKeyCombination(key))).toBe(true);
      },
    );

    it("sends such a shortcut when the user bound it", async () => {
      const { keyboard, log } = recordingKeyboard();

      await keyboard.pressKeyCombination({ key: "w", code: "KeyW", modifiers: ["alt"] });
      log.length = 0;
      await finished(keyboard.sendKeyCombination({ key: "enter", code: "Enter", modifiers: ["alt"] }));

      expect(log).toEqual(["focus", "down 38+1c", "up 1c"]);
    });

    it("goes up when a binding names it twice", async () => {
      const { keyboard, log } = recordingKeyboard();

      await finished(keyboard.sendKeyCombination({ ...CTRL_A, modifiers: ["ctrl", "ctrl"] }));

      expect(log).toEqual(["focus", "down 1d+1e", "up 1d+1e"]);
    });

    it("keeps the next key waiting while a release waits for its time", async () => {
      const { keyboard, log } = recordingKeyboard();

      await keyboard.pressKeyCombination(CTRL_D);
      log.length = 0;

      const all = [keyboard.releaseKeyCombination(CTRL_D, performance.now() + 70), keyboard.sendKeyCombination(CTRL_W)];

      await vi.advanceTimersByTimeAsync(69);
      expect(log).toEqual([]);
      await finished(Promise.all(all));
      expect(log).toEqual(["up 1d+20", "focus", "down 1d+11", "up 1d+11"]);
    });

    it("stays out of an atomic sequence, which would lift it", async () => {
      const { keyboard, log } = recordingKeyboard();

      await keyboard.pressKeyCombination(CTRL_D);
      log.length = 0;
      await keyboard.sendKeySequence([CTRL_W, CTRL_D]);

      expect(log).toEqual(["focus", "batch 11 20"]);
    });
  });

  describe("Alt+F24 after a Ctrl+Alt chord (issue #1508)", () => {
    const ALT_F24 = [0x38, 0x76];
    const CTRL_ALT_L: KeyCombination = { key: "l", code: "KeyL", modifiers: ["ctrl", "alt"] };

    it("follows a tap of a Ctrl+Alt chord with an Alt+F24 tap held as long", async () => {
      const { keyboard, log } = recordingKeyboard();
      const tap = keyboard.sendKeyCombination(CTRL_ALT_L);

      await vi.advanceTimersByTimeAsync(100);
      expect(log).toEqual(["focus", "down 1d+38+26", "up 1d+38+26", "down 38+76"]);
      await vi.advanceTimersByTimeAsync(99);
      expect(log).toHaveLength(4);

      expect(await finished(tap)).toBe(true);
      expect(log.slice(4)).toEqual(["up 38+76"]);
    });

    it("follows a chord with Shift as well as Ctrl and Alt", async () => {
      const { keyboard, presser } = recordingKeyboard();

      await finished(keyboard.sendKeyCombination({ key: "l", code: "KeyL", modifiers: ["ctrl", "shift", "alt"] }));

      expect(presser).toHaveBeenLastCalledWith(ALT_F24);
    });

    it.each([
      ["Ctrl only", ["ctrl"]],
      ["Alt only", ["alt"]],
      ["Ctrl+Shift", ["ctrl", "shift"]],
      ["no modifier", []],
    ] as const)("does not follow a %s chord", async (_label, modifiers) => {
      const { keyboard, presser } = recordingKeyboard();

      await finished(keyboard.sendKeyCombination({ key: "l", code: "KeyL", modifiers: [...modifiers] }));

      expect(presser).toHaveBeenCalledOnce();
    });

    it("does not send the follow-up when the chord itself failed", async () => {
      const { keyboard, presser } = recordingKeyboard();

      presser.mockImplementation(() => {
        throw new Error("send failed");
      });

      expect(await finished(keyboard.sendKeyCombination(CTRL_ALT_L))).toBe(false);
      expect(presser).toHaveBeenCalledOnce();
    });

    it("a failing follow-up does not change the chord's result", async () => {
      const { keyboard, logger, presser } = recordingKeyboard();

      presser
        .mockImplementationOnce(() => undefined)
        .mockImplementationOnce(() => {
          throw new Error("follow-up failed");
        });

      expect(await finished(keyboard.sendKeyCombination(CTRL_ALT_L))).toBe(true);
      expect(presser).toHaveBeenCalledTimes(2);
      expect(logger.warn).toHaveBeenCalledOnce();
    });

    it.each([
      ["has no event.code", { key: "l", modifiers: ["ctrl", "alt"] }],
      ["has an empty event.code", { key: "l", code: "", modifiers: ["ctrl", "alt"] }],
      ["has an unmapped event.code", { key: "l", code: "UnknownCode", modifiers: ["ctrl", "alt"] }],
      ["has an unknown modifier", { key: "l", code: "KeyL", modifiers: ["ctrl", "alt", "meta"] }],
    ] as const)("sends nothing, and no Alt+F24, for a Ctrl+Alt chord that %s", async (_label, chord) => {
      const { keyboard, log } = recordingKeyboard();
      // "meta" is outside KeyboardModifier: only a hand-edited settings file holds one.
      const combination = { ...chord, modifiers: [...chord.modifiers] } as KeyCombination;

      expect(await keyboard.sendKeyCombination(combination)).toBe(false);
      expect(await keyboard.pressKeyCombination(combination)).toBe(false);
      expect(await keyboard.releaseKeyCombination(combination)).toBe(false);

      expect(log).toEqual([]);
    });

    it("attempts no Alt+F24 without a presser: a release alone, or a batch alone", async () => {
      const mockReleaser = vi.fn();
      const mockSequenceSender = vi.fn();
      const keyboard = initializeKeyboard(undefined, undefined, mockReleaser, mockSequenceSender);

      expect(await finished(keyboard.releaseKeyCombination(CTRL_ALT_L))).toBe(true);
      expect(await finished(keyboard.sendKeySequence([CTRL_ALT_L]))).toBe(true);

      expect(mockReleaser).toHaveBeenCalledExactlyOnceWith([0x1d, 0x38, 0x26]);
      expect(mockSequenceSender).toHaveBeenCalledExactlyOnceWith([[0x1d, 0x38, 0x26]]);
    });

    it("follows the release of a held Ctrl+Alt chord, not its press", async () => {
      const { keyboard, log } = recordingKeyboard();

      await finished(keyboard.pressKeyCombination(CTRL_ALT_L));
      expect(log).toEqual(["focus", "down 1d+38+26"]);

      await finished(keyboard.releaseKeyCombination(CTRL_ALT_L));
      expect(log.slice(2)).toEqual(["up 1d+38+26", "down 38+76", "up 38+76"]);
    });

    it("follows a sequence containing a Ctrl+Alt chord with one Alt+F24 tap after the batch", async () => {
      const { keyboard, log } = recordingKeyboard();

      await finished(keyboard.sendKeySequence([{ key: "f1", code: "F1" }, CTRL_ALT_L, CTRL_ALT_L]));

      expect(log).toEqual(["focus", "batch 3b 1d+38+26 1d+38+26", "down 38+76", "up 38+76"]);
    });

    it("does not follow a sequence without a Ctrl+Alt chord, or a skipped one", async () => {
      const { keyboard, presser } = recordingKeyboard();

      await finished(
        keyboard.sendKeySequence([
          { key: "f1", code: "F1" },
          { key: "f4", code: "F4" },
        ]),
      );
      expect(await keyboard.sendKeySequence([CTRL_ALT_L, { key: "f1", code: "TotallyNotAKey" }])).toBe(false);

      expect(presser).not.toHaveBeenCalled();
    });

    it("does not focus again for the follow-up", async () => {
      const { keyboard } = recordingKeyboard();

      await finished(keyboard.sendKeyCombination(CTRL_ALT_L));

      expect(mockFocusBeforeInput).toHaveBeenCalledOnce();
    });
  });

  describe("_resetKeyboard", () => {
    it("should reset the keyboard service state", () => {
      initializeKeyboard();

      expect(isKeyboardInitialized()).toBe(true);

      _resetKeyboard();

      expect(isKeyboardInitialized()).toBe(false);
    });

    it("should allow re-initialization after reset", () => {
      initializeKeyboard();
      _resetKeyboard();

      expect(() => initializeKeyboard()).not.toThrow();
    });
  });
});
