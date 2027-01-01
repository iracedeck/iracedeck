import {
  CommonSettings,
  ConnectionStateAwareAction,
  type IDeckDialDownEvent,
  type IDeckDialRotateEvent,
  type IDeckKeyDownEvent,
} from "@iracedeck/deck-core";
import decreaseIconSvg from "@iracedeck/icons/replay-speed/decrease.svg";
import increaseIconSvg from "@iracedeck/icons/replay-speed/increase.svg";
import { type ReplayCommand } from "@iracedeck/iracing-sdk";
import { pressReplayCommand, type ReplayGateCommand } from "@iracedeck/replay-engine";
import z from "zod";

import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { type KeyFace, staticKeyView } from "../../shared/static-key.js";

type SpeedDirection = "increase" | "decrease";

const DIRECTION_ICONS: Record<SpeedDirection, string> = {
  increase: increaseIconSvg,
  decrease: decreaseIconSvg,
};

/**
 * Title text for each speed direction (format: "subLabel\nmainLabel")
 */
const REPLAY_SPEED_TITLES: Record<SpeedDirection, string> = {
  increase: "REPLAY\nFASTER",
  decrease: "REPLAY\nSLOWER",
};

/**
 * @internal Exported for testing
 */
export const ReplaySpeedSettings = CommonSettings.extend({
  direction: z.enum(["increase", "decrease"]).default("increase"),
});

export type ReplaySpeedSettings = z.infer<typeof ReplaySpeedSettings>;

/** The gate command each speed command sends; the SDK call stays the one the action always made. */
const SPEED_COMMANDS: Record<SpeedDirection | "reset", ReplayGateCommand> = {
  increase: { kind: "speed", speed: 2, slowMotion: false, send: (r) => (r as ReplayCommand).fastForward() },
  decrease: { kind: "speed", speed: -2, slowMotion: false, send: (r) => (r as ReplayCommand).rewind() },
  reset: { kind: "speed", speed: 1, slowMotion: false, send: (r) => r.play() },
};

const SPEED_LOG_MESSAGES: Record<SpeedDirection | "reset", string> = {
  increase: "Speed increase executed",
  decrease: "Speed decrease executed",
  reset: "Speed reset to normal",
};

/** @internal Exported for testing */
export function replaySpeedFace({ direction }: Pick<ReplaySpeedSettings, "direction">): KeyFace {
  return { iconSvg: DIRECTION_ICONS[direction], title: REPLAY_SPEED_TITLES[direction] };
}

/**
 * Replay Speed
 * Adjusts replay playback speed via iRacing SDK commands.
 * Supports increase/decrease directions, encoder rotation, and encoder press to reset.
 */
export const REPLAY_SPEED_UUID = "com.iracedeck.sd.core.replay-speed" as const;

export class ReplaySpeed extends ConnectionStateAwareAction<ReplaySpeedSettings> {
  protected override readonly keyView = staticKeyView<ReplaySpeedSettings>({
    readSettings: (stored) => this.parseSettings(stored),
    needs: () => null,
    face: replaySpeedFace,
  });

  override async onKeyDown(ev: IDeckKeyDownEvent<ReplaySpeedSettings>): Promise<void> {
    this.logger.info("Key down received");
    const settings = this.parseSettings(ev.payload.settings);
    this.executeSpeed(settings.direction, ev.action.id);
  }

  override async onDialDown(_ev: IDeckDialDownEvent<ReplaySpeedSettings>): Promise<void> {
    this.logger.info("Dial down received");
    this.executeSpeed("reset");
  }

  override async onDialRotate(ev: IDeckDialRotateEvent<ReplaySpeedSettings>): Promise<void> {
    this.logger.info("Dial rotated");

    // A zero-tick turn carries no direction; without this guard it would
    // read as counter-clockwise, send a command nobody asked for and take the
    // replay cursor from a running walk (the guard Replay Control applies).
    if (ev.payload.ticks === 0) return;

    const direction: SpeedDirection = ev.payload.ticks > 0 ? "increase" : "decrease";
    // A detent is a repeat of the turn, never a second press: behind a search it waits (#1430).
    this.executeSpeed(direction, undefined, true);
  }

  private parseSettings(settings: unknown): ReplaySpeedSettings {
    return parseKeepingValidFields(ReplaySpeedSettings, settings, debugDroppedFields(this.logger));
  }

  /** Sends a speed command: a direction from a key or a turn, or the dial press's reset to normal speed. */
  private executeSpeed(command: SpeedDirection | "reset", origin?: string, repeat = false): void {
    // A speed change breaks a running Jump to Fastest Lap walk's probes as
    // surely as a seek, so it goes through the replay command gate, which
    // takes the cursor first and waits behind a jump under way (#1334, #1430).
    const result = pressReplayCommand(SPEED_COMMANDS[command], { by: `replay-speed-${command}`, origin, repeat });
    const success = result.kind === "sent" ? result.ok : false;

    if (result.kind !== "sent") this.logger.debug(`Gate result: ${result.kind}`);

    this.logger.info(SPEED_LOG_MESSAGES[command]);
    this.logger.debug(`Result: ${success}`);
  }
}
