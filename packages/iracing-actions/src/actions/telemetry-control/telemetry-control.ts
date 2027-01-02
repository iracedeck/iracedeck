/** Telemetry Control: the sim's own recording of telemetry, and iRaceDeck's files for whoever looks into a problem. */
import {
  CommonSettings,
  ConnectionStateAwareAction,
  type IDeckDialDownEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  type KeyLook,
  migrateLegacyActionToMode,
  migrationUpdate,
  type SimKeyView,
} from "@iracedeck/deck-core";
import captureProfileIconSvg from "@iracedeck/icons/telemetry-control/capture-profile.svg";
import markEventIconSvg from "@iracedeck/icons/telemetry-control/mark-event.svg";
import restartRecordingIconSvg from "@iracedeck/icons/telemetry-control/restart-recording.svg";
import snapshotIconSvg from "@iracedeck/icons/telemetry-control/snapshot.svg";
import startRecordingIconSvg from "@iracedeck/icons/telemetry-control/start-recording.svg";
import stopRecordingIconSvg from "@iracedeck/icons/telemetry-control/stop-recording.svg";
import toggleLoggingIconSvg from "@iracedeck/icons/telemetry-control/toggle-logging.svg";
import z from "zod";

import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { drawKeyFace, type KeyFace } from "../../shared/static-key.js";
import { ProfileCaptureKeys } from "./profile-capture.js";
import { TELEMETRY_CONTROL_COMMANDS } from "./telemetry-control-commands.js";
import { saveTelemetrySnapshot } from "./telemetry-snapshot.js";

/** @internal Exported for testing */
export const TelemetryControlSettings = CommonSettings.extend({
  mode: z
    .enum([
      "toggle-logging",
      "mark-event",
      "start-recording",
      "stop-recording",
      "restart-recording",
      "snapshot",
      "capture-profile",
    ])
    .default("toggle-logging"),
  /** Where Take Snapshot writes; blank for its own folder. */
  outputDir: z.string().default(""),
});

export type TelemetryControlSettings = z.infer<typeof TelemetryControlSettings>;

const FACES: Readonly<Record<TelemetryControlSettings["mode"], KeyFace>> = {
  "toggle-logging": { iconSvg: toggleLoggingIconSvg, title: "TOGGLE\nLOGGING" },
  "mark-event": { iconSvg: markEventIconSvg, title: "EVENT\nMARK" },
  "start-recording": { iconSvg: startRecordingIconSvg, title: "RECORDING\nSTART" },
  "stop-recording": { iconSvg: stopRecordingIconSvg, title: "RECORDING\nSTOP" },
  "restart-recording": { iconSvg: restartRecordingIconSvg, title: "RECORDING\nRESTART" },
  snapshot: { iconSvg: snapshotIconSvg, title: "TAKE\nSNAPSHOT" },
  "capture-profile": { iconSvg: captureProfileIconSvg, title: "CAPTURE\nPROFILE" },
};

/** How a capture goes stands in for the title while it lasts, the user's own text included. */
function drawKey(status: string | null, { mode }: TelemetryControlSettings, look: KeyLook): string {
  const face = FACES[mode];

  if (status === null) return drawKeyFace(face, look);

  return drawKeyFace(
    { ...face, title: status },
    { ...look, titleOverrides: { ...look.titleOverrides, titleText: undefined } },
  );
}

export const TELEMETRY_CONTROL_UUID = "com.iracedeck.sd.core.telemetry-control" as const;

export class TelemetryControl extends ConnectionStateAwareAction<TelemetryControlSettings> {
  protected override readonly keyView: SimKeyView = {
    readSettings: (stored: unknown) => this.parseSettings(stored),
    needs: ({ mode }: TelemetryControlSettings) =>
      mode === "snapshot" || mode === "capture-profile" ? null : TELEMETRY_CONTROL_COMMANDS[mode],
    view: (_ird, _settings, captureTitle) => captureTitle ?? null,
    draw: drawKey,
  } satisfies SimKeyView<TelemetryControlSettings, string | null, string>;

  private readonly profileCapture = new ProfileCaptureKeys({
    logger: this.logger,
    show: (contextId, title) => this.setViewLocal(contextId, title),
  });

  /** The plugin's own CPU use can be recorded with the sim closed, so that key never takes the disconnected look (#1599). */
  protected override needsSim(settings: unknown): boolean {
    return this.parseSettings(settings).mode !== "capture-profile";
  }

  override async onWillAppear(ev: IDeckWillAppearEvent<TelemetryControlSettings>): Promise<void> {
    await super.onWillAppear(ev);

    // The old name of `mode` (#1794). A failed write is logged there, and every read is migrated anyway.
    const update = migrationUpdate(ev.payload.settings, migrateLegacyActionToMode);

    if (update) await this.updateSettings(ev, update);

    this.followCapture(ev);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<TelemetryControlSettings>): Promise<void> {
    await super.onDidReceiveSettings(ev);
    this.followCapture(ev);
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<TelemetryControlSettings>): Promise<void> {
    this.profileCapture.leave(ev.action.id);
    await super.onWillDisappear(ev);
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<TelemetryControlSettings>): Promise<void> {
    this.logger.info("Key down received");
    await this.press(ev.action.id, this.parseSettings(ev.payload.settings));
  }

  override async onDialDown(ev: IDeckDialDownEvent<TelemetryControlSettings>): Promise<void> {
    this.logger.info("Dial down received");
    await this.press(ev.action.id, this.parseSettings(ev.payload.settings));
  }

  private async press(contextId: string, { mode, outputDir }: TelemetryControlSettings): Promise<void> {
    if (mode === "snapshot") saveTelemetrySnapshot(outputDir, this.logger);
    else if (mode === "capture-profile") this.profileCapture.start();
    else await this.sendIntent(TELEMETRY_CONTROL_COMMANDS[mode].intent, { origin: { contextId } });
  }

  private followCapture(
    ev: IDeckWillAppearEvent<TelemetryControlSettings> | IDeckDidReceiveSettingsEvent<TelemetryControlSettings>,
  ): void {
    const { id: contextId } = ev.action;
    const { mode } = this.parseSettings(this.getContextSettings(contextId) ?? ev.payload.settings);

    if (mode === "capture-profile") this.profileCapture.follow(contextId);
    else this.profileCapture.leave(contextId);
  }

  private parseSettings(settings: unknown): TelemetryControlSettings {
    const { migrated } = migrateLegacyActionToMode(settings);

    return parseKeepingValidFields(TelemetryControlSettings, migrated, debugDroppedFields(this.logger));
  }
}
