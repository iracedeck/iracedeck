/**
 * A manual-test switch for #1694: `IRACEDECK_SIMULATE_NATIVE_BLOCK` makes the
 * named native components read as blocked by Windows application control, so
 * the "Windows blocked" log lines, banners and snapshot causes can be seen
 * without a real block.
 *
 * - **Pre-release builds only.** It is honoured only when the plugin's own
 *   version has a pre-release part (`3.11.0-dev.0`, `3.11.0-rc.1`). In a release
 *   version it is ignored completely: nothing is simulated and nothing is
 *   logged, so no released build reacts to an environment variable a user may
 *   have left set (the rule #1814 applied to its own dev switch).
 * - **The value** is a comma-separated list of the sim's own name (`SimNativeAddon.key`),
 *   `audio` and `rasterizer`; case and whitespace are ignored, and so are unknown tokens.
 * - **What it does.** Each named component's status is replaced, after the real
 *   one was read, by a `load-failed` whose error is the 4551 sentence marked
 *   `[simulated]`, so the text classifier decides `application-control` with
 *   no registry read. A component that really failed is never replaced: its
 *   own error is the only record of why. The real addon still loaded, so keys keep working; a
 *   simulated rasterizer does turn PNG rasterization off, since `initInput`
 *   skips it, which is what a real block does. A `disabled` rasterizer (a build
 *   without PNG rasterization) is left alone: there is nothing to block.
 *
 * Pure: the statuses, the variable's value and the version come in, and the
 * statuses to use come out, with what was simulated. `initCore` writes the
 * warn line that marks such a run and the snapshot marks each simulated failure,
 * so neither is mistaken for a real block.
 */
import type { NativeAddon, NativeAddonStatuses } from "./native-addons.js";

/** The environment variable's name. */
export const SIMULATE_NATIVE_BLOCK_ENV = "IRACEDECK_SIMULATE_NATIVE_BLOCK";

/** The error a simulated component reports: the 4551 sentence the classifier matches, marked as simulated. */
export const SIMULATED_BLOCK_ERROR = "[simulated] An Application Control policy has blocked this file.";

/** What each component goes by in the switch and its log line: `nativeAddonNames`. */
type NativeAddonNames = Readonly<Record<NativeAddon, string>>;

/** The components the switch can name, in the order the log lists them. */
const COMPONENTS: readonly NativeAddon[] = ["sim", "audio", "rasterizer"];

export interface SimulatedNativeBlock {
  /** The statuses to use: the real ones, with each simulated component's replaced. */
  readonly statuses: NativeAddonStatuses;
  /** The components simulated, in order; empty when the switch is unset, empty, ignored or names nothing. */
  readonly simulated: readonly NativeAddon[];
}

/** A semver version with a pre-release part. Build metadata (`+…`) follows it and never counts, so a `-` in one is no pre-release. */
const PRE_RELEASE_VERSION = /^[0-9]+[.][0-9]+[.][0-9]+-[0-9A-Za-z]/;

/** Whether a version is a pre-release (`3.11.0-dev.0`, `3.11.0-rc.1`). Anything malformed is not. */
export function isPreReleaseVersion(version: string): boolean {
  // `typeof`: a version that is not a string (a missing config) is never a pre-release.
  return typeof version === "string" && PRE_RELEASE_VERSION.test(version);
}

/** Whether a status is this switch's, so nothing that records it can pass it off as a real block. */
export function isSimulatedBlock(status: NativeAddonStatuses[NativeAddon]): boolean {
  return status.kind === "load-failed" && status.error === SIMULATED_BLOCK_ERROR;
}

/** The known components a switch value names, in order, each once. */
function namedComponents(names: NativeAddonNames, value: string): NativeAddon[] {
  const tokens = new Set(value.split(",").map((token) => token.trim().toLowerCase()));

  return COMPONENTS.filter((component) => tokens.has(names[component]));
}

/**
 * Apply the switch. Returns `statuses` unchanged, with nothing simulated, when
 * `envValue` is unset or empty, when `pluginVersion` is a release, or when it
 * names no known component that loaded.
 */
export function applySimulatedNativeBlock(
  names: NativeAddonNames,
  statuses: NativeAddonStatuses,
  envValue: string | undefined,
  pluginVersion: string,
): SimulatedNativeBlock {
  if (envValue === undefined || envValue.trim() === "" || !isPreReleaseVersion(pluginVersion)) {
    return { statuses, simulated: [] };
  }

  const simulated = namedComponents(names, envValue).filter((component) => {
    const { kind } = statuses[component];

    return kind !== "disabled" && kind !== "load-failed";
  });

  if (simulated.length === 0) return { statuses, simulated };

  const replaced: Record<NativeAddon, NativeAddonStatuses[NativeAddon]> = { ...statuses };

  for (const component of simulated) replaced[component] = { kind: "load-failed", error: SIMULATED_BLOCK_ERROR };

  return { statuses: replaced as NativeAddonStatuses, simulated };
}

/** The warn line that marks a run with a simulated block, naming the components and the variable. */
export function simulatedNativeBlockLine(names: NativeAddonNames, simulated: readonly NativeAddon[]): string {
  return `${SIMULATE_NATIVE_BLOCK_ENV} is set in this pre-release build: simulating a Windows application control block of ${simulated.map((component) => names[component]).join(", ")}; only the lines below marked [simulated] are not real`;
}
