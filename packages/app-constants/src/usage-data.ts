/**
 * Opt-in usage data (issue #1814).
 *
 * The consent keys and the Privacy pane's id, shared by the settings schema,
 * the plugin's usage-data client and the settings window's page, which must
 * all name the same values. Spec:
 * `docs/superpowers/specs/2026-11-28-issue-1814-usage-data.md` §6.1.
 *
 * The keys are persisted contracts: a key never changes once shipped.
 */

/** The global setting that turns usage data on (boolean, default off). A schema field. */
export const USAGE_DATA_ENABLED_KEY = "usageDataEnabled";

/**
 * Durable passthrough key: the plugin version at which the user was asked
 * about usage data. A version, never `true` (the `_firstRunVersion` rule,
 * #1047, #1061). Stamped by the plugin, never by the settings page; never
 * run-scoped, never kept by the diagnostics snapshot.
 */
export const USAGE_DATA_ASKED_VERSION_KEY = "_usageDataAskedVersion";

/**
 * Durable passthrough key: the consent scope (`USAGE_DATA_SCOPE`) the user
 * said yes under. A build whose scope is higher treats the stored consent as
 * not given; a new field within the kinds of data the yes covers raises
 * nothing (#1980). Never run-scoped, never kept by the diagnostics snapshot.
 */
export const USAGE_DATA_CONSENT_SCOPE_KEY = "_usageDataConsentScope";

/**
 * Durable passthrough key: usage data was switched off while the usage file
 * could not be read, so the opt-out is still to be applied to what it holds
 * (`true`; removed once the usage file with it applied is on disk). Never
 * run-scoped, never kept by the diagnostics snapshot.
 */
export const USAGE_DATA_OPT_OUT_PENDING_KEY = "_usageDataOptOutPending";

/** The settings-window pane that shows the privacy notice. */
export const PRIVACY_PANE = "privacy";

/**
 * The settings window's `sendToPlugin` commands for usage data (spec §6.5).
 * The page and the plugin's command handler both name them from here, so a
 * rename cannot leave one side sending what the other no longer routes.
 *
 * - `askShown`: the one-time ask card rendered (§6.3); the plugin stamps the
 *   asked marker. Sent again on "No thanks", which is idempotent.
 * - `reset`: Reset my ID (§5.7).
 * - `erase`: Delete my data (§5.7).
 *
 * None carries anything but its event name: what each does is the plugin's.
 */
export const USAGE_DATA_COMMANDS = Object.freeze({
  askShown: "usageDataAskShown",
  reset: "usageDataReset",
  erase: "usageDataErase",
} as const);

/**
 * Where the settings window's loopback server answers the usage-data preview
 * (spec §6.2, §6.5): `GET` with no parameters, behind the same request guard
 * as every other route. Same-origin for the window, so the page fetches it
 * directly.
 */
export const USAGE_PREVIEW_PATH = "/usage/preview";

/**
 * What the usage-data client is doing, as the Usage data card words it:
 *
 * - `off`: sharing is off; nothing is counted, queued or sent, except a
 *   pending Delete my data request (see `erasePending`).
 * - `collecting`: sharing is on and sending normally.
 * - `paused`: sharing is on, but iracedeck.com answered with its off switch,
 *   so nothing is collected or sent until the next update (§5.6), except a
 *   pending Delete my data request (see `erasePending`).
 */
export type UsageDataState = "off" | "collecting" | "paused";

/**
 * Something added to the collected data after usage data shipped, as the
 * Usage data card tells it (#1980): the release that added it and one plain
 * sentence. Told, never asked: it is within what the user said yes to.
 */
export interface UsageDataAdditionNotice {
  readonly version: string;
  readonly text: string;
}

/** The status line of the Usage data card (§6.2). */
export interface UsageDataStatus {
  readonly state: UsageDataState;
  /**
   * The UTC date (`YYYY-MM-DD`) of the last request iracedeck.com accepted,
   * or `null` when nothing has been sent from this computer yet.
   */
  readonly lastSentDate: string | null;
  /**
   * A Delete my data request is queued and has not been accepted yet; it is
   * sent at every send opportunity, whether or not sharing is on (§5.7).
   */
  readonly erasePending: boolean;
  /**
   * There is an install ID to act on, current or retired: the card offers
   * Delete my data only then (§6.2).
   */
  readonly hasId: boolean;
  /**
   * Reset my ID could not be written to disk yet (#1917): it is retried, but
   * iRaceDeck stopping before that brings the old ID back.
   */
  readonly resetUnsaved: boolean;
  /**
   * What was added since the user last said yes (#1980), newest first; empty
   * when nothing was, and while the toggle is off.
   */
  readonly additions: readonly UsageDataAdditionNotice[];
}

/**
 * The answer of `GET /usage/preview` (spec §6.2): everything "See exactly
 * what's sent" shows, exactly as the client holds it.
 *
 * The report bodies are `unknown` on purpose: the page pretty-prints them as
 * JSON and never interprets a field, so this contract does not restate the
 * report schemas (which live with the client) and cannot drift from them.
 */
export interface UsageDataPreview {
  readonly status: UsageDataStatus;
  /**
   * Every install ID this computer has had for its daily summaries, sent or not,
   * and Delete my data would name: the current one first, then the retired
   * ones, newest first, then any whose deletion is still waiting to be sent.
   * Kept apart from the report bodies because those need
   * not carry one: after an opt-out only the last sent request is left, and
   * one with session notes alone has no ID (#1931).
   */
  readonly installIds: readonly string[];
  /**
   * The request body that would be sent now (the sealed days and session
   * reports in the queue), or `null` when nothing is waiting. Always `null`
   * while `status.state` is `off`.
   */
  readonly nextSend: unknown | null;
  /**
   * Today's install report, still being collected and not sent until the day
   * is sealed, or `null` when there is none. Always `null` while off.
   */
  readonly today: unknown | null;
  /**
   * The last request iracedeck.com accepted, with its UTC date
   * (`YYYY-MM-DD`), or `null` when nothing has been sent yet.
   */
  readonly lastSent: { readonly date: string; readonly envelope: unknown } | null;
}
