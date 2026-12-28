/**
 * What each mode of an action asks for (#714), declared once: the action, the
 * settings page's status line, the missing-binding warning and the docs all
 * read it, joined with the sim's own table of routes.
 */
import type { SimIntent } from "./intents.js";

/** A mode that asks for one thing. */
export interface OneIntent {
  readonly kind: "one";
  readonly intent: SimIntent;
}

/** A mode that needs every one of these: a key that steps both ways, or a dial. */
export interface AllIntents {
  readonly kind: "all";
  readonly intents: readonly SimIntent[];
}

/** A mode that works with any one of these. */
export interface AnyIntent {
  readonly kind: "any";
  readonly intents: readonly SimIntent[];
}

/** A mode whose intent another setting picks: `setting` names it, `intents` has one per value. */
export interface IntentBySetting {
  readonly kind: "by-setting";
  readonly setting: string;
  readonly intents: Readonly<Record<string, SimIntent>>;
}

export type ModeCommands = OneIntent | AllIntents | AnyIntent | IntentBySetting;

export function one(intent: SimIntent): OneIntent {
  return { kind: "one", intent };
}

export function all(...intents: readonly SimIntent[]): AllIntents {
  return { kind: "all", intents };
}

export function any(...intents: readonly SimIntent[]): AnyIntent {
  return { kind: "any", intents };
}

export function bySetting(setting: string, intents: Readonly<Record<string, SimIntent>>): IntentBySetting {
  return { kind: "by-setting", setting, intents };
}
