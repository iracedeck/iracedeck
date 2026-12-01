import { type ILogger, silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import {
  _resetSelectIntents,
  clearSelectIntent,
  confirmSelectIntent,
  dropPendingSelectIntent,
  getSelectIntent,
  SELECT_INTENT_CONFIRM_MS,
  setSelectIntent,
} from "./car-select-intent.js";

type LogFn = (message: string) => void;

function makeLogger(): ILogger & { info: Mock<LogFn>; debug: Mock<LogFn> } {
  return { ...silentLogger, info: vi.fn<LogFn>(), debug: vi.fn<LogFn>() };
}

const FOCUS = { action: "focus-camera" } as const;

describe("car-select-intent", () => {
  beforeEach(() => {
    _resetSelectIntents();
  });

  it("stores and returns an intent per device", () => {
    setSelectIntent("dev-1", FOCUS, silentLogger);

    expect(getSelectIntent("dev-1")).toEqual({ action: "focus-camera" });
    expect(getSelectIntent("dev-2")).toBeUndefined();
  });

  it("clears only the given device's intent", () => {
    setSelectIntent("dev-1", FOCUS, silentLogger);
    setSelectIntent("dev-2", FOCUS, silentLogger);
    clearSelectIntent("dev-1");

    expect(getSelectIntent("dev-1")).toBeUndefined();
    expect(getSelectIntent("dev-2")).toEqual({ action: "focus-camera" });
  });

  it("normalizes an undefined deviceId to the empty-string group", () => {
    setSelectIntent(undefined, FOCUS, silentLogger);

    expect(getSelectIntent(undefined)).toEqual({ action: "focus-camera" });
    expect(getSelectIntent("")).toEqual({ action: "focus-camera" });

    clearSelectIntent(undefined);
    expect(getSelectIntent("")).toBeUndefined();
  });

  it("clearing an absent intent is a no-op", () => {
    expect(() => clearSelectIntent("nope")).not.toThrow();
  });

  describe("the confirmation window (#1840)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      _resetSelectIntents();
      vi.useRealTimers();
    });

    it("keeps a pending intent for the whole window, then drops it and says so", () => {
      const logger = makeLogger();

      setSelectIntent("dev-1", FOCUS, logger);
      expect(getSelectIntent("dev-1")).toEqual(FOCUS);

      vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS - 1);
      expect(getSelectIntent("dev-1")).toEqual(FOCUS);
      expect(logger.info).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(getSelectIntent("dev-1")).toBeUndefined();
      expect(logger.info).toHaveBeenCalledExactlyOnceWith("Focus intent dropped: no Car Selector key appeared");
      expect(logger.debug).toHaveBeenCalledOnce();
      expect(logger.debug.mock.calls[0][0]).toContain("dev-1");
      expect(logger.debug.mock.calls[0][0]).toContain(String(SELECT_INTENT_CONFIRM_MS));
    });

    it("waits 30 seconds", () => {
      expect(SELECT_INTENT_CONFIRM_MS).toBe(30_000);
    });

    it("keeps a confirmed intent well past the window", () => {
      setSelectIntent("dev-1", FOCUS, silentLogger);
      confirmSelectIntent("dev-1");

      vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS * 10);

      expect(getSelectIntent("dev-1")).toEqual(FOCUS);
    });

    it("confirming a device with no intent creates nothing", () => {
      confirmSelectIntent("dev-1");

      expect(getSelectIntent("dev-1")).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("confirming an already confirmed intent changes nothing", () => {
      setSelectIntent("dev-1", FOCUS, silentLogger);
      confirmSelectIntent("dev-1");
      confirmSelectIntent("dev-1");

      vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS * 2);

      expect(getSelectIntent("dev-1")).toEqual(FOCUS);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("confirms only the given device: the other one still expires", () => {
      setSelectIntent("dev-a", FOCUS, silentLogger);
      setSelectIntent("dev-b", FOCUS, silentLogger);
      confirmSelectIntent("dev-a");

      vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS);

      expect(getSelectIntent("dev-a")).toEqual(FOCUS);
      expect(getSelectIntent("dev-b")).toBeUndefined();
    });

    it("restarts the window when the device is re-armed", () => {
      setSelectIntent("dev-1", FOCUS, silentLogger);
      vi.advanceTimersByTime(20_000);
      setSelectIntent("dev-1", FOCUS, silentLogger);

      // 49 999 ms after the first arming.
      vi.advanceTimersByTime(29_999);
      expect(getSelectIntent("dev-1")).toEqual(FOCUS);

      // 50 000 ms after the first arming.
      vi.advanceTimersByTime(1);
      expect(getSelectIntent("dev-1")).toBeUndefined();
    });

    it("makes a confirmed intent pending again when it is re-armed", () => {
      setSelectIntent("dev-1", FOCUS, silentLogger);
      confirmSelectIntent("dev-1");
      setSelectIntent("dev-1", FOCUS, silentLogger);

      vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS);

      expect(getSelectIntent("dev-1")).toBeUndefined();
    });

    it("never lets an earlier arming's timer clear a later one", () => {
      const first = makeLogger();

      setSelectIntent("dev-1", FOCUS, first);
      vi.advanceTimersByTime(10_000);
      clearSelectIntent("dev-1");
      setSelectIntent("dev-1", FOCUS, silentLogger);

      // The first arming's deadline passes; the second's is 10 s later.
      vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS - 10_000);
      expect(getSelectIntent("dev-1")).toEqual(FOCUS);
      expect(first.info).not.toHaveBeenCalled();
    });

    it("clearing cancels the timer, so the deadline passes silently", () => {
      const logger = makeLogger();

      setSelectIntent("dev-1", FOCUS, logger);
      clearSelectIntent("dev-1");
      expect(vi.getTimerCount()).toBe(0);

      expect(() => vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS * 2)).not.toThrow();
      expect(logger.info).not.toHaveBeenCalled();
      expect(logger.debug).not.toHaveBeenCalled();
    });

    it("reset leaves no timer running", () => {
      setSelectIntent("dev-1", FOCUS, silentLogger);
      setSelectIntent("dev-2", FOCUS, silentLogger);
      expect(vi.getTimerCount()).toBe(2);

      _resetSelectIntents();

      expect(vi.getTimerCount()).toBe(0);
      expect(getSelectIntent("dev-1")).toBeUndefined();
    });

    describe("dropPendingSelectIntent", () => {
      it("drops its own pending arming and cancels its timer", () => {
        const armed = setSelectIntent("dev-1", FOCUS, silentLogger);

        dropPendingSelectIntent("dev-1", armed);

        expect(getSelectIntent("dev-1")).toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
      });

      it("leaves a later arming of the same device alone", () => {
        const first = setSelectIntent("dev-1", FOCUS, silentLogger);
        setSelectIntent("dev-1", FOCUS, silentLogger);

        dropPendingSelectIntent("dev-1", first);

        expect(getSelectIntent("dev-1")).toEqual(FOCUS);
        expect(vi.getTimerCount()).toBe(1);
      });

      it("leaves its own arming once the grid has confirmed it", () => {
        const armed = setSelectIntent("dev-1", FOCUS, silentLogger);
        confirmSelectIntent("dev-1");

        dropPendingSelectIntent("dev-1", armed);
        vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS * 2);

        expect(getSelectIntent("dev-1")).toEqual(FOCUS);
      });

      it("does nothing once its arming was cleared", () => {
        const armed = setSelectIntent("dev-1", FOCUS, silentLogger);
        clearSelectIntent("dev-1");

        expect(() => dropPendingSelectIntent("dev-1", armed)).not.toThrow();
        expect(getSelectIntent("dev-1")).toBeUndefined();
      });

      it("leaves another device's arming alone", () => {
        const armed = setSelectIntent("dev-1", FOCUS, silentLogger);
        setSelectIntent("dev-2", FOCUS, silentLogger);

        dropPendingSelectIntent("dev-2", armed);

        expect(getSelectIntent("dev-1")).toEqual(FOCUS);
        expect(getSelectIntent("dev-2")).toEqual(FOCUS);
      });
    });
  });
});
