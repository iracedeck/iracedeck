/**
 * What each mode of Tire Service asks for (#714), declared once: the settings
 * page's status line and the docs read it too. No icons, so the generator of
 * `data/action-comms.json` can import it.
 */
import type { ModeNeeds } from "@iracedeck/deck-core";
import { one } from "@iracedeck/sim-contract";

/** The two that ask for tires go through iRacing's chat, by its own pit macros. */
export const TIRE_SERVICE_COMMANDS = {
  "change-all-tires": { method: "chat" },
  "clear-tires": one("pit.clearTires"),
  "change-compound": one("pit.setTireCompound"),
  "toggle-tires": { method: "chat" },
} satisfies Readonly<Record<string, ModeNeeds>>;
