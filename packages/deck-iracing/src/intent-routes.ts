/**
 * How iRacing carries out each thing a driver can ask for (#714). Plain data
 * and no import that loads the SDK, so the generator of `action-comms.json`
 * reads it too (`@iracedeck/deck-iracing/intent-routes`).
 *
 * A binding's name is a stored setting: never rename one.
 */
import type { SimRouteTable } from "@iracedeck/sim-contract";

const binding = (name: string): { readonly method: "binding"; readonly binding: string } => ({
  method: "binding",
  binding: name,
});

export const IRACING_ROUTES = {
  "tractionControl.toggle": binding("setupTractionTcToggle"),
  "tractionControl.slot1.increase": binding("setupTractionTcSlot1Increase"),
  "tractionControl.slot1.decrease": binding("setupTractionTcSlot1Decrease"),
  "tractionControl.slot2.increase": binding("setupTractionTcSlot2Increase"),
  "tractionControl.slot2.decrease": binding("setupTractionTcSlot2Decrease"),
  "tractionControl.slot3.increase": binding("setupTractionTcSlot3Increase"),
  "tractionControl.slot3.decrease": binding("setupTractionTcSlot3Decrease"),
  "tractionControl.slot4.increase": binding("setupTractionTcSlot4Increase"),
  "tractionControl.slot4.decrease": binding("setupTractionTcSlot4Decrease"),
} satisfies SimRouteTable;
