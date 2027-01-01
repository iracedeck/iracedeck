import type { ILogger } from "@iracedeck/logger";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createCalloutTestModeLog } from "./callout-test-mode-log.js";

const store = vi.hoisted(() => ({ ready: true }));

vi.mock("@iracedeck/settings", () => ({ isSettingsStoreReady: () => store.ready }));

describe("createCalloutTestModeLog (#2200)", () => {
  const info = vi.fn();
  const createLogger = vi.fn(() => ({ info }) as unknown as ILogger);
  const on = { raceEngineerCalloutTestMode: true };
  const off = { raceEngineerCalloutTestMode: false };

  beforeEach(() => {
    vi.clearAllMocks();
    store.ready = true;
  });

  it("says at startup that it is on, once however many settings arrive", () => {
    const log = createCalloutTestModeLog(createLogger);

    log.update(on);
    log.update(on);

    expect(info.mock.calls).toEqual([["Test mode is on: every call plays"]]);
  });

  it("writes one line for each change", () => {
    const log = createCalloutTestModeLog(createLogger);

    log.update(off);
    expect(createLogger).not.toHaveBeenCalled();

    log.update(on);
    log.update(off);

    expect(info.mock.calls).toEqual([
      ["Test mode is on: every call plays"],
      ["Test mode is off: the chosen calls play"],
    ]);
    expect(createLogger).toHaveBeenCalledTimes(1);
  });

  it("waits for the settings store, so a schema default is never logged as a change", () => {
    const log = createCalloutTestModeLog(createLogger);

    store.ready = false;
    log.update(on);
    expect(info).not.toHaveBeenCalled();

    store.ready = true;
    log.update(on);
    expect(info).toHaveBeenCalledTimes(1);
  });
});
