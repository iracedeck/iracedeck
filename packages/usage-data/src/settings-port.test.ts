import { USAGE_DATA_ASKED_VERSION_KEY, USAGE_DATA_ENABLED_KEY } from "@iracedeck/app-constants";
import { silentLogger } from "@iracedeck/logger";
import {
  _resetGlobalSettings,
  createMemorySettingsStore,
  initGlobalSettings,
  type SettingsHost,
} from "@iracedeck/settings";
import { afterEach, describe, expect, it } from "vitest";

import { globalSettingsPort } from "./settings-port.js";

afterEach(() => {
  _resetGlobalSettings();
});

describe("globalSettingsPort", () => {
  it("reads the toggle off by default", () => {
    expect(globalSettingsPort.read()[USAGE_DATA_ENABLED_KEY]).toBe(false);
  });

  it("writes through updateGlobalSettings and tells a listener", () => {
    const seen: unknown[] = [];
    const stop = globalSettingsPort.onChange((settings) => seen.push(settings[USAGE_DATA_ENABLED_KEY]));

    globalSettingsPort.update({ [USAGE_DATA_ENABLED_KEY]: true });
    stop();
    globalSettingsPort.update({ [USAGE_DATA_ENABLED_KEY]: false });

    expect(seen).toEqual([true]);
    expect(globalSettingsPort.read()[USAGE_DATA_ENABLED_KEY]).toBe(false);
  });

  it("is not ready before the store has loaded, and ready once it has (settled alone is not ready)", async () => {
    const host: SettingsHost = {
      onDidReceiveGlobalSettings: () => {},
      getGlobalSettings: () => {},
      setGlobalSettings: () => {},
    };

    expect(globalSettingsPort.isReady()).toBe(false);

    initGlobalSettings(host, silentLogger, createMemorySettingsStore({}));
    await globalSettingsPort.whenSettled();

    expect(globalSettingsPort.isReady()).toBe(true);
  });

  it("removes a passthrough key", () => {
    globalSettingsPort.update({ [USAGE_DATA_ASKED_VERSION_KEY]: "3.11.0" });
    expect(globalSettingsPort.read()[USAGE_DATA_ASKED_VERSION_KEY]).toBe("3.11.0");

    globalSettingsPort.remove([USAGE_DATA_ASKED_VERSION_KEY]);
    expect(USAGE_DATA_ASKED_VERSION_KEY in globalSettingsPort.read()).toBe(false);
  });
});
