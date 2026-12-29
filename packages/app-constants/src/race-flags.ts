/**
 * The flags a driver can be shown, sim-neutral (#2142), and how each looks on a
 * key. Which flag counts when a sim shows several is the sim package's answer.
 */

/** A flag shown to the driver. `black` is a penalty or a disqualification, `repair` the black flag with an orange disc. */
export type RaceFlag = "red" | "black" | "repair" | "yellow" | "blue" | "white" | "checkered" | "green";

/** How a flag looks on a key. */
export interface RaceFlagLook {
  readonly label: string;
  readonly color: string;
  readonly textColor: string;
  /** Whether it keeps pulsing for as long as it is shown. */
  readonly pulse: boolean;
}

export const RACE_FLAG_LOOKS: Readonly<Record<RaceFlag, RaceFlagLook>> = {
  red: { label: "RED", color: "#e74c3c", textColor: "#ffffff", pulse: false },
  black: { label: "BLACK", color: "#1a1a1a", textColor: "#ffffff", pulse: true },
  repair: { label: "REPAIR", color: "#e67e22", textColor: "#ffffff", pulse: true },
  yellow: { label: "YELLOW", color: "#f1c40f", textColor: "#1a1a1a", pulse: false },
  blue: { label: "BLUE", color: "#3498db", textColor: "#ffffff", pulse: false },
  white: { label: "WHITE", color: "#e8e8e8", textColor: "#1a1a1a", pulse: false },
  checkered: { label: "FINISH", color: "#1a1a1a", textColor: "#ffffff", pulse: false },
  green: { label: "GREEN", color: "#2ecc71", textColor: "#ffffff", pulse: false },
};
