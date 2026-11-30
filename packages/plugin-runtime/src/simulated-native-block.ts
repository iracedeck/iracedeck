/**
 * A manual-test switch for #1694: `IRACEDECK_SIMULATE_NATIVE_BLOCK` makes the
 * named native components read as blocked by Windows application control, so
 * the "Windows blocked" log lines, banners and snapshot causes can be seen
 * without a real block.
 *
 * - **Pre-release builds only.** It is honoured only when the plugin's own
 *   version has a `-` suffix (`3.11.0-dev.0`, `3.11.0-rc.1`). In a release
 *   version it is ignored completely: nothing is simulated and nothing is
 *   logged, so no released build reacts to an environment variable a user may
 *   have left set (the rule #1814 applied to its own dev switch).
 * - **The value** is a comma-separated list of `iracing`, `audio` and
 *   `rasterizer`; case and whitespace are ignored, and so are unknown tokens.
 * - **What it does.** Each named component's status is replaced, after the real
 *   one was read, by a `load-failed` whose error is the 4551 sentence marked
 *   `[simulated]`, so the text classifier decides `application-control` with
 *   no registry read. The real addon still loaded, so keys keep working; a
 *   simulated rasterizer does turn PNG rasterization off, since `initInput`
 *   skips it, which is what a real block does. A `disabled` rasterizer (a build
 *   without PNG rasterization) is left alone: there is nothing to block.
 *
 * Pure: the statuses, the variable's value and the version come in, and the
 * statuses to use come out, with what was simulated. `initCore` writes the
 * warn line that marks such a run, so its log is never mistaken for a real block.
 */
import type { NativeAddon, NativeAddonStatuses } from "./native-addons.js";

/** The environment variable's name. */
export const SIMULATE_NATIVE_BLOCK_ENV = "IRACEDECK_SIMULATE_NATIVE_BLOCK";

/** The error a simulated component reports: the 4551 sentence the classifier matches, marked as simulated. */
export const SIMULATED_BLOCK_ERROR = "[simulated] An Application Control policy has blocked this file.";

/** The components the switch can name, in the order the log lists them. */
const COMPONENTS: readonly NativeAddon[] = ["iracing", "audio", "rasterizer"];

export interface SimulatedNativeBlock {
  /** The statuses to use: the real ones, with each simulated component's replaced. */
  readonly statuses: NativeAddonStatuses;
  /** The components simulated, in order; empty when the switch is unset, empty, ignored or names nothing. */
  readonly simulated: readonly NativeAddon[];
}

/** Whether a version is a pre-release: a `-` suffix (`-dev.0`, `-rc.1`), the semver mark of one. */
export function isPreReleaseVersion(version: string): boolean {
  // `typeof`: a version that is not a string (a missing config) is never a pre-release.
  return typeof version === "string" && version.includes("-");
}

/** The known components a switch value names, in order, each once. */
function namedComponents(value: string): NativeAddon[] {
  const tokens = new Set(value.split(",").map((token) => token.trim().toLowerCase()));

  return COMPONENTS.filter((component) => tokens.has(component));
}

/**
 * Apply the switch. Returns `statuses` unchanged, with nothing simulated, when
 * `envValue` is unset or empty, when `pluginVersion` is a release, or when it
 * names no known component.
 */
export function applySimulatedNativeBlock(
  statuses: NativeAddonStatuses,
  envValue: string | undefined,
  pluginVersion: string,
): SimulatedNativeBlock {
  if (envValue === undefined || envValue.trim() === "" || !isPreReleaseVersion(pluginVersion)) {
    return { statuses, simulated: [] };
  }

  const simulated = namedComponents(envValue).filter((component) => statuses[component].kind !== "disabled");

  if (simulated.length === 0) return { statuses, simulated };

  const replaced: Record<NativeAddon, NativeAddonStatuses[NativeAddon]> = { ...statuses };

  for (const component of simulated) replaced[component] = { kind: "load-failed", error: SIMULATED_BLOCK_ERROR };

  return { statuses: replaced as NativeAddonStatuses, simulated };
}

/** The warn line that marks a run with a simulated block, naming the components and the variable. */
export function simulatedNativeBlockLine(simulated: readonly NativeAddon[]): string {
  return `${SIMULATE_NATIVE_BLOCK_ENV} is set in this pre-release build: simulating a Windows application control block of ${simulated.join(", ")}; the load failures below are simulated, not real`;
}
