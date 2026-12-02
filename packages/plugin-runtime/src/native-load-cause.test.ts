import { describe, expect, it, vi } from "vitest";

import type { NativeAddonStatuses, NativeLoadCauses } from "./native-addons.js";
import {
  classifyNativeLoadFailure,
  diagnoseNativeLoadFailures,
  namesApplicationControl,
  type NativeLoadDiagnosis,
  textCause,
  whenNativeLoadDiagnosed,
} from "./native-load-cause.js";
import type { SmartAppControlState } from "./smart-app-control.js";

/** The error from #1694's report, path included, as Node's dlopen formats it. */
const BLOCKED =
  "An Application Control policy has blocked this file.\r\n\\\\?\\C:\\Users\\someone\\AppData\\Roaming\\Elgato\\StreamDeck\\Plugins\\com.iracedeck.sd.core.sdPlugin\\bin\\node_modules\\@iracedeck\\iracing-native\\build\\Release\\iracing_native.node";

/** libuv's text when neither the English nor the system-language message could be formatted. */
const BARE_CODE = "error: 4551";

/**
 * A load error the text cannot decide: another failure (126) in German, as a
 * system without the English text formats it, so the Smart App Control
 * backstop applies — and, while it enforces, misreads it, the spec's accepted risk.
 */
const UNRELATED =
  "Das angegebene Modul wurde nicht gefunden.\r\n\\\\?\\C:\\Users\\someone\\plugin\\bin\\iracing_native.node";

/** The same 126 in English: readable as another failure, so the backstop never reaches it. */
const MISSING_DEPENDENCY =
  "The specified module could not be found.\r\n\\\\?\\C:\\Users\\someone\\plugin\\bin\\iracing_native.node";

/** Node's own message for a missing file: never a policy block, whatever Smart App Control says. */
const NODE_MISSING =
  "Cannot find module 'C:\\Users\\someone\\plugin\\bin\\node_modules\\@iracedeck\\iracing-native\\build\\Release\\iracing_native.node'";

/** Windows 10's English text for the same 4551. */
const DEVICE_GUARD =
  "Your organization used Device Guard to block this app. Contact your support person for more info.\r\n\\\\?\\C:\\x.node";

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

  it("matches Windows 10's Device Guard text for the same code, and not Node's missing-file message", () => {
    expect(namesApplicationControl(DEVICE_GUARD)).toBe(true);
    expect(namesApplicationControl(NODE_MISSING)).toBe(false);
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
    ["Windows 10's Device Guard text", DEVICE_GUARD, undefined, "application-control"],
    ["Node's missing-file message, Smart App Control enforcing", NODE_MISSING, "enforcing", "other"],
    [
      "a Node-version mismatch, Smart App Control enforcing",
      "The module '\\\\?\\C:\\x.node'\nwas compiled against a different Node.js version using\nNODE_MODULE_VERSION 127.",
      "enforcing",
      "other",
    ],
    [
      "Node's self-register message, Smart App Control enforcing",
      "Module did not self-register: 'C:\\x.node'.",
      "enforcing",
      "other",
    ],
    ["a missing dependency (English 126), Smart App Control enforcing", MISSING_DEPENDENCY, "enforcing", "other"],
    [
      "a wrong-architecture file (English 193), Smart App Control enforcing",
      "\\\\?\\C:\\x.node is not a valid Win32 application.\r\n\\\\?\\C:\\x.node",
      "enforcing",
      "other",
    ],
    [
      "access denied (English 5), Smart App Control enforcing",
      "Access is denied.\r\n\\\\?\\C:\\x.node",
      "enforcing",
      "other",
    ],
    ["libuv's bare code for another error, Smart App Control enforcing", "error: 126", "enforcing", "other"],
    ["an unrelated error, unread state", UNRELATED, undefined, "other"],
    ["an unrelated error, Smart App Control unknown", UNRELATED, "unknown", "other"],
    ["a localized message, Smart App Control enforcing (1)", LOCALIZED, "enforcing", "application-control"],
    ["a localized message, Smart App Control off or evaluating (0 / 2)", LOCALIZED, "not-enforcing", "other"],
    ["a localized message, the value missing, the read failed or timed out", LOCALIZED, "unknown", "other"],
  ])("%s", (_name, error, state, cause) => {
    expect(classifyNativeLoadFailure(error, state)).toBe(cause);
  });

  // The spec's backstop: while Smart App Control enforces, a failure whose
  // text the classifier cannot read is taken as its block. The text decides
  // first wherever it can, so this reaches only a message libuv could not give
  // in English.
  it("treats an unreadable failure as application control while Smart App Control enforces", () => {
    expect(classifyNativeLoadFailure(UNRELATED, "enforcing")).toBe("application-control");
  });

  // libuv asks for English first, so any English text proves a 4551 would have
  // read in English too: an English failure the lists do not name is `other`.
  it.each([
    [
      "Defender's virus text (225)",
      "Operation did not complete successfully because the file contains a virus or potentially unwanted software.\r\n\\\\?\\C:\\x.node",
    ],
    [
      "a sharing violation (32)",
      "The process cannot access the file because it is being used by another process.\r\n\\\\?\\C:\\x.node",
    ],
  ])("reads %s as other while Smart App Control enforces, without needing the state", (_name, error) => {
    expect(classifyNativeLoadFailure(error, "enforcing")).toBe("other");
    expect(textCause(error)).toBe("other");
  });

  // A folder may be named anything, so only the message decides, in either list.
  it.each([
    ["another failure's text", "Access is denied"],
    ["the block's own text", "An Application Control policy has blocked this file"],
  ])("does not read %s out of the appended path", (_name, folder) => {
    const error = `Zugriff verweigert\r\n\\\\?\\C:\\Users\\${folder}\\AppData\\audio_native.node`;

    expect(textCause(error)).toBeUndefined();
    expect(classifyNativeLoadFailure(error, "not-enforcing")).toBe("other");
  });

  // Four messages carry the path inside their text, where it cannot be cut off as a line.
  it.each([
    ["Node's missing file", (p: string) => `Cannot find module '${p}'\nRequire stack:\n- ${p}`],
    ["a wrong Node build", (p: string) => `The module '${p}'\nwas compiled against a different Node.js version.`],
    ["Node's self-register message", (p: string) => `Module did not self-register: '${p}'.`],
    ["a wrong-architecture file (193)", (p: string) => `${p} is not a valid Win32 application.\r\n${p}`],
  ])("never reads a block out of the path inside %s", (_name, message) => {
    const folder = "\\\\?\\C:\\An Application Control policy has blocked this file\\x.node";

    expect(textCause(message(folder))).toBe("other");
  });

  it("still reads a block whose appended path names another failure", () => {
    expect(
      textCause(
        "An Application Control policy has blocked this file.\r\n\\\\?\\C:\\Module did not self-register\\is not a valid Win32 application\\x.node",
      ),
    ).toBe("application-control");
  });

  it("still reads a message's later lines that are not a path", () => {
    expect(
      textCause(
        "Le module '\\\\?\\C:\\x.node'\nwas compiled against a different Node.js version using\nNODE_MODULE 127.",
      ),
    ).toBe("other");
  });

  it.each([
    ["German 126", "Das angegebene Modul wurde nicht gefunden.\r\n\\\\?\\C:\\Users\\someone\\x.node"],
    ["German 4551", LOCALIZED],
    ["German access denied", "Zugriff verweigert"],
  ])("leaves %s to the backstop", (_name, error) => {
    expect(textCause(error)).toBeUndefined();
    expect(classifyNativeLoadFailure(error, "enforcing")).toBe("application-control");
  });

  it("never counts an English word in the path after the line break, or in a path inside the line", () => {
    const pathAfterBreak =
      "Eine Anwendungssteuerungsrichtlinie hat diese Datei blockiert.\r\n\\\\?\\C:\\Users\\the\\was\\x.node";
    const pathInLine = "\\\\?\\C:\\Users\\the\\plugin\\x.node ist keine zulässige Win32-Anwendung.";

    expect(textCause(pathAfterBreak)).toBeUndefined();
    expect(textCause(pathInLine)).toBeUndefined();
    // Positive control: the same word outside a path does count.
    expect(textCause("the file is locked\r\n\\\\?\\C:\\x.node")).toBe("other");
  });

  it("never lets the backstop reach a text it can read as another failure", () => {
    expect(classifyNativeLoadFailure(MISSING_DEPENDENCY, "enforcing")).toBe("other");
    expect(namesApplicationControl(MISSING_DEPENDENCY)).toBe(false);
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
    expect(diagnosis.textCauses).toBe(diagnosis.causes);
    await expect(diagnosis.settled).resolves.toEqual(diagnosis.causes);
    expect(read).not.toHaveBeenCalled();
  });

  it("settles at once, without the registry, when the only failure is one of Node's own messages", async () => {
    const read = vi.fn(async (): Promise<SmartAppControlState> => "enforcing");
    const diagnosis = diagnoseNativeLoadFailures(statuses({ audio: failed(NODE_MISSING) }), read);

    expect(diagnosis.causes).toEqual({ audio: "other" });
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
    // The text decided the rasterizer at once; the two localized failures wait for the read.
    expect(diagnosis.textCauses).toEqual({ rasterizer: "application-control" });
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
  const settled = (causes: NativeLoadCauses): NativeLoadDiagnosis => ({
    textCauses: causes,
    causes,
    settled: Promise.resolve(causes),
  });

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
