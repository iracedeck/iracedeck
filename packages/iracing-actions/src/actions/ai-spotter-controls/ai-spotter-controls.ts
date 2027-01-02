/** AI Spotter Controls: asks the sim's own spotter for a report, sets how loud it is and skips its call. */
import {
  CommonSettings,
  ConnectionStateAwareAction,
  type FirstAppearanceFields,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckKeyUpEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  type KeyLook,
  type PressShape,
  type SimKeyView,
} from "@iracedeck/deck-core";
import announceLeaderIconSvg from "@iracedeck/icons/ai-spotter-controls/announce-leader.svg";
import damageReportIconSvg from "@iracedeck/icons/ai-spotter-controls/damage-report.svg";
import louderIconSvg from "@iracedeck/icons/ai-spotter-controls/louder.svg";
import quieterIconSvg from "@iracedeck/icons/ai-spotter-controls/quieter.svg";
import silenceIconSvg from "@iracedeck/icons/ai-spotter-controls/silence.svg";
import toggleReportLapsIconSvg from "@iracedeck/icons/ai-spotter-controls/toggle-report-laps.svg";
import weatherReportIconSvg from "@iracedeck/icons/ai-spotter-controls/weather-report.svg";
import z from "zod";

import { keepQuietForDamageReport } from "../../audio/spotter-report-quiet.js";
import { tickIRacingVolumeStep } from "../../audio/volume-tick.js";
import { adjustStyleSettingsFields, freshKeyStyleFields } from "../../shared/adjust-styles.js";
import { stepWhileHeld } from "../../shared/hold-to-repeat.js";
import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { RepeatController } from "../../shared/repeat-controller.js";
import { drawKeyFace, type KeyFace } from "../../shared/static-key.js";
import { renderVolumeKeyIconOrNull, volumeKeyRepeats } from "../../shared/volume-key-styles.js";
import { AI_SPOTTER_COMMANDS } from "./ai-spotter-controls-commands.js";

type SpotterControl = keyof typeof AI_SPOTTER_COMMANDS;

const CONTROLS = Object.keys(AI_SPOTTER_COMMANDS) as [SpotterControl, ...SpotterControl[]];

const FACES: Readonly<Record<SpotterControl, KeyFace>> = {
  "damage-report": { iconSvg: damageReportIconSvg, title: "REPORT\nDAMAGE" },
  "weather-report": { iconSvg: weatherReportIconSvg, title: "REPORT\nWEATHER" },
  "toggle-report-laps": { iconSvg: toggleReportLapsIconSvg, title: "REPORT\nLAPS" },
  "announce-leader": { iconSvg: announceLeaderIconSvg, title: "SPOTTER\nLEADER" },
  louder: { iconSvg: louderIconSvg, title: "VOL UP\nSPOTTER" },
  quieter: { iconSvg: quieterIconSvg, title: "VOL DOWN\nSPOTTER" },
  silence: { iconSvg: silenceIconSvg, title: "SKIP CALL\nSPOTTER" },
};

/** The controls that step the volume, and which way: a pair of keys can be drawn as one (#1453). */
const VOLUME_STEPS: Readonly<Partial<Record<SpotterControl, "up" | "down">>> = { louder: "up", quieter: "down" };

/** @internal Exported for testing */
export const AiSpotterControlsSettings = CommonSettings.extend({
  // A control this version doesn't know leaves the key's other settings as they are (#1453).
  control: z.enum(CONTROLS).default("damage-report").catch("damage-report"),
  ...adjustStyleSettingsFields,
});

export type AiSpotterControlsSettings = z.infer<typeof AiSpotterControlsSettings>;

/** A volume key in one of the paired styles, or the control's own icon. No sim reports the volume, so none is shown. */
function drawSpotterKey({ control, keyStyle, pairPosition }: AiSpotterControlsSettings, look: KeyLook): string {
  const face = FACES[control];
  const way = VOLUME_STEPS[control];
  const paired =
    way &&
    renderVolumeKeyIconOrNull({
      description: { label: "SPOTTER", direction: way === "up" ? "increase" : "decrease" },
      keyStyle,
      pairPosition,
      colorSourceSvg: face.iconSvg,
      ...look,
    });

  return paired || drawKeyFace(face, look);
}

export const AI_SPOTTER_CONTROLS_UUID = "com.iracedeck.sd.core.ai-spotter-controls" as const;

export class AiSpotterControls extends ConnectionStateAwareAction<AiSpotterControlsSettings> {
  protected override readonly keyView: SimKeyView = {
    readSettings: (stored: unknown) => this.parseSettings(stored),
    needs: ({ control }: AiSpotterControlsSettings) => AI_SPOTTER_COMMANDS[control],
    view: () => null,
    draw: (_shown: null, settings: AiSpotterControlsSettings, look: KeyLook) => drawSpotterKey(settings, look),
  } satisfies SimKeyView<AiSpotterControlsSettings, null>;

  private readonly repeat = new RepeatController(this.logger);

  /** The style a new key starts with (#1453), stored in the same write as its version stamp (#1928). */
  protected override firstAppearanceUpdate(
    ev: IDeckWillAppearEvent<AiSpotterControlsSettings>,
  ): FirstAppearanceFields | undefined {
    return freshKeyStyleFields(ev.payload.settings);
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<AiSpotterControlsSettings>): Promise<void> {
    this.repeat.clear(ev.action.id);
    await super.onWillDisappear(ev);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<AiSpotterControlsSettings>): Promise<void> {
    await super.onDidReceiveSettings(ev);
    this.repeat.clear(ev.action.id);
  }

  /** The press sounds' shape of a key press (#269): a volume key's own tick is its sound (#1455). */
  keyPressShape(ev: IDeckKeyDownEvent<AiSpotterControlsSettings>): PressShape {
    return VOLUME_STEPS[this.parseSettings(ev.payload.settings).control] ? { kind: "none" } : { kind: "tap" };
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<AiSpotterControlsSettings>): Promise<void> {
    this.logger.info("Key down received");

    const { id } = ev.action;
    const { control, keyStyle } = this.parseSettings(ev.payload.settings);

    if (VOLUME_STEPS[control] && volumeKeyRepeats(keyStyle)) {
      await stepWhileHeld(this.repeat, id, (isRepeat) => this.press(control, id, isRepeat));
    } else {
      await this.press(control, id, false);
    }
  }

  override async onKeyUp(ev: IDeckKeyUpEvent<AiSpotterControlsSettings>): Promise<void> {
    this.repeat.onKeyUp(ev.action.id);
  }

  /** Asks for the control once. A volume step that went out ticks (#1455), a damage report quiets the engineer (#1996). */
  private async press(control: SpotterControl, contextId: string, isRepeat: boolean): Promise<boolean> {
    const outcome = await this.sendIntent(AI_SPOTTER_COMMANDS[control].intent, {
      origin: isRepeat ? { contextId, isRepeat } : { contextId },
    });
    const way = VOLUME_STEPS[control];

    if (outcome === "sent" && way) tickIRacingVolumeStep(way);

    if (outcome === "sent" && control === "damage-report") keepQuietForDamageReport();

    return outcome === "sent";
  }

  private parseSettings(settings: unknown): AiSpotterControlsSettings {
    return parseKeepingValidFields(AiSpotterControlsSettings, settings, debugDroppedFields(this.logger));
  }
}
