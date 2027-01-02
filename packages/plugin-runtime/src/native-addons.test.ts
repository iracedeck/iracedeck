import { NativeAddonEntrySchema } from "@iracedeck/usage-report";
import { describe, expect, it } from "vitest";

import {
  evaluateNativeAddonWarnings,
  failedNativeAddons,
  type NativeAddonStatuses,
  nativeAddonWarningIds,
  type NativeLoadCauses,
  nativeLoadFollowUpLines,
  nativeLoadLogLines,
  simulatedNativeAddons,
  snapshotNativeAddons,
  usageNativeAddons,
} from "./native-addons.js";
import { SIMULATED_BLOCK_ERROR } from "./simulated-native-block.js";
import { createFakeSim } from "./test-support/fake-product.js";

/** The sim's add-on, whose words the module puts in its own sentences (#2293). */
const SIM = createFakeSim().native;

const SIM_ERROR = "\\\\?\\C:\\Users\\someone\\plugin\\bin\\fakesim_native.node is not a valid Win32 application.";
const AUDIO_ERROR = "The specified module could not be found.";
const RASTERIZER_ERROR =
  "An Application Control policy has blocked this file.\r\n\\\\?\\C:\\Users\\someone\\plugin\\bin\\node_modules\\@resvg\\resvg-js-win32-x64-msvc\\resvgjs.win32-x64-msvc.node";

const HEALTHY: NativeAddonStatuses = {
  sim: { kind: "native" },
  audio: { kind: "native" },
  rasterizer: { kind: "native" },
};
const ALL_FAILED: NativeAddonStatuses = {
  sim: { kind: "load-failed", error: SIM_ERROR },
  audio: { kind: "load-failed", error: AUDIO_ERROR },
  rasterizer: { kind: "load-failed", error: RASTERIZER_ERROR },
};
/** The two addons failed, the rasterizer loaded: #1373's case. */
const ADDONS_FAILED: NativeAddonStatuses = { ...ALL_FAILED, rasterizer: { kind: "native" } };

const OTHER: NativeLoadCauses = { sim: "other", audio: "other", rasterizer: "other" };
const BLOCKED: NativeLoadCauses = {
  sim: "application-control",
  audio: "application-control",
  rasterizer: "application-control",
};

/** Every status that is not a failed load: these say nothing. */
const SILENT: [string, NativeAddonStatuses][] = [
  ["all native", HEALTHY],
  [
    "forced mocks, rasterizer disabled",
    {
      sim: { kind: "mock", reason: "forced" },
      audio: { kind: "mock", reason: "forced" },
      rasterizer: { kind: "disabled" },
    },
  ],
  [
    "platform mocks",
    {
      sim: { kind: "mock", reason: "platform" },
      audio: { kind: "mock", reason: "platform" },
      rasterizer: { kind: "native" },
    },
  ],
  [
    "one native, one forced",
    { sim: { kind: "native" }, audio: { kind: "mock", reason: "forced" }, rasterizer: { kind: "native" } },
  ],
];

/**
 * #1373's log lines and banners, byte for byte (#1694 must not change them for
 * the `other` cause). Written out, not built from the module's constants, so a
 * drift in either fails here.
 */
const LINE_1373 = {
  sim: `Fake Sim native addon (fakesim_native.node) failed to load; Fake Sim will read as not running: ${SIM_ERROR}`,
  audio: `Audio native addon (audio_native.node) failed to load; the Race Engineer and the radar will be silent: ${AUDIO_ERROR}`,
};
const BANNER_1373 = {
  sim: "iRaceDeck could not load its Fake Sim component, so keys cannot read or control Fake Sim. Reinstall the plugin and check that your antivirus has not quarantined it. The plugin log has the details.",
  audio:
    "iRaceDeck could not load its audio component, so the Race Engineer and the radar are silent. Reinstall the plugin and check that your antivirus has not quarantined it. The plugin log has the details.",
};

/** The application-control banners as drafted for Niklas (#1694 plan). */
const BANNER_BLOCKED = {
  sim: "Windows blocked iRaceDeck's Fake Sim component (Smart App Control or an application control policy), so keys cannot read or control Fake Sim. Reinstalling will not help. The Troubleshooting page on iracedeck.com explains what to do.",
  audio:
    "Windows blocked iRaceDeck's audio component (Smart App Control or an application control policy), so the Race Engineer and the radar are silent. Reinstalling will not help. The Troubleshooting page on iracedeck.com explains what to do.",
  rasterizer:
    "Windows blocked iRaceDeck's icon renderer (Smart App Control or an application control policy), so key icons are drawn by your deck software instead and some may look different. Reinstalling will not help. The Troubleshooting page on iracedeck.com explains what to do.",
};

describe("failedNativeAddons", () => {
  it.each(SILENT)("finds none for %s", (_name, statuses) => {
    expect(failedNativeAddons(statuses)).toEqual([]);
  });

  it("lists the failures in order, the sim's, audio, rasterizer, each with its error", () => {
    expect(failedNativeAddons(ALL_FAILED)).toEqual([
      { addon: "sim", error: SIM_ERROR },
      { addon: "audio", error: AUDIO_ERROR },
      { addon: "rasterizer", error: RASTERIZER_ERROR },
    ]);
  });
});

const WORDING = { sim: SIM, hasRaceEngineer: true };

describe("nativeLoadLogLines (#1373, #1694)", () => {
  it.each(SILENT)("logs nothing for %s", (_name, statuses) => {
    expect(nativeLoadLogLines(WORDING, statuses, {})).toEqual([]);
  });

  it("keeps #1373's lines byte for byte for the other cause, at error", () => {
    expect(nativeLoadLogLines(WORDING, ADDONS_FAILED, OTHER)).toEqual([
      { level: "error", message: LINE_1373.sim },
      { level: "error", message: LINE_1373.audio },
    ]);
  });

  it("names application control after 'failed to load', keeping the consequence and the error", () => {
    expect(nativeLoadLogLines(WORDING, ADDONS_FAILED, BLOCKED)).toEqual([
      {
        level: "error",
        message: `Fake Sim native addon (fakesim_native.node) failed to load (blocked by Windows application control); Fake Sim will read as not running: ${SIM_ERROR}`,
      },
      {
        level: "error",
        message: `Audio native addon (audio_native.node) failed to load (blocked by Windows application control); the Race Engineer and the radar will be silent: ${AUDIO_ERROR}`,
      },
    ]);
  });

  it("logs the rasterizer at warn, saying keys fall back to SVG, with its cause", () => {
    const only = { ...HEALTHY, rasterizer: ALL_FAILED.rasterizer };

    expect(nativeLoadLogLines(WORDING, only, { rasterizer: "other" })).toEqual([
      {
        level: "warn",
        message: `PNG rasterizer (resvg) failed to load; PNG rasterization is off and keys are sent as SVG: ${RASTERIZER_ERROR}`,
      },
    ]);
    expect(nativeLoadLogLines(WORDING, only, { rasterizer: "application-control" })).toEqual([
      {
        level: "warn",
        message: `PNG rasterizer (resvg) failed to load (blocked by Windows application control); PNG rasterization is off and keys are sent as SVG: ${RASTERIZER_ERROR}`,
      },
    ]);
  });

  it("logs each failure by its own cause, and only the failures", () => {
    const lines = nativeLoadLogLines(
      WORDING,
      { sim: { kind: "native" }, audio: ALL_FAILED.audio, rasterizer: ALL_FAILED.rasterizer },
      { audio: "other", rasterizer: "application-control" },
    );

    expect(lines.map(({ level, message }) => [level, message.slice(0, 40)])).toEqual([
      ["error", LINE_1373.audio.slice(0, 40)],
      ["warn", "PNG rasterizer (resvg) failed to load (b"],
    ]);
    expect(lines[0].message).toBe(LINE_1373.audio);
  });

  it("writes #1373's line for a failure the text left undecided (no entry in the causes)", () => {
    expect(nativeLoadLogLines(WORDING, ADDONS_FAILED, {})).toEqual([
      { level: "error", message: LINE_1373.sim },
      { level: "error", message: LINE_1373.audio },
    ]);
  });
});

describe("nativeLoadFollowUpLines (#1694)", () => {
  it("writes one line per undecided failure the read found blocked, at the component's level", () => {
    expect(nativeLoadFollowUpLines(WORDING, ALL_FAILED, { audio: "other" }, BLOCKED)).toEqual([
      {
        level: "error",
        message:
          "Fake Sim native addon (fakesim_native.node): Windows application control blocked it (Smart App Control is on); reinstalling will not help",
      },
      {
        level: "warn",
        message:
          "PNG rasterizer (resvg): Windows application control blocked it (Smart App Control is on); reinstalling will not help",
      },
    ]);
  });

  it("writes none for a failure the text decided, or one that settled other", () => {
    expect(nativeLoadFollowUpLines(WORDING, ALL_FAILED, BLOCKED, BLOCKED)).toEqual([]);
    expect(nativeLoadFollowUpLines(WORDING, ALL_FAILED, {}, OTHER)).toEqual([]);
    expect(nativeLoadFollowUpLines(WORDING, HEALTHY, {}, {})).toEqual([]);
  });
});

describe("evaluateNativeAddonWarnings (#1373, #1694)", () => {
  it("says only the button sounds are silent for a product without a Race Engineer (#2293)", () => {
    const wording = { sim: SIM, hasRaceEngineer: false };
    const statuses = { ...HEALTHY, audio: ALL_FAILED.audio };

    expect(nativeLoadLogLines(wording, statuses, { audio: "other" })[0].message).toBe(
      `Audio native addon (audio_native.node) failed to load; button sounds will be silent: ${AUDIO_ERROR}`,
    );
    expect(evaluateNativeAddonWarnings(wording, statuses, { audio: "application-control" })[0].message).toMatch(
      /, so button sounds are silent\. Reinstalling will not help\./,
    );
  });

  it.each(SILENT)("raises nothing for %s", (_name, statuses) => {
    expect(evaluateNativeAddonWarnings(WORDING, statuses, {})).toEqual([]);
  });

  it("names the three ids, the sim's from the sim", () => {
    expect(nativeAddonWarningIds(SIM)).toEqual({
      sim: "native-addon-fakesim",
      audio: "native-addon-audio",
      rasterizer: "native-addon-rasterizer",
    });
  });

  it("keeps #1373's banners byte for byte for the other cause, and raises none for the rasterizer", () => {
    expect(evaluateNativeAddonWarnings(WORDING, ALL_FAILED, OTHER)).toEqual([
      { id: "native-addon-fakesim", level: "error", message: BANNER_1373.sim },
      { id: "native-addon-audio", level: "error", message: BANNER_1373.audio },
    ]);
  });

  it("raises the application-control banner for each blocked component, the rasterizer included", () => {
    expect(evaluateNativeAddonWarnings(WORDING, ALL_FAILED, BLOCKED)).toEqual([
      { id: "native-addon-fakesim", level: "error", message: BANNER_BLOCKED.sim },
      { id: "native-addon-audio", level: "error", message: BANNER_BLOCKED.audio },
      { id: "native-addon-rasterizer", level: "error", message: BANNER_BLOCKED.rasterizer },
    ]);
  });

  it("words each banner by its own cause", () => {
    expect(evaluateNativeAddonWarnings(WORDING, ALL_FAILED, { sim: "application-control", audio: "other" })).toEqual([
      { id: "native-addon-fakesim", level: "error", message: BANNER_BLOCKED.sim },
      { id: "native-addon-audio", level: "error", message: BANNER_1373.audio },
    ]);
  });

  it("raises only the failed component's banner", () => {
    expect(
      evaluateNativeAddonWarnings(WORDING, { ...HEALTHY, sim: ALL_FAILED.sim }, { sim: "other" }).map((w) => w.id),
    ).toEqual(["native-addon-fakesim"]);
  });

  // The banner sits under the Windows profile's settings; the log line carries the path.
  it("puts no part of the load error in a banner", () => {
    for (const causes of [OTHER, BLOCKED]) {
      for (const warning of evaluateNativeAddonWarnings(WORDING, ALL_FAILED, causes)) {
        expect(warning.message).not.toContain("someone");
        expect(warning.message).not.toContain("\\");
        expect(warning.message).not.toContain(AUDIO_ERROR);
        expect(warning.message).not.toContain("Application Control policy");
      }
    }
  });

  // `ird-warnings` prepends its own level icon (global-settings.md).
  it("starts no message with an emoji", () => {
    for (const causes of [OTHER, BLOCKED]) {
      for (const warning of evaluateNativeAddonWarnings(WORDING, ALL_FAILED, causes)) {
        expect(warning.message).toMatch(/^[A-Za-z]/);
      }
    }
  });
});

describe("snapshotNativeAddons (#1373, #1694)", () => {
  it("keeps each kind, a mock's reason and a disabled rasterizer", () => {
    expect(
      snapshotNativeAddons(
        SIM,
        { sim: { kind: "native" }, audio: { kind: "mock", reason: "platform" }, rasterizer: { kind: "disabled" } },
        {},
      ),
    ).toEqual({
      fakesim: { kind: "native" },
      audio: { kind: "mock", reason: "platform" },
      rasterizer: { kind: "disabled" },
    });
  });

  it("drops a failed load's error text and keeps its cause", () => {
    expect(
      snapshotNativeAddons(SIM, ALL_FAILED, { sim: "application-control", audio: "other", rasterizer: "other" }),
    ).toEqual({
      fakesim: { kind: "load-failed", cause: "application-control" },
      audio: { kind: "load-failed", cause: "other" },
      rasterizer: { kind: "load-failed", cause: "other" },
    });
  });

  it("says pending for a failed load while the diagnosis is out", () => {
    expect(snapshotNativeAddons(SIM, ADDONS_FAILED, undefined)).toEqual({
      fakesim: { kind: "load-failed", cause: "pending" },
      audio: { kind: "load-failed", cause: "pending" },
      rasterizer: { kind: "native" },
    });
  });
});

describe("snapshotNativeAddons of a simulated block (#1694)", () => {
  it("marks a simulated failure, and never a real one", () => {
    const failedWith = (error: string) => ({ kind: "load-failed", error }) as const;

    expect(
      snapshotNativeAddons(
        SIM,
        { sim: failedWith(SIMULATED_BLOCK_ERROR), audio: failedWith("real"), rasterizer: { kind: "native" } },
        { sim: "application-control", audio: "application-control" },
      ),
    ).toEqual({
      fakesim: { kind: "load-failed", cause: "application-control", simulated: true },
      audio: { kind: "load-failed", cause: "application-control" },
      rasterizer: { kind: "native" },
    });
  });
});

describe("usageNativeAddons (#1814)", () => {
  it("lists each component by name with its kind, the sim's first, then audio and the rasterizer", () => {
    expect(usageNativeAddons(SIM, HEALTHY, {})).toEqual([
      { addon: "fakesim", kind: "native" },
      { addon: "audio", kind: "native" },
      { addon: "rasterizer", kind: "native" },
    ]);
    expect(
      usageNativeAddons(
        SIM,
        { sim: { kind: "mock", reason: "forced" }, audio: { kind: "native" }, rasterizer: { kind: "disabled" } },
        {},
      ),
    ).toEqual([
      { addon: "fakesim", kind: "mock" },
      { addon: "audio", kind: "native" },
      { addon: "rasterizer", kind: "disabled" },
    ]);
  });

  it("reads a failed load of any component as blocked when its cause is application control, and only then", () => {
    const kinds = (causes: NativeLoadCauses): string[] =>
      usageNativeAddons(SIM, ALL_FAILED, causes).map((entry) => entry.kind);

    expect(kinds(BLOCKED)).toEqual(["blocked", "blocked", "blocked"]);
    // Controls: any other cause, a mixture, and no cause at all.
    expect(kinds(OTHER)).toEqual(["load-failed", "load-failed", "load-failed"]);
    expect(kinds({ ...OTHER, audio: "application-control" })).toEqual(["load-failed", "blocked", "load-failed"]);
    expect(kinds({})).not.toContain("blocked");
  });

  it("reads a failed load whose cause is still being diagnosed as a plain failed load", () => {
    expect(usageNativeAddons(SIM, ALL_FAILED, undefined).map((entry) => entry.kind)).toEqual([
      "load-failed",
      "load-failed",
      "load-failed",
    ]);
  });

  it("never turns a component that loaded, was mocked or was turned off into blocked", () => {
    for (const [, statuses] of SILENT) {
      expect(usageNativeAddons(SIM, statuses, BLOCKED)).toEqual(usageNativeAddons(SIM, statuses, {}));
    }
  });

  it("leaves a simulated block out, neither blocked nor failed, and keeps a real block beside it", () => {
    const statuses: NativeAddonStatuses = {
      sim: { kind: "load-failed", error: SIMULATED_BLOCK_ERROR },
      audio: { kind: "load-failed", error: RASTERIZER_ERROR },
      rasterizer: { kind: "native" },
    };

    expect(usageNativeAddons(SIM, statuses, { sim: "application-control", audio: "application-control" })).toEqual([
      { addon: "audio", kind: "blocked" },
      { addon: "rasterizer", kind: "native" },
    ]);
    expect(simulatedNativeAddons(statuses)).toEqual(["sim"]);
    // Control: a real block of the same component is reported, and none is called simulated.
    expect(usageNativeAddons(SIM, ALL_FAILED, BLOCKED)[0]).toEqual({ addon: "fakesim", kind: "blocked" });
    expect(simulatedNativeAddons(ALL_FAILED)).toEqual([]);
  });

  it("carries a failed load's kind and nothing of its error, which names the .node path", () => {
    for (const causes of [OTHER, BLOCKED, undefined]) {
      const text = JSON.stringify(usageNativeAddons(SIM, ALL_FAILED, causes));

      expect(text).not.toContain(".node");
      expect(text).not.toContain("someone");
      expect(text).not.toContain(AUDIO_ERROR);
    }

    // Control: the statuses themselves do carry them.
    expect(JSON.stringify(ALL_FAILED)).toContain("someone");
  });

  it("produces only entries the usage report's schema accepts, for every kind", () => {
    const entries = [
      ...SILENT.flatMap(([, statuses]) => usageNativeAddons(SIM, statuses, {})),
      ...usageNativeAddons(SIM, ALL_FAILED, OTHER),
      ...usageNativeAddons(SIM, ALL_FAILED, BLOCKED),
    ];

    expect(new Set(entries.map((entry) => entry.kind))).toEqual(
      new Set(["native", "mock", "load-failed", "blocked", "disabled"]),
    );

    for (const entry of entries)
      expect(NativeAddonEntrySchema.safeParse(entry).success, JSON.stringify(entry)).toBe(true);
  });
});
