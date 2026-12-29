import type { SwappedBindingPair } from "@iracedeck/settings";

/**
 * The camera editor bindings whose increase and decrease defaults had each
 * other's key until #2192, with the wrong defaults they had. Every plugin passes
 * this to `migrateSwappedBindingDefaults` at startup, so users who stored the
 * wrong pair get the right one. The values are history: never update them when a
 * default changes.
 */
export const CAMERA_EDITOR_SWAPPED_BINDING_DEFAULTS: readonly SwappedBindingPair[] = [
  pair("camEditLongitude", "S", "W"),
  pair("camEditAltitude", "Alt+S", "Alt+W"),
  pair("camEditKeyStep", "-", "="),
  pair("camEditVanishX", "Alt+X", "Ctrl+X"),
  pair("camEditVanishY", "Alt+Y", "Ctrl+Y"),
  pair("camEditBlimpRadius", "Ctrl+H", "Ctrl+G"),
  pair("camEditBlimpVelocity", "Alt+H", "Alt+G"),
  pair("camEditFNumber", "Alt+U", "Alt+I"),
  pair("camEditFocusDepth", "Ctrl+U", "Ctrl+I"),
];

function pair(prefix: string, oldIncrease: string, oldDecrease: string): SwappedBindingPair {
  return {
    first: { setting: `${prefix}Increase`, oldDefault: oldIncrease },
    second: { setting: `${prefix}Decrease`, oldDefault: oldDecrease },
  };
}
