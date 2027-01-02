/**
 * Another driver, as the lines say them (issue #2230): the one place that turns
 * a first name into the active voice's clips, and the setting that chooses
 * between the name and the car number.
 *
 * Car numbers are not shared here. The briefing takes a number only when the
 * voice records it, while `gap.hasCarNumber` asks the session alone, as its
 * description tells pack authors.
 */
import { isGenericDriverName } from "@iracedeck/app-constants";
import { resolveOtherDriverNameSlug } from "@iracedeck/callout-script";

import type { ScenarioContext } from "../../dsl.js";
import type { IScenarioEngine } from "../../interpreter.js";
import { driverNameRef } from "./driver-name-ref.js";

/** How the engineer refers to another driver (issue #2248). */
export type CallDriversBy = "name" | "number";

/** The first name of whoever is in a car now; `null` when the session can't say, and for the pace car. */
export type DriverFirstNameResolver = (carIdx: number) => string | null;

/** What a line that may name another driver asks as it is spoken. */
export type OtherDriverDeps = {
  /** Whether another driver is called by first name or by car number. */
  getCallDriversBy: () => CallDriversBy;
  getDriverFirstName: DriverFirstNameResolver;
};

/** Letters that are letters of their own rather than an accented one, so they have to be spelled out. */
const LETTER_FOLDS: Readonly<Record<string, string>> = { ø: "o", ł: "l", đ: "d", ß: "ss", æ: "ae" };

/** A first name as the name clips are filed: lower case, no accents. Null when it can't be one. */
export function firstNameSlug(firstName: string | null): string | null {
  const slug = (firstName ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[øłđßæ]/g, (letter) => LETTER_FOLDS[letter]);

  return /^[a-z]+$/.test(slug) ? slug : null;
}

/**
 * The clips of another driver's first name: their spelling, one that sounds the
 * same, or a close one. Null when the voice records none. A driver called Máté
 * has none either: the names group's `mate` is what the user is called, and
 * would sound as if the line spoke to them.
 */
export function otherDriverNameRef(
  engine: Pick<IScenarioEngine, "recordedBases">,
  firstName: string | null,
): string | null {
  const slug = firstNameSlug(firstName);
  const recorded = slug && resolveOtherDriverNameSlug(slug, engine.recordedBases("names"));

  return recorded && !isGenericDriverName(recorded) ? driverNameRef(engine, "names", recorded) : null;
}

/**
 * Registers a family's `<family>.driverName` and `<family>.hasDriverName`, for
 * lines whose words differ between a name and a number. One function answers
 * both, so the branch and the clip can't disagree.
 *
 * @param family - The prefix of the family's vocabulary.
 * @param carIdxOf - The car the fire is about, from its own event, never "the car ahead" of the moment. The one line
 *   whose event names no car is the call after a pass (`overtake-next-ahead.ts`).
 */
export function defineDriverName(
  engine: Pick<IScenarioEngine, "defineVar" | "defineCond" | "recordedBases">,
  family: string,
  carIdxOf: (ctx: ScenarioContext) => number | null,
  deps: OtherDriverDeps,
): void {
  const nameRef = (ctx: ScenarioContext): string | null => {
    const carIdx = carIdxOf(ctx);

    if (carIdx === null || deps.getCallDriversBy() === "number") return null;

    return otherDriverNameRef(engine, deps.getDriverFirstName(carIdx));
  };

  engine.defineVar(
    `${family}.driverName`,
    nameRef,
    `The first name of the driver the line is about, drawn from the names group (names/adam): the clips of the name itself, else of a name it sounds the same as, else of a close one. Names are recorded to open a sentence ("Adam,"), so put it first. Nothing when the voice records no such name or the user chose car numbers under Call other drivers by, so ask ${family}.hasDriverName first.`,
  );

  engine.defineCond(
    `${family}.hasDriverName`,
    (ctx) => nameRef(ctx) !== null,
    `The user calls other drivers by first name and the voice records this one, so ${family}.driverName resolves. Give the other branch the line with ${family}.carNumber.`,
  );
}
