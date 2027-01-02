/**
 * What a Camera Controls dial (#803) stores, under the action's `dial` key.
 */
import { z } from "zod";

import { dialAppearanceFields } from "../../shared/dial-box.js";
import { AutoGroupPickField, AutoGroupSubsetField } from "./auto-group-pick.js";

/** The cycle target the dial rotates through. */
export const DIAL_MODES = ["camera", "sub-camera", "car-number", "race-position", "track-order", "driving"] as const;
export type DialMode = (typeof DIAL_MODES)[number];

/** What the dial's button and touch strip can run. */
export const GESTURE_ACTIONS = [
  "none",
  "focus-my-car",
  "change-camera",
  "focus-on-leader",
  "focus-on-incident",
  "focus-on-most-exciting",
  "auto-group",
] as const;
export type GestureSlot = (typeof GESTURE_ACTIONS)[number];

/**
 * Dial-surface settings, stored under the `dial` root key. All fields default,
 * so a keypad-only instance (or a fresh dial) parses `{}` to a full object.
 */
export const DialSettings = z
  .object({
    // Which target rotation drives. Default "car-number" — the marquee
    // broadcast/spectate flip-through-the-field use case (issue #803). The
    // preprocess maps the pre-rework enum value "car" onto "car-number" so a
    // persisted legacy dial keeps working (its gestures / colors untouched).
    mode: z.preprocess((v) => (v === "car" ? "car-number" : v), z.enum(DIAL_MODES).default("car-number")),
    // Inverts the active mode's rotation mapping (issues #884, #973).
    // Deliberately NO migration, for either flip: an unchecked box means the
    // CURRENT default, so on a number-primary mode checking it restores the
    // pre-flip feel (clockwise raises the number) and on every other mode it
    // flips clockwise to "previous". A migration keyed on the stored mode would
    // be unsound anyway — the flag is per-dial, and the user can change
    // `mode` afterwards. The union+transform is the sdpi checkbox convention —
    // z.coerce.boolean() would turn the persisted string "false" into true.
    reverseRotation: z
      .union([z.boolean(), z.string()])
      .transform((val) => val === true || val === "true")
      .default(false),
    // Push (short press) — fires on dialUp. Default None (blind-safe rule).
    pressAction: z.enum(GESTURE_ACTIONS).default("none"),
    // Long Press (held dial button past the threshold, no rotation) — fires on dialUp.
    longPressAction: z.enum(GESTURE_ACTIONS).default("none"),
    // Tap Display (touch-strip tap, hold === false). Default None for VR safety.
    tapAction: z.enum(GESTURE_ACTIONS).default("none"),
    // Long Touch (touch-strip tap, hold === true). Default None for VR safety.
    longTouchAction: z.enum(GESTURE_ACTIONS).default("none"),
    // The Auto Group gesture's own list and pick order (#1656, spec decision
    // 9): the key's fields, with the same defaults and `.catch`, so junk in
    // either degrades that field alone and never resets the dial's Mode and
    // gestures through the `dial` root's catch.
    autoGroupSubset: AutoGroupSubsetField,
    autoGroupPick: AutoGroupPickField,
    // Dash-box appearance overrides (colors, issue #811).
    ...dialAppearanceFields,
  })
  // prefault (not default): a missing `dial` parses {} THROUGH the schema so
  // the per-field defaults apply — same shape as a partially-persisted object.
  .prefault({});

export type DialSettings = z.infer<typeof DialSettings>;
