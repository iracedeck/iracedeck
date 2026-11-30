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
 * not given. Never run-scoped, never kept by the diagnostics snapshot.
 */
export const USAGE_DATA_CONSENT_SCOPE_KEY = "_usageDataConsentScope";

/** The settings-window pane that shows the privacy notice. */
export const PRIVACY_PANE = "privacy";
