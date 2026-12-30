/**
 * Phase 4 (#1349; 3 until #1112): the native input layer — keyboard, clipboard — and the PNG
 * rasterizer for device-bound icons.
 */
import { initializeClipboard, initializeKeyboard, initializeRasterizer } from "@iracedeck/deck-core";
import { IRacingNative } from "@iracedeck/iracing-native";
import { createSvgRasterizer } from "@iracedeck/rasterizer";
import { join } from "node:path";

import type { Core, Input } from "../types.js";

export function initInput(core: Core): Input {
  // Initialize keyboard for hotkey actions with scan code support for non-US layouts
  const native = new IRacingNative();
  const keyboard = initializeKeyboard(
    core.adapter.createLogger("Keyboard"),
    (scanCodes) => native.sendScanKeyDown(scanCodes),
    (scanCodes) => native.sendScanKeyUp(scanCodes),
    (chords) => native.sendScanKeySequence(chords),
  );
  // A key held on a timer or by the user is still down when the plugin stops: let it up (#1911).
  process.on("exit", () => keyboard.releaseAll());

  // Initialize clipboard for paste-based action flows (e.g. race-admin "Type in Chat").
  // Pasting itself uses the keyboard service above (Ctrl+V).
  initializeClipboard(core.adapter.createLogger("Clipboard"), (text) => native.setClipboardText(text));

  // Rasterize device-bound SVG icons to PNG in-plugin (#642). When the flag is
  // off, the service stays uninitialized and adapters pass SVG through as before.
  // So it does when resvg failed to load (#1694): `initCore` read that status,
  // and its diagnosis logs the failure with its cause, so nothing is tried here.
  if (__FEATURE_PNG_RASTERIZATION__ && core.nativeAddons.rasterizer.kind !== "load-failed") {
    const rasterizerLogger = core.adapter.createLogger("Rasterizer");

    try {
      initializeRasterizer(
        createSvgRasterizer({ fontsDir: join(core.binDir, "..", "assets", "fonts") }),
        rasterizerLogger,
      );
    } catch (err) {
      // Fonts missing or resvg init failed — stay uninitialized so adapters
      // fall back to sending SVG, instead of crashing the whole plugin.
      rasterizerLogger.warn(`PNG rasterization disabled: ${err}`);
    }
  }

  return { native };
}
