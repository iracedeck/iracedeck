/**
 * The Session Info key's image, from what it shows and nothing else: it knows
 * no sim.
 */
import {
  generateBorderParts,
  generateTitleText,
  getGlobalBorderSettings,
  getGlobalTitleSettings,
  type KeyLook,
  renderIconTemplate,
  resolveBorderSettings,
  resolveIconColors,
  resolveTitleSettings,
  svgToDataUri,
} from "@iracedeck/deck-core";
import { getGlobalColors } from "@iracedeck/settings";

import sessionInfoTemplate from "../../../icons/session-info.svg";
import { generateGapsGraphic } from "./gaps.js";
import type { SessionInfoSettings } from "./session-info-settings.js";
import type { SessionInfoShown, ShownItem } from "./session-info-view.js";
import { generateTireTempsGraphic, TIRE_TEMPS_KEY_CANVAS } from "./tire-temps.js";
import { generateTrackWetnessGraphic } from "./track-wetness.js";
import { generateWindGraphic } from "./wind.js";

/** The value's size with no Font Size set, in SVG units. */
const DEFAULT_FONT_SIZE = 28;

export function drawSessionInfo(shown: SessionInfoShown, { fontSize }: SessionInfoSettings, look: KeyLook): string {
  const theme = resolveIconColors(sessionInfoTemplate, getGlobalColors(), look.colorOverrides);
  const backgroundColor = shown.colors?.background ?? theme.backgroundColor;
  const textColor = shown.colors?.text ?? theme.textColor;
  // The setting is in the key's 72 units, the drawing in 144.
  const valueSize = fontSize === undefined ? DEFAULT_FONT_SIZE : fontSize * 2;

  const title = resolveTitleSettings(sessionInfoTemplate, getGlobalTitleSettings(), look.titleOverrides, shown.title);
  const titleContent = title.showTitle
    ? generateTitleText({
        text: title.titleText,
        fontSize: title.fontSize,
        bold: title.bold,
        position: title.position,
        customPosition: title.customPosition,
        fill: textColor,
      })
    : "";
  const border = generateBorderParts(
    resolveBorderSettings(sessionInfoTemplate, getGlobalBorderSettings(), look.borderOverrides),
  );
  const { item } = shown;

  return svgToDataUri(
    renderIconTemplate(sessionInfoTemplate, {
      backgroundColor,
      titleContent,
      borderDefs: border.defs,
      borderContent: border.rects,
      graphicContent: drawGraphic(item, valueSize, textColor),
      value: item.kind === "value" ? item.text : "",
      valueFontSize: String(valueSize),
      valueY: String(88 + (valueSize - 44) / 3),
      // The title has its color already, so this one is the value's alone.
      textColor: (item.kind === "value" && item.color) || textColor,
    }),
  );
}

/** What an item draws in place of the template's value; nothing for one that is a value. */
function drawGraphic(item: ShownItem, valueSize: number, textColor: string): string {
  switch (item.kind) {
    case "value":
      return "";
    case "track-wetness":
      return generateTrackWetnessGraphic(item.level);
    case "gaps":
      return generateGapsGraphic(item.rows, valueSize, textColor);
    case "wind":
      return generateWindGraphic(item.wind, valueSize, textColor);
    case "tire-temps":
      return generateTireTempsGraphic(item.figures, TIRE_TEMPS_KEY_CANVAS, { fontSize: valueSize, textColor });
  }
}
