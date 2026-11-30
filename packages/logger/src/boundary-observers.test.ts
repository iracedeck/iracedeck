import { afterEach, describe, expect, it, vi } from "vitest";

import { _resetBoundaryObservers, notifyBoundaryReport, observeBoundaryReports } from "./boundary-observers.js";

const noSubKey = (): string | undefined => undefined;

describe("boundary report observers (#1814)", () => {
  afterEach(() => {
    _resetBoundaryObservers();
  });

  it("tells every observer the name and the sub key", () => {
    const first = vi.fn();
    const second = vi.fn();
    observeBoundaryReports(first);
    observeBoundaryReports(second);

    notifyBoundaryReport("event-bus", () => "onFlagChanged", vi.fn());

    expect(first).toHaveBeenCalledExactlyOnceWith("event-bus", "onFlagChanged");
    expect(second).toHaveBeenCalledExactlyOnceWith("event-bus", "onFlagChanged");
  });

  it("observes once when the same function is registered twice", () => {
    const observer = vi.fn();
    observeBoundaryReports(observer);
    observeBoundaryReports(observer);

    notifyBoundaryReport("n", noSubKey, vi.fn());

    expect(observer).toHaveBeenCalledTimes(1);
  });

  it("stops telling an observer once its returned function is called", () => {
    const observer = vi.fn();
    const stop = observeBoundaryReports(observer);

    notifyBoundaryReport("n", noSubKey, vi.fn());
    stop();
    notifyBoundaryReport("n", noSubKey, vi.fn());

    expect(observer).toHaveBeenCalledTimes(1);
  });

  it("_resetBoundaryObservers leaves none behind", () => {
    const observer = vi.fn();
    observeBoundaryReports(observer);

    // Positive control: registered, it hears a report.
    notifyBoundaryReport("n", noSubKey, vi.fn());
    expect(observer).toHaveBeenCalledTimes(1);

    _resetBoundaryObservers();
    const subKeyOf = vi.fn(noSubKey);
    notifyBoundaryReport("n", subKeyOf, vi.fn());

    expect(observer).toHaveBeenCalledTimes(1);
    expect(subKeyOf).not.toHaveBeenCalled();
  });

  it("asks for the sub key once per report, and not at all with no observer", () => {
    const subKeyOf = vi.fn(() => "k");

    notifyBoundaryReport("n", subKeyOf, vi.fn());
    expect(subKeyOf).not.toHaveBeenCalled();

    observeBoundaryReports(vi.fn());
    observeBoundaryReports(vi.fn());
    notifyBoundaryReport("n", subKeyOf, vi.fn());
    expect(subKeyOf).toHaveBeenCalledTimes(1);
  });

  it("hands an observer's throw to onObserverError and still tells the observers after it", () => {
    const failure = new Error("observer failed");
    const after = vi.fn();
    const onObserverError = vi.fn();
    observeBoundaryReports(() => {
      throw failure;
    });
    observeBoundaryReports(after);

    expect(() => notifyBoundaryReport("n", noSubKey, onObserverError)).not.toThrow();

    expect(onObserverError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("drops a throw from onObserverError itself", () => {
    observeBoundaryReports(() => {
      throw new Error("observer failed");
    });

    expect(() =>
      notifyBoundaryReport("n", noSubKey, () => {
        throw new Error("handler failed");
      }),
    ).not.toThrow();
  });

  it("delivers one report to the observers registered when it began", () => {
    const late = vi.fn();
    const removed = vi.fn();
    let stopRemoved: () => void = () => {};
    observeBoundaryReports(() => {
      observeBoundaryReports(late);
      stopRemoved();
    });
    stopRemoved = observeBoundaryReports(removed);

    notifyBoundaryReport("n", noSubKey, vi.fn());

    // `removed` was in the snapshot; `late` was not.
    expect(removed).toHaveBeenCalledTimes(1);
    expect(late).not.toHaveBeenCalled();

    notifyBoundaryReport("n", noSubKey, vi.fn());
    expect(removed).toHaveBeenCalledTimes(1);
    expect(late).toHaveBeenCalledTimes(1);
  });
});
