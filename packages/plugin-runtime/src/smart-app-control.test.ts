import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type ExecFileFn,
  parseSmartAppControlState,
  readSmartAppControlState,
  SMART_APP_CONTROL_TIMEOUT_MS,
} from "./smart-app-control.js";

/** What `reg query` prints for the value, as on a Windows 11 machine. */
const answer = (hex: string): string =>
  `\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy\r\n    VerifiedAndReputablePolicyState    REG_DWORD    0x${hex}\r\n\r\n`;

/** An `execFile` that records its calls and answers through `respond`. */
function fakeExecFile(respond: (callback: (error: Error | null, stdout: string) => void) => void): {
  execFile: ExecFileFn;
  calls: { file: string; args: readonly string[]; options: { timeout: number; windowsHide: boolean } }[];
} {
  const calls: { file: string; args: readonly string[]; options: { timeout: number; windowsHide: boolean } }[] = [];

  return {
    calls,
    execFile: (file, args, options, callback) => {
      calls.push({ file, args, options });
      respond(callback);
    },
  };
}

describe("parseSmartAppControlState (#1694)", () => {
  it.each([
    ["1", "enforcing"],
    ["0", "not-enforcing"],
    ["2", "not-enforcing"],
    ["3", "unknown"],
  ])("reads 0x%s as %s", (hex, state) => {
    expect(parseSmartAppControlState(answer(hex))).toBe(state);
  });

  it("reads anything without the value as unknown", () => {
    expect(parseSmartAppControlState("")).toBe("unknown");
    expect(parseSmartAppControlState("ERROR: The system was unable to find the specified registry key or value.")).toBe(
      "unknown",
    );
  });
});

describe("readSmartAppControlState (#1694)", () => {
  afterEach(() => vi.useRealTimers());

  it("asks reg for the one value, hidden and bounded by the timeout", async () => {
    const { execFile, calls } = fakeExecFile((callback) => callback(null, answer("1")));

    await expect(readSmartAppControlState({ execFile, platform: "win32" })).resolves.toBe("enforcing");
    expect(calls).toEqual([
      {
        file: "reg",
        args: [
          "query",
          "HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy",
          "/v",
          "VerifiedAndReputablePolicyState",
        ],
        options: { timeout: SMART_APP_CONTROL_TIMEOUT_MS, windowsHide: true },
      },
    ]);
    expect(SMART_APP_CONTROL_TIMEOUT_MS).toBe(3000);
  });

  it.each([
    ["0", "not-enforcing"],
    ["2", "not-enforcing"],
  ])("answers 0x%s as %s", async (hex, state) => {
    const { execFile } = fakeExecFile((callback) => callback(null, answer(hex)));

    await expect(readSmartAppControlState({ execFile, platform: "win32" })).resolves.toBe(state);
  });

  it("answers unknown when reg fails, as it does for a missing value", async () => {
    const { execFile } = fakeExecFile((callback) => callback(new Error("Command failed: reg query … exit 1"), ""));

    await expect(readSmartAppControlState({ execFile, platform: "win32" })).resolves.toBe("unknown");
  });

  it("answers unknown when execFile throws", async () => {
    const execFile: ExecFileFn = () => {
      throw new Error("EINVAL");
    };

    await expect(readSmartAppControlState({ execFile, platform: "win32" })).resolves.toBe("unknown");
  });

  it("answers unknown at the timeout when reg never answers, and ignores a late answer", async () => {
    vi.useFakeTimers();
    let late: (error: Error | null, stdout: string) => void = () => undefined;
    const { execFile } = fakeExecFile((callback) => {
      late = callback;
    });
    let state: string | undefined;

    void readSmartAppControlState({ execFile, platform: "win32", timeoutMs: 50 }).then((s) => {
      state = s;
    });

    await vi.advanceTimersByTimeAsync(49);
    expect(state).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    expect(state).toBe("unknown");

    late(null, answer("1"));
    await vi.advanceTimersByTimeAsync(0);
    expect(state).toBe("unknown");
  });

  it("answers unknown off Windows without spawning anything", async () => {
    const { execFile, calls } = fakeExecFile((callback) => callback(null, answer("1")));

    await expect(readSmartAppControlState({ execFile, platform: "darwin" })).resolves.toBe("unknown");
    expect(calls).toEqual([]);
  });
});
