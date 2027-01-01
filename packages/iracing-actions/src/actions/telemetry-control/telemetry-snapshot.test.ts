import type { TelemetryData } from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import { homedir as osHomedir } from "node:os";
import { join, sep as pathSep } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  defaultSnapshotDir,
  resolveSnapshotDir,
  saveTelemetrySnapshot,
  selectSnapshotTelemetry,
} from "./telemetry-snapshot.js";

const { mockMkdirSync, mockWriteFileSync, mockGetCurrentTelemetry, mockGetSessionInfo } = vi.hoisted(() => ({
  mockMkdirSync: vi.fn(),
  mockWriteFileSync: vi.fn(),
  mockGetCurrentTelemetry: vi.fn(),
  mockGetSessionInfo: vi.fn(),
}));

/** The session string that did not parse, and why (#1916); null while it parses. */
const unparsed = vi.hoisted((): { raw: string | null; failed: string | null } => ({ raw: null, failed: null }));

/**
 * A stand-in for the translator's latest dispatched tick (#1387). Null by
 * default, as when no translator is running, so a snapshot falls back to the
 * controller's fresh read.
 */
const mockGetLatestTelemetry = vi.hoisted(() => vi.fn<() => Record<string, unknown> | null>(() => null));

/** A stand-in for @iracedeck/diagnostics' plugin-state collector (#1387). */
const mockCollectStateSections = vi.hoisted(() => {
  // Looser than the real `CollectedState`, so a test can hand back a state the
  // real collector never would (a BigInt).
  type Collected = {
    state: Record<string, unknown>;
    headline: Array<readonly [string, string]>;
    failed: string[];
  };

  return vi.fn<(logger: { warn: (message: string) => void }) => Collected>();
});

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  mkdirSync: mockMkdirSync,
  writeFileSync: mockWriteFileSync,
}));

vi.mock("@iracedeck/deck-iracing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-iracing")>()),
  getController: () => ({
    getCurrentTelemetry: mockGetCurrentTelemetry,
    getSessionInfo: mockGetSessionInfo,
    getSessionInfoHealth: () => ({ repairedKeys: [], failed: unparsed.failed, legacyMode: false }),
    getUnparsedSessionInfo: () => unparsed.raw,
  }),
}));

vi.mock("@iracedeck/sim-events-iracing", () => ({ getLatestTelemetry: mockGetLatestTelemetry }));

vi.mock("@iracedeck/diagnostics", async (importOriginal) => ({
  // The real helper: the text of an error entry is part of what these tests pin.
  describeThrown: (await importOriginal<typeof import("@iracedeck/diagnostics")>()).describeThrown,
  collectStateSections: mockCollectStateSections,
}));

const logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as ILogger;

describe("selectSnapshotTelemetry", () => {
  const frame = (fields: Record<string, unknown>) => fields as unknown as TelemetryData;

  it("takes the fresh read when it is the translator's own tick", () => {
    const translatorTick = frame({ SessionTick: 100, CamCarIdx: 1 });
    const freshRead = frame({ SessionTick: 100, CamCarIdx: 7 });

    expect(selectSnapshotTelemetry(translatorTick, freshRead)).toBe(freshRead);
  });

  it("takes the translator's tick when the fresh read is a frame ahead of the state", () => {
    const translatorTick = frame({ SessionTick: 100 });

    expect(selectSnapshotTelemetry(translatorTick, frame({ SessionTick: 101 }))).toBe(translatorTick);
  });

  it("takes the translator's tick when the fresh read is from another session's counter", () => {
    const translatorTick = frame({ SessionTick: 100 });

    expect(selectSnapshotTelemetry(translatorTick, frame({ SessionTick: 3 }))).toBe(translatorTick);
  });

  it("takes the translator's tick when the frames carry no SessionTick to compare", () => {
    const untickedTranslator = frame({ Speed: 50 });
    const tickedTranslator = frame({ SessionTick: 100 });

    // Two missing ticks are not the same tick.
    expect(selectSnapshotTelemetry(untickedTranslator, frame({ Speed: 60 }))).toBe(untickedTranslator);
    expect(selectSnapshotTelemetry(untickedTranslator, frame({ SessionTick: 100 }))).toBe(untickedTranslator);
    expect(selectSnapshotTelemetry(tickedTranslator, frame({ Speed: 60 }))).toBe(tickedTranslator);
  });

  it("takes whichever read exists when the other is missing, and null when both are", () => {
    const only = frame({ SessionTick: 100 });

    expect(selectSnapshotTelemetry(null, only)).toBe(only);
    expect(selectSnapshotTelemetry(only, null)).toBe(only);
    expect(selectSnapshotTelemetry(null, null)).toBeNull();
  });
});

describe("saveTelemetrySnapshot", () => {
  const sampleTelemetry = {
    PlayerCarIdx: 1,
    Speed: 50,
    CarIdxPosition: [0, 1],
    CarIdxLapDistPct: [0, 0.5],
    CarIdxLap: [0, 3],
    CarIdxTrackSurface: [-1, 3],
  };
  const sampleSessionInfo = {
    WeekendInfo: { TrackDisplayName: "Test Track" },
    DriverInfo: { Drivers: [{ CarIdx: 1, CarNumber: "42", UserName: "Test Driver" }] },
  };

  // A platform-appropriate ABSOLUTE path (so resolveSnapshotDir returns it unchanged
  // on both Windows and POSIX CI runners).
  const absDir = process.platform === "win32" ? "C:\\snapshots" : "/tmp/snapshots";

  const sampleState = { schema: 1, collectedAt: 5, sim: { ok: true } };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(logger.warn).mockReset();
    // clearAllMocks keeps implementations, so each test starts from the same collector.
    mockCollectStateSections.mockReset();
    mockCollectStateSections.mockReturnValue({
      state: sampleState,
      headline: [["Plugin version", "3.6.0"]],
      failed: [],
    });
    mockWriteFileSync.mockReset();
    // Back to "the translator holds no tick", whatever the last test set.
    mockGetLatestTelemetry.mockReset();
    unparsed.raw = null;
    unparsed.failed = null;
  });

  it("defaultSnapshotDir is a folder right under home, not in a Documents that may be moved or translated", () => {
    expect(defaultSnapshotDir()).toBe(join(osHomedir(), "iRaceDeck", "telemetry-snapshots"));
  });

  it("resolveSnapshotDir falls back to the default for blank input", () => {
    expect(resolveSnapshotDir("")).toBe(defaultSnapshotDir());
    expect(resolveSnapshotDir("   ")).toBe(defaultSnapshotDir());
    expect(resolveSnapshotDir(undefined)).toBe(defaultSnapshotDir());
  });

  it("resolveSnapshotDir keeps an absolute configured directory as-is", () => {
    const abs = process.platform === "win32" ? "C:\\snapshots" : "/tmp/snapshots";
    expect(resolveSnapshotDir(abs)).toBe(abs);
  });

  it("resolveSnapshotDir expands %VAR% environment placeholders", () => {
    process.env.IRD_TEST_SNAP = process.platform === "win32" ? "C:\\snap-env" : "/snap-env";

    try {
      expect(resolveSnapshotDir("%IRD_TEST_SNAP%")).toBe(process.env.IRD_TEST_SNAP);
    } finally {
      delete process.env.IRD_TEST_SNAP;
    }
  });

  it("resolveSnapshotDir resolves a relative path against home, not the process cwd", () => {
    const result = resolveSnapshotDir("snaps");
    // Resolved to an absolute path, and NOT under the current working directory
    // (which, in the running plugin, is the Stream Deck install folder).
    expect(result.endsWith(`${pathSep}snaps`)).toBe(true);
    expect(result).not.toBe("snaps");
    expect(result.startsWith(osHomedir())).toBe(true);
  });

  it("writes json and md files when telemetry is available", () => {
    mockGetCurrentTelemetry.mockReturnValue(sampleTelemetry);
    mockGetSessionInfo.mockReturnValue(sampleSessionInfo);

    saveTelemetrySnapshot(absDir, logger);

    expect(mockMkdirSync).toHaveBeenCalledWith(absDir, { recursive: true });
    expect(mockWriteFileSync).toHaveBeenCalledTimes(2);

    const [jsonCall, mdCall] = mockWriteFileSync.mock.calls;
    expect(jsonCall[0]).toMatch(/telemetry-snapshot-\d{8}-\d{6}-\d{3}\.json$/);
    expect(mdCall[0]).toMatch(/telemetry-snapshot-\d{8}-\d{6}-\d{3}\.md$/);

    const jsonBody = JSON.parse(jsonCall[1] as string);
    expect(jsonBody.telemetry).toEqual(sampleTelemetry);
    expect(jsonBody.sessionInfo).toEqual(sampleSessionInfo);
    expect(mdCall[1]).toContain("Test Driver");
  });

  it("writes no raw session string while the session info parses", () => {
    mockGetCurrentTelemetry.mockReturnValue(sampleTelemetry);
    mockGetSessionInfo.mockReturnValue(sampleSessionInfo);

    saveTelemetrySnapshot(absDir, logger);

    expect(JSON.parse(mockWriteFileSync.mock.calls[0][1] as string)).not.toHaveProperty("sessionInfoRaw");
    expect(mockWriteFileSync.mock.calls[1][1]).not.toContain("could not be read");
  });

  it("keeps the session string that did not parse, and says so in the report (#1916)", () => {
    mockGetCurrentTelemetry.mockReturnValue(sampleTelemetry);
    mockGetSessionInfo.mockReturnValue(null);
    unparsed.raw = "WeekendInfo:\n]";
    unparsed.failed = "Unexpected token";

    saveTelemetrySnapshot(absDir, logger);

    const jsonBody = JSON.parse(mockWriteFileSync.mock.calls[0][1] as string);
    expect(jsonBody.sessionInfoRaw).toBe("WeekendInfo:\n]");
    expect(jsonBody).not.toHaveProperty("sessionInfo");
    expect(mockWriteFileSync.mock.calls[1][1]).toContain("could not be read:** Unexpected token");
  });

  it("uses the default output directory when outputDir is blank", () => {
    mockGetCurrentTelemetry.mockReturnValue(sampleTelemetry);
    mockGetSessionInfo.mockReturnValue(sampleSessionInfo);

    saveTelemetrySnapshot("", logger);

    expect(mockMkdirSync).toHaveBeenCalledWith(defaultSnapshotDir(), { recursive: true });
  });

  it("skips writing and warns when no telemetry is available", () => {
    mockGetCurrentTelemetry.mockReturnValue(null);

    saveTelemetrySnapshot("", logger);

    expect(mockWriteFileSync).not.toHaveBeenCalled();
    expect(mockMkdirSync).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it("logs an error when the file write fails", () => {
    mockGetCurrentTelemetry.mockReturnValue(sampleTelemetry);
    mockGetSessionInfo.mockReturnValue(sampleSessionInfo);
    // mockImplementationOnce (not mockImplementation): vi.clearAllMocks() in
    // beforeEach clears call history but NOT implementations, so a persistent
    // throw would leak into later tests. Scope it to this single call.
    mockWriteFileSync.mockImplementationOnce(() => {
      throw new Error("disk full");
    });

    saveTelemetrySnapshot(absDir, logger);

    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("disk full"));
  });

  describe("plugin state (#1387)", () => {
    /** Takes a snapshot of the sample telemetry. */
    function takeSnapshot(sessionInfo: Record<string, unknown> = sampleSessionInfo): void {
      mockGetCurrentTelemetry.mockReturnValue(sampleTelemetry);
      mockGetSessionInfo.mockReturnValue(sessionInfo);

      saveTelemetrySnapshot(absDir, logger);
    }

    /** The content written to the file with this extension, or undefined when none was. */
    function writtenFile(extension: ".json" | ".md"): string | undefined {
      const call = mockWriteFileSync.mock.calls.find(([path]) => String(path).endsWith(extension));

      return call ? String(call[1]) : undefined;
    }

    function writtenJson(): Record<string, unknown> {
      const text = writtenFile(".json");

      if (text === undefined) throw new Error("no JSON file was written");

      return JSON.parse(text) as Record<string, unknown>;
    }

    /** The table rows of the written report's Plugin State section, the empty header row left out. */
    function pluginStateRows(): string[] {
      const markdown = writtenFile(".md") ?? "";
      const start = markdown.indexOf("## Plugin State");

      if (start < 0) return [];

      return markdown
        .slice(start)
        .split("\n")
        .filter((line) => line.startsWith("| ") && !line.startsWith("| -"))
        .slice(1);
    }

    /** The one row the report shows when the JSON file holds an error entry instead of the state. */
    const unavailableRows = ["| pluginState | unavailable (see the JSON file) |"];

    it("writes the translator's tick, not a fresher read, so the telemetry matches the state beside it", () => {
      const translatorTick = { ...sampleTelemetry, SessionTick: 100, Speed: 50 };
      const fresherRead = { ...sampleTelemetry, SessionTick: 101, Speed: 60 };
      mockGetLatestTelemetry.mockReturnValue(translatorTick);
      mockGetCurrentTelemetry.mockReturnValue(fresherRead);
      mockGetSessionInfo.mockReturnValue(sampleSessionInfo);

      saveTelemetrySnapshot(absDir, logger);

      expect(writtenJson().telemetry).toEqual(translatorTick);
      expect(writtenJson().telemetry).not.toEqual(fresherRead);
      expect(writtenJson().pluginState).toEqual(sampleState);
      // The report is built from the same tick: 50 m/s is 180.0 km/h, 60 m/s would be 216.0.
      expect(writtenFile(".md")).toContain("180.0 km/h");
      expect(writtenFile(".md")).not.toContain("216.0 km/h");
    });

    it("writes a fresh read of the translator's own tick: a paused replay keeps changing under a frozen tick", () => {
      // The tick was dispatched once, on its first read; the camera has moved since.
      const dispatched = { ...sampleTelemetry, SessionTick: 100, CamCarIdx: 1, IsReplayPlaying: false };
      const sameTickNow = { ...sampleTelemetry, SessionTick: 100, CamCarIdx: 7, IsReplayPlaying: true };
      mockGetLatestTelemetry.mockReturnValue(dispatched);
      mockGetCurrentTelemetry.mockReturnValue(sameTickNow);
      mockGetSessionInfo.mockReturnValue(sampleSessionInfo);

      saveTelemetrySnapshot(absDir, logger);

      expect(writtenJson().telemetry).toEqual(sameTickNow);
      expect(writtenJson().pluginState).toEqual(sampleState);
    });

    it("keeps the translator's tick when the fresh read is gone", () => {
      const translatorTick = { ...sampleTelemetry, SessionTick: 100 };
      mockGetLatestTelemetry.mockReturnValue(translatorTick);
      mockGetCurrentTelemetry.mockReturnValue(null);
      mockGetSessionInfo.mockReturnValue(sampleSessionInfo);

      saveTelemetrySnapshot(absDir, logger);

      expect(writtenJson().telemetry).toEqual(translatorTick);
    });

    it("falls back to a fresh read when the translator holds no tick", () => {
      const freshRead = { ...sampleTelemetry, SessionTick: 101 };
      mockGetLatestTelemetry.mockReturnValue(null);
      mockGetCurrentTelemetry.mockReturnValue(freshRead);
      mockGetSessionInfo.mockReturnValue(sampleSessionInfo);

      saveTelemetrySnapshot(absDir, logger);

      expect(mockGetLatestTelemetry).toHaveBeenCalledTimes(1);
      expect(mockGetCurrentTelemetry).toHaveBeenCalledTimes(1);
      expect(writtenJson().telemetry).toEqual(freshRead);
      expect(writtenJson().pluginState).toEqual(sampleState);
    });

    it("skips and warns when neither the translator nor a fresh read has telemetry", () => {
      mockGetLatestTelemetry.mockReturnValue(null);
      mockGetCurrentTelemetry.mockReturnValue(null);

      saveTelemetrySnapshot(absDir, logger);

      expect(mockGetLatestTelemetry).toHaveBeenCalledTimes(1);
      expect(mockGetCurrentTelemetry).toHaveBeenCalledTimes(1);
      expect(mockCollectStateSections).not.toHaveBeenCalled();
      expect(mockWriteFileSync).not.toHaveBeenCalled();
      expect(mockMkdirSync).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        "Telemetry snapshot skipped: no telemetry available (is iRacing running?)",
      );
    });

    it("writes the collected state under pluginState, beside the telemetry and session info", () => {
      takeSnapshot();

      expect(mockCollectStateSections).toHaveBeenCalledTimes(1);
      expect(mockCollectStateSections).toHaveBeenCalledWith(logger);
      expect(writtenJson()).toEqual({
        timestamp: expect.any(String),
        telemetry: sampleTelemetry,
        sessionInfo: sampleSessionInfo,
        pluginState: sampleState,
      });
      expect(logger.info).toHaveBeenCalledWith("Telemetry snapshot saved");
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("writes the JSON with compact leaves", () => {
      takeSnapshot();

      expect(writtenFile(".json")).toContain('"CarIdxPosition": [0, 1]');
    });

    it("lists the collector's headline rows under Plugin State, in order, failure rows included", () => {
      mockCollectStateSections.mockReturnValue({
        state: { ...sampleState, sim: { error: "boom" } },
        headline: [
          ["Plugin version", "3.6.0"],
          ["sim", "unavailable (see the JSON file)"],
          ["Active voice", "default::default"],
        ],
        failed: ["sim"],
      });

      takeSnapshot();

      const markdown = writtenFile(".md") ?? "";

      expect(markdown).toContain("## Plugin State");
      expect(pluginStateRows()).toEqual([
        "| Plugin version | 3.6.0                           |",
        "| sim            | unavailable (see the JSON file) |",
        "| Active voice   | default::default                |",
      ]);
      // The older sections are still there, ahead of it.
      expect(markdown.indexOf("Test Driver")).toBeGreaterThan(-1);
      expect(markdown.indexOf("Test Driver")).toBeLessThan(markdown.indexOf("## Plugin State"));
    });

    it("leaves the Plugin State section out when the collector has no headline rows", () => {
      mockCollectStateSections.mockReturnValue({ state: sampleState, headline: [], failed: [] });

      takeSnapshot();

      expect(writtenFile(".md")).not.toContain("Plugin State");
      expect(writtenJson().pluginState).toEqual(sampleState);
    });

    it("still writes both files when the collector throws, with an error entry for the state", () => {
      mockCollectStateSections.mockImplementation(() => {
        throw new Error("boom");
      });

      takeSnapshot();

      expect(writtenJson()).toEqual({
        timestamp: expect.any(String),
        telemetry: sampleTelemetry,
        sessionInfo: sampleSessionInfo,
        pluginState: { error: "boom" },
      });
      expect(writtenFile(".md")).toContain("Test Driver");
      // The report says the state is missing, as it does for one failed section.
      expect(pluginStateRows()).toEqual(unavailableRows);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith("Plugin state unavailable for the telemetry snapshot");
      expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining("boom"));
      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith("Telemetry snapshot saved");
    });

    it("still writes both files when the collector throws a string", () => {
      mockCollectStateSections.mockImplementation(() => {
        throw "plain text";
      });

      takeSnapshot();

      expect(writtenJson().pluginState).toEqual({ error: "plain text" });
      expect(writtenJson().telemetry).toEqual(sampleTelemetry);
      expect(writtenFile(".md")).toContain("Test Driver");
      expect(pluginStateRows()).toEqual(unavailableRows);
    });

    it("still writes both files when the collector throws a value that cannot be turned into a string", () => {
      mockCollectStateSections.mockImplementation(() => {
        throw {
          toString(): string {
            throw new Error("no string for you");
          },
        };
      });

      takeSnapshot();

      expect(writtenJson().pluginState).toEqual({ error: "unknown error" });
      expect(writtenJson().telemetry).toEqual(sampleTelemetry);
      expect(writtenFile(".md")).toContain("Test Driver");
      expect(pluginStateRows()).toEqual(unavailableRows);
    });

    it("gives the error entry a non-empty reason when the collector throws an Error with a blank message", () => {
      mockCollectStateSections.mockImplementation(() => {
        throw new Error("");
      });

      takeSnapshot();

      // The error's name stands in for the message it does not have.
      expect(writtenJson().pluginState).toEqual({ error: "Error" });
    });

    it("gives the error entry a reason that says something when the collector throws a plain object", () => {
      mockCollectStateSections.mockImplementation(() => {
        throw { code: 7 };
      });

      takeSnapshot();

      // Not "[object Object]".
      expect(writtenJson().pluginState).toEqual({ error: "unknown error" });
    });

    it("still writes both files when the collector fails because the logger throws", () => {
      mockGetCurrentTelemetry.mockReturnValue(sampleTelemetry);
      mockGetSessionInfo.mockReturnValue(sampleSessionInfo);
      mockCollectStateSections.mockImplementation((logger) => {
        logger.warn("Snapshot state section failed");

        return { state: sampleState, headline: [], failed: [] };
      });

      vi.mocked(logger.warn).mockImplementation(() => {
        throw new Error("log file gone");
      });
      saveTelemetrySnapshot(absDir, logger);

      expect(writtenJson().pluginState).toEqual({ error: "log file gone" });
      expect(writtenJson().telemetry).toEqual(sampleTelemetry);
      expect(writtenFile(".md")).toContain("Test Driver");
      expect(pluginStateRows()).toEqual(unavailableRows);
    });

    it("still writes the telemetry when the collected state cannot be written as JSON", () => {
      mockCollectStateSections.mockReturnValue({
        state: { ...sampleState, sim: { ticks: 10n } },
        headline: [["Plugin version", "3.6.0"]],
        failed: [],
      });

      takeSnapshot();

      expect(writtenJson()).toEqual({
        timestamp: expect.any(String),
        telemetry: sampleTelemetry,
        sessionInfo: sampleSessionInfo,
        pluginState: { error: expect.stringContaining("BigInt") },
      });
      expect(writtenFile(".md")).toContain("Test Driver");
      // The two files agree: the report does not list rows for state the JSON file does not hold.
      expect(pluginStateRows()).toEqual(unavailableRows);
      expect(writtenFile(".md")).not.toContain("Plugin version");
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith("Plugin state left out of the telemetry snapshot");
      expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining("BigInt"));
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("keeps the JSON file, plugin state included, when the report cannot be generated", () => {
      // Session info the report builder cannot walk: the driver list is not a list.
      const malformedSessionInfo = { DriverInfo: { Drivers: 5 } };

      takeSnapshot(malformedSessionInfo);

      expect(mockWriteFileSync).toHaveBeenCalledTimes(1);
      expect(writtenJson()).toEqual({
        timestamp: expect.any(String),
        telemetry: sampleTelemetry,
        sessionInfo: malformedSessionInfo,
        pluginState: sampleState,
      });
      expect(writtenFile(".md")).toBeUndefined();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith("Telemetry snapshot saved without its Markdown report");
      expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining("not iterable"));
      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalledWith("Telemetry snapshot saved");
    });

    it("keeps the JSON file when writing the report fails", () => {
      mockWriteFileSync.mockImplementation((path: string) => {
        if (path.endsWith(".md")) throw new Error("disk full");
      });

      takeSnapshot();

      expect(mockWriteFileSync).toHaveBeenCalledTimes(2);
      expect(mockWriteFileSync.mock.calls[0][0]).toMatch(/\.json$/);
      expect(writtenJson().pluginState).toEqual(sampleState);
      expect(logger.warn).toHaveBeenCalledWith("Telemetry snapshot saved without its Markdown report");
      expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining("disk full"));
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("does not read the plugin state when there is no telemetry", () => {
      mockGetCurrentTelemetry.mockReturnValue(null);

      saveTelemetrySnapshot(absDir, logger);

      expect(mockCollectStateSections).not.toHaveBeenCalled();
      expect(mockWriteFileSync).not.toHaveBeenCalled();
      expect(mockMkdirSync).not.toHaveBeenCalled();
    });

    it("reads the translator's tick and the fresh read, then the plugin state, then writes", () => {
      mockGetLatestTelemetry.mockReturnValue(sampleTelemetry);
      takeSnapshot();

      const [telemetryRead] = mockGetLatestTelemetry.mock.invocationCallOrder;
      const [freshRead] = mockGetCurrentTelemetry.mock.invocationCallOrder;
      const [sessionRead] = mockGetSessionInfo.mock.invocationCallOrder;
      const [stateRead] = mockCollectStateSections.mock.invocationCallOrder;
      const [directoryMade] = mockMkdirSync.mock.invocationCallOrder;
      const [firstWrite] = mockWriteFileSync.mock.invocationCallOrder;

      expect(telemetryRead).toBeLessThan(stateRead);
      expect(freshRead).toBeLessThan(stateRead);
      expect(sessionRead).toBeLessThan(stateRead);
      expect(stateRead).toBeLessThan(directoryMade);
      expect(stateRead).toBeLessThan(firstWrite);
    });

    it("reads a fallback fresh read before the plugin state too", () => {
      takeSnapshot();

      const [telemetryRead] = mockGetCurrentTelemetry.mock.invocationCallOrder;
      const [sessionRead] = mockGetSessionInfo.mock.invocationCallOrder;
      const [stateRead] = mockCollectStateSections.mock.invocationCallOrder;
      const [directoryMade] = mockMkdirSync.mock.invocationCallOrder;
      const [firstWrite] = mockWriteFileSync.mock.invocationCallOrder;

      expect(telemetryRead).toBeLessThan(stateRead);
      expect(sessionRead).toBeLessThan(stateRead);
      expect(stateRead).toBeLessThan(directoryMade);
      expect(stateRead).toBeLessThan(firstWrite);
    });
  });
});
