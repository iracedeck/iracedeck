/**
 * The leader catching the pace car (issue #1170): the iRacing reads behind
 * `@iracedeck/race-model`'s catch, made only while it is waiting for one. Part
 * of the caution diff (`caution.ts`), which publishes what this returns.
 */
import type { SimEventOf } from "@iracedeck/event-bus";
import {
  carLapPosition,
  Flags,
  getCarNumberFromSessionInfo,
  hasFlag,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import {
  createLeaderCatchState,
  type LeaderCatchState,
  type LeaderCatchWindowInput,
  readLeaderCatch,
  stepLeaderCatchWindow,
} from "@iracedeck/race-model";

import type { CautionPhase } from "../state.js";
import { resolvePlayerCarIdx } from "./pace-lineup.js";
import { isRacingSurface } from "./track-surface.js";

/** What the caution diff already knows on the tick. */
export type LeaderCatchContext = {
  /** The caution's phase, as this tick settled it. */
  phase: CautionPhase;
  /** The diff's first tick, at start-up or back from a replay glance. */
  seeding: boolean;
  /** The pace car the caution is run behind; null = the session names none. */
  paceCarIdx: number | null;
  /** The move the pace car's own diff saw this tick. */
  paceCarMove: LeaderCatchWindowInput["paceCarMove"];
  /** That move was made during a replay glance, whichever tick found it. */
  isMoveUnseen: boolean;
  /** The race leader, resolved only on a tick that measures; null = unknown. */
  resolveLeaderIdx: () => number | null;
  sessionInfo: Record<string, unknown> | null;
  /** The length of the lap (m); null = unknown. */
  trackLengthMeters: number | null;
};

/**
 * What to publish on the tick the leader catches the pace car, `null` on every
 * other.
 *
 * Two ticks measure nothing: the seed, which never reports a moment, and one
 * with `Green` set, since the phase can outlive a green at a finish under
 * yellow and a run at the pace car under a green is not a caution's. A car that
 * is not on a track surface has no place: along the pit lane a leader would
 * close on the pace car, and a player would pass for the front of a field they
 * are about to rejoin behind.
 */
export function readLeaderCaughtPaceCar(
  leaderCatch: LeaderCatchState,
  telemetry: TelemetryData,
  context: LeaderCatchContext,
): SimEventOf<"caution.leaderCaughtPaceCar">["data"] | null {
  const { phase, seeding, paceCarIdx, paceCarMove, isMoveUnseen, sessionInfo, trackLengthMeters } = context;
  const flags = telemetry.SessionFlags ?? 0;

  // The pace car leaves the track only once a caution is over, so one that left
  // during a replay glance means the catch remembered is an earlier caution's.
  if (isMoveUnseen && paceCarMove === "off") Object.assign(leaderCatch, createLeaderCatchState());

  // The seed starts no phase, so a caution thrown during the glance is read off
  // the flag here: the tick that starts its phase no longer sees the pace car's move.
  const isThrownUnseen = seeding && phase === "none" && hasFlag(flags, Flags.CautionWaving);
  const isArmed = stepLeaderCatchWindow(leaderCatch, {
    isCautionOut: phase !== "none" || isThrownUnseen,
    isBeforePickup: phase === "waving" || isThrownUnseen,
    paceCarMove,
  });

  if (!isArmed || seeding || hasFlag(flags, Flags.Green)) return null;

  const leaderIdx = context.resolveLeaderIdx();

  if (leaderIdx === null || paceCarIdx === null) return null;

  const surfaces = telemetry.CarIdxTrackSurface;
  const placeOnCircuit = (carIdx: number): number | null =>
    Array.isArray(surfaces) && isRacingSurface(surfaces[carIdx]) ? carLapPosition(telemetry, carIdx) : null;
  const playerIdx = resolvePlayerCarIdx(sessionInfo);

  const caught = readLeaderCatch(leaderCatch, {
    paceCar: placeOnCircuit(paceCarIdx),
    leader: placeOnCircuit(leaderIdx),
    player: playerIdx === null ? null : placeOnCircuit(playerIdx),
    isPlayerLeader: playerIdx === leaderIdx,
    trackLengthMeters,
  });

  if (caught === null) return null;

  return {
    leaderCarNumber: getCarNumberFromSessionInfo(sessionInfo, leaderIdx),
    playerAtFront: caught.isPlayerAtFront,
  };
}
