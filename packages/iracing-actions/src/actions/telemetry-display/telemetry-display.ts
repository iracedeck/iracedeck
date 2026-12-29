import {
  CommonSettings,
  ConnectionStateAwareAction,
  escapeXml,
  generateBorderParts,
  generateTitleText,
  getGlobalBorderSettings,
  getGlobalTitleSettings,
  renderIconTemplate,
  resolveBorderSettings,
  resolveIconColors,
  resolveTitleSettings,
  type SimKeyView,
  svgToDataUri,
} from "@iracedeck/deck-core";
import { getGlobalColors } from "@iracedeck/settings";
import z from "zod";

import telemetryDisplayTemplate from "../../../icons/telemetry-display.svg";
import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";

/**
 * @internal Exported for testing
 */
export const TelemetryDisplaySettings = CommonSettings.extend({
  template: z.string().default("#{{self.car_number}}\n{{self.first_name}}"),
  title: z.string().default("I AM"),
  fontSize: z.coerce.number().default(15),
});

export type TelemetryDisplaySettings = z.infer<typeof TelemetryDisplaySettings>;

/**
 * @internal Exported for testing
 */
export function generateValueContent(value: string, fontSize: number, textColor: string): string {
  const lines = value.split("\n").filter((line) => line.length > 0);
  const baseY = 88 + (fontSize - 44) / 3;
  const lineHeight = fontSize * 1.2;

  if (lines.length <= 1) {
    const text = lines[0] ?? "";

    return `<text x="72" y="${baseY}" text-anchor="middle" fill="${textColor}" font-family="Arial, sans-serif" font-size="${fontSize}" font-weight="bold">${escapeXml(text)}</text>`;
  }

  const totalBlockHeight = (lines.length - 1) * lineHeight;
  const startY = baseY - totalBlockHeight / 2;

  return lines
    .map((line, i) => {
      const y = startY + i * lineHeight;

      return `<text x="72" y="${y}" text-anchor="middle" fill="${textColor}" font-family="Arial, sans-serif" font-size="${fontSize}" font-weight="bold">${escapeXml(line)}</text>`;
    })
    .join("\n    ");
}

/**
 * @internal Exported for testing
 */
export function generateTelemetryDisplaySvg(title: string, value: string, settings: TelemetryDisplaySettings): string {
  const colors = resolveIconColors(telemetryDisplayTemplate, getGlobalColors(), settings.colorOverrides);
  const textColor = colors.textColor;

  const valueContent = generateValueContent(value, settings.fontSize * 2, textColor);

  const resolvedTitle = resolveTitleSettings(
    telemetryDisplayTemplate,
    getGlobalTitleSettings(),
    settings.titleOverrides,
    title,
  );

  const titleContent = resolvedTitle.showTitle
    ? generateTitleText({
        text: resolvedTitle.titleText,
        fontSize: resolvedTitle.fontSize,
        bold: resolvedTitle.bold,
        position: resolvedTitle.position,
        customPosition: resolvedTitle.customPosition,
        fill: textColor,
      })
    : "";

  const border = resolveBorderSettings(telemetryDisplayTemplate, getGlobalBorderSettings(), settings.borderOverrides);
  const borderSvg = generateBorderParts(border);

  const svg = renderIconTemplate(telemetryDisplayTemplate, {
    ...colors,
    titleContent,
    borderDefs: borderSvg.defs,
    borderContent: borderSvg.rects,
    valueContent,
  });

  return svgToDataUri(svg);
}

/**
 * Telemetry Display Action
 * Shows the user's own text on a key, the template variables in it filled in.
 *
 * The values come from deck-core's combined template context, whichever source
 * answers them, so the action itself knows no sim (#1736). Its text is the
 * view's `texts`, so `BaseAction` resolves it, and again only when a value in it
 * may have changed (#2147).
 */
export const TELEMETRY_DISPLAY_UUID = "com.iracedeck.sd.core.telemetry-display" as const;

export class TelemetryDisplay extends ConnectionStateAwareAction<TelemetryDisplaySettings> {
  protected override readonly keyView: SimKeyView = {
    readSettings: (stored) =>
      parseKeepingValidFields(TelemetryDisplaySettings, stored, debugDroppedFields(this.logger)),
    texts: ({ title, template }) => ({ title, value: template }),
    // Everything it shows is in its texts.
    view: () => null,
    draw: (_shown, settings, { titleOverrides }, { title, value }) => {
      const { text, hasSource } = value;

      // Without a source the literal text left over (`Speed: `) says nothing.
      return generateTelemetryDisplaySvg(title.text, hasSource ? text || "---" : "---", {
        ...settings,
        titleOverrides,
      });
    },
  } satisfies SimKeyView<TelemetryDisplaySettings, null, unknown, "title" | "value">;
}
