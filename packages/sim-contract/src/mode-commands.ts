/**
 * What each mode of an action asks for (#714), declared once: the action, the
 * settings page's status line, the missing-binding warning and the docs all
 * read it, joined with the sim's own table of routes.
 */
import type { SimIntent } from "./intents.js";

/** A mode that asks for one thing. */
export interface OneIntent<Intent extends SimIntent = SimIntent> {
  readonly kind: "one";
  readonly intent: Intent;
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
export interface IntentBySetting<
  Intents extends Readonly<Record<string, SimIntent>> = Readonly<Record<string, SimIntent>>,
> {
  readonly kind: "by-setting";
  readonly setting: string;
  readonly intents: Intents;
}

export type ModeCommands = OneIntent | AllIntents | AnyIntent | IntentBySetting;

export function one<const Intent extends SimIntent>(intent: Intent): OneIntent<Intent> {
  return { kind: "one", intent };
}

export function all(...intents: readonly SimIntent[]): AllIntents {
  return { kind: "all", intents };
}

export function any(...intents: readonly SimIntent[]): AnyIntent {
  return { kind: "any", intents };
}

export function bySetting<const Intents extends Readonly<Record<string, SimIntent>>>(
  setting: string,
  intents: Intents,
): IntentBySetting<Intents> {
  return { kind: "by-setting", setting, intents };
}
