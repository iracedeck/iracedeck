import type { ILogger } from "@iracedeck/logger";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FIRST_RUN_VERSION_KEY, type FirstRunResult, resolveFirstRunDecision, runFirstRunCheck } from "./first-run.js";

const logger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as ILogger;

type Persist = (settings: Record<string, unknown>) => void;
type Open = () => void | Promise<unknown>;

let persist: ReturnType<typeof vi.fn<Persist>>;
let openGettingStarted: ReturnType<typeof vi.fn<Open>>;

beforeEach(() => {
  vi.clearAllMocks();
  persist = vi.fn<Persist>();
  openGettingStarted = vi.fn<Open>().mockResolvedValue(undefined);
});

const OPENED: FirstRunResult = { outcome: "opened", consumed: true };

const run = (extra: Record<string, unknown> = {}) =>
  runFirstRunCheck({
    currentVersion: "3.1.0",
    persist,
    openGettingStarted,
    logger,
    ...extra,
  });

describe("resolveFirstRunDecision", () => {
  it("opens for a store nothing has ever written a version into", () => {
    expect(resolveFirstRunDecision({})).toBe("open");
  });

  it("skips once the decision has been recorded", () => {
    expect(resolveFirstRunDecision({ firstRunVersion: "3.1.0" })).toBe("skip");
  });

  it("treats a bare `true` marker from any build as recorded", () => {
    expect(resolveFirstRunDecision({ firstRunVersion: true })).toBe("skip");
  });

  it("records silently for an install some earlier build has already started", () => {
    // `_lastSeenVersion` is the evidence: written on essentially every startup
    // since #680, and carried across verbatim by a host migration, so an
    // upgrading user is identified as not new whatever store source they hit.
    expect(resolveFirstRunDecision({ lastSeenVersion: "3.0.0" })).toBe("record-silently");
  });

  it("counts a MALFORMED last-seen version as evidence of prior use", () => {
    // Deliberately weaker than shouldOpenChangelog's test: the value is useless
    // for comparing versions but still proves some build wrote it here, and
    // proving that is this function's whole job.
    expect(resolveFirstRunDecision({ lastSeenVersion: "not-a-version" })).toBe("record-silently");
  });

  it("does not count an empty or blank last-seen version", () => {
    expect(resolveFirstRunDecision({ lastSeenVersion: "" })).toBe("open");
    expect(resolveFirstRunDecision({ lastSeenVersion: "   " })).toBe("open");
    expect(resolveFirstRunDecision({ lastSeenVersion: 3 })).toBe("open");
  });

  describe("while the settings migration is still pending", () => {
    it("defers rather than guessing", () => {
      // The countdown means a host answer may still arrive and prove this an
      // upgrade. On Mirabox, while #1056 stands, this is the normal path.
      expect(resolveFirstRunDecision({ migrationPending: 1 })).toBe("defer");
    });

    it("defers even though nothing has ever been seen here", () => {
      expect(resolveFirstRunDecision({ migrationPending: 2, lastSeenVersion: undefined })).toBe("defer");
    });

    it("still skips when the decision was already recorded", () => {
      expect(resolveFirstRunDecision({ migrationPending: 1, firstRunVersion: "3.1.0" })).toBe("skip");
    });
  });
});

describe("runFirstRunCheck", () => {
  it("opens the page, then records BOTH keys", async () => {
    expect(await run()).toEqual(OPENED);

    expect(openGettingStarted).toHaveBeenCalledTimes(1);
    // ONE write, both keys — they cannot half-land, and a crash between two
    // writes cannot leave the page consumed with the changelog still pending.
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith({ _firstRunVersion: "3.1.0", _lastSeenVersion: "3.1.0" });
  });

  it("records the version rather than a bare true, so a later build can revisit it", () => {
    // The #1041 -> #1047 lesson, in the key name itself.
    expect(FIRST_RUN_VERSION_KEY).toBe("_firstRunVersion");
  });

  it("opens AFTER deciding, and records only once the open resolved", async () => {
    const order: string[] = [];

    openGettingStarted.mockImplementation(() => {
      order.push("open");

      return Promise.resolve();
    });
    persist.mockImplementation(() => order.push("persist"));

    await run();

    expect(order).toEqual(["open", "persist"]);
  });

  describe("when the window cannot be opened", () => {
    it("records nothing, so a later start tries again", async () => {
      // The opposite trade-off to runVersionCheck's persist-first: this flag
      // means "the user was shown this", and a rejected open means they were not.
      openGettingStarted.mockRejectedValue(new Error("no server"));

      expect(await run()).toEqual({ outcome: "open-failed", consumed: true });
      expect(persist).not.toHaveBeenCalled();
    });

    it("does not throw out of the startup path", async () => {
      openGettingStarted.mockRejectedValue(new Error("no server"));

      await expect(run()).resolves.toEqual({ outcome: "open-failed", consumed: true });
      expect(logger.warn).toHaveBeenCalled();
    });
  });

  describe("the #870 sim gate", () => {
    it("defers while iRacing is running, fully inert", async () => {
      expect(await run({ isSimRunning: () => true })).toEqual({ outcome: "deferred-sim-running", consumed: true });

      expect(openGettingStarted).not.toHaveBeenCalled();
      expect(persist).not.toHaveBeenCalled();
    });

    it("opens when the sim is not running", async () => {
      expect(await run({ isSimRunning: () => false })).toEqual(OPENED);

      expect(openGettingStarted).toHaveBeenCalledTimes(1);
    });
  });

  describe("consuming the start", () => {
    it("consumes it on an open, so the changelog is suppressed rather than opened alongside", async () => {
      expect((await run()).consumed).toBe(true);
    });

    it("consumes it on a defer, so `_lastSeenVersion` stays pristine for the next start", async () => {
      // This is the load-bearing half of the deferral: the changelog check is
      // what would write that key, and writing it would destroy the only
      // evidence distinguishing a new user from an upgrade.
      expect(await run({ migrationPending: 1 })).toEqual({ outcome: "deferred-migration", consumed: true });
      expect(persist).not.toHaveBeenCalled();
    });

    it("releases it for an existing install, which still wants its changelog", async () => {
      expect(await run({ lastSeenVersion: "3.0.0" })).toEqual({ outcome: "recorded-silently", consumed: false });

      expect(openGettingStarted).not.toHaveBeenCalled();
      // Only the decision key: an existing install still wants its changelog.
      expect(persist).toHaveBeenCalledWith({ _firstRunVersion: "3.1.0" });
    });

    it("releases it once already resolved, writing nothing at all", async () => {
      expect(await run({ firstRunVersion: "3.0.0" })).toEqual({ outcome: "skipped", consumed: false });

      expect(persist).not.toHaveBeenCalled();
      expect(openGettingStarted).not.toHaveBeenCalled();
    });
  });
});

describe("runFirstRunCheck's outcome (issue #1814)", () => {
  // The store-ready step stamps the usage-data asked marker only when the user
  // was shown Getting Started, so `opened` must mean exactly that.
  it.each([
    ["an earlier start resolved it", { firstRunVersion: "3.0.0" }, "skipped"],
    ["an existing install", { lastSeenVersion: "3.0.0" }, "recorded-silently"],
    ["the migration is pending", { migrationPending: 1 }, "deferred-migration"],
    ["iRacing is running", { isSimRunning: () => true }, "deferred-sim-running"],
    ["a fresh install", {}, "opened"],
  ])("when %s: %s", async (_label, extra, outcome) => {
    const result = await run(extra);

    expect(result.outcome).toBe(outcome);
    expect(openGettingStarted).toHaveBeenCalledTimes(outcome === "opened" ? 1 : 0);
  });

  it("reports open-failed, never opened, when the window rejected", async () => {
    openGettingStarted.mockRejectedValue(new Error("no server"));

    expect((await run()).outcome).toBe("open-failed");
  });

  it("reports opened only after the open resolved, with the write already made", async () => {
    let release: () => void = () => undefined;
    openGettingStarted.mockReturnValue(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );

    const pending = run();

    await Promise.resolve();
    expect(persist).not.toHaveBeenCalled();
    release();

    expect(await pending).toEqual(OPENED);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("consumes the start for every outcome but the two that leave the changelog its turn", async () => {
    const cases: Record<string, unknown>[] = [
      { firstRunVersion: "3.0.0" },
      { lastSeenVersion: "3.0.0" },
      { migrationPending: 1 },
      { isSimRunning: () => true },
      {},
    ];
    const seen = new Set<string>();

    for (const extra of cases) {
      const result = await run(extra);

      seen.add(result.outcome);
      expect(result.consumed, result.outcome).toBe(
        result.outcome !== "skipped" && result.outcome !== "recorded-silently",
      );
    }

    expect(seen.size).toBe(cases.length);
  });
});
