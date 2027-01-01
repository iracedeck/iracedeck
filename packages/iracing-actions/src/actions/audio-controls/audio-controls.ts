/**
 * Audio Controls: volumes, mutes and Push to Talk, of the sim and of
 * iRaceDeck's own sounds. One action on a key and on a dial (#782): a key does
 * one thing, and a dial steps a volume and does another when it is pressed.
 */
import {
  ConnectionStateAwareAction,
  type FirstAppearanceFields,
  type IDeckDialDownEvent,
  type IDeckDialRotateEvent,
  type IDeckDialUpEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckKeyUpEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  type KeyLook,
  migrationUpdate,
  type PressShape,
  type SimDialView,
  type SimKeyView,
} from "@iracedeck/deck-core";
import type { PlainIntent, SendOutcome } from "@iracedeck/sim-contract";

import { tickIRacingVolumeStep } from "../../audio/volume-tick.js";
import { freshKeyStyleFields } from "../../shared/adjust-styles.js";
import { stepWhileHeld } from "../../shared/hold-to-repeat.js";
import { debugDroppedFields } from "../../shared/keep-valid-settings.js";
import { RepeatController } from "../../shared/repeat-controller.js";
import { volumeKeyRepeats } from "../../shared/volume-key-styles.js";
import { INTERNAL_AUDIO_BUSES } from "./audio-buses.js";
import { drawAudioKey } from "./audio-controls-artwork.js";
import {
  AUDIO_CONTROLS_COMMANDS,
  type AudioKey,
  isDialPressAvailable,
  isKeyAvailable,
  isVolumeStep,
  keyIntent,
} from "./audio-controls-commands.js";
import {
  type AudioControlsSettings,
  isInternalAudioCategory,
  parseAudioControlsSettings,
} from "./audio-controls-settings.js";
import { AudioDialSurface, audioDialView } from "./audio-dial-surface.js";
import { migrateSpotterMuteToSkipCall } from "./migrate-spotter-mute-to-skip-call.js";

/** One press of a key, or one repeat of a held one. */
interface KeyStep {
  readonly contextId: string;
  readonly isRepeat: boolean;
}

export const AUDIO_CONTROLS_UUID = "com.iracedeck.sd.core.audio-controls" as const;

export class AudioControls extends ConnectionStateAwareAction<AudioControlsSettings> {
  protected override readonly keyView: SimKeyView = {
    readSettings: (stored: unknown) => this.parseSettings(stored),
    needs: ({ category }: AudioControlsSettings) => AUDIO_CONTROLS_COMMANDS[category],
    view: () => null,
    // The levels of iRaceDeck's own sounds are plugin-wide settings: a change of one draws every key again.
    draw: (_shown: null, settings: AudioControlsSettings, look: KeyLook) => drawAudioKey(settings, look),
  } satisfies SimKeyView<AudioControlsSettings, null>;

  protected override readonly dialView: SimDialView = audioDialView({
    readSettings: (stored) => this.parseSettings(stored).dial,
    isOnAir: (contextId) => this.dialSurface.isOnAir(contextId),
  });

  private readonly dialSurface = new AudioDialSurface({
    logger: this.logger,
    setDialNameCard: (action, image) => this.setDialNameCard(action, image),
    send: (intent, contextId, press) => this.sendIntent(intent, { origin: { contextId }, press }),
    setOnAir: (contextId, onAir) => this.setViewLocal(contextId, onAir),
  });

  private readonly repeat = new RepeatController(this.logger);

  /** iRaceDeck's own sounds work with the sim closed, so their keys never take the disconnected look (#1599). */
  protected override needsSim(settings: unknown): boolean {
    return !isInternalAudioCategory(this.parseSettings(settings).category);
  }

  protected override onSimGone(): void {
    this.dialSurface.simGone();
  }

  /**
   * The style a new key starts with (#1453), stored in the same write as its
   * version stamp (#1928). A dial gets none.
   */
  protected override firstAppearanceUpdate(
    ev: IDeckWillAppearEvent<AudioControlsSettings>,
  ): FirstAppearanceFields | undefined {
    return ev.action.isDial() ? undefined : freshKeyStyleFields(ev.payload.settings);
  }

  override async onWillAppear(ev: IDeckWillAppearEvent<AudioControlsSettings>): Promise<void> {
    await super.onWillAppear(ev);
    await this.migrateSettings(ev);

    if (ev.action.isDial()) await this.dialSurface.willAppear(ev.action, this.recordSettings(ev).dial);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<AudioControlsSettings>): Promise<void> {
    await super.onDidReceiveSettings(ev);

    // Nothing is migrated here: see `migrateSettings`.
    if (ev.action.isDial()) await this.dialSurface.didReceiveSettings(ev.action, this.recordSettings(ev).dial);
    else this.repeat.clear(ev.action.id);
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<AudioControlsSettings>): Promise<void> {
    this.dialSurface.willDisappear(ev.action.id);
    this.repeat.clear(ev.action.id);
    await super.onWillDisappear(ev);
  }

  /**
   * The shape of a key press, for the press sounds (#269). A volume step has
   * its own tick (#1455), and a bleep as the microphone opens would be sent
   * along; a pair that does nothing makes no sound either (#1196).
   */
  keyPressShape(ev: IDeckKeyDownEvent<AudioControlsSettings>): PressShape {
    const key = this.parseSettings(ev.payload.settings);
    const isSilent = key.category === "push-to-talk" || isVolumeStep(key.action) || !isKeyAvailable(key);

    return { kind: isSilent ? "none" : "tap" };
  }

  /** As {@link keyPressShape}, for the dial's press, which acts as it goes down (#1120). */
  dialPressShape(ev: IDeckDialDownEvent<AudioControlsSettings>): PressShape {
    const { dial } = this.parseSettings(ev.payload.settings);

    return { kind: dial.pressAction === "push-to-talk" || !isDialPressAvailable(dial) ? "none" : "tap" };
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<AudioControlsSettings>): Promise<void> {
    this.logger.info("Key down received");

    const { id: contextId } = ev.action;
    const settings = this.parseSettings(ev.payload.settings);

    if (settings.category === "push-to-talk") {
      // The end of the press closes the microphone: the plugin sees to that for every action.
      await this.sendIntent("voiceChat.pushToTalk", { origin: { contextId }, press: "hold" });
    } else if (isVolumeStep(settings.action) && volumeKeyRepeats(settings.keyStyle)) {
      await stepWhileHeld(this.repeat, contextId, (isRepeat) => this.press(settings, { contextId, isRepeat }));
    } else {
      await this.press(settings, { contextId, isRepeat: false });
    }
  }

  override async onKeyUp(ev: IDeckKeyUpEvent<AudioControlsSettings>): Promise<void> {
    this.repeat.onKeyUp(ev.action.id);
  }

  override async onDialRotate(ev: IDeckDialRotateEvent<AudioControlsSettings>): Promise<void> {
    await this.dialSurface.rotate(ev.action, this.parseSettings(ev.payload.settings).dial, ev.payload.ticks);
  }

  override async onDialDown(ev: IDeckDialDownEvent<AudioControlsSettings>): Promise<void> {
    await this.dialSurface.down(ev.action, this.parseSettings(ev.payload.settings).dial);
  }

  override async onDialUp(ev: IDeckDialUpEvent<AudioControlsSettings>): Promise<void> {
    this.dialSurface.up(ev.action.id);
  }

  /** Does what the key is for, once. Whether anything came of it: a level at its end stays where it is. */
  private async press(key: AudioKey, step: KeyStep): Promise<boolean> {
    if (isInternalAudioCategory(key.category) && isVolumeStep(key.action)) {
      const bus = INTERNAL_AUDIO_BUSES[key.category];
      const before = bus.read();
      const level = bus.stepBy(key.action === "volume-up" ? 1 : -1);

      this.logger.info("Volume changed");
      this.logger.debug(`${key.category} → ${level}`);

      return level !== before;
    }

    const intent = keyIntent(key);

    if (!intent) {
      this.logger.warn(`${key.category} has no ${key.action}`);

      return false;
    }

    const isSent = (await this.ask(intent, step)) === "sent";

    // One for each step that went out, so that they can be counted by ear (#1455).
    if (isSent && isVolumeStep(key.action)) tickIRacingVolumeStep(key.action === "volume-up" ? "up" : "down");

    return isSent;
  }

  private ask(intent: PlainIntent, { contextId, isRepeat }: KeyStep): Promise<SendOutcome> {
    return this.sendIntent(intent, { origin: isRepeat ? { contextId, isRepeat } : { contextId } });
  }

  /** Every read is migrated (#1015), so an old dial works as it should before, or without, the rewrite being stored. */
  private parseSettings(settings: unknown): AudioControlsSettings {
    return parseAudioControlsSettings(migrateSpotterMuteToSkipCall(settings).migrated, debugDroppedFields(this.logger));
  }

  /**
   * The context's settings after the lifecycle writes (#1794): the newest
   * settings the plugin holds, never the event's own payload, which lacks
   * those writes; the payload only for a context with no record.
   */
  private recordSettings(
    ev: IDeckWillAppearEvent<AudioControlsSettings> | IDeckDidReceiveSettingsEvent<AudioControlsSettings>,
  ): AudioControlsSettings {
    return this.parseSettings(this.getContextSettings(ev.action.id) ?? ev.payload.settings);
  }

  /**
   * Stores the #1015 migration (Mute / Unmute of the spotter, which only cuts
   * the call that is playing, becomes Skip Spotter Call). It has to be there
   * before the settings page opens: the page would set a press that its Mode
   * does not offer back to None.
   *
   * Only for what the appearance delivered, never for new settings (#1243): the
   * page itself writes the old pair for a moment while the Mode changes from
   * Voice Chat to Spotter, and migrating that would store a press the user
   * never chose. A failed write is logged by `updateSettings`.
   */
  private async migrateSettings(ev: IDeckWillAppearEvent<AudioControlsSettings>): Promise<void> {
    const update = migrationUpdate(ev.payload.settings, migrateSpotterMuteToSkipCall);

    if (update) await this.updateSettings(ev, update);
  }
}
