/**
 * The settings phase's native-component banners (#1373, #1694): one `error`
 * banner per failed load, worded by its cause.
 *
 * The cause comes from the diagnosis `initCore` started, which may still be
 * reading Smart App Control's state when the settings phase runs, so the
 * banners are read lazily: none until it settles, then fixed for the run.
 * Two writers set them:
 *
 * - the global-settings listener, on every settings arrival, since
 *   `_warnings` is run-scoped and every producer re-asserts within the run;
 * - {@link NativeAddonWarnings.setOnSettle}, once, when the diagnosis settles,
 *   so the banner does not wait for the next arrival.
 *
 * Both go through {@link raiseNativeAddonWarnings}: one block can fail several
 * components, and a write per banner would each be a full persist and fan-out.
 * It skips records already set, so the two never write twice.
 *
 * The settle write may land before the settings store is ready. That is safe:
 * `updateGlobalSettings` records a write made before ready as an early write,
 * which `becomeReady()` applies over the loaded settings AFTER stripping their
 * run-scoped keys, so this run's banner survives the load, as the
 * settings-file-rejection banner's does (`global-settings.md`). And the settle
 * comes from a promise, so it runs after `startPlugin` has returned, with every
 * phase — `initGlobalSettings` included — already run.
 */
import type { PiWarning } from "@iracedeck/app-constants";
import type { ILogger } from "@iracedeck/logger";
import { reconcileWarnings } from "@iracedeck/settings";

import { evaluateNativeAddonWarnings, type NativeAddonStatuses, type NativeLoadCauses } from "../../native-addons.js";
import { type NativeLoadDiagnosis, whenNativeLoadDiagnosed } from "../../native-load-cause.js";
import type { SimNativeAddon } from "../../product.js";

/**
 * Raise the banners in one write, whatever their number. Set-only: the scope is
 * the ids being raised, so a component that loaded clears nothing.
 */
export function raiseNativeAddonWarnings(warnings: readonly PiWarning[]): void {
  if (warnings.length === 0) return;

  reconcileWarnings(
    warnings.map(({ id }) => id),
    warnings,
  );
}

export interface NativeAddonWarnings {
  /** The banners for the failed loads: none while the diagnosis is out, none when nothing failed. */
  current(): readonly PiWarning[];
  /** Set the banners once the diagnosis settles. Call once; a failure is logged, never thrown. */
  setOnSettle(): void;
}

export interface NativeAddonWarningsDeps {
  /** The sim's add-on: its banner's ID and words. */
  readonly sim: SimNativeAddon;
  readonly statuses: NativeAddonStatuses;
  readonly diagnosis: NativeLoadDiagnosis;
  /** Called only when setting the banners threw, so a healthy start makes no logger. */
  readonly createLogger: () => ILogger;
}

/** Building it has no side effects. */
export function createNativeAddonWarnings({
  sim,
  statuses,
  diagnosis,
  createLogger,
}: NativeAddonWarningsDeps): NativeAddonWarnings {
  // The causes are fixed once settled, so the records are computed once.
  let memo: readonly PiWarning[] | undefined;
  const evaluate = (causes: NativeLoadCauses): readonly PiWarning[] =>
    (memo ??= evaluateNativeAddonWarnings(sim, statuses, causes));

  return {
    current() {
      const causes = diagnosis.causes;

      return causes === undefined ? [] : evaluate(causes);
    },
    setOnSettle() {
      whenNativeLoadDiagnosed(
        diagnosis,
        (causes) => {
          raiseNativeAddonWarnings(evaluate(causes));
        },
        (err) => createLogger().error(`Could not raise the native components' banners: ${err}`),
      );
    },
  };
}
