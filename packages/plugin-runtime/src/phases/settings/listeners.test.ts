import type { PiWarning } from "@iracedeck/app-constants";
import { GlobalSettingsSchema } from "@iracedeck/settings";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { callLog, implement, resetRecorder, stub } from "../../test-support/recorder.js";
import { createPropertyInspectorAppearHandler, createSettingsListener, pushVoicePackLists } from "./listeners.js";

vi.mock("@iracedeck/settings", async (io) => (await import("../../test-support/module-mocks.js")).recordedModule(io));

const WARNINGS: PiWarning[] = [
  { id: "native-addon-fakesim", level: "error", message: "fake sim" },
  { id: "native-addon-audio", level: "error", message: "audio" },
];

describe("the settings phase's listeners (#1377)", () => {
  beforeEach(() => resetRecorder());

  it("pushes the three voice-pack lists in order", () => {
    pushVoicePackLists(stub("voicePacks"));

    expect(callLog).toEqual([
      "voicePacks.push.raceEngineerVoices",
      "voicePacks.push.driverNames",
      "voicePacks.push.packList",
    ]);
  });

  describe("createSettingsListener", () => {
    function listen(nativeAddonWarnings: readonly PiWarning[] = WARNINGS) {
      return createSettingsListener({
        audioDevices: stub("audioDevices"),
        storeReady: stub("storeReady"),
        voicePacks: stub("voicePacks"),
        nativeAddonWarnings: () => nativeAddonWarnings,
        calloutTestModeLog: stub("calloutTestModeLog"),
      });
    }

    it("runs today's sequence on every arrival", () => {
      const listener = listen();

      listener(GlobalSettingsSchema.parse({}));

      expect(callLog).toEqual([
        "audioDevices.seedOnFirstArrival",
        "storeReady.runIfReady",
        "calloutTestModeLog.update",
        "voicePacks.push.raceEngineerVoices",
        "voicePacks.push.driverNames",
        "voicePacks.push.packList",
        "migrateRaceEngineerVoiceId",
        "voicePacks.reassertVoiceScriptWarning",
        "reconcileWarnings",
        "audioDevices.applySaved",
      ]);
    });

    it("sets each native addon banner as computed, and the saved device from the arrival", () => {
      const banners: unknown[][] = [];
      const saved: unknown[] = [];
      implement("reconcileWarnings", (_scope, warnings) => {
        for (const w of warnings as PiWarning[]) banners.push([w.id, w.level, w.message]);
      });
      implement("audioDevices.applySaved", (value) => saved.push(value));
      const listener = listen();

      listener(GlobalSettingsSchema.parse({ audioOutputDevice: "0a0b" }));
      listener(GlobalSettingsSchema.parse({}));

      expect(banners).toEqual([
        ["native-addon-fakesim", "error", "fake sim"],
        ["native-addon-audio", "error", "audio"],
        ["native-addon-fakesim", "error", "fake sim"],
        ["native-addon-audio", "error", "audio"],
      ]);
      expect(saved).toEqual(["0a0b", undefined]);
    });

    it("reads the banners at each arrival, so one the diagnosis settles later is set from then on (#1694)", () => {
      const banners: unknown[][] = [];
      implement("reconcileWarnings", (_scope, warnings) => {
        for (const w of warnings as PiWarning[]) banners.push([w.id, w.level, w.message]);
      });
      let current: readonly PiWarning[] = [];
      const listener = createSettingsListener({
        audioDevices: stub("audioDevices"),
        storeReady: stub("storeReady"),
        voicePacks: stub("voicePacks"),
        nativeAddonWarnings: () => current,
        calloutTestModeLog: stub("calloutTestModeLog"),
      });

      listener(GlobalSettingsSchema.parse({}));
      expect(banners).toEqual([]);

      current = [WARNINGS[0]];
      listener(GlobalSettingsSchema.parse({}));
      expect(banners).toEqual([["native-addon-fakesim", "error", "fake sim"]]);
    });

    it("sets no banner when every addon loaded", () => {
      listen([])(GlobalSettingsSchema.parse({}));

      expect(callLog).not.toContain("reconcileWarnings");
      // Positive control: the tail still ran.
      expect(callLog.at(-1)).toBe("audioDevices.applySaved");
    });
  });

  it("re-pushes the devices, the voice-pack lists and the installer status when a PI appears", () => {
    createPropertyInspectorAppearHandler({ audioDevices: stub("audioDevices"), voicePacks: stub("voicePacks") })();

    expect(callLog).toEqual([
      "audioDevices.pushIfChanged",
      "voicePacks.push.raceEngineerVoices",
      "voicePacks.push.driverNames",
      "voicePacks.push.packList",
      "voicePacks.installer.republishStatus",
    ]);
  });
});
