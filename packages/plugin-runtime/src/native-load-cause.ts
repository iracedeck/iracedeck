/**
 * Why a native component failed to load (#1694): Windows application control,
 * or anything else.
 *
 * Windows Code Integrity refuses an unsigned file with no reputation when
 * Smart App Control (Windows 11) enforces, or when an organisation's App
 * Control policy says so; the user did nothing, and a reinstall puts back the
 * same refused file. That case needs its own words (`native-addons.ts`), so
 * every `load-failed` status is classified:
 *
 * - **The error text first.** Node's `process.dlopen` error is libuv's
 *   formatting of the Win32 error, which libuv asks for in US English first
 *   (`uv__dlerror` in `src/win/dl.c`), falling back to the system language
 *   only when the English text is missing, and to `error: <code>` when both
 *   are. `ERROR_SYSTEM_INTEGRITY_POLICY_VIOLATION` (4551) reads "An
 *   Application Control policy has blocked this file." (Windows 10: "Your
 *   organization used Device Guard to block this app.") — any of these is
 *   `application-control`. A text it can read as another failure — one of
 *   Node's own messages, the English text of another usual DLL-load error, a
 *   bare code other than 4551 — is `other`, whatever the state below.
 * - **Then Smart App Control's state**, for a message the text did not decide
 *   (in practice a localized one):
 *   `enforcing` makes it `application-control`; anything else, unknown
 *   included, is `other`. An organisation's policy with a localized message
 *   stays `other`: #1373's banner still points at the log, which names the
 *   reason in the user's language.
 *
 * The state is read only when a failed load's text did not match, so a
 * healthy start spawns nothing. The diagnosis never delays startup: `initCore`
 * starts it and returns, and the log lines and banners follow once it settles,
 * within the reader's timeout.
 */
import { failedNativeAddons, type NativeAddonStatuses, type NativeLoadCauses } from "./native-addons.js";
import type { SmartAppControlState } from "./smart-app-control.js";

export type NativeLoadFailureCause = "application-control" | "other";

/**
 * The English texts of Win32 error 4551 — Windows 11's, and the Device Guard
 * wording Windows 10 formats for the same code (FormatMessage reads the running
 * system's message table) — and libuv's fallback when no text could be formatted.
 */
const APPLICATION_CONTROL_MESSAGES: readonly RegExp[] = [
  /An Application Control policy has blocked this file/i,
  /used Device Guard to block this app/i,
];
const APPLICATION_CONTROL_CODE = /\berror: 4551\b/;

/**
 * Texts that say the failure is something other than a policy block. The
 * Smart App Control backstop exists for a message the classifier cannot read —
 * a localized Win32 text — so a text it can read as another failure never
 * reaches it, and keeps #1373's "reinstall" banner:
 *
 * - Node's own messages, always English: the file is missing, or built for
 *   another Node.
 * - The English Win32 texts of the other usual DLL-load failures (126 a missing
 *   dependency such as the VC++ runtime, 127, 193, 216, 1114, 5). libuv asked
 *   for English first, so an English text proves a 4551 would have been
 *   English too.
 * - libuv's bare-code fallback for any code but 4551.
 */
const OTHER_FAILURE_MESSAGES: readonly RegExp[] = [
  /^Cannot find module\b/,
  /was compiled against a different Node\.js version/,
  /Module did not self-register/,
  /The specified module could not be found/i,
  /The specified procedure could not be found/i,
  /is not a valid Win32 application/i,
  /is not compatible with the version of Windows/i,
  /A dynamic link library \(DLL\) initialization routine failed/i,
  /Access is denied/i,
];
const OTHER_FAILURE_CODE = /\berror: (?!4551\b)\d+\b/;

/** Whether a load error's text names an application control block, in an English text or as the bare code. */
export function namesApplicationControl(error: string): boolean {
  return APPLICATION_CONTROL_MESSAGES.some((re) => re.test(error)) || APPLICATION_CONTROL_CODE.test(error);
}

/** Whether a load error's text names a failure other than a policy block. */
function namesOtherFailure(error: string): boolean {
  return OTHER_FAILURE_MESSAGES.some((re) => re.test(error)) || OTHER_FAILURE_CODE.test(error);
}

/** Whether the text alone decides the cause, so Smart App Control's state is not needed. */
function decidedByText(error: string): boolean {
  return namesApplicationControl(error) || namesOtherFailure(error);
}

/**
 * The cause of one failed load. `smartAppControl` is consulted only when the
 * text does not decide it; pass `undefined` when it was not read.
 */
export function classifyNativeLoadFailure(
  error: string,
  smartAppControl: SmartAppControlState | undefined,
): NativeLoadFailureCause {
  if (namesApplicationControl(error)) return "application-control";

  if (namesOtherFailure(error)) return "other";

  return smartAppControl === "enforcing" ? "application-control" : "other";
}

/**
 * The diagnosis of one start's load failures: the causes once known, and a
 * promise of them. Fixed for the run once settled.
 */
export interface NativeLoadDiagnosis {
  /**
   * The cause of each failed load once settled, `undefined` while the Smart
   * App Control read is out. `{}` when nothing failed.
   */
  readonly causes: NativeLoadCauses | undefined;
  /** Resolves with {@link causes} once settled. Never rejects. */
  readonly settled: Promise<NativeLoadCauses>;
}

/** Already settled: nothing to read, or every failure decided by its text. */
function settledWith(causes: NativeLoadCauses): NativeLoadDiagnosis {
  return { causes, settled: Promise.resolve(causes) };
}

/**
 * Diagnose the failed loads among `statuses`. Settles at once when nothing
 * failed or every failure's text names application control, and never calls
 * `readSmartAppControl` then. Otherwise it reads the state once and settles
 * when the read answers; a read that throws or rejects counts as `unknown`,
 * so the diagnosis never rejects. The read must be bounded on its own
 * (`readSmartAppControlState` is).
 */
export function diagnoseNativeLoadFailures(
  statuses: NativeAddonStatuses,
  readSmartAppControl: () => Promise<SmartAppControlState>,
): NativeLoadDiagnosis {
  const failures = failedNativeAddons(statuses);
  const classifyAll = (state: SmartAppControlState | undefined): NativeLoadCauses =>
    Object.fromEntries(failures.map(({ addon, error }) => [addon, classifyNativeLoadFailure(error, state)]));

  if (failures.every(({ error }) => decidedByText(error))) return settledWith(classifyAll(undefined));

  let causes: NativeLoadCauses | undefined;
  const settled = Promise.resolve()
    .then(readSmartAppControl)
    .catch((): SmartAppControlState => "unknown")
    .then((state) => {
      causes = classifyAll(state);

      return causes;
    });

  return {
    get causes() {
      return causes;
    },
    settled,
  };
}

/**
 * Run `onSettled` with the causes once `diagnosis` settles, from a later
 * microtask whatever the diagnosis. A throw from `onSettled` goes to
 * `onError`, and a throw from that is dropped, so no rejection escapes: an
 * unhandled one would end the plugin's process.
 */
export function whenNativeLoadDiagnosed(
  diagnosis: NativeLoadDiagnosis,
  onSettled: (causes: NativeLoadCauses) => void,
  onError: (err: unknown) => void,
): void {
  diagnosis.settled.then(onSettled).catch((err: unknown) => {
    try {
      onError(err);
    } catch {
      // Nothing is left to report it with.
    }
  });
}
