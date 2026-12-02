/**
 * Smart App Control's state, read from the registry (#1694).
 *
 * `HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy\VerifiedAndReputablePolicyState`
 * is `1` while Smart App Control enforces, `0` when it is off and `2` in
 * evaluation mode. The diagnosis of a failed native load reads it only when
 * the load error's text did not already name the cause (`native-load-cause.ts`),
 * so a healthy start spawns nothing.
 *
 * Read with `reg query`, as `settings-window`'s `chromium-browser.ts` reads
 * App Paths, but asynchronously and bounded: the read never rejects and never
 * outlives its timeout, and anything but a clean `0x0` / `0x1` / `0x2` answer
 * is `unknown`.
 */
import { execFile as nodeExecFile } from "node:child_process";

export type SmartAppControlState = "enforcing" | "not-enforcing" | "unknown";

/** The `execFile` shape the reader calls; Node's, unless a test injects one. */
export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { readonly timeout: number; readonly windowsHide: boolean },
  callback: (error: Error | null, stdout: string) => void,
) => unknown;

export const SMART_APP_CONTROL_KEY = "HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy";
export const SMART_APP_CONTROL_VALUE = "VerifiedAndReputablePolicyState";

/** How long the read may take before it counts as `unknown`. */
export const SMART_APP_CONTROL_TIMEOUT_MS = 3000;

const execFileUtf8: ExecFileFn = (file, args, options, callback) =>
  nodeExecFile(file, [...args], { ...options, encoding: "utf8" }, (error, stdout) => callback(error, stdout));

/** The state a `reg query` answer reports: `0x1` enforcing, `0x0` / `0x2` not, anything else unknown. */
export function parseSmartAppControlState(stdout: string): SmartAppControlState {
  const match = new RegExp(`${SMART_APP_CONTROL_VALUE}\\s+REG_DWORD\\s+0x([0-9a-f]+)`, "i").exec(stdout);

  if (match === null) return "unknown";

  switch (Number.parseInt(match[1], 16)) {
    case 1:
      return "enforcing";
    case 0:
    case 2:
      return "not-enforcing";
    default:
      return "unknown";
  }
}

export interface ReadSmartAppControlOptions {
  readonly execFile?: ExecFileFn;
  readonly platform?: string;
  readonly timeoutMs?: number;
}

/**
 * Read Smart App Control's state. Resolves `unknown` off Windows (without
 * spawning), on a missing value, on any error and once `timeoutMs` passes
 * without an answer. Never rejects.
 */
export function readSmartAppControlState(options: ReadSmartAppControlOptions = {}): Promise<SmartAppControlState> {
  const { execFile = execFileUtf8, platform = process.platform, timeoutMs = SMART_APP_CONTROL_TIMEOUT_MS } = options;

  if (platform !== "win32") return Promise.resolve("unknown");

  return new Promise((resolve) => {
    let done = false;
    const finish = (state: SmartAppControlState): void => {
      if (done) return;

      done = true;
      clearTimeout(timer);
      resolve(state);
    };
    // `execFile`'s own timeout kills `reg`; this one answers even if its callback never comes.
    const timer = setTimeout(() => finish("unknown"), timeoutMs);

    timer.unref?.();

    try {
      execFile(
        "reg",
        ["query", SMART_APP_CONTROL_KEY, "/v", SMART_APP_CONTROL_VALUE],
        { timeout: timeoutMs, windowsHide: true },
        (error, stdout) => finish(error ? "unknown" : parseSmartAppControlState(String(stdout))),
      );
    } catch {
      finish("unknown");
    }
  });
}
