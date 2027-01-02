/**
 * What the plugin says when a native addon failed to load (#1373), and why
 * (#1694).
 *
 * Both native packages report how their `.node` loaded (`getNativeLoadStatus()`)
 * and `@iracedeck/rasterizer` how resvg did (`getResvgLoadStatus()`); `initCore`
 * reads the three into `Core.nativeAddons` and diagnoses each failure's cause
 * (`native-load-cause.ts`). This module turns the statuses and the causes into
 * everything the plugin says about them, and touches nothing: the log lines
 * `initCore` writes at once (with the causes the text decided) and the
 * follow-up it writes when the registry read finds a block, the Property Inspector banners
 * the settings phase sets, and the snapshot's view.
 *
 * Only `load-failed` says anything. A `native`, `mock` or `disabled` status
 * logs nothing new, raises no banner and clears none: nothing else writes
 * these ids, and the condition is fixed for the run.
 *
 * Every user-facing string lives in the words and templates below, the sim's own
 * words in its `SimNativeAddon`, so a wording change
 * is a one-line edit. The `other` cause keeps #1373's banner and log line
 * byte for byte; the `application-control` cause (Windows Smart App Control or
 * an application control policy refused the file) says that a reinstall will
 * not help, which is #1373's remedy and the wrong one here.
 *
 * Decision records: `docs/superpowers/specs/2026-10-20-issue-1373-native-load-failure.md`,
 * `docs/superpowers/specs/2026-11-22-issue-1694-application-control-blocked-addon.md`.
 */
import type { PiWarning } from "@iracedeck/app-constants";
import type { NativeLoadStatus as AudioNativeLoadStatus } from "@iracedeck/audio-native";
import type { ResvgLoadStatus } from "@iracedeck/rasterizer";
import type { NativeAddonEntry, NativeAddonKind } from "@iracedeck/usage-report";

import type { NativeLoadFailureCause } from "./native-load-cause.js";
import type { NativeLoadStatus, SimNativeAddon } from "./product.js";
import { isSimulatedBlock } from "./simulated-native-block.js";

/** The rasterizer's status: resvg's load, or `disabled` when the build's `pngRasterization` flag is off and resvg is never tried. */
export type RasterizerLoadStatus = ResvgLoadStatus | { readonly kind: "disabled" };

/**
 * The three native components' load statuses, as `initCore` read them at
 * startup. `sim` is the sim's own add-on, which outside this package goes by
 * its own name ({@link nativeAddonNames}).
 */
export interface NativeAddonStatuses {
  readonly sim: NativeLoadStatus;
  readonly audio: AudioNativeLoadStatus;
  readonly rasterizer: RasterizerLoadStatus;
}

export type NativeAddon = keyof NativeAddonStatuses;

/** The cause of each failed load, once diagnosed. An addon that did not fail has no entry. */
export type NativeLoadCauses = Readonly<Partial<Record<NativeAddon, NativeLoadFailureCause>>>;

/** The `_warnings` id of each component's banner. */
export function nativeAddonWarningIds(sim: Pick<SimNativeAddon, "warningId">): Readonly<Record<NativeAddon, string>> {
  return { sim: sim.warningId, audio: "native-addon-audio", rasterizer: "native-addon-rasterizer" };
}

/** What each component is called in the snapshot, the usage report and the test switch. */
export function nativeAddonNames(sim: Pick<SimNativeAddon, "key">): Readonly<Record<NativeAddon, string>> {
  return { sim: sim.key, audio: "audio", rasterizer: "rasterizer" };
}

/** Listed in this order everywhere: the log, the banners, the snapshot. */
const NATIVE_ADDONS: readonly NativeAddon[] = ["sim", "audio", "rasterizer"];

/** The words the log and the banner use for a component. */
interface AddonWords {
  /** The log line's subject, which names the file a support log needs. */
  readonly logSubject: string;
  readonly logConsequence: string;
  readonly component: string;
  readonly bannerConsequence: string;
}

/**
 * The log line reads `<subject> failed to load[<cause>]; <consequence>: <error>`.
 * The sim's words come with the sim.
 */
const AUDIO_WORDS: AddonWords = {
  logSubject: "Audio native addon (audio_native.node)",
  logConsequence: "the Race Engineer and the radar will be silent",
  component: "audio component",
  bannerConsequence: "the Race Engineer and the radar are silent",
};

/** A product without a Race Engineer plays nothing but the deck's own sounds. */
const AUDIO_WORDS_WITHOUT_RACE_ENGINEER: AddonWords = {
  ...AUDIO_WORDS,
  logConsequence: "button sounds will be silent",
  bannerConsequence: "button sounds are silent",
};

const RASTERIZER_WORDS: AddonWords = {
  logSubject: "PNG rasterizer (resvg)",
  logConsequence: "PNG rasterization is off and keys are sent as SVG",
  component: "icon renderer",
  bannerConsequence: "key icons are drawn by your deck software instead and some may look different",
};

/** What the words depend on in the product: its sim's add-on, and whether it has a Race Engineer to fall silent. */
export interface AddonWording {
  readonly sim: SimNativeAddon;
  readonly hasRaceEngineer: boolean;
}

function wordsOf({ sim, hasRaceEngineer }: AddonWording, addon: NativeAddon): AddonWords {
  switch (addon) {
    case "sim":
      return sim;
    case "audio":
      return hasRaceEngineer ? AUDIO_WORDS : AUDIO_WORDS_WITHOUT_RACE_ENGINEER;
    case "rasterizer":
      return RASTERIZER_WORDS;
  }
}

/** What the line says after "failed to load", per cause; `other` adds nothing, so #1373's line is unchanged. */
const LOG_CAUSE: Readonly<Record<NativeLoadFailureCause, string>> = {
  "application-control": " (blocked by Windows application control)",
  other: "",
};

/**
 * The addons fail loudly, since the plugin cannot do its job without them; the
 * rasterizer has a fallback (keys go as SVG), so its line is a warning.
 */
const LOG_LEVEL: Readonly<Record<NativeAddon, "error" | "warn">> = {
  sim: "error",
  audio: "error",
  rasterizer: "warn",
};

/**
 * #1373's banners, for a load that failed for any reason but application
 * control. Each says what does not work and the two remedies a user can act
 * on, and points at the log for the rest. No file path: it would sit under the
 * Windows profile, and the log line carries it.
 */
const REMEDY =
  "Reinstall the plugin and check that your antivirus has not quarantined it. The plugin log has the details.";

/** The rasterizer has none: the keys still draw, as SVG, and the warn line says why. */
function otherBanner(addon: NativeAddon, { component, bannerConsequence }: AddonWords): string | null {
  return addon === "rasterizer"
    ? null
    : `iRaceDeck could not load its ${component}, so ${bannerConsequence}. ${REMEDY}`;
}

/**
 * The banners for a file Windows refused (#1694). A reinstall puts back the
 * same refused file, so they say so and send the user to the Troubleshooting
 * page instead. No path, as #1373 decided. The rasterizer's is worth one
 * although the keys still draw: Windows blocking one file says it may block
 * others too.
 */
const APPLICATION_CONTROL_TAIL =
  "Reinstalling will not help. The Troubleshooting page on iracedeck.com explains what to do.";

function applicationControlBanner({ component, bannerConsequence }: AddonWords): string {
  return `Windows blocked iRaceDeck's ${component} (Smart App Control or an application control policy), so ${bannerConsequence}. ${APPLICATION_CONTROL_TAIL}`;
}

/** A failed load: which component, and the error it threw. */
export interface NativeLoadFailure {
  readonly addon: NativeAddon;
  readonly error: string;
}

/** The failed components, in order, with their error messages. */
export function failedNativeAddons(statuses: NativeAddonStatuses): NativeLoadFailure[] {
  return NATIVE_ADDONS.flatMap((addon) => {
    const status = statuses[addon];

    return status.kind === "load-failed" ? [{ addon, error: status.error }] : [];
  });
}

/**
 * The follow-up line for a failure whose text did not decide its cause and
 * which the Smart App Control read then found blocked (#1694). Its first line
 * was written at once, in #1373's `other` wording, so a log cut short still has
 * it; this one corrects the remedy once the read settles.
 */
const LOG_FOLLOW_UP_BLOCKED =
  "Windows application control blocked it (Smart App Control is on); reinstalling will not help";

/** A failure's cause, `other` when the diagnosis has none for it (it never leaves one out). */
function causeOf(causes: NativeLoadCauses, addon: NativeAddon): NativeLoadFailureCause {
  return causes[addon] ?? "other";
}

/** One log line, with the level it is written at. */
export interface NativeLoadLogLine {
  readonly level: "error" | "warn";
  readonly message: string;
}

/**
 * One line per failed component, naming it, its cause when that is application
 * control, and carrying the load error: `error` for the addons, `warn` for the
 * rasterizer. Empty when none failed. A component with no entry in `causes`
 * reads as `other`, which is how `initCore` writes a failure whose cause is
 * still being read: #1373's line, at once.
 */
export function nativeLoadLogLines(
  wording: AddonWording,
  statuses: NativeAddonStatuses,
  causes: NativeLoadCauses,
): NativeLoadLogLine[] {
  return failedNativeAddons(statuses).map(({ addon, error }) => {
    const { logSubject, logConsequence } = wordsOf(wording, addon);

    return {
      level: LOG_LEVEL[addon],
      message: `${logSubject} failed to load${LOG_CAUSE[causeOf(causes, addon)]}; ${logConsequence}: ${error}`,
    };
  });
}

/**
 * One follow-up line per failure the text left undecided (no entry in
 * `textCauses`) and the settled `causes` found `application-control`, at that
 * component's level. A failure the text decided, or one that settled `other`,
 * gets none: its first line already said everything.
 */
export function nativeLoadFollowUpLines(
  wording: AddonWording,
  statuses: NativeAddonStatuses,
  textCauses: NativeLoadCauses,
  causes: NativeLoadCauses,
): NativeLoadLogLine[] {
  return failedNativeAddons(statuses).flatMap(({ addon }) =>
    textCauses[addon] === undefined && causes[addon] === "application-control"
      ? [{ level: LOG_LEVEL[addon], message: `${wordsOf(wording, addon).logSubject}: ${LOG_FOLLOW_UP_BLOCKED}` }]
      : [],
  );
}

/**
 * One `error`-level banner per failed component that has one, under its own
 * id: the application-control text for that cause, #1373's otherwise. The
 * rasterizer has a banner for application control only. Empty when none failed.
 */
export function evaluateNativeAddonWarnings(
  wording: AddonWording,
  statuses: NativeAddonStatuses,
  causes: NativeLoadCauses,
): PiWarning[] {
  const ids = nativeAddonWarningIds(wording.sim);

  return failedNativeAddons(statuses).flatMap(({ addon }) => {
    const words = wordsOf(wording, addon);
    const message =
      causeOf(causes, addon) === "application-control" ? applicationControlBanner(words) : otherBanner(addon, words);

    return message === null ? [] : [{ id: ids[addon], level: "error" as const, message }];
  });
}

/**
 * A load status as the Telemetry Snapshot records it: the kind, a mock's
 * reason, and a failed load's cause — `pending` while the diagnosis is out —
 * with `simulated` when the manual-test switch made it up.
 */
export type NativeAddonSnapshot =
  | { kind: "native" }
  | { kind: "mock"; reason: "platform" | "forced" }
  | { kind: "disabled" }
  | { kind: "load-failed"; cause: NativeLoadFailureCause | "pending"; simulated?: true };

/**
 * The statuses for the snapshot's `environment` section. A failed load keeps
 * its kind and its cause, a fixed enum, but never its error text: that names
 * the `.node` path, and that section never holds a path.
 *
 * @param causes - The diagnosed causes, or `undefined` while the diagnosis is out.
 */
export function snapshotNativeAddons(
  sim: Pick<SimNativeAddon, "key">,
  statuses: NativeAddonStatuses,
  causes: NativeLoadCauses | undefined,
): Record<string, NativeAddonSnapshot> {
  const view = (addon: NativeAddon): NativeAddonSnapshot => {
    const status = statuses[addon];

    switch (status.kind) {
      case "mock":
        return { kind: "mock", reason: status.reason };
      case "load-failed":
        return {
          kind: "load-failed",
          cause: causes === undefined ? "pending" : causeOf(causes, addon),
          ...(isSimulatedBlock(status) ? { simulated: true as const } : {}),
        };
      default:
        return { kind: status.kind };
    }
  };

  const names = nativeAddonNames(sim);

  return Object.fromEntries(NATIVE_ADDONS.map((addon) => [names[addon], view(addon)]));
}

/**
 * The components whose status `IRACEDECK_SIMULATE_NATIVE_BLOCK` made up, in
 * order. Their real status is gone, so usage data (#1814) leaves them out
 * rather than report a block or a failure that did not happen.
 */
export function simulatedNativeAddons(statuses: NativeAddonStatuses): NativeAddon[] {
  return NATIVE_ADDONS.filter((addon) => isSimulatedBlock(statuses[addon]));
}

/**
 * The statuses as the usage data install report carries them (#1814): each
 * component under its name with its kind only, a failed load diagnosed as
 * application control (#1694) reading `blocked`. A failure whose cause is
 * still being diagnosed (`causes` undefined) reads `load-failed`, so this is
 * read at seal, long after the diagnosis settled. Never the mock's reason or a
 * failed load's error, which names the `.node` path under the Windows profile.
 * A simulated block is left out ({@link simulatedNativeAddons}).
 */
export function usageNativeAddons(
  sim: Pick<SimNativeAddon, "key">,
  statuses: NativeAddonStatuses,
  causes: NativeLoadCauses | undefined,
): NativeAddonEntry[] {
  const names = nativeAddonNames(sim);

  return NATIVE_ADDONS.filter((addon) => !isSimulatedBlock(statuses[addon])).map((addon) => ({
    addon: names[addon],
    kind: usageAddonKind(statuses[addon].kind, causes?.[addon]),
  }));
}

function usageAddonKind(
  kind: NativeAddonStatuses[NativeAddon]["kind"],
  cause: NativeLoadFailureCause | undefined,
): NativeAddonKind {
  return kind === "load-failed" && cause === "application-control" ? "blocked" : kind;
}
