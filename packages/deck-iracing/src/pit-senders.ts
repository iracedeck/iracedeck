/**
 * The pit commands of iRacing's table that go through its SDK (#714). iRacing
 * takes them only while the driver is in the car, and answers nothing: "sent"
 * is all there is to know.
 */
import type { IntentSenders } from "@iracedeck/deck-core";
import { type PitCommand, tireIndexOf } from "@iracedeck/iracing-sdk";
import type { SendOutcome } from "@iracedeck/sim-contract";

import type { IRACING_ROUTES } from "./intent-routes.js";
import { getCommands, getController } from "./sdk-singleton.js";

type Senders = IntentSenders<typeof IRACING_ROUTES>;

const outcomeOf = (isSent: boolean): SendOutcome => (isSent ? "sent" : "not-sent");

const send = (command: (pit: PitCommand) => boolean) => (): SendOutcome => outcomeOf(command(getCommands().pit));

/**
 * iRacing takes no 0: `fuel(0)` asks for the amount already set. So for none
 * the amount is brought down to the least there is and then taken off.
 */
function setRefuelAmount(pit: PitCommand, litres: number): boolean {
  if (litres > 0) return pit.fuel(litres);

  const isLowered = pit.fuel(1);

  return pit.clearFuel() && isLowered;
}

export const PIT_SENDERS = {
  "pit.clearAll": send((pit) => pit.clear()),
  "pit.setRefuelAmount": ({ value }) =>
    Number.isFinite(value) ? outcomeOf(setRefuelAmount(getCommands().pit, Math.round(value))) : "not-sent",
  "pit.requestRefuel": send((pit) => pit.fuel(0)),
  "pit.cancelRefuel": send((pit) => pit.clearFuel()),
  "pit.clearTires": send((pit) => pit.clearTires()),
  "pit.setTireCompound": ({ value }) => {
    const index = tireIndexOf(getController().getSessionInfo(), value);

    return index === null ? "not-sent" : outcomeOf(getCommands().pit.tireCompound(index));
  },
  "pit.requestTearoff": send((pit) => pit.windshield()),
  "pit.cancelTearoff": send((pit) => pit.clearWindshield()),
  "pit.requestFastRepair": send((pit) => pit.fastRepair()),
  "pit.cancelFastRepair": send((pit) => pit.clearFastRepair()),
} satisfies Pick<Senders, Extract<keyof Senders, `pit.${string}`>>;
