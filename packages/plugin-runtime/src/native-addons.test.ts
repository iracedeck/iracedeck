import { NativeAddonEntrySchema } from "@iracedeck/usage-report";
import { describe, expect, it } from "vitest";

import {
  evaluateNativeAddonWarnings,
  failedNativeAddons,
  NATIVE_ADDON_WARNING_IDS,
  type NativeAddonStatuses,
  type NativeLoadCauses,
  nativeLoadFollowUpLines,
  nativeLoadLogLines,
  snapshotNativeAddons,
  usageAddonKind,
  usageNativeAddons,
} from "./native-addons.js";
import { SIMULATED_BLOCK_ERROR } from "./simulated-native-block.js";

const IRACING_ERROR = "\\\\?\\C:\\Users\\someone\\plugin\\bin\\iracing_native.node is not a valid Win32 application.";
const AUDIO_ERROR = "The specified module could not be found.";
const RASTERIZER_ERROR =
  "An Application Control policy has blocked this file.\r\n\\\\?\\C:\\Users\\someone\\plugin\\bin\\node_modules\\@resvg\\resvg-js-win32-x64-msvc\\resvgjs.win32-x64-msvc.node";

const HEALTHY: NativeAddonStatuses = {
  iracing: { kind: "native" },
  audio: { kind: "native" },
  rasterizer: { kind: "native" },
};
const ALL_FAILED: NativeAddonStatuses = {
  iracing: { kind: "load-failed", error: IRACING_ERROR },
  audio: { kind: "load-failed", error: AUDIO_ERROR },
  rasterizer: { kind: "load-failed", error: RASTERIZER_ERROR },
};
/** The two addons failed, the rasterizer loaded: #1373's case. */
const ADDONS_FAILED: NativeAddonStatuses = { ...ALL_FAILED, rasterizer: { kind: "native" } };

const OTHER: NativeLoadCauses = { iracing: "other", audio: "other", rasterizer: "other" };
const BLOCKED: NativeLoadCauses = {
  iracing: "application-control",
  audio: "application-control",
  rasterizer: "application-control",
};

/** Every status that is not a failed load: these say nothing. */
const SILENT: [string, NativeAddonStatuses][] = [
  ["all native", HEALTHY],
  [
    "forced mocks, rasterizer disabled",
    {
      iracing: { kind: "mock", reason: "forced" },
      audio: { kind: "mock", reason: "forced" },
      rasterizer: { kind: "disabled" },
    },
  ],
  [
    "platform mocks",
    {
      iracing: { kind: "mock", reason: "platform" },
      audio: { kind: "mock", reason: "platform" },
      rasterizer: { kind: "native" },
    },
  ],
  [
    "one native, one forced",
    { iracing: { kind: "native" }, audio: { kind: "mock", reason: "forced" }, rasterizer: { kind: "native" } },
  ],
];

/**
 * #1373's log lines and banners, byte for byte (#1694 must not change them for
 * the `other` cause). Written out, not built from the module's constants, so a
 * drift in either fails here.
 */
const LINE_1373 = {
  iracing: `iRacing native addon (iracing_native.node) failed to load; iRacing will read as not running: ${IRACING_ERROR}`,
  audio: `Audio native addon (audio_native.node) failed to load; the Race Engineer and the radar will be silent: ${AUDIO_ERROR}`,
};
const BANNER_1373 = {
  iracing:
    "iRaceDeck could not load its iRacing component, so keys cannot read or control iRacing. Reinstall the plugin and check that your antivirus has not quarantined it. The plugin log has the details.",
  audio:
    "iRaceDeck could not load its audio component, so the Race Engineer and the radar are silent. Reinstall the plugin and check that your antivirus has not quarantined it. The plugin log has the details.",
};

/** The application-control banners as drafted for Niklas (#1694 plan). */
const BANNER_BLOCKED = {
  iracing:
    "Windows blocked iRaceDeck's iRacing component (Smart App Control or an application control policy), so keys cannot read or control iRacing. Reinstalling will not help. The Troubleshooting page on iracedeck.com explains what to do.",
  audio:
    "Windows blocked iRaceDeck's audio component (Smart App Control or an application control policy), so the Race Engineer and the radar are silent. Reinstalling will not help. The Troubleshooting page on iracedeck.com explains what to do.",
  rasterizer:
    "Windows blocked iRaceDeck's icon renderer (Smart App Control or an application control policy), so key icons are drawn by your deck software instead and some may look different. Reinstalling will not help. The Troubleshooting page on iracedeck.com explains what to do.",
};

describe("failedNativeAddons", () => {
  it.each(SILENT)("finds none for %s", (_name, statuses) => {
    expect(failedNativeAddons(statuses)).toEqual([]);
  });

  it("lists the failures in order, iRacing, audio, rasterizer, each with its error", () => {
    expect(failedNativeAddons(ALL_FAILED)).toEqual([
      { addon: "iracing", error: IRACING_ERROR },
      { addon: "audio", error: AUDIO_ERROR },
      { addon: "rasterizer", error: RASTERIZER_ERROR },
    ]);
  });
});

describe("nativeLoadLogLines (#1373, #1694)", () => {
  it.each(SILENT)("logs nothing for %s", (_name, statuses) => {
    expect(nativeLoadLogLines(statuses, {})).toEqual([]);
  });

  it("keeps #1373's lines byte for byte for the other cause, at error", () => {
    expect(nativeLoadLogLines(ADDONS_FAILED, OTHER)).toEqual([
      { level: "error", message: LINE_1373.iracing },
      { level: "error", message: LINE_1373.audio },
    ]);
  });

  it("names application control after 'failed to load', keeping the consequence and the error", () => {
    expect(nativeLoadLogLines(ADDONS_FAILED, BLOCKED)).toEqual([
      {
        level: "error",
        message: `iRacing native addon (iracing_native.node) failed to load (blocked by Windows application control); iRacing will read as not running: ${IRACING_ERROR}`,
      },
      {
        level: "error",
        message: `Audio native addon (audio_native.node) failed to load (blocked by Windows application control); the Race Engineer and the radar will be silent: ${AUDIO_ERROR}`,
      },
    ]);
  });

  it("logs the rasterizer at warn, saying keys fall back to SVG, with its cause", () => {
    const only = { ...HEALTHY, rasterizer: ALL_FAILED.rasterizer };

    expect(nativeLoadLogLines(only, { rasterizer: "other" })).toEqual([
      {
        level: "warn",
        message: `PNG rasterizer (resvg) failed to load; PNG rasterization is off and keys are sent as SVG: ${RASTERIZER_ERROR}`,
      },
    ]);
    expect(nativeLoadLogLines(only, { rasterizer: "application-control" })).toEqual([
      {
        level: "warn",
        message: `PNG rasterizer (resvg) failed to load (blocked by Windows application control); PNG rasterization is off and keys are sent as SVG: ${RASTERIZER_ERROR}`,
      },
    ]);
  });

  it("logs each failure by its own cause, and only the failures", () => {
    const lines = nativeLoadLogLines(
      { iracing: { kind: "native" }, audio: ALL_FAILED.audio, rasterizer: ALL_FAILED.rasterizer },
      { audio: "other", rasterizer: "application-control" },
    );

    expect(lines.map(({ level, message }) => [level, message.slice(0, 40)])).toEqual([
      ["error", LINE_1373.audio.slice(0, 40)],
      ["warn", "PNG rasterizer (resvg) failed to load (b"],
    ]);
    expect(lines[0].message).toBe(LINE_1373.audio);
  });

  it("writes #1373's line for a failure the text left undecided (no entry in the causes)", () => {
    expect(nativeLoadLogLines(ADDONS_FAILED, {})).toEqual([
      { level: "error", message: LINE_1373.iracing },
      { level: "error", message: LINE_1373.audio },
    ]);
  });
});

describe("nativeLoadFollowUpLines (#1694)", () => {
  it("writes one line per undecided failure the read found blocked, at the component's level", () => {
    expect(nativeLoadFollowUpLines(ALL_FAILED, { audio: "other" }, BLOCKED)).toEqual([
      {
        level: "error",
        message:
          "iRacing native addon (iracing_native.node): Windows application control blocked it (Smart App Control is on); reinstalling will not help",
      },
      {
        level: "warn",
        message:
          "PNG rasterizer (resvg): Windows application control blocked it (Smart App Control is on); reinstalling will not help",
      },
    ]);
  });

  it("writes none for a failure the text decided, or one that settled other", () => {
    expect(nativeLoadFollowUpLines(ALL_FAILED, BLOCKED, BLOCKED)).toEqual([]);
    expect(nativeLoadFollowUpLines(ALL_FAILED, {}, OTHER)).toEqual([]);
    expect(nativeLoadFollowUpLines(HEALTHY, {}, {})).toEqual([]);
  });
});

describe("evaluateNativeAddonWarnings (#1373, #1694)", () => {
  it.each(SILENT)("raises nothing for %s", (_name, statuses) => {
    expect(evaluateNativeAddonWarnings(statuses, {})).toEqual([]);
  });

  it("names the three ids", () => {
    expect(NATIVE_ADDON_WARNING_IDS).toEqual({
      iracing: "native-addon-iracing",
      audio: "native-addon-audio",
      rasterizer: "native-addon-rasterizer",
    });
  });

  it("keeps #1373's banners byte for byte for the other cause, and raises none for the rasterizer", () => {
    expect(evaluateNativeAddonWarnings(ALL_FAILED, OTHER)).toEqual([
      { id: "native-addon-iracing", level: "error", message: BANNER_1373.iracing },
      { id: "native-addon-audio", level: "error", message: BANNER_1373.audio },
    ]);
  });

  it("raises the application-control banner for each blocked component, the rasterizer included", () => {
    expect(evaluateNativeAddonWarnings(ALL_FAILED, BLOCKED)).toEqual([
      { id: "native-addon-iracing", level: "error", message: BANNER_BLOCKED.iracing },
      { id: "native-addon-audio", level: "error", message: BANNER_BLOCKED.audio },
      { id: "native-addon-rasterizer", level: "error", message: BANNER_BLOCKED.rasterizer },
    ]);
  });

  it("words each banner by its own cause", () => {
    expect(evaluateNativeAddonWarnings(ALL_FAILED, { iracing: "application-control", audio: "other" })).toEqual([
      { id: "native-addon-iracing", level: "error", message: BANNER_BLOCKED.iracing },
      { id: "native-addon-audio", level: "error", message: BANNER_1373.audio },
    ]);
  });

  it("raises only the failed component's banner", () => {
    expect(
      evaluateNativeAddonWarnings({ ...HEALTHY, iracing: ALL_FAILED.iracing }, { iracing: "other" }).map((w) => w.id),
    ).toEqual(["native-addon-iracing"]);
  });

  // The banner sits under the Windows profile's settings; the log line carries the path.
  it("puts no part of the load error in a banner", () => {
    for (const causes of [OTHER, BLOCKED]) {
      for (const warning of evaluateNativeAddonWarnings(ALL_FAILED, causes)) {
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
      for (const warning of evaluateNativeAddonWarnings(ALL_FAILED, causes)) {
        expect(warning.message).toMatch(/^[A-Za-z]/);
      }
    }
  });
});

describe("snapshotNativeAddons (#1373, #1694)", () => {
  it("keeps each kind, a mock's reason and a disabled rasterizer", () => {
    expect(
      snapshotNativeAddons(
        { iracing: { kind: "native" }, audio: { kind: "mock", reason: "platform" }, rasterizer: { kind: "disabled" } },
        {},
      ),
    ).toEqual({
      iracing: { kind: "native" },
      audio: { kind: "mock", reason: "platform" },
      rasterizer: { kind: "disabled" },
    });
  });

  it("drops a failed load's error text and keeps its cause", () => {
    expect(
      snapshotNativeAddons(ALL_FAILED, { iracing: "application-control", audio: "other", rasterizer: "other" }),
    ).toEqual({
      iracing: { kind: "load-failed", cause: "application-control" },
      audio: { kind: "load-failed", cause: "other" },
      rasterizer: { kind: "load-failed", cause: "other" },
    });
  });

  it("says pending for a failed load while the diagnosis is out", () => {
    expect(snapshotNativeAddons(ADDONS_FAILED, undefined)).toEqual({
      iracing: { kind: "load-failed", cause: "pending" },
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
        { iracing: failedWith(SIMULATED_BLOCK_ERROR), audio: failedWith("real"), rasterizer: { kind: "native" } },
        { iracing: "application-control", audio: "application-control" },
      ),
    ).toEqual({
      iracing: { kind: "load-failed", cause: "application-control", simulated: true },
      audio: { kind: "load-failed", cause: "application-control" },
      rasterizer: { kind: "native" },
    });
  });
});

const RASTERIZER_ERROR = "Rasterizer fonts directory not found: C:/Users/someone/plugin/assets/fonts";

describe("usageNativeAddons (#1814)", () => {
  it("lists each addon by name with its kind, iRacing first, then the rasterizer", () => {
    expect(usageNativeAddons(HEALTHY, { kind: "native" })).toEqual([
      { addon: "iracing", kind: "native" },
      { addon: "audio", kind: "native" },
      { addon: "rasterizer", kind: "native" },
    ]);
    expect(
      usageNativeAddons({ iracing: { kind: "mock", reason: "forced" }, audio: { kind: "native" } }, { kind: "native" }),
    ).toEqual([
      { addon: "iracing", kind: "mock" },
      { addon: "audio", kind: "native" },
      { addon: "rasterizer", kind: "native" },
    ]);
  });

  it.each<[string, RasterizerStatus, string]>([
    ["started", { kind: "native" }, "native"],
    ["failed to start", { kind: "load-failed", error: RASTERIZER_ERROR }, "load-failed"],
    ["turned off by the build", { kind: "disabled" }, "disabled"],
  ])("reports a rasterizer that %s as %s", (_label, rasterizer, kind) => {
    expect(usageNativeAddons(HEALTHY, rasterizer)[2]).toEqual({ addon: "rasterizer", kind });
  });

  it("carries a failed load's kind and nothing of its error, which names the .node path", () => {
    const entries = usageNativeAddons(BOTH_FAILED, { kind: "load-failed", error: RASTERIZER_ERROR });

    expect(entries).toEqual([
      { addon: "iracing", kind: "load-failed" },
      { addon: "audio", kind: "load-failed" },
      { addon: "rasterizer", kind: "load-failed" },
    ]);
    expect(JSON.stringify(entries)).not.toContain("iracing_native.node");
    expect(JSON.stringify(entries)).not.toContain(AUDIO_ERROR);
    expect(JSON.stringify(entries)).not.toContain("fonts directory");
  });

  it("produces only entries the usage report's schema accepts, for every status of every component", () => {
    const rasterizers: RasterizerStatus[] = [
      { kind: "native" },
      { kind: "load-failed", error: RASTERIZER_ERROR },
      { kind: "disabled" },
    ];
    const addons: NativeAddonStatuses[] = [HEALTHY, BOTH_FAILED, ...SILENT.map(([, statuses]) => statuses)];
    const entries = addons.flatMap((statuses) => rasterizers.flatMap((r) => usageNativeAddons(statuses, r)));

    // Control: the walk covers every kind a status can produce today.
    expect(new Set(entries.map((entry) => entry.kind))).toEqual(new Set(["native", "mock", "load-failed", "disabled"]));

    for (const entry of entries)
      expect(NativeAddonEntrySchema.safeParse(entry).success, JSON.stringify(entry)).toBe(true);

    expect(
      NativeAddonEntrySchema.safeParse({
        addon: "rasterizer",
        kind: usageAddonKind({ kind: "load-failed" }, "application-control"),
      }).success,
    ).toBe(true);
  });
});

describe("usageAddonKind (#1814, the seam for #1694's cause classifier)", () => {
  it("passes every kind through when no cause is given", () => {
    expect(usageAddonKind({ kind: "native" })).toBe("native");
    expect(usageAddonKind({ kind: "mock" })).toBe("mock");
    expect(usageAddonKind({ kind: "load-failed" })).toBe("load-failed");
    expect(usageAddonKind({ kind: "disabled" })).toBe("disabled");
  });

  it("reads a failed load that Windows application control refused as blocked", () => {
    expect(usageAddonKind({ kind: "load-failed" }, "application-control")).toBe("blocked");
    // Control: any other cause stays a plain failed load.
    expect(usageAddonKind({ kind: "load-failed" }, "other")).toBe("load-failed");
  });

  it("never turns a component that loaded, was mocked or was turned off into blocked", () => {
    for (const kind of ["native", "mock", "disabled"] as const) {
      expect(usageAddonKind({ kind }, "application-control")).toBe(kind);
    }
  });
});
