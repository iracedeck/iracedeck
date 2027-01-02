/**
 * The view of a replay marker (#2023): what an Add reads of the car and the
 * camera, and the camera step of a jump to one. Design:
 * `docs/superpowers/specs/2026-12-25-issue-2023-replay-marker-car.md`. What a
 * stored view means is `replay-store`'s (`resolveMarkerView`); this reads the
 * sim and sends.
 *
 * The switch is the jump's own step after its landing, as Jump to Fastest
 * Lap's is: a sim drops a camera change sent during a jump, and playback then
 * starts on the right car. It goes out as a car pick, so Auto Group hears of it
 * and there is one cut.
 */
import { parseReplayMarkerView } from "@iracedeck/app-constants";
import {
  getAllCarNumbers,
  getCarNumberRawFromSessionInfo,
  isLiveOnTrack,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import {
  markerCameraGroup,
  type MarkerCar,
  markerCar,
  type MarkerGroupLookup,
  type MarkerViewDecision,
  type ReplayMarker,
  resolveMarkerView,
} from "@iracedeck/replay-store";
import { matchCameraGroup } from "@iracedeck/sim-contract";

import { dropCameraSwitchBefore, noteCameraSwitchSent } from "./camera-switch-waiter.js";
import { readSessionInfo } from "./lap-press.js";
import { isAtLiveEdge } from "./replay-car-arrays.js";
import { engineEnv, engineLogger, engineReads } from "./replay-engine-env.js";
import { NO_CAR_IDX } from "./replay-record-step.js";

/** What of a marker's fields says whose moment it is. */
export type StoredMarkerView = Partial<MarkerCar> & { readonly cameraGroup?: string };

const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** The index of the driver's own car, by the session. */
function ownCarIdx(sessionInfo: unknown): number | null {
  const driverInfo = (sessionInfo as { DriverInfo?: { DriverCarIdx?: unknown } } | null)?.DriverInfo;

  return numberOrNull(driverInfo?.DriverCarIdx);
}

/**
 * The car an Add names: the driver's own while they drive, else the one on
 * camera. None for the pace car, a spectator or a car the session doesn't list.
 */
function carToStore(telemetry: TelemetryData, sessionInfo: unknown, inReplay: boolean): MarkerCar | null {
  const isDriving = !inReplay && telemetry.IsOnTrack === true;
  const carIdx = isDriving ? ownCarIdx(sessionInfo) : numberOrNull(telemetry.CamCarIdx);

  if (carIdx === null || carIdx < 0 || carIdx === NO_CAR_IDX) return null;

  const carNumberRaw = numberOrNull(
    getAllCarNumbers(sessionInfo, true, true).find((car) => car.carIdx === carIdx)?.carNumberRaw,
  );

  return carNumberRaw === null ? null : { carIdx, carNumberRaw };
}

/**
 * The name of the camera group on screen in a replay. Live, the camera isn't one
 * the user chose, and in the garage iRacing reports a replay at its live end.
 */
function groupToStore(telemetry: TelemetryData, sessionInfo: unknown, inReplay: boolean): string | null {
  if (!inReplay) return null;

  // `inReplay` outlasts a replay left for the car by a moment, and the cockpit isn't a chosen camera either.
  const isLive = isAtLiveEdge(telemetry) || isLiveOnTrack(telemetry);

  if (isLive && !engineReads().isSavedReplay()) return null;

  const groups = engineEnv().markerCamera.groups(sessionInfo);
  const at = groups?.numbers.indexOf(telemetry.CamGroupNumber ?? -1) ?? -1;

  return (at === -1 ? undefined : groups?.names[at]) || null;
}

/** What a marker added now stores of whose moment it is; a field that isn't known is left out. */
export function readMarkerView(telemetry: TelemetryData, sessionInfo: unknown, inReplay: boolean): StoredMarkerView {
  const cameraGroup = groupToStore(telemetry, sessionInfo, inReplay);

  return { ...carToStore(telemetry, sessionInfo, inReplay), ...(cameraGroup !== null && { cameraGroup }) };
}

/** The marker's camera group in this session. */
function lookUpGroup(marker: ReplayMarker, sessionInfo: unknown): MarkerGroupLookup | null {
  const name = markerCameraGroup(marker);

  if (name === null) return null;

  const groups = engineEnv().markerCamera.groups(sessionInfo);

  if (groups === null) return { kind: "absent" };

  const match = matchCameraGroup(groups.names, name);

  return match.kind === "found" ? { kind: "found", groupNum: groups.numbers[match.index] } : { kind: match.kind };
}

/**
 * The camera step of a jump to `marker`, to hand to the jump as its
 * `afterLanding`; undefined for a jump that leaves the camera alone. Called as
 * the jump starts, which for a press that waited for a search is after that has
 * landed: a camera switch still waiting then is taken for the older choice, and
 * is dropped where the marker replaces what it would change.
 */
export function beginMarkerView(marker: ReplayMarker): ((landing: TelemetryData) => boolean) | undefined {
  const logger = engineLogger("ReplayMarkers");
  const view = parseReplayMarkerView(engineEnv().markerCamera.setting());
  const car = markerCar(marker);

  if (view === "keep" || car === null) return undefined;

  const decide = (landing: TelemetryData | null): MarkerViewDecision => {
    const sessionInfo = readSessionInfo();

    return resolveMarkerView({
      marker,
      view,
      carNumberNow: getCarNumberRawFromSessionInfo(sessionInfo, car.carIdx),
      group: lookUpGroup(marker, sessionInfo),
      onCamera: landing && {
        carIdx: numberOrNull(landing.CamCarIdx),
        groupNum: numberOrNull(landing.CamGroupNumber),
      },
    });
  };
  const atPress = decide(null);

  if (atPress.switches) dropCameraSwitchBefore("marker jump", atPress.groupNum === null ? "car" : "car and group");

  return (landing) => {
    const brought = decide(null);
    // The director would move on from a car it happens to show, so then the switch goes out whatever is on screen.
    const decision = engineEnv().markerCamera.isDirectorChoosing() ? brought : decide(landing);

    const isCarShown = landing.CamCarIdx === car.carIdx;

    // Auto Group's switch for a car change from before this must not replace the marker's camera, shown already or not.
    // One for a change to the marker's car still goes out when the marker brings no camera of its own.
    if (brought.switches && (brought.groupNum !== null || !isCarShown)) {
      noteCameraSwitchSent("marker jump", isCarShown);
    }

    if (!decision.switches) {
      logger.debug(`Marker view: ${decision.reason}; no camera switch`);

      return true;
    }

    const { groupNum } = decision;
    const ok = engineEnv().markerCamera.showView(decision.car.carNumberRaw, groupNum);

    if (!ok) logger.warn("Marker view: camera switch failed");

    logger.debug(
      `Marker view: carIdx=${car.carIdx} carNumberRaw=${car.carNumberRaw} group=${groupNum ?? "kept"}` +
        ` stored=${markerCameraGroup(marker) ?? "none"} result=${ok}`,
    );

    // The moment was asked for first: a refused camera must not leave the replay paused as well.
    return true;
  };
}
