/**
 * Which files use iRacing directly, for `scripts/sim-use-list.test.mjs`
 * (#2077). Design record:
 * docs/superpowers/specs/2026-12-27-issue-2077-sim-agnostic-rule.md,
 * decisions 5 to 7; the rule it backs is `.claude/rules/sim-agnostic.md`.
 *
 * A non-test source of {@link HELD_PACKAGES} uses iRacing directly when it
 * imports one of {@link IRACING_PACKAGES}, type-only imports included and at any
 * subpath. It is read with TypeScript's parser as any string that names one, so
 * no import form is missed: `ts.preProcessFile`, behind `source-imports.mjs`'s
 * readers, drops `export * as x from` and what follows a regular expression
 * holding a backtick. A comment is no string. Imports are read rather than
 * calls: reaching the SDK controller or `getCommands()` takes one, so there is
 * no list of function names to keep. What it does not see is a file handed raw
 * telemetry by another file of its package (a catalog family typed through
 * `position-readout.ts`'s `LatestTelemetryResolver`): that is for the spec and
 * its review.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

import { isTestSource, trackedPackageSources } from "./source-imports.mjs";

/** The shared packages whose files are held: they are meant to be sim-neutral, and are not yet. */
export const HELD_PACKAGES = ["iracing-actions", "audio-scenarios"];

/** The packages that are iRacing's own. */
export const IRACING_PACKAGES = [
  "@iracedeck/iracing-sdk",
  "@iracedeck/sim-events-iracing",
  "@iracedeck/deck-iracing",
  "@iracedeck/iracing-native",
  "@iracedeck/replay-engine",
];

/**
 * The files that use iRacing directly and were added after #2077, each with
 * why it has to: something only iRacing has, or a read with no neutral path
 * yet (#714). A file split out of a listed one names that file as the reason.
 *
 * @type {Record<string, string>}
 */
export const ADDED = {
  "packages/iracing-actions/src/actions/camera-controls/set-camera-state.ts":
    "split out of camera-controls.ts: the flags of iRacing's own camera tool, which only iRacing has, so no intent names them",
  "packages/iracing-actions/src/actions/telemetry-control/telemetry-snapshot.ts":
    "split out of telemetry-control.ts: writes iRacing's telemetry and session info to disk as iRacing gives them, to look into a problem with",
};

/**
 * The files that did so when the list was made (2026-12-27, after 3.12's
 * features merged), each with why it still does. Never add to it: a new file
 * goes in {@link ADDED}. When a file is deleted, renamed or stops using iRacing
 * directly, move its entry to {@link LEFT}; a renamed one also goes in
 * {@link ADDED}, naming its old path.
 *
 * @type {Record<string, string>}
 */
export const EXISTING = {
  "packages/audio-scenarios/src/catalog/pit-crew/caution.ts":
    "reads iRacing's session flags, and the caution and pace line-up that iRacing's translator works out",
  "packages/audio-scenarios/src/catalog/pit-crew/closing-car.ts":
    "asks of the raw telemetry an event carries whether the driver is live on track",
  "packages/audio-scenarios/src/catalog/pit-crew/flag-alerts.ts":
    "reads iRacing's session flag bits: a queued flag line is dropped once its flag is down",
  "packages/audio-scenarios/src/catalog/pit-crew/gaps.ts":
    "takes the live gaps from iRacing's translator, by their type alone",
  "packages/audio-scenarios/src/catalog/pit-crew/incident-ahead.ts":
    "reads iRacing's per-car data to see whether the car is still stopped ahead, which waits for a second sim (#714)",
  "packages/audio-scenarios/src/catalog/pit-crew/index.ts":
    "hands the raw telemetry to the families below that still read it, and goes with the last of them",
  "packages/audio-scenarios/src/catalog/pit-crew/no-limiter.ts":
    "asks of the raw telemetry an event carries whether the car has a pit limiter",
  "packages/audio-scenarios/src/catalog/pit-crew/pit-exit-cue-engine.ts":
    "reads in iRacing's telemetry whether the car has left the world, which ends its cues",
  "packages/audio-scenarios/src/catalog/pit-crew/pit-limiter.ts":
    "reads iRacing's pit road and limiter values: a queued limiter line is dropped once the limiter is right",
  "packages/audio-scenarios/src/catalog/pit-crew/pit-speeding-engine.ts":
    "reads in iRacing's telemetry whether the car is still on pit road, which ends its beeper",
  "packages/audio-scenarios/src/catalog/pit-crew/pit-status.ts":
    "reads iRacing's pit service status, and where it says the car is",
  "packages/audio-scenarios/src/catalog/pit-crew/position-readout.ts":
    "reads whether iRacing has the car on track; its telemetry type is what the other families are handed",
  "packages/audio-scenarios/src/catalog/pit-crew/race-marks.ts":
    "works out the laps and time left from the raw telemetry its speak gate is handed",
  "packages/audio-scenarios/src/catalog/pit-crew/race-start.ts":
    "reads iRacing's session state: a queued start line is dropped once the race is on",
  "packages/audio-scenarios/src/catalog/pit-crew/radar-engine.ts":
    "reads in iRacing's telemetry whether the car is on pit road; the per-car data behind radar waits for a second sim (#714)",
  "packages/audio-scenarios/src/catalog/pit-crew/session-start.ts":
    "asks of the raw telemetry an event carries whether the driver is in the car",
  "packages/audio-scenarios/src/catalog/pit-crew/spotter-engine.ts":
    "reads in iRacing's telemetry whether the car is on pit road; the per-car data behind the spotter waits for a second sim (#714)",
  "packages/audio-scenarios/src/catalog/pit-crew/start-lights.ts":
    "asks of the raw telemetry an event carries whether the driver is live on track",
  "packages/audio-scenarios/src/catalog/pit-crew/traffic.ts":
    "reads where iRacing says the car is: a line about traffic at the exit is dropped once the car is back on track",
  "packages/iracing-actions/src/actions/camera-controls/auto-group.ts":
    "works with the focus iRacing's own director picks, and with what iRacing echoes of a camera it was asked for",
  "packages/iracing-actions/src/actions/chat/chat.ts":
    "types into iRacing's chat, which only iRacing has: no intent names its macros and replies",
  "packages/iracing-actions/src/actions/race-admin/race-admin-commands.ts":
    "the texts of iRacing's admin chat commands",
  "packages/iracing-actions/src/actions/race-admin/race-admin.ts":
    "types iRacing's admin chat commands, and reads iRacing's driver list to refuse one aimed at an AI car",
  "packages/iracing-actions/src/actions/replay-navigation/replay-navigation.ts":
    "deprecated in favour of Replay Control: kept as it is for the keys that use it, on iRacing's replay engine",
  "packages/iracing-actions/src/actions/replay-speed/replay-speed.ts":
    "deprecated in favour of Replay Control: kept as it is for the keys that use it, on iRacing's replay engine",
  "packages/iracing-actions/src/actions/replay-transport/replay-transport.ts":
    "deprecated in favour of Replay Control: kept as it is for the keys that use it, on iRacing's replay engine",
  "packages/iracing-actions/src/actions/tire-service/tire-service.ts":
    "types iRacing's pit macros into its chat to change some of the tires, which only iRacing has",
};

/**
 * The files that have left {@link EXISTING}, so that the two together stay the
 * list as it was made and a new file cannot take an old one's place unseen.
 *
 * @type {string[]}
 */
export const LEFT = [
  "packages/iracing-actions/src/actions/camera-controls/auto-group-pick.ts",
  "packages/iracing-actions/src/actions/camera-controls/camera-controls.ts",
  "packages/iracing-actions/src/actions/camera-controls/camera-dial-surface.ts",
  "packages/iracing-actions/src/actions/camera-controls/camera-groups.ts",
  "packages/iracing-actions/src/actions/camera-editor-adjustments/camera-editor-adjustments-dial-surface.ts",
  "packages/iracing-actions/src/actions/camera-editor-adjustments/camera-editor-adjustments.ts",
  "packages/iracing-actions/src/actions/car-control/car-control.ts",
  "packages/iracing-actions/src/actions/car-control/wipers-and-visor.ts",
  "packages/iracing-actions/src/actions/cockpit-misc/cockpit-misc-dial-surface.ts",
  "packages/iracing-actions/src/actions/cockpit-misc/cockpit-misc.ts",
  "packages/iracing-actions/src/actions/force-feedback/force-feedback-dial-surface.ts",
  "packages/iracing-actions/src/actions/force-feedback/force-feedback.ts",
  "packages/iracing-actions/src/actions/fuel-service/fuel-dial-surface.ts",
  "packages/iracing-actions/src/actions/fuel-service/fuel-pipeline.ts",
  "packages/iracing-actions/src/actions/fuel-service/fuel-service-settings.ts",
  "packages/iracing-actions/src/actions/fuel-service/fuel-service.ts",
  "packages/iracing-actions/src/actions/fuel-service/fuel-step.ts",
  "packages/iracing-actions/src/actions/media-capture/media-capture.ts",
  "packages/iracing-actions/src/actions/pit-crew/pit-crew.ts",
  "packages/iracing-actions/src/actions/pit-quick-actions/pit-quick-actions.ts",
  "packages/iracing-actions/src/actions/race-admin/race-admin-selector.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-car-arrays.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-car-numbers.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-control-camera-car-modes.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-control-camera-gestures.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-control-dial-mode.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-control-dial-surface.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-control-frame-jog.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-control-lap-mode.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-control-session-mode.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-control-speed-mode.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-control-step-mode.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-control-track-order-mode.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-control.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-dial-lap-readout.ts",
  "packages/iracing-actions/src/actions/replay-control/replay-speed-ladder.ts",
  "packages/iracing-actions/src/actions/replay-markers/replay-markers-dial-surface.ts",
  "packages/iracing-actions/src/actions/replay-markers/replay-markers-ops.ts",
  "packages/iracing-actions/src/actions/replay-markers/replay-markers.ts",
  "packages/iracing-actions/src/actions/session-info/readout-request.ts",
  "packages/iracing-actions/src/actions/session-info/session-info-settings.ts",
  "packages/iracing-actions/src/actions/session-info/session-info.ts",
  "packages/iracing-actions/src/actions/session-info/tire-temps.ts",
  "packages/iracing-actions/src/actions/setup-aero/setup-aero-dial-surface.ts",
  "packages/iracing-actions/src/actions/setup-aero/setup-aero.ts",
  "packages/iracing-actions/src/actions/setup-brakes/setup-brakes-dial-surface.ts",
  "packages/iracing-actions/src/actions/setup-brakes/setup-brakes.ts",
  "packages/iracing-actions/src/actions/setup-chassis/setup-chassis-dial-surface.ts",
  "packages/iracing-actions/src/actions/setup-chassis/setup-chassis.ts",
  "packages/iracing-actions/src/actions/setup-engine/setup-engine-dial-surface.ts",
  "packages/iracing-actions/src/actions/setup-engine/setup-engine.ts",
  "packages/iracing-actions/src/actions/setup-fuel/setup-fuel-dial-surface.ts",
  "packages/iracing-actions/src/actions/setup-fuel/setup-fuel.ts",
  "packages/iracing-actions/src/actions/setup-hybrid/setup-hybrid-dial-surface.ts",
  "packages/iracing-actions/src/actions/setup-hybrid/setup-hybrid.ts",
  "packages/iracing-actions/src/actions/setup-traction/setup-traction-dial-surface.ts",
  "packages/iracing-actions/src/actions/setup-traction/setup-traction.ts",
  "packages/iracing-actions/src/actions/telemetry-control/telemetry-control.ts",
  "packages/iracing-actions/src/actions/telemetry-display/telemetry-display.ts",
  "packages/iracing-actions/src/actions/toggle-ui-elements/toggle-ui-elements.ts",
  "packages/iracing-actions/src/actions/view-adjustment/view-adjustment-dial-surface.ts",
  "packages/iracing-actions/src/actions/view-adjustment/view-adjustment.ts",
  "packages/iracing-actions/src/shared/adjust-styles.ts",
  "packages/iracing-actions/src/shared/car-cycle-focus.ts",
  "packages/iracing-actions/src/shared/car-picks.ts",
  "packages/iracing-actions/src/shared/race-position-cycling.ts",
  "packages/iracing-actions/src/shared/replay-busy-indicator.ts",
  "packages/iracing-actions/src/shared/setup-view.ts",
];

/** One of {@link IRACING_PACKAGES}, at its root or any subpath. */
const isIRacing = (specifier) =>
  IRACING_PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`));

/** Whether `source` names one of {@link IRACING_PACKAGES} in a string. */
export function usesIRacing(source) {
  const uses = (node) => (ts.isStringLiteralLike(node) && isIRacing(node.text)) || ts.forEachChild(node, uses) || false;

  return uses(ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest));
}

/**
 * The git-tracked sources of {@link HELD_PACKAGES}, by repo-relative path.
 *
 * @param {string} root The repository root.
 * @returns {Map<string, string>}
 */
export function heldSources(root) {
  return new Map(
    trackedPackageSources(root)
      .filter((file) => HELD_PACKAGES.includes(file.split("/")[1]))
      .map((file) => [file, readFileSync(path.join(root, file), "utf-8")]),
  );
}

/**
 * What is wrong with the lists, one sentence per file, sorted by path within
 * each kind: a file that uses iRacing directly and is in neither list, an
 * entry that no longer holds, one in both, and one without a reason.
 *
 * @param {Map<string, string>} sources Path to text, as {@link heldSources} reads them.
 * @param {{ existing: Record<string, string>, added: Record<string, string> }} lists
 * @returns {string[]}
 */
export function listProblems(sources, { existing, added }) {
  const using = new Set(
    [...sources].filter(([file, text]) => !isTestSource(file) && usesIRacing(text)).map(([file]) => file),
  );
  const listed = new Set([...Object.keys(existing), ...Object.keys(added)]);

  return [
    ...[...using]
      .filter((file) => !listed.has(file))
      .sort()
      .map(
        (file) =>
          `${file} uses iRacing directly and is not listed. Put its logic in a sim-neutral package (.claude/rules/sim-agnostic.md), or add it to ADDED in scripts/lib/sim-use-list.mjs with the reason it can't be.`,
      ),
    ...[...listed]
      .filter((file) => !using.has(file))
      .sort()
      .map(
        (file) =>
          `${file} is listed in scripts/lib/sim-use-list.mjs but ${sources.has(file) ? "no longer uses iRacing directly" : "does not exist"}: move its EXISTING entry to LEFT, or remove its ADDED one.`,
      ),
    ...Object.keys(existing)
      .filter((file) => Object.hasOwn(added, file))
      .map((file) => `${file} is in both EXISTING and ADDED.`),
    ...Object.entries({ EXISTING: existing, ADDED: added }).flatMap(([list, entries]) =>
      Object.entries(entries)
        .filter(([, reason]) => !reason.trim())
        .map(([file]) => `${file} is in ${list} without a reason.`),
    ),
  ];
}
