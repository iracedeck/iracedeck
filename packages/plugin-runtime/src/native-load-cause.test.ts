import { describe, expect, it, vi } from "vitest";

import type { NativeAddonStatuses, NativeLoadCauses } from "./native-addons.js";
import {
  classifyNativeLoadFailure,
  diagnoseNativeLoadFailures,
  namesApplicationControl,
  type NativeLoadDiagnosis,
  whenNativeLoadDiagnosed,
} from "./native-load-cause.js";
import type { SmartAppControlState } from "./smart-app-control.js";

/** The error from #1694's report, path included, as Node's dlopen formats it. */
const BLOCKED =
  "An Application Control policy has blocked this file.\r\n\\\\?\\C:\\Users\\someone\\AppData\\Roaming\\Elgato\\StreamDeck\\Plugins\\com.iracedeck.sd.core.sdPlugin\\bin\\node_modules\\@iracedeck\\iracing-native\\build\\Release\\iracing_native.node";

/** libuv's text when neither the English nor the system-language message could be formatted. */
const BARE_CODE = "error: 4551";

/** An unrelated load error. */
const UNRELATED =
  "Cannot find module 'C:\\Users\\someone\\plugin\\bin\\node_modules\\@iracedeck\\iracing-native\\build\\Release\\iracing_native.node'";

/** The same 4551 in German, as a system without the English text might format it. */
const LOCALIZED =
  "Eine Anwendungssteuerungsrichtlinie hat diese Datei blockiert.\r\n\\\\?\\C:\\Users\\someone\\plugin\\bin\\iracing_native.node";

const NATIVE = { kind: "native" } as const;

function statuses(partial: Partial<NativeAddonStatuses>): NativeAddonStatuses {
  return { iracing: NATIVE, audio: NATIVE, rasterizer: NATIVE, ...partial };
}

const failed = (error: string) => ({ kind: "load-failed", error }) as const;

describe("namesApplicationControl (#1694)", () => {
  it("matches the English sentence from the issue's log, path suffix included", () => {
    expect(namesApplicationControl(BLOCKED)).toBe(true);
  });

  it("matches libuv's bare-code fallback", () => {
    expect(namesApplicationControl(BARE_CODE)).toBe(true);
    expect(namesApplicationControl(`${BARE_CODE}\r\n\\\\?\\C:\\x.node`)).toBe(true);
  });

  it("matches neither an unrelated error, a localized message nor a longer code", () => {
    expect(namesApplicationControl(UNRELATED)).toBe(false);
    expect(namesApplicationControl(LOCALIZED)).toBe(false);
    expect(namesApplicationControl("error: 45510")).toBe(false);
    expect(namesApplicationControl("error: 14551")).toBe(false);
  });
});

describe("classifyNativeLoadFailure (#1694)", () => {
  it.each<[string, string, SmartAppControlState | undefined, string]>([
    ["the English sentence, unread state", BLOCKED, undefined, "application-control"],
    ["the English sentence, Smart App Control off", BLOCKED, "not-enforcing", "application-control"],
    ["the bare code", BARE_CODE, undefined, "application-control"],
    ["an unrelated error, unread state", UNRELATED, undefined, "other"],
    ["an unrelated error, Smart App Control unknown", UNRELATED, "unknown", "other"],
    ["a localized message, Smart App Control enforcing (1)", LOCALIZED, "enforcing", "application-control"],
    ["a localized message, Smart App Control off or evaluating (0 / 2)", LOCALIZED, "not-enforcing", "other"],
    ["a localized message, the value missing, the read failed or timed out", LOCALIZED, "unknown", "other"],
  ])("%s", (_name, error, state, cause) => {
    expect(classifyNativeLoadFailure(error, state)).toBe(cause);
  });

  // The spec's backstop: while Smart App Control enforces, a failure whose
  // text names nothing is taken as its block. The text decides first wherever
  // it can, so this reaches only a message libuv could not give in English.
  it("treats any unmatched failure as application control while Smart App Control enforces", () => {
    expect(classifyNativeLoadFailure(UNRELATED, "enforcing")).toBe("application-control");
  });
});

describe("diagnoseNativeLoadFailures (#1694)", () => {
  it("settles at once with no causes, and never reads the registry, on a healthy start", async () => {
    const read = vi.fn(async (): Promise<SmartAppControlState> => "enforcing");
    const diagnosis = diagnoseNativeLoadFailures(statuses({}), read);

    expect(diagnosis.causes).toEqual({});
    await expect(diagnosis.settled).resolves.toEqual({});
    expect(read).not.toHaveBeenCalled();
  });

  it("never reads the registry for a mock or a disabled rasterizer", async () => {
    const read = vi.fn(async (): Promise<SmartAppControlState> => "enforcing");
    const diagnosis = diagnoseNativeLoadFailures(
      {
        iracing: { kind: "mock", reason: "forced" },
        audio: { kind: "mock", reason: "platform" },
        rasterizer: { kind: "disabled" },
      },
      read,
    );

    await expect(diagnosis.settled).resolves.toEqual({});
    expect(read).not.toHaveBeenCalled();
  });

  it("settles at once, without the registry, when every failure's text matched", async () => {
    const read = vi.fn(async (): Promise<SmartAppControlState> => "not-enforcing");
    const diagnosis = diagnoseNativeLoadFailures(
      statuses({ iracing: failed(BLOCKED), rasterizer: failed(BARE_CODE) }),
      read,
    );

    expect(diagnosis.causes).toEqual({ iracing: "application-control", rasterizer: "application-control" });
    await expect(diagnosis.settled).resolves.toEqual(diagnosis.causes);
    expect(read).not.toHaveBeenCalled();
  });

  it("reads the registry once when a failure's text did not match, and is pending until it answers", async () => {
    let answer: (state: SmartAppControlState) => void = () => undefined;
    const read = vi.fn(
      () =>
        new Promise<SmartAppControlState>((resolve) => {
          answer = resolve;
        }),
    );
    const diagnosis = diagnoseNativeLoadFailures(
      statuses({ iracing: failed(LOCALIZED), audio: failed(UNRELATED), rasterizer: failed(BLOCKED) }),
      read,
    );

    expect(diagnosis.causes).toBeUndefined();
    await Promise.resolve();
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);
    expect(diagnosis.causes).toBeUndefined();

    answer("enforcing");
    const causes = await diagnosis.settled;

    expect(causes).toEqual({
      iracing: "application-control",
      audio: "application-control",
      rasterizer: "application-control",
    });
    expect(diagnosis.causes).toBe(causes);
  });

  it.each<[string, SmartAppControlState]>([
    ["0 / 2", "not-enforcing"],
    ["missing, errored or timed out", "unknown"],
  ])("classifies a localized failure as other when the state reads %s", async (_name, state) => {
    const diagnosis = diagnoseNativeLoadFailures(statuses({ iracing: failed(LOCALIZED) }), async () => state);

    await expect(diagnosis.settled).resolves.toEqual({ iracing: "other" });
  });

  it("keeps a matched failure application-control whatever the registry says", async () => {
    const diagnosis = diagnoseNativeLoadFailures(
      statuses({ iracing: failed(BLOCKED), audio: failed(UNRELATED) }),
      async () => "not-enforcing",
    );

    await expect(diagnosis.settled).resolves.toEqual({ iracing: "application-control", audio: "other" });
  });

  it("never rejects: a reader that rejects or throws reads as unknown", async () => {
    const rejecting = diagnoseNativeLoadFailures(statuses({ audio: failed(LOCALIZED) }), () =>
      Promise.reject(new Error("spawn failed")),
    );
    const throwing = diagnoseNativeLoadFailures(statuses({ audio: failed(LOCALIZED) }), () => {
      throw new Error("sync throw");
    });

    await expect(rejecting.settled).resolves.toEqual({ audio: "other" });
    await expect(throwing.settled).resolves.toEqual({ audio: "other" });
  });

  it("never calls the reader during the call itself, so startup never waits on it", () => {
    const read = vi.fn(async (): Promise<SmartAppControlState> => "unknown");

    diagnoseNativeLoadFailures(statuses({ iracing: failed(UNRELATED) }), read);

    expect(read).not.toHaveBeenCalled();
  });
});

describe("whenNativeLoadDiagnosed (#1694)", () => {
  const settled = (causes: NativeLoadCauses): NativeLoadDiagnosis => ({ causes, settled: Promise.resolve(causes) });

  it("hands the causes to onSettled on a later microtask", async () => {
    const seen: NativeLoadCauses[] = [];

    whenNativeLoadDiagnosed(
      settled({ iracing: "other" }),
      (causes) => seen.push(causes),
      () => undefined,
    );

    expect(seen).toEqual([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toEqual([{ iracing: "other" }]);
  });

  it("routes a throw from onSettled to onError, and swallows a throw from onError", async () => {
    const errors: unknown[] = [];
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);

    try {
      whenNativeLoadDiagnosed(
        settled({}),
        () => {
          throw new Error("logger broke");
        },
        (err) => errors.push(err),
      );
      whenNativeLoadDiagnosed(
        settled({}),
        () => {
          throw new Error("first");
        },
        () => {
          throw new Error("second");
        },
      );

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(errors).toEqual([new Error("logger broke")]);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});
