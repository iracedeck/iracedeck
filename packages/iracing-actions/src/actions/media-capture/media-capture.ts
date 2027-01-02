import {
  CommonSettings,
  ConnectionStateAwareAction,
  type IDeckDialDownEvent,
  type IDeckKeyDownEvent,
  type IDeckWillAppearEvent,
  migrateLegacyActionToMode,
  migrationUpdate,
} from "@iracedeck/deck-core";
import reloadAllTexturesIconSvg from "@iracedeck/icons/media-capture/reload-all-textures.svg";
import reloadCarTexturesIconSvg from "@iracedeck/icons/media-capture/reload-car-textures.svg";
import startStopVideoIconSvg from "@iracedeck/icons/media-capture/start-stop-video.svg";
import takeGiantScreenshotIconSvg from "@iracedeck/icons/media-capture/take-giant-screenshot.svg";
import takeScreenshotIconSvg from "@iracedeck/icons/media-capture/take-screenshot.svg";
import toggleVideoCaptureIconSvg from "@iracedeck/icons/media-capture/toggle-video-capture.svg";
import videoTimerIconSvg from "@iracedeck/icons/media-capture/video-timer.svg";
import z from "zod";

import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { type KeyFace, staticKeyView } from "../../shared/static-key.js";
import { MEDIA_CAPTURE_COMMANDS } from "./media-capture-commands.js";

const ACTION_VALUES = [
  "start-stop-video",
  "video-timer",
  "toggle-video-capture",
  "take-screenshot",
  "take-giant-screenshot",
  "reload-all-textures",
  "reload-car-textures",
] as const;

type MediaCaptureAction = (typeof ACTION_VALUES)[number];

const FACES: Readonly<Record<MediaCaptureAction, KeyFace>> = {
  "start-stop-video": { iconSvg: startStopVideoIconSvg, title: "VIDEO\nSTART/STOP" },
  "video-timer": { iconSvg: videoTimerIconSvg, title: "VIDEO\nTIMER" },
  "toggle-video-capture": { iconSvg: toggleVideoCaptureIconSvg, title: "VIDEO\nTOGGLE" },
  "take-screenshot": { iconSvg: takeScreenshotIconSvg, title: "CAPTURE\nSCREENSHOT" },
  "take-giant-screenshot": { iconSvg: takeGiantScreenshotIconSvg, title: "SCREENSHOT\nGIANT" },
  "reload-all-textures": { iconSvg: reloadAllTexturesIconSvg, title: "TEXTURES\nRELOAD ALL" },
  "reload-car-textures": { iconSvg: reloadCarTexturesIconSvg, title: "TEXTURES\nRELOAD CAR" },
};

/**
 * @internal Exported for testing
 */
export const MediaCaptureSettings = CommonSettings.extend({
  mode: z.enum(ACTION_VALUES).default("start-stop-video"),
});

export type MediaCaptureSettings = z.infer<typeof MediaCaptureSettings>;

/** Media Capture: records video, takes screenshots and loads the textures again. */
export const MEDIA_CAPTURE_UUID = "com.iracedeck.sd.core.media-capture" as const;

export class MediaCapture extends ConnectionStateAwareAction<MediaCaptureSettings> {
  protected override readonly keyView = staticKeyView<MediaCaptureSettings>({
    readSettings: (stored) => this.parseSettings(stored),
    needs: ({ mode }) => MEDIA_CAPTURE_COMMANDS[mode],
    face: ({ mode }) => FACES[mode],
  });

  override async onWillAppear(ev: IDeckWillAppearEvent<MediaCaptureSettings>): Promise<void> {
    await super.onWillAppear(ev);
    // The legacy `action` key renamed to `mode` (#1794): decided on the
    // delivered settings, written onto the context's newest record, so it
    // keeps the stamp and any newer Property Inspector change. A failed write
    // is warned there; `parseSettings` migrates every read anyway.
    const update = migrationUpdate(ev.payload.settings, migrateLegacyActionToMode);

    if (update) await this.updateSettings(ev, update);
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<MediaCaptureSettings>): Promise<void> {
    this.logger.info("Key down received");
    await this.press(ev);
  }

  override async onDialDown(ev: IDeckDialDownEvent<MediaCaptureSettings>): Promise<void> {
    this.logger.info("Dial down received");
    await this.press(ev);
  }

  private parseSettings(settings: unknown): MediaCaptureSettings {
    const { migrated } = migrateLegacyActionToMode(settings);

    return parseKeepingValidFields(MediaCaptureSettings, migrated, debugDroppedFields(this.logger));
  }

  private async press({
    action: { id: contextId },
    payload,
  }: IDeckKeyDownEvent<MediaCaptureSettings> | IDeckDialDownEvent<MediaCaptureSettings>): Promise<void> {
    const { mode } = this.parseSettings(payload.settings);

    await this.sendIntent(MEDIA_CAPTURE_COMMANDS[mode].intent, { origin: { contextId } });
  }
}
