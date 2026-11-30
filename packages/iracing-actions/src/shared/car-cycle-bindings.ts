/**
 * iRacing's Next Car / Previous Car key bindings, shared across actions (issue
 * #1277).
 *
 * iRacing has one Next Car control (default `V`) and one Previous Car control
 * (default `Shift+V`): Next Car focuses the car ahead ON TRACK, Previous Car
 * the car behind. Two actions tap them — Replay Control's Next Car / Previous
 * Car modes, and Camera Controls' Cycle by Track Order on the keypad (CAR
 * AHEAD / CAR BEHIND) and the dial. Letting the sim pick the car is what keeps
 * both right inside a replay, where the live field we could read is not the
 * field the driver is watching.
 *
 * One sim control, one setting: both actions read the SAME two global keys, so
 * the user says which key Next Car is on in one place and the two actions
 * cannot drift apart. The key names keep their original `replayControl`
 * prefix because they are persisted user settings. This module is the single
 * home for them and is dependency-free on purpose, so neither action imports
 * the other (the `spotter-bindings.ts` / `sub-camera-bindings.ts` pattern).
 * The user-facing defaults live in `actions/data/key-bindings.json`, listed
 * under both `replayControl` and `cameraControls` with the same `setting`; a
 * test cross-checks both sections against the keys and the defaults below.
 */

export const CAR_CYCLE_BINDING_KEYS = {
  next: "replayControlNextCar",
  previous: "replayControlPrevCar",
} as const;

/** Both keys, in the order the PIs list them — for "either is unset" checks. */
export const CAR_CYCLE_BINDING_KEY_LIST: readonly string[] = [
  CAR_CYCLE_BINDING_KEYS.next,
  CAR_CYCLE_BINDING_KEYS.previous,
];

/** The binding a cycle direction taps: `next` → Next Car (the car ahead), `previous` → Previous Car. */
export function carCycleBindingKey(direction: "next" | "previous"): string {
  return CAR_CYCLE_BINDING_KEYS[direction];
}

/**
 * Each key's default binding string — iRacing's own, `V` / `Shift+V`. Every
 * plugin hands it to `@iracedeck/settings`' `seedBindingDefaultsIfAbsent` at startup:
 * before #1277 Cycle by Track Order needed no binding, so an existing user who
 * never opened a Replay Control Next / Previous Car panel has neither key
 * stored, and their CAR AHEAD / CAR BEHIND keys would otherwise show the #612
 * warning and do nothing.
 *
 * Literals rather than a read of `key-bindings.json`, as `sub-camera-bindings.ts`
 * does: importing the JSON would bundle the whole file into every plugin for
 * two strings. A test cross-checks them against both of its sections.
 */
export const CAR_CYCLE_BINDING_DEFAULTS: Readonly<Record<string, string>> = Object.freeze({
  [CAR_CYCLE_BINDING_KEYS.next]: "V",
  [CAR_CYCLE_BINDING_KEYS.previous]: "Shift+V",
});

/**
 * The most Next / Previous Car taps one dial turn makes (#1840). A Track
 * Order turn taps once per detent, one after another inside its one
 * camera-switch waiter callback, and each tap holds the key for about 100 ms,
 * so a turn's taps take that long each to go out. A hard spin arriving as one
 * event of many detents is capped here so its taps are done within about half
 * a second and the camera stops close to when the spin did, rather than
 * running on for seconds; the rest of a long spin arrives as further events.
 * The waiter does not hold back another switch while the taps go out, so a
 * turn made meanwhile sends its own alongside them.
 */
export const MAX_TRACK_ORDER_TAPS_PER_TURN = 5;

/** The taps a Track Order turn of `ticks` detents makes: one per detent, capped. */
export function trackOrderTapCount(ticks: number): number {
  return Math.min(Math.abs(ticks), MAX_TRACK_ORDER_TAPS_PER_TURN);
}
