import { formatPlaybackSpeed, parsePlaybackSpeed } from "@iracedeck/app-constants";
import {
  assembleIcon,
  type BusyMark,
  CommonSettings,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  type IDeckDialDownEvent,
  type IDeckDialRotateEvent,
  type IDeckDialUpEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckKeyUpEvent,
  type IDeckTouchTapEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  type KeyLook,
  type ModeNeeds,
  type PressShape,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveTitleSettings,
  type SimKeyView,
} from "@iracedeck/deck-core";
import { SimIRacingAction } from "@iracedeck/deck-iracing";
import {
  type CarPickReads,
  noteCameraKeyTap,
  resolveMyCar,
  sendCarNumber,
  sendMyCar,
} from "@iracedeck/deck-iracing/car-picks";
import fastForwardIconSvg from "@iracedeck/icons/replay-control/fast-forward.svg";
import focusOnIncidentIconSvg from "@iracedeck/icons/replay-control/focus-on-incident.svg";
import focusOnLeaderIconSvg from "@iracedeck/icons/replay-control/focus-on-leader.svg";
import focusOnMostExcitingIconSvg from "@iracedeck/icons/replay-control/focus-on-most-exciting.svg";
import focusSelectCarIconSvg from "@iracedeck/icons/replay-control/focus-select-car.svg";
import frameBackwardIconSvg from "@iracedeck/icons/replay-control/frame-backward.svg";
import frameForwardIconSvg from "@iracedeck/icons/replay-control/frame-forward.svg";
import jumpToBeginningIconSvg from "@iracedeck/icons/replay-control/jump-to-beginning.svg";
import jumpToFastestLapIconSvg from "@iracedeck/icons/replay-control/jump-to-fastest-lap.svg";
import jumpToLiveIconSvg from "@iracedeck/icons/replay-control/jump-to-live.svg";
import jumpToMyCarIconSvg from "@iracedeck/icons/replay-control/jump-to-my-car.svg";
import jumpToRaceStartIconSvg from "@iracedeck/icons/replay-control/jump-to-race-start.svg";
import nextCarNumberIconSvg from "@iracedeck/icons/replay-control/next-car-number.svg";
import nextCarIconSvg from "@iracedeck/icons/replay-control/next-car.svg";
import nextIncidentIconSvg from "@iracedeck/icons/replay-control/next-incident.svg";
import nextLapIconSvg from "@iracedeck/icons/replay-control/next-lap.svg";
import nextSessionIconSvg from "@iracedeck/icons/replay-control/next-session.svg";
import pauseIconSvg from "@iracedeck/icons/replay-control/pause.svg";
import playBackwardIconSvg from "@iracedeck/icons/replay-control/play-backward.svg";
import playPauseIconSvg from "@iracedeck/icons/replay-control/play-pause.svg";
import prevCarNumberIconSvg from "@iracedeck/icons/replay-control/prev-car-number.svg";
import prevCarIconSvg from "@iracedeck/icons/replay-control/prev-car.svg";
import prevIncidentIconSvg from "@iracedeck/icons/replay-control/prev-incident.svg";
import prevLapIconSvg from "@iracedeck/icons/replay-control/prev-lap.svg";
import prevSessionIconSvg from "@iracedeck/icons/replay-control/prev-session.svg";
import rewindIconSvg from "@iracedeck/icons/replay-control/rewind.svg";
import setSpeedIconSvg from "@iracedeck/icons/replay-control/set-speed.svg";
import slowMotionRewindIconSvg from "@iracedeck/icons/replay-control/slow-motion-rewind.svg";
import slowMotionIconSvg from "@iracedeck/icons/replay-control/slow-motion.svg";
import speedDecreaseIconSvg from "@iracedeck/icons/replay-control/speed-decrease.svg";
import speedDisplayIconSvg from "@iracedeck/icons/replay-control/speed-display.svg";
import speedIncreaseIconSvg from "@iracedeck/icons/replay-control/speed-increase.svg";
import stopIconSvg from "@iracedeck/icons/replay-control/stop.svg";
import switchByCarNumberIconSvg from "@iracedeck/icons/replay-control/switch-by-car-number.svg";
import switchByPositionIconSvg from "@iracedeck/icons/replay-control/switch-by-position.svg";
import { replaySpeedFromTelemetry, type TelemetryData } from "@iracedeck/iracing-sdk";
import { canJumpToRaceStart, recordStepSource } from "@iracedeck/replay-engine";
import { getGlobalColors } from "@iracedeck/settings";
import type { SimState } from "@iracedeck/sim-contract";
import { getLiveRacePositions } from "@iracedeck/sim-events-iracing";
import z from "zod";

import { carPickFields } from "../../shared/car-pick-settings.js";
import { pressFocusSelectCar } from "../../shared/focus-select-car.js";
import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { selectorGridProfilesUpdate } from "../../shared/profile-entries.js";
import { RepeatController } from "../../shared/repeat-controller.js";
import { getReplayBusyLook, registerReplayBusySurface } from "../../shared/replay-busy-indicator.js";
import { replayBusyKeyMark } from "../../shared/replay-busy-mark.js";
import { unavailableLook } from "../../shared/unavailable-look.js";
import { REPLAY_CONTROL_COMMANDS } from "./replay-control-commands.js";
import { replayControlDialField } from "./replay-control-dial-settings.js";
import { ReplayControlDialSurface } from "./replay-control-dial-surface.js";
import { replaySwitchTargetTemplateValues } from "./replay-switch-target-value.js";

const REPLAY_CONTROL_MODES = [
  "play-pause",
  "play-backward",
  "stop",
  "fast-forward",
  "rewind",
  "slow-motion",
  "slow-motion-rewind",
  "frame-forward",
  "frame-backward",
  "speed-increase",
  "speed-decrease",
  "set-speed",
  "speed-display",
  "next-session",
  "prev-session",
  "next-lap",
  "prev-lap",
  "next-incident",
  "prev-incident",
  "jump-to-beginning",
  "jump-to-live",
  "jump-to-my-car",
  "jump-to-fastest-lap",
  "jump-to-race-start",
  "next-car",
  "prev-car",
  "next-car-number",
  "prev-car-number",
  // The car picks moved here from Camera Controls (#1806), under the values
  // Camera Controls stores for them.
  "focus-on-leader",
  "focus-on-incident",
  "focus-on-most-exciting",
  "switch-by-position",
  "switch-by-car-number",
  // Opens the Car Selector profile (#790); its option is offered only where
  // the host has Stream Deck profiles (the `profiles` platform flag).
  "focus-select-car",
] as const;

type ReplayControlMode = (typeof REPLAY_CONTROL_MODES)[number];

const REPLAY_CONTROL_ICONS: Record<ReplayControlMode, string> = {
  "play-pause": playPauseIconSvg,
  "play-backward": playBackwardIconSvg,
  stop: stopIconSvg,
  "fast-forward": fastForwardIconSvg,
  rewind: rewindIconSvg,
  "slow-motion": slowMotionIconSvg,
  "slow-motion-rewind": slowMotionRewindIconSvg,
  "frame-forward": frameForwardIconSvg,
  "frame-backward": frameBackwardIconSvg,
  "speed-increase": speedIncreaseIconSvg,
  "speed-decrease": speedDecreaseIconSvg,
  "set-speed": setSpeedIconSvg,
  "speed-display": speedDisplayIconSvg,
  "next-session": nextSessionIconSvg,
  "prev-session": prevSessionIconSvg,
  "next-lap": nextLapIconSvg,
  "prev-lap": prevLapIconSvg,
  "next-incident": nextIncidentIconSvg,
  "prev-incident": prevIncidentIconSvg,
  "jump-to-beginning": jumpToBeginningIconSvg,
  "jump-to-live": jumpToLiveIconSvg,
  "jump-to-my-car": jumpToMyCarIconSvg,
  "jump-to-fastest-lap": jumpToFastestLapIconSvg,
  "jump-to-race-start": jumpToRaceStartIconSvg,
  "next-car": nextCarIconSvg,
  "prev-car": prevCarIconSvg,
  "next-car-number": nextCarNumberIconSvg,
  "prev-car-number": prevCarNumberIconSvg,
  "focus-on-leader": focusOnLeaderIconSvg,
  "focus-on-incident": focusOnIncidentIconSvg,
  "focus-on-most-exciting": focusOnMostExcitingIconSvg,
  "switch-by-position": switchByPositionIconSvg,
  "switch-by-car-number": switchByCarNumberIconSvg,
  "focus-select-car": focusSelectCarIconSvg,
};

const REPLAY_CONTROL_TITLES: Record<ReplayControlMode, string> = {
  "play-pause": "PLAY / PAUSE",
  "play-backward": "PLAY BACKW",
  stop: "STOP",
  "fast-forward": "FAST\nFORWARD",
  rewind: "REWIND",
  "slow-motion": "SLOW\nMOTION",
  "slow-motion-rewind": "SLOW\nREWIND",
  "frame-forward": "FRAME FWD",
  "frame-backward": "FRAME BACK",
  "speed-increase": "REPLAY\nFASTER",
  "speed-decrease": "REPLAY\nSLOWER",
  "set-speed": "SET SPEED",
  "speed-display": "REPLAY\nSPEED",
  "next-session": "SESSION\nNEXT",
  "prev-session": "SESSION\nPREVIOUS",
  "next-lap": "NEXT\nLAP",
  "prev-lap": "PREVIOUS\nLAP",
  "next-incident": "INCIDENT\nNEXT",
  "prev-incident": "INCIDENT\nPREVIOUS",
  "jump-to-beginning": "JUMP TO\nBEGINNING",
  "jump-to-live": "JUMP TO\nLIVE",
  "jump-to-my-car": "JUMP TO\nMY CAR",
  "jump-to-fastest-lap": "FASTEST\nLAP",
  "jump-to-race-start": "RACE\nSTART",
  "next-car": "CAR\nNEXT",
  "prev-car": "CAR\nPREVIOUS",
  "next-car-number": "CAR #\nNEXT",
  "prev-car-number": "CAR #\nPREVIOUS",
  "focus-on-leader": "FOCUS\nLEADER",
  "focus-on-incident": "FOCUS\nINCIDENT",
  "focus-on-most-exciting": "MOST\nEXCITING",
  "switch-by-position": "SWITCH\nTO POS",
  "switch-by-car-number": "SWITCH\nTO CAR",
  "focus-select-car": "FOCUS\nPICK CAR",
};

/** The modes a held key repeats. */
const REPEAT_MODES: ReadonlySet<ReplayControlMode> = new Set([
  "fast-forward",
  "rewind",
  "slow-motion",
  "slow-motion-rewind",
  "frame-forward",
  "frame-backward",
  "speed-increase",
  "speed-decrease",
]);

const REPEAT_HOLD_MS = 500;
const REPEAT_GAP_MS = 250;
/** How long a hold repeats at most, for a release that never arrives. */
const REPEAT_SAFETY_MS = 15_000;

/**
 * The modes whose own command is a jump or a search: the key draws it working
 * while it is under way (#1437). A speed key's command never is, and a held
 * Frame Forward is for as long as the finger is down.
 */
const DRAWS_WORKING_MODES: ReadonlySet<ReplayControlMode> = new Set([
  "next-session",
  "prev-session",
  "next-lap",
  "prev-lap",
  "next-incident",
  "prev-incident",
  "jump-to-beginning",
  "jump-to-live",
  "jump-to-fastest-lap",
  "jump-to-race-start",
]);

/**
 * The modes whose key never shows how far its press has come: the ones that
 * move the camera, and the two that ask the sim for nothing. Every other one
 * moves the replay, which can take a while.
 */
const SHOWS_NO_PROGRESS_MODES: ReadonlySet<ReplayControlMode> = new Set([
  "speed-display",
  "jump-to-my-car",
  "next-car",
  "prev-car",
  "next-car-number",
  "prev-car-number",
  "focus-on-leader",
  "focus-on-incident",
  "focus-on-most-exciting",
  "switch-by-position",
  "switch-by-car-number",
  "focus-select-car",
]);

/**
 * @internal Exported for the usage catalog (#1814)
 *
 * The schema a context's stored settings parse through; `usage-catalog.ts`
 * hands it to usage data, which reports its leaves by the type rule.
 */
export const ReplayControlSettings = CommonSettings.extend({
  mode: z.enum(REPLAY_CONTROL_MODES).default("play-pause"),
  speed: z.string().default("1"),
  stepRate: z.coerce.number().int().min(1).max(15).default(1),
  fastestLapTarget: z.enum(["viewed-car", "always-my-car"]).default("viewed-car"),
  // The car picks' fields — Switch by Position's `position`, Switch by Car
  // Number's `carNumber`, Focus Select Car's profile and its runtime list —
  // are one definition with Camera Controls' (#1806), so a key's stored names
  // and their coercion cannot drift between the two actions.
  ...carPickFields,
  dial: replayControlDialField,
});

export type ReplayControlSettings = z.infer<typeof ReplayControlSettings>;

/** What a key shows of the replay. A mode that shows nothing of it is not drawn again for it. */
export interface KeyShown {
  /** Whether the replay moves, for the two play keys. */
  readonly isPlaying?: boolean;
  /** The speed it plays at, for Speed Display. */
  readonly speedText?: string;
  /**
   * Whether a press would do nothing, for Jump to Race Start: only a replay
   * with no race. Not a missing record of the green, which the jump does
   * without, nor being in the car, where every jump here does nothing and a
   * key grey all race would read as broken.
   */
  readonly isUnavailable?: boolean;
  /** How far the key's own press has come (#1437). */
  readonly busy: BusyMark | undefined;
}

export function showKey(ird: SimState | null, { mode }: ReplayControlSettings, busy: BusyMark | undefined): KeyShown {
  switch (mode) {
    case "play-pause":
    case "play-backward":
      return { busy, isPlaying: (ird?.replay.speed ?? 0) !== 0 };
    case "speed-display":
      return { busy, speedText: formatPlaybackSpeed(ird?.replay.speed ?? 0) };
    case "jump-to-race-start":
      return { busy, isUnavailable: ird?.replay.hasRace === false };
    default:
      return { busy };
  }
}

/** What the key's mode needs of the sim; `null` for Focus Select Car, which asks it for nothing. */
export function keyNeeds({ mode }: Pick<ReplayControlSettings, "mode">): ModeNeeds | null {
  return mode === "focus-select-car" ? null : REPLAY_CONTROL_COMMANDS[mode];
}

/** Where Set Speed's needle points: straight up at 1x, 90 degrees to the left at 1/16x and to the right at 16x. */
function needleAngle(speed: number): number {
  const rungsFromNormal = speed < 1 ? 1 - Math.round(1 / speed) : speed - 1;

  return (rungsFromNormal / 15) * 90;
}

/** What the mode's artwork is filled in with; `undefined` for artwork that is always the same. */
function templateValuesOf(
  { speedText }: KeyShown,
  settings: ReplayControlSettings,
): Record<string, string> | undefined {
  if (speedText !== undefined) return { speedText };

  if (settings.mode === "set-speed") {
    const speed = parsePlaybackSpeed(settings.speed);

    return { mainLabel: formatPlaybackSpeed(speed), needleAngle: String(needleAngle(speed)) };
  }

  return replaySwitchTargetTemplateValues(settings.mode, settings);
}

/** The key's image. The busy mark takes the artwork's place, and the title and the border stay. */
export function drawKey(shown: KeyShown, settings: ReplayControlSettings, look: KeyLook): string {
  const { mode } = settings;
  const { isPlaying, isUnavailable, busy } = shown;
  const graphicSvg = isPlaying ? pauseIconSvg : REPLAY_CONTROL_ICONS[mode];
  const defaultTitle =
    mode === "set-speed" ? formatPlaybackSpeed(parsePlaybackSpeed(settings.speed)) : REPLAY_CONTROL_TITLES[mode];
  const colors = resolveIconColors(graphicSvg, getGlobalColors(), look.colorOverrides);
  const border = resolveBorderSettings(graphicSvg, getGlobalBorderSettings(), look.borderOverrides);

  return assembleIcon({
    graphicSvg,
    title: resolveTitleSettings(graphicSvg, getGlobalTitleSettings(), look.titleOverrides, defaultTitle),
    graphic: resolveGraphicSettings(getGlobalGraphicSettings(), look.graphicOverrides),
    templateValues: templateValuesOf(shown, settings),
    bindingMissing: look.bindingMissing,
    busy,
    // A busy key keeps its own colours: the mark takes `graphic1Color`, which
    // the unavailable look would have turned grey.
    ...(isUnavailable && !busy ? unavailableLook(colors, border) : { colors, border }),
  });
}

/**
 * Replay Control: the transport, speed, navigation and camera controls of a
 * replay. A key asks the sim for intents and draws from the neutral state
 * (#714, #2141). A dial (#1316) still reads iRacing itself, and routes every
 * event to {@link ReplayControlDialSurface}.
 */
export const REPLAY_CONTROL_UUID = "com.iracedeck.sd.core.replay-control" as const;

export class ReplayControl extends SimIRacingAction<ReplayControlSettings> {
  protected override readonly keyView: SimKeyView = {
    readSettings: (stored) => this.parseSettings(stored),
    // A command outlives the key it was pressed on, so a key coming back shows how far its own has come.
    startingLocal: (contextId, { mode }) =>
      SHOWS_NO_PROGRESS_MODES.has(mode)
        ? undefined
        : replayBusyKeyMark(getReplayBusyLook(contextId, DRAWS_WORKING_MODES.has(mode))),
    needs: keyNeeds,
    view: showKey,
    draw: drawKey,
  } satisfies SimKeyView<ReplayControlSettings, KeyShown, BusyMark | undefined>;

  private readonly repeat = new RepeatController(this.logger);

  /** What ends each key's registration with the replay busy indicator (#1437); none for a key that shows no progress. */
  private readonly busyRegistrations = new Map<string, () => void>();

  /**
   * What the dial's camera gestures read when their send goes out: a fresh
   * telemetry read and the session info the SDK holds, never the last tick
   * delivered, since a switch can wait behind a jump.
   */
  private readonly carPickReads: CarPickReads = {
    logger: this.logger,
    telemetry: () => this.sdkController.getCurrentTelemetry(),
    sessionInfo: () => this.sdkController.getSessionInfo(),
  };

  /** The dial half of the action (#1316); every dial event routes here. */
  private readonly dialSurface = new ReplayControlDialSurface({
    logger: this.logger,
    setDialImage: (action, image) => this.setDialImage(action, image),
    setDialNameCard: (action, image) => this.setDialNameCard(action, image),
    // The controller's debounced state (#1324): raw `IsReplayPlaying` reads
    // false for ~300 ms after every seek, which would drop detents after one.
    inReplay: () => this.sdkController.getReplayState().inReplay,
    // A fresh read every time, never the last tick delivered: a subscriber is
    // told only when `SessionTick` advances, and a paused or scrubbed replay
    // changes without it. The surface takes one per entry; a tick brings its own.
    telemetry: () => this.sdkController.getCurrentTelemetry(),
    // Both as the keys ask for them, under the dial's own context so its box shows the busy look (#1437).
    jumpToLive: (origin) => void this.sendIntent("replay.jumpToLive", { origin: { contextId: origin } }),
    jumpToRaceStart: (origin) => void this.sendIntent("replay.jumpToRaceStart", { origin: { contextId: origin } }),
    canJumpToRaceStart: () => canJumpToRaceStart(),
    // The keypad's Jump to My Car switch (#801), the shared my-car send (#1806):
    // the dial's gesture hands it to the engine's camera-switch waiter, as the
    // key does (#1467), and its hold preview promises only what that send finds.
    jumpToMyCar: () => sendMyCar(this.carPickReads),
    canJumpToMyCar: () => !("miss" in resolveMyCar(this.sdkController.getSessionInfo())),
    // The Car # and Position modes' switch (#1448), the shared car-number send
    // (#1806): the dial hands it to the engine's camera-switch waiter, as the
    // car-number keys do.
    switchToCarNumber: (carNumberRaw) => sendCarNumber(carNumberRaw),
    // The Position mode's race order: the canonical live order (race-positions.md).
    racePositions: () => getLiveRacePositions(),
    // What the Lap and Session modes step from and through (#801): the same
    // reads, and the same record source, as the lap and session keys.
    replayState: (nowMs) => this.sdkController.getReplayState(nowMs),
    sessionInfo: () => this.sdkController.getSessionInfo(),
    recordSource: (telemetry) => recordStepSource(telemetry),
    // The Track Order mode's binding (#801); `isBindingMissing` is stateless.
    // A Next / Previous Car tap that goes out ends the director focus the SDK
    // keeps (#1656). The turn checked the binding when it asked, but it can
    // be cleared while the switch waits behind a jump: then nothing is sent,
    // and nothing is noted.
    tapBinding: (settingKey, isStillWanted) => {
      if (this.isBindingMissing(settingKey)) return Promise.resolve(false);

      noteCameraKeyTap(settingKey);

      return this.tapBinding(settingKey, isStillWanted);
    },
    isBindingMissing: (keys) => this.isBindingMissing(keys),
  });

  override async onWillAppear(ev: IDeckWillAppearEvent<ReplayControlSettings>): Promise<void> {
    await super.onWillAppear(ev);

    if (ev.action.isDial()) {
      await this.showDial(ev);

      return;
    }

    this.syncBusyRegistration(ev);
    await this.pushDeviceProfiles(ev);
  }

  private async showDial(ev: IDeckWillAppearEvent<ReplayControlSettings>): Promise<void> {
    const { id } = ev.action;

    await this.dialSurface.willAppear(ev.action, this.parseSettings(ev.payload.settings).dial);
    this.sdkController.subscribe(id, (telemetry: TelemetryData | null) =>
      this.dialSurface.onTick(id, { telemetry, speed: telemetry && replaySpeedFromTelemetry(telemetry) }),
    );
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<ReplayControlSettings>): Promise<void> {
    const { id } = ev.action;

    this.repeat.clear(id);
    this.dialSurface.willDisappear(id);
    this.busyRegistrations.get(id)?.();
    this.busyRegistrations.delete(id);
    await super.onWillDisappear(ev);
    this.sdkController.unsubscribe(id);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<ReplayControlSettings>): Promise<void> {
    await super.onDidReceiveSettings(ev);

    if (ev.action.isDial()) {
      await this.dialSurface.didReceiveSettings(ev.action, this.parseSettings(ev.payload.settings).dial);

      return;
    }

    // The settings can change while the key is held.
    this.repeat.clear(ev.action.id);
    this.syncBusyRegistration(ev);
    await this.pushDeviceProfiles(ev);
  }

  /**
   * Push the device's selector grids for Focus Select Car's Selector Profile
   * dropdown (#790; grids only since #1840, `selectorGridProfilesUpdate`,
   * which never writes the stored pick), as Camera Controls does (#1806), through
   * `updateSettings` (#1761): merged onto the context's newest settings and
   * written only while those are still in Focus Select Car, so a Mode change
   * that arrived after this event is never reverted. Nothing is written when
   * the list is already stored; a failed write is warned there and never
   * thrown.
   */
  private async pushDeviceProfiles(
    ev: IDeckWillAppearEvent<ReplayControlSettings> | IDeckDidReceiveSettingsEvent<ReplayControlSettings>,
  ): Promise<void> {
    await this.updateSettings(
      ev,
      selectorGridProfilesUpdate(
        ev.action.deviceType,
        (current) => this.parseSettings(current).mode === "focus-select-car",
      ),
    );
  }

  /**
   * Registers the key with the replay busy indicator as its mode needs, or
   * not at all. The new registration goes in before the old one ends, so what
   * the key shows (a not done's second) carries over.
   */
  private syncBusyRegistration({
    action: { id },
    payload,
  }: IDeckWillAppearEvent<ReplayControlSettings> | IDeckDidReceiveSettingsEvent<ReplayControlSettings>): void {
    const { mode } = this.parseSettings(payload.settings);
    const endPrevious = this.busyRegistrations.get(id);

    if (!SHOWS_NO_PROGRESS_MODES.has(mode)) {
      this.busyRegistrations.set(
        id,
        registerReplayBusySurface({
          token: id,
          drawsWorking: DRAWS_WORKING_MODES.has(mode),
          redraw: (look) => this.setViewLocal(id, replayBusyKeyMark(look)),
        }),
      );
    } else {
      this.busyRegistrations.delete(id);
    }

    endPrevious?.();
    // The first image has the mark already (`startingLocal`): this is for a change since, which nobody told the key of.
    this.setViewLocal(id, replayBusyKeyMark(getReplayBusyLook(id)));
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<ReplayControlSettings>): Promise<void> {
    this.logger.info("Key down received");
    const settings = this.parseSettings(ev.payload.settings);
    const { id } = ev.action;

    if (settings.mode === "focus-select-car") {
      // The press Camera Controls' key makes too (#1806): it switches the
      // device's profile and asks the sim for nothing.
      await pressFocusSelectCar(ev.action, settings.focusSelectorProfile, this.logger);

      return;
    }

    if (REPEAT_MODES.has(settings.mode)) {
      this.repeat.onKeyDown(id, {
        holdMs: REPEAT_HOLD_MS,
        intervalMs: REPEAT_GAP_MS,
        safetyMs: REPEAT_SAFETY_MS,
        execute: async () => {
          await this.press(settings, id, true);

          return true;
        },
      });
    }

    // Not awaited: a press can wait for a search to land, and it never rejects.
    void this.repeat.runFirstPress(id, () => this.press(settings, id));
  }

  override async onKeyUp(ev: IDeckKeyUpEvent<ReplayControlSettings>): Promise<void> {
    this.repeat.onKeyUp(ev.action.id);
  }

  /**
   * The press shape of a dial press (#269), from the dial surface, which
   * classifies the release.
   */
  dialPressShape(ev: IDeckDialDownEvent<ReplayControlSettings>): PressShape {
    return this.dialSurface.pressShape(ev.action, this.parseSettings(ev.payload.settings).dial);
  }

  /** The press shape of a touch on the strip (#269), from the dial surface. */
  touchPressShape(ev: IDeckTouchTapEvent<ReplayControlSettings>): PressShape {
    return this.dialSurface.touchShape(
      ev.action,
      this.parseSettings(ev.payload.settings).dial,
      ev.payload.hold === true,
    );
  }

  override async onDialDown(ev: IDeckDialDownEvent<ReplayControlSettings>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings);
    this.dialSurface.down(ev.action, settings.dial);
  }

  override async onDialRotate(ev: IDeckDialRotateEvent<ReplayControlSettings>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings);
    this.dialSurface.rotate(ev.action, settings.dial, ev.payload.ticks, ev.payload.pressed === true);
  }

  override async onDialUp(ev: IDeckDialUpEvent<ReplayControlSettings>): Promise<void> {
    await this.dialSurface.up(ev.action.id);
  }

  override async onTouchTap(ev: IDeckTouchTapEvent<ReplayControlSettings>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings);
    this.dialSurface.touchTap(ev.action, settings.dial, ev.payload.hold === true);
  }

  private parseSettings(settings: unknown): ReplayControlSettings {
    return parseKeepingValidFields(ReplayControlSettings, settings, debugDroppedFields(this.logger));
  }

  /** Asks the sim for one press's worth of the key's mode. */
  private async press(settings: ReplayControlSettings, contextId: string, isRepeat = false): Promise<void> {
    const { mode } = settings;
    const origin = { contextId, isRepeat };
    // A camera pick can wait behind a jump: by then the key may be on no screen.
    const pick = { origin, isStillWanted: () => this.getContextSettings(contextId) !== undefined };

    switch (mode) {
      case "speed-display":
      case "focus-select-car":
        this.logger.debug(`${mode} pressed: nothing to ask for`);

        return;
      case "fast-forward":
      case "rewind":
      case "slow-motion":
      case "slow-motion-rewind":
        await this.sendIntent(REPLAY_CONTROL_COMMANDS[mode].intent, { origin, steps: settings.stepRate });

        return;
      case "set-speed":
        await this.sendIntent("replay.setSpeed", { origin, value: parsePlaybackSpeed(settings.speed) });

        return;
      case "jump-to-fastest-lap":
        await this.sendIntent(REPLAY_CONTROL_COMMANDS[mode].intents[settings.fastestLapTarget], { origin });

        return;
      case "switch-by-position":
        await this.sendIntent("camera.position", { ...pick, value: settings.position });

        return;
      case "switch-by-car-number":
        await this.sendIntent("camera.carNumber", { ...pick, value: settings.carNumber });

        return;
      case "jump-to-my-car":
      case "next-car":
      case "prev-car":
      case "next-car-number":
      case "prev-car-number":
      case "focus-on-leader":
      case "focus-on-incident":
      case "focus-on-most-exciting":
        await this.sendIntent(REPLAY_CONTROL_COMMANDS[mode].intent, pick);

        return;
      default:
        await this.sendIntent(REPLAY_CONTROL_COMMANDS[mode].intent, { origin });
    }
  }
}
