/**
 * What a driver can ask for (#714): one closed list of names. A name says what
 * is wanted, never how a sim does it.
 */

/** Every intent there is. Once one is added here, no sim's table compiles until it answers for it. */
export const SIM_INTENTS = [
  "tractionControl.toggle",
  "tractionControl.slot1.increase",
  "tractionControl.slot1.decrease",
  "tractionControl.slot2.increase",
  "tractionControl.slot2.decrease",
  "tractionControl.slot3.increase",
  "tractionControl.slot3.decrease",
  "tractionControl.slot4.increase",
  "tractionControl.slot4.decrease",
] as const;

export type SimIntent = (typeof SIM_INTENTS)[number];
