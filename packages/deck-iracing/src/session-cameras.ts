/** The camera groups and sub-cameras iRacing's session info lists, in the order iRacing numbers them. */
import { normalizeCameraGroupName } from "@iracedeck/app-constants";
import { type CameraInGroup, getCameraGroupsFromSessionInfo, getCamerasInGroup } from "@iracedeck/iracing-sdk";

export interface SessionCameraGroups {
  readonly names: readonly string[];
  /** iRacing's own number of each, which differs from track to track (#958). */
  readonly numbers: readonly number[];
}

interface SessionCameras {
  readonly groups: SessionCameraGroups | null;
  readonly camerasOf: Map<number, readonly CameraInGroup[]>;
}

/** iRacing sends a new session info, as a new object, whenever it changes, and every tick asks for it. */
const sessions = new WeakMap<object, SessionCameras>();

function readGroups(sessionInfo: object): SessionCameraGroups | null {
  const groups = getCameraGroupsFromSessionInfo(sessionInfo).sort((a, b) => a.groupNum - b.groupNum);

  if (groups.length === 0) return null;

  return {
    names: groups.map(({ groupName }) => normalizeCameraGroupName(groupName)),
    numbers: groups.map(({ groupNum }) => groupNum),
  };
}

function camerasOf(sessionInfo: unknown): SessionCameras | null {
  if (typeof sessionInfo !== "object" || sessionInfo === null) return null;

  let known = sessions.get(sessionInfo);

  if (!known) {
    known = { groups: readGroups(sessionInfo), camerasOf: new Map() };
    sessions.set(sessionInfo, known);
  }

  return known;
}

/** `null` with no session, or one that lists no group that can be read. */
export function sessionCameraGroups(sessionInfo: unknown): SessionCameraGroups | null {
  return camerasOf(sessionInfo)?.groups ?? null;
}

/** The cameras of one group, none where the session lists none. */
export function sessionSubCameras(sessionInfo: unknown, groupNum: number): readonly CameraInGroup[] {
  const session = camerasOf(sessionInfo);

  if (session === null) return [];

  let cameras = session.camerasOf.get(groupNum);

  if (!cameras) {
    cameras = getCamerasInGroup(sessionInfo, groupNum).sort((a, b) => a.cameraNum - b.cameraNum);
    session.camerasOf.set(groupNum, cameras);
  }

  return cameras;
}
