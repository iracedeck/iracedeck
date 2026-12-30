import {
  assembleIcon,
  CommonSettings,
  focusIRacingBeforeInput,
  generateIconText,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  getTemplateContext,
  type IDeckDialDownEvent,
  type IDeckDialRotateEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckWillAppearEvent,
  keybind,
  migrationUpdate,
  renderIconTemplate,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveTitleSettings,
  type SimKeyView,
  svgToDataUri,
  waitForQueuedKeys,
} from "@iracedeck/deck-core";
import { getCommands, SimIRacingAction } from "@iracedeck/deck-iracing";
import cancelIcon from "@iracedeck/icons/chat/cancel.svg";
import openChatIcon from "@iracedeck/icons/chat/open-chat.svg";
import replyIcon from "@iracedeck/icons/chat/reply.svg";
import toggleIcon from "@iracedeck/icons/chat/toggle.svg";
import whisperIcon from "@iracedeck/icons/chat/whisper.svg";
import { buildTemplateContext } from "@iracedeck/iracing-sdk";
import { getGlobalColors, getGlobalSettings } from "@iracedeck/settings";
import { resolveTemplate } from "@iracedeck/template-engine";
import z from "zod";

import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { migrateRespondPmToReply } from "./migrate-respond-pm.js";

/**
 * SVG template for send-message mode: large chat bubble with text inside.
 * Has the same background as other chat modes, with a black-filled bubble for contrast.
 */
const SEND_MESSAGE_TEMPLATE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">
  <desc>{"colors":{"backgroundColor":"#2a3a4a","textColor":"#ffffff","graphic1Color":"#4a90d9","graphic2Color":"#000000"}}</desc>
  <g>
    <rect x="0" y="0" width="144" height="144" fill="{{backgroundColor}}"/>
    <path d="M28 28 h90 a12 12 0 0 1 12 12 v68 a12 12 0 0 1-12 12 H58 l-8 16 l-8 -16 H26 a12 12 0 0 1-12-12 V40 a12 12 0 0 1 12-12 z"
          fill="{{graphic2Color}}" stroke="{{graphic1Color}}" stroke-width="5" stroke-linejoin="round"/>
    {{textElement}}
  </g>
</svg>`;

/**
 * SVG template for macro mode: large chat bubble with text inside (no background).
 * Matches the old do-chat-macro.svg style.
 */
const MACRO_TEMPLATE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">
  <desc>{"colors":{"backgroundColor":"#2a3a4a","textColor":"#ffffff","graphic1Color":"#4a90d9","graphic2Color":"none"}}</desc>
  <g>
    <rect x="0" y="0" width="144" height="144" fill="{{backgroundColor}}"/>
    <path d="M28 28 h90 a12 12 0 0 1 12 12 v68 a12 12 0 0 1-12 12 H58 l-8 16 l-8 -16 H26 a12 12 0 0 1-12-12 V40 a12 12 0 0 1 12-12 z"
          fill="{{graphic2Color}}" stroke="{{graphic1Color}}" stroke-width="5" stroke-linejoin="round"/>
    {{textElement}}
  </g>
</svg>`;

type ChatMode = "send-message" | "macro" | "reply" | "whisper" | "toggle" | "open-chat" | "cancel";

/**
 * Title configuration for each static chat mode (icon modes only, not send-message/macro)
 */
const CHAT_TITLES: Partial<Record<ChatMode, string>> = {
  "open-chat": "CHAT\nOPEN",
  reply: "CHAT\nREPLY",
  whisper: "CHAT\nWHISPER",
  toggle: "CHAT\nON/OFF",
  cancel: "CHAT\nCANCEL",
};

/**
 * Standalone SVG templates for standard chat modes (imported from @iracedeck/icons).
 * Send-message and macro modes use separate inline templates with dynamic text.
 */
const CHAT_ICONS: Partial<Record<ChatMode, string>> = {
  "open-chat": openChatIcon,
  reply: replyIcon,
  whisper: whisperIcon,
  toggle: toggleIcon,
  cancel: cancelIcon,
};

/**
 * @internal Exported for testing
 *
 * Mapping from keyboard-based chat modes to global settings keys.
 * SDK-based modes are NOT included.
 */
export const CHAT_GLOBAL_KEYS: Record<string, string> = {
  whisper: "chatWhisper",
  toggle: "chatToggle",
};

/**
 * @internal Exported for testing
 */
export const ChatSettings = CommonSettings.extend({
  mode: z.enum(["send-message", "macro", "reply", "whisper", "toggle", "open-chat", "cancel"]).default("send-message"),
  message: z.string().default(""),
  macroNumber: z.coerce.number().min(1).max(15).default(1),
  iconColor: z.string().default("#4a90d9"),
  keyText: z.string().default(""),
  fontSize: z.coerce.number().min(5).max(36).default(11),
});

export type ChatSettings = z.infer<typeof ChatSettings>;

/**
 * @internal Exported for testing
 *
 * Generates an SVG data URI icon for the chat action.
 * Supports user-configurable icon color and key text.
 *
 * For "send-message" mode: renders a large chat bubble with message text inside.
 * For other modes: renders icon with accent color and labels below.
 */
export function generateChatSvg(settings: ChatSettings, bindingMissing = false): string {
  const { mode, iconColor, keyText } = settings;

  // Special handling for send-message mode: render text inside the bubble
  if (mode === "send-message") {
    return generateSendMessageSvg(settings);
  }

  // Special handling for macro mode: bubble with "Macro" + number or custom text
  if (mode === "macro") {
    return generateMacroSvg(settings);
  }

  // For other modes: use standalone SVG templates from @iracedeck/icons
  const iconSvg = CHAT_ICONS[mode] || CHAT_ICONS["open-chat"]!;

  // keyText provides a legacy per-action label override (falls back to mode default)
  const trimmedKeyText = keyText?.trim();
  const defaultTitle = trimmedKeyText
    ? trimmedKeyText.replace(/\r?\n/g, "\n")
    : (CHAT_TITLES[mode] ?? CHAT_TITLES["open-chat"]!);

  const colors = resolveIconColors(iconSvg, getGlobalColors(), settings.colorOverrides);
  const title = resolveTitleSettings(iconSvg, getGlobalTitleSettings(), settings.titleOverrides, defaultTitle);

  const border = resolveBorderSettings(iconSvg, getGlobalBorderSettings(), settings.borderOverrides);

  // Include iconColor as 'color' so the chat icon's {{color}} accent placeholder resolves
  const graphic = resolveGraphicSettings(getGlobalGraphicSettings(), settings.graphicOverrides);

  return assembleIcon({
    graphicSvg: iconSvg,
    colors: { ...colors, color: iconColor },
    title,
    border,
    graphic,
    bindingMissing,
  });
}

/**
 * @internal Exported for testing
 *
 * Generates SVG for send-message mode: large chat bubble with text inside.
 */
export function generateSendMessageSvg(settings: ChatSettings): string {
  const { keyText, message, fontSize, iconColor } = settings;
  // Prefer keyText, fall back to message
  const displayText = keyText?.trim() || message?.trim() || "";

  // Normalize line endings and filter empty lines
  const normalizedText = displayText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("\n");

  // Resolve colors: map legacy iconColor to graphic1Color if no override set
  const colors = resolveIconColors(SEND_MESSAGE_TEMPLATE, getGlobalColors(), {
    ...settings.colorOverrides,
    graphic1Color: settings.colorOverrides?.graphic1Color || iconColor,
  });

  // Adjust vertical position based on font size (144x144 coordinates)
  const scaledFontSize = fontSize * 2;
  const baseY = 80 + ((fontSize - 11) / 3) * 2;

  // Generate text element positioned inside the bubble
  const textElement = normalizedText
    ? generateIconText({
        text: normalizedText,
        fontSize: scaledFontSize,
        baseY,
        centerX: 72,
        lineHeightMultiplier: 1.2,
        fill: colors.textColor,
      })
    : "";

  const svg = renderIconTemplate(SEND_MESSAGE_TEMPLATE, { ...colors, textElement });

  return svgToDataUri(svg);
}

/**
 * @internal Exported for testing
 *
 * Generates SVG for macro mode: chat bubble with "Macro" + number or custom text.
 * Matches the old do-chat-macro style.
 */
export function generateMacroSvg(settings: ChatSettings): string {
  const { keyText, macroNumber, fontSize, iconColor } = settings;
  const trimmedText = keyText?.trim();
  let textElement: string;

  // Resolve colors: map legacy iconColor to graphic1Color if no override set
  const colors = resolveIconColors(MACRO_TEMPLATE, getGlobalColors(), {
    ...settings.colorOverrides,
    graphic1Color: settings.colorOverrides?.graphic1Color || iconColor,
  });

  if (trimmedText) {
    // Custom text: normalize line endings and filter empty lines
    const normalizedText = trimmedText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .join("\n");

    // Adjust vertical position based on font size (144x144 coordinates)
    const scaledFontSize = fontSize * 2;
    const baseY = 80 + ((fontSize - 10) / 3) * 2;

    textElement = generateIconText({
      text: normalizedText,
      fontSize: scaledFontSize,
      baseY,
      centerX: 72,
      lineHeightMultiplier: 1.2,
      fill: colors.textColor,
    });
  } else {
    // Default: "Macro" text on top, large number below (144x144 coordinates)
    textElement = generateIconText({
      text: "Macro",
      fontSize: 20,
      baseY: 60,
      centerX: 72,
      lineHeightMultiplier: 1.2,
      fill: colors.textColor,
    });
    textElement += generateIconText({
      text: String(macroNumber),
      fontSize: 50,
      baseY: 104,
      centerX: 72,
      lineHeightMultiplier: 1.2,
      fill: colors.textColor,
    });
  }

  const svg = renderIconTemplate(MACRO_TEMPLATE, { ...colors, textElement });

  return svgToDataUri(svg);
}

/**
 * Chat Action
 * Provides text chat operations (open, reply, whisper, respond to last PM,
 * cancel, send message, macros).
 * SDK-based modes use chat commands; whisper uses global key binding.
 */
export const CHAT_UUID = "com.iracedeck.sd.core.chat" as const;

export class Chat extends SimIRacingAction<ChatSettings> {
  protected override readonly keyView: SimKeyView = {
    readSettings: (stored) => this.parseSettings(stored),
    needs: ({ mode }) => {
      const binding = CHAT_GLOBAL_KEYS[mode];

      return binding ? keybind(binding) : null;
    },
    texts: ({ keyText, message }) => ({ keyText, message }),
    // Everything it shows is in its texts and settings.
    view: () => null,
    draw: (_shown, settings, { titleOverrides, bindingMissing }, { keyText, message }) =>
      generateChatSvg({ ...settings, keyText: keyText.text, message: message.text, titleOverrides }, bindingMissing),
  } satisfies SimKeyView<ChatSettings, null, unknown, "keyText" | "message">;

  override async onWillAppear(ev: IDeckWillAppearEvent<ChatSettings>): Promise<void> {
    await super.onWillAppear(ev);
    await this.migrateSettings(ev);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<ChatSettings>): Promise<void> {
    await super.onDidReceiveSettings(ev);
    await this.migrateSettings(ev);
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<ChatSettings>): Promise<void> {
    this.logger.info("Key down received");
    const settings = this.parseSettings(ev.payload.settings);
    await this.executeMode(settings.mode, settings);
  }

  override async onDialDown(ev: IDeckDialDownEvent<ChatSettings>): Promise<void> {
    this.logger.info("Dial down received");
    const settings = this.parseSettings(ev.payload.settings);
    await this.executeMode(settings.mode, settings);
  }

  override async onDialRotate(_ev: IDeckDialRotateEvent<ChatSettings>): Promise<void> {
    this.logger.debug("Dial rotation ignored for chat action");
  }

  private parseSettings(raw: unknown): ChatSettings {
    const { migrated } = migrateRespondPmToReply(raw);

    return parseKeepingValidFields(ChatSettings, migrated, debugDroppedFields(this.logger));
  }

  /**
   * Rewrite a legacy `mode: "respond-pm"` to `mode: "reply"` in the stored
   * settings, so the legacy value is permanently dropped (#1794). Whether it
   * applies is decided on the settings this event delivered; the rewrite is
   * applied onto the context's newest record, so it keeps the
   * `addedWithVersion` stamp and any newer Property Inspector change. A failed
   * write is warned by `updateSettings` and never thrown: the runtime always
   * reads through `parseSettings`, which migrates too.
   */
  private async migrateSettings(
    ev: IDeckWillAppearEvent<ChatSettings> | IDeckDidReceiveSettingsEvent<ChatSettings>,
  ): Promise<void> {
    const update = migrationUpdate(ev.payload.settings, migrateRespondPmToReply);

    if (update) await this.updateSettings(ev, update);
  }

  private async executeMode(mode: ChatMode, settings: ChatSettings): Promise<void> {
    switch (mode) {
      // SDK-based modes
      case "open-chat":
        await this.executeSdkBeginChat();
        break;
      case "reply":
        await this.executeSdkReply();
        break;
      case "cancel":
        await this.executeSdkCancel();
        break;
      case "send-message":
        await this.executeSdkSendMessage(settings.message);
        break;
      case "macro":
        await this.executeSdkMacro(settings.macroNumber);
        break;

      // Keyboard-based modes
      case "whisper":
      case "toggle": {
        const settingKey = CHAT_GLOBAL_KEYS[mode];

        if (!settingKey) {
          this.logger.warn(`No global key mapping for mode: ${mode}`);

          return;
        }

        await this.tapBinding(settingKey);
        break;
      }
    }
  }

  private async executeSdkBeginChat(): Promise<void> {
    const chat = getCommands().chat;

    // A key still waiting its turn would be typed into the chat box (#1911).
    await waitForQueuedKeys();
    // The broadcast itself needs no focus; the typing the driver is about to
    // do into the prompt it opens does (#977). Under `required` nothing else
    // focuses first, so the prompt would open behind the foreground app and
    // every character typed would go to that app instead.
    focusIRacingBeforeInput();
    const success = chat.beginChat();
    this.logger.info("Open chat executed");
    this.logger.debug(`Result: ${success}`);
  }

  private async executeSdkReply(): Promise<void> {
    const chat = getCommands().chat;

    await waitForQueuedKeys();
    // Same as Open Chat: the reply prompt is typed into by the driver (#977).
    focusIRacingBeforeInput();
    const success = chat.reply();
    this.logger.info("Reply executed");
    this.logger.debug(`Result: ${success}`);
  }

  private async executeSdkCancel(): Promise<void> {
    const chat = getCommands().chat;

    // Behind an Open Chat or Reply that still waits, or that would open the chat again (#1911).
    await waitForQueuedKeys();
    const success = chat.cancel();
    this.logger.info("Cancel chat executed");
    this.logger.debug(`Result: ${success}`);
  }

  private async executeSdkSendMessage(message: string): Promise<void> {
    const trimmed = message?.trim();

    if (!trimmed) {
      this.logger.warn("No message configured");

      return;
    }

    // Collapse newlines into spaces (textarea allows multiline editing but chat is single-line)
    let resolvedMessage = trimmed.replace(/\r?\n/g, " ").replace(/\s{2,}/g, " ");

    // Resolve template variables if message contains {{...}} placeholders
    if (resolvedMessage.includes("{{")) {
      // The sim's part is built at the press, so the message says what is true now.
      const context = getTemplateContext(buildTemplateContext(this.sdkController));
      resolvedMessage = resolveTemplate(resolvedMessage, context);
      this.logger.debug(`Resolved template: "${resolvedMessage}"`);
    }

    const globalSettings = getGlobalSettings();
    const chat = getCommands().chat;
    const success = await chat.sendMessage(resolvedMessage, {
      openToPasteDelayMs: globalSettings.chatOpenToPasteDelayMs,
      pasteToEnterDelayMs: globalSettings.chatPasteToEnterDelayMs,
      enterToCloseDelayMs: globalSettings.chatEnterToCloseDelayMs,
    });

    if (success) {
      this.logger.info("Send message executed");
    } else {
      this.logger.warn("Failed to send message");
    }

    this.logger.debug(`Result: ${success}`);
  }

  private async executeSdkMacro(macroNumber: number): Promise<void> {
    const chat = getCommands().chat;

    await waitForQueuedKeys();
    const success = chat.macro(macroNumber);
    this.logger.info("Chat macro executed");
    this.logger.debug(`Macro number: ${macroNumber}, result: ${success}`);
  }
}
