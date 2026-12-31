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
  "packages/iracing-actions/src/actions/comms-catalog.ts":
    "joins the commands of the actions that have moved with iRacing's routes; it goes when the last action has moved (#714)",
  "packages/iracing-actions/src/actions/telemetry-control/telemetry-snapshot.ts":
    "split out of telemetry-control.ts: writes iRacing's telemetry and session info to disk as iRacing gives them, to look into a problem with",
};

/**
 * The files that did so when the list was made (2026-12-27, after 3.12's
 * features merged). They need no reason. Never add to it: a new file goes in
 * {@link ADDED}. When a file is deleted, renamed or stops using iRacing
 * directly, move its entry to {@link LEFT}; a renamed one also goes in
 * {@link ADDED}, naming its old path.
 */
export const EXISTING = [
  "packages/audio-scenarios/src/catalog/pit-crew/caution.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/closing-car.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/flag-alerts.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/gaps.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/incident-ahead.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/index.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/no-limiter.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/pit-exit-cue-engine.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/pit-limiter.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/pit-speeding-engine.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/pit-status.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/position-readout.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/race-marks.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/race-start.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/radar-engine.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/session-start.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/spotter-engine.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/start-lights.ts",
  "packages/audio-scenarios/src/catalog/pit-crew/traffic.ts",
  "packages/iracing-actions/src/actions/camera-controls/auto-group.ts",
  "packages/iracing-actions/src/actions/chat/chat.ts",
  "packages/iracing-actions/src/actions/pit-crew/pit-crew.ts",
  "packages/iracing-actions/src/actions/race-admin/race-admin-commands.ts",
  "packages/iracing-actions/src/actions/race-admin/race-admin-selector.ts",
  "packages/iracing-actions/src/actions/race-admin/race-admin.ts",
  "packages/iracing-actions/src/actions/replay-navigation/replay-navigation.ts",
  "packages/iracing-actions/src/actions/replay-speed/replay-speed.ts",
  "packages/iracing-actions/src/actions/replay-transport/replay-transport.ts",
  "packages/iracing-actions/src/actions/tire-service/tire-service.ts",
];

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
  "packages/iracing-actions/src/actions/pit-quick-actions/pit-quick-actions.ts",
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
 * @param {{ existing: string[], added: Record<string, string> }} lists
 * @returns {string[]}
 */
export function listProblems(sources, { existing, added }) {
  const using = new Set(
    [...sources].filter(([file, text]) => !isTestSource(file) && usesIRacing(text)).map(([file]) => file),
  );
  const listed = new Set([...existing, ...Object.keys(added)]);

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
    ...existing.filter((file) => Object.hasOwn(added, file)).map((file) => `${file} is in both EXISTING and ADDED.`),
    ...Object.entries(added)
      .filter(([, reason]) => !reason.trim())
      .map(([file]) => `${file} is in ADDED without a reason.`),
  ];
}
