/**
 * The dial of Audio Controls (#782): turning it steps a volume, and pressing it
 * talks, mutes or cuts the spotter's call.
 *
 * What the dial's screen shows is {@link audioDialView}. The level of iRaceDeck's
 * own sounds is a plugin-wide setting, so every change of it, made anywhere,
 * draws the dial again; iRacing reports neither its volumes nor its mutes.
 */
import {
  type DeckTriggerDescription,
  type DialLook,
  type IDeckActionContext,
  type SimDialView,
  svgToDataUri,
} from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import type { PlainIntent, SendOutcome } from "@iracedeck/sim-contract";

import { tickIRacingVolumeStep } from "../../audio/volume-tick.js";
import { DialSurfaceBase, type DialSurfaceHost } from "../../shared/dial-surface-base.js";
import { tapTimes } from "../../shared/tap-times.js";
import { INTERNAL_AUDIO_BUSES } from "./audio-buses.js";
import { dialNeeds, dialPressIntent, isDialPressAvailable, turnIntent } from "./audio-controls-commands.js";
import {
  type AudioDialSettings,
  type DialCategory,
  type DialPressAction,
  isInternalAudioCategory,
} from "./audio-controls-settings.js";
import { renderAudioCanvasFor } from "./audio-dial-render.js";

/** The most steps one event takes of a volume of the sim's: a fast spin reports several at once. */
const MAX_STEPS_PER_TURN = 5;

const ROTATE_LABELS: Record<DialCategory, string> = {
  "voice-chat": "Adjust voice chat volume",
  master: "Adjust master volume",
  spotter: "Adjust spotter volume",
  "race-engineer": "Adjust Race Engineer volume",
  radar: "Adjust radar volume",
};

const PRESS_LABELS: Record<Exclude<DialPressAction, "none">, string> = {
  "push-to-talk": "Push to talk (hold)",
  "mute-unmute": "Mute / unmute",
  "mute-driver": "Mute a driver",
  "skip-call": "Skip spotter call",
};

/** The hints the host shows for the dial. A press that can't fire in its Mode gets none: it would promise something (#1196). */
export function buildAudioTriggerDescription(dial: AudioDialSettings): DeckTriggerDescription {
  const rotate = ROTATE_LABELS[dial.category];

  return dial.pressAction !== "none" && isDialPressAvailable(dial)
    ? { rotate, push: PRESS_LABELS[dial.pressAction] }
    : { rotate };
}

/**
 * Whether the dial's press can never fire (#1196): its Mode doesn't offer it,
 * or it is Push to Talk on a knob that doesn't report its release. The settings
 * page would write neither, so the screen warns. `none` is a choice, no fault.
 */
function isPressUnavailable(dial: AudioDialSettings): boolean {
  if (dial.pressAction === "none") return false;

  return !isDialPressAvailable(dial) || (dial.pressAction === "push-to-talk" && !__FEATURE_DIAL_EXTENDED_GESTURES__);
}

/** What the dial shows beside its settings: whether the microphone is open. */
type OnAir = boolean;

/** What the action has to say about its dials' screens. */
interface AudioDialViewOptions {
  readonly readSettings: (stored: unknown) => AudioDialSettings;
  readonly isOnAir: (contextId: string) => OnAir;
}

export function audioDialView({ readSettings, isOnAir }: AudioDialViewOptions): SimDialView {
  return {
    readSettings,
    // New settings during a press leave the microphone open.
    startingLocal: (contextId: string) => isOnAir(contextId),
    needs: (dial: AudioDialSettings) => dialNeeds(dial),
    view: (_ird: unknown, _dial: AudioDialSettings, onAir: OnAir | undefined) => onAir === true,
    draw: (pttHeld: OnAir, dial: AudioDialSettings, { canvas, bindingMissing }: DialLook) => {
      const { category } = dial;
      const bus = isInternalAudioCategory(category) ? INTERNAL_AUDIO_BUSES[category] : null;

      return svgToDataUri(
        renderAudioCanvasFor(canvas, {
          category,
          volume: bus?.read(),
          enabled: bus?.isEnabled(),
          pttHeld,
          bindingMissing: bindingMissing || isPressUnavailable(dial),
        }),
      );
    },
  } satisfies SimDialView<AudioDialSettings, OnAir, OnAir>;
}

interface AudioDialContext {
  dial: AudioDialSettings;
  action: IDeckActionContext;
  /** The press under way that opens the microphone, from its start until its release. */
  talking: symbol | null;
  /** Whether it is open. */
  isOnAir: OnAir;
}

/** What the surface needs from its action. */
export interface AudioDialHost extends DialSurfaceHost {
  readonly logger: ILogger;
  /** Asks the sim for something on the dial's behalf; a hold ends with the press. */
  send(intent: PlainIntent, contextId: string, press: "tap" | "hold"): Promise<SendOutcome>;
  /** Shows on the dial's screen whether the microphone is open. */
  setOnAir(contextId: string, onAir: OnAir): void;
}

export class AudioDialSurface extends DialSurfaceBase<AudioDialContext, AudioDialSettings> {
  constructor(protected override readonly host: AudioDialHost) {
    super();
  }

  isOnAir(contextId: string): OnAir {
    return this.contextsState.get(contextId)?.isOnAir === true;
  }

  async willAppear(action: IDeckActionContext, dial: AudioDialSettings): Promise<void> {
    this.ensureContext(action, dial);
    await this.describeTriggers(action, dial);
  }

  async didReceiveSettings(action: IDeckActionContext, dial: AudioDialSettings): Promise<void> {
    this.ensureContext(action, dial);
    await this.describeTriggers(action, dial);
  }

  private async describeTriggers(action: IDeckActionContext, dial: AudioDialSettings): Promise<void> {
    if (__FEATURE_DIAL_EXTENDED_GESTURES__ && action.isDial()) {
      await action.setTriggerDescription(buildAudioTriggerDescription(dial));
    }
  }

  willDisappear(contextId: string): void {
    const ctx = this.contextsState.get(contextId);

    // The dial may be back, with a press of its own, before this one's send is.
    if (ctx) ctx.talking = null;

    this.forgetContext(contextId);
  }

  async rotate(action: IDeckActionContext, dial: AudioDialSettings, ticks: number): Promise<void> {
    const ctx = this.inputContext(action, dial, "rotate");

    if (!ctx) return;

    if (ticks === 0) return;

    if (isInternalAudioCategory(dial.category)) {
      // Ticks for each step taken by itself (#1455).
      const level = INTERNAL_AUDIO_BUSES[dial.category].stepBy(ticks);

      this.host.logger.debug(`${dial.category} volume → ${level} (ticks=${ticks})`);

      return;
    }

    const intent = turnIntent(dial.category, ticks > 0);

    if (!intent) return;

    await tapTimes(Math.min(Math.abs(ticks), MAX_STEPS_PER_TURN), async () => {
      const isSent = (await this.host.send(intent, action.id, "tap")) === "sent";

      // One for each step that went out, so that they can be counted by ear (#1455).
      if (isSent) tickIRacingVolumeStep(ticks > 0 ? "up" : "down");

      return isSent;
    });
  }

  /** Every press acts at once: the dial has no long press to tell it from. */
  async down(action: IDeckActionContext, dial: AudioDialSettings): Promise<void> {
    const ctx = this.inputContext(action, dial, "down");

    if (!ctx) return;

    if (dial.pressAction === "none") return;

    if (isPressUnavailable(dial)) {
      this.host.logger.warn(`${PRESS_LABELS[dial.pressAction]} is not available for this dial (${dial.category})`);

      return;
    }

    this.host.logger.info("Audio dial pressed");
    this.host.logger.debug(`Press: ${dial.pressAction}, ${dial.category}`);

    if (dial.pressAction === "push-to-talk") return this.talk(ctx);

    const intent = dialPressIntent(dial);

    if (intent) await this.host.send(intent, action.id, "tap");
    else if (isInternalAudioCategory(dial.category)) INTERNAL_AUDIO_BUSES[dial.category].toggle(this.host.logger);
  }

  /** The end of the press closes the microphone: the plugin sees to that for every hold. */
  up(contextId: string): void {
    const ctx = this.contextsState.get(contextId);

    if (!ctx) return;

    ctx.talking = null;
    this.showOnAir(ctx, false);
  }

  /** The plugin has closed every microphone, also of a dial that is still held. */
  simGone(): void {
    for (const contextId of this.contextsState.keys()) this.up(contextId);
  }

  private async talk(ctx: AudioDialContext): Promise<void> {
    const press = Symbol("press");

    ctx.talking = press;

    const outcome = await this.host.send("voiceChat.pushToTalk", ctx.action.id, "hold");

    // Not once it was released in the meantime, nor for a later press.
    if (outcome === "sent" && ctx.talking === press) this.showOnAir(ctx, true);
  }

  private showOnAir(ctx: AudioDialContext, onAir: OnAir): void {
    if (ctx.isOnAir === onAir) return;

    ctx.isOnAir = onAir;
    this.host.setOnAir(ctx.action.id, onAir);
  }

  protected override createContext(action: IDeckActionContext, dial: AudioDialSettings): AudioDialContext {
    return { dial, action, talking: null, isOnAir: false };
  }

  protected override refreshContext(ctx: AudioDialContext, action: IDeckActionContext, dial: AudioDialSettings): void {
    ctx.action = action;
    ctx.dial = dial;
  }
}
