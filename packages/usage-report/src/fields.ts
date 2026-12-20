/**
 * The field schemas the report schemas are built from: one per grammar, so
 * every report spells a slug, a count or a date the same way.
 */
import { z } from "zod";

import {
  BINDING_KEY_PATTERN,
  CONTROL_CHARACTER_PATTERN,
  DEVICE_MODEL_PATTERN,
  DRIVEN_MINUTES_STEP,
  DRIVEN_NONE,
  ERROR_KIND_PATTERN,
  INSTALL_ID_PATTERN,
  MAX_DRIVEN_MINUTES,
  MAX_SCHEDULED_LAPS,
  MAX_SCHEDULED_MINUTES,
  MAX_SETTING_PATH_LENGTH,
  MAX_UNCONTROLLED_STRING_LENGTH,
  MIN_DRIVEN_MINUTES,
  MIN_SCHEDULED_MINUTES,
  NO_MODE,
  SCHEDULED_MINUTES_STEP,
  SETTING_PATH_PATTERN,
  SETTING_VALUE_PATTERN,
  SIM_ID_PATTERN,
  SIM_OBJECT_ID_PATTERN,
  SLUG_PATTERN,
  UNTIMED_LENGTHS,
} from "./vocabulary.js";

/** A slug ({@link SLUG_PATTERN}). */
export const SlugSchema = z.string().regex(SLUG_PATTERN);

/** A sim id ({@link SIM_ID_PATTERN}). */
export const SimIdSchema = z.string().regex(SIM_ID_PATTERN);

/** A sim's own id of a track or car, as a string ({@link SIM_OBJECT_ID_PATTERN}). */
export const SimObjectIdSchema = z.string().regex(SIM_OBJECT_ID_PATTERN);

/** `<host>:<model>` ({@link DEVICE_MODEL_PATTERN}). */
export const DeviceModelSchema = z.string().regex(DEVICE_MODEL_PATTERN);

/** An action's mode: a slug, or {@link NO_MODE} for an action without one. */
export const ModeSchema = z.union([SlugSchema, z.literal(NO_MODE)]);

/** A setting path ({@link SETTING_PATH_PATTERN}). */
export const SettingPathSchema = z.string().max(MAX_SETTING_PATH_LENGTH).regex(SETTING_PATH_PATTERN);

/** A reported setting value: a boolean, a finite number or an enum member's spelling. */
export const SettingValueSchema = z.union([z.boolean(), z.number(), z.string().regex(SETTING_VALUE_PATTERN)]);

/** A key binding's settings key. */
export const BindingKeySchema = z.string().regex(BINDING_KEY_PATTERN);

/** An error kind ({@link ERROR_KIND_PATTERN}). */
export const ErrorKindSchema = z.string().regex(ERROR_KIND_PATTERN);

/** An install id ({@link INSTALL_ID_PATTERN}). */
export const InstallIdSchema = z.string().regex(INSTALL_ID_PATTERN);

/** A count: a non-negative safe integer. */
export const CountSchema = z.int().min(0);

/**
 * The session report's scheduled length (`ScheduledMinutes`): whole
 * minutes, a multiple of {@link SCHEDULED_MINUTES_STEP} from
 * {@link MIN_SCHEDULED_MINUTES} to {@link MAX_SCHEDULED_MINUTES}, or
 * `laps-only` / `unlimited`.
 */
export const ScheduledMinutesSchema = z.union([
  z.int().min(MIN_SCHEDULED_MINUTES).max(MAX_SCHEDULED_MINUTES).multipleOf(SCHEDULED_MINUTES_STEP),
  z.enum(UNTIMED_LENGTHS),
]);

/**
 * The session report's driven time (`DrivenMinutes`, #1933): whole minutes,
 * a multiple of {@link DRIVEN_MINUTES_STEP} from {@link MIN_DRIVEN_MINUTES} to
 * {@link MAX_DRIVEN_MINUTES}, or `none`.
 */
export const DrivenMinutesSchema = z.union([
  z.int().min(MIN_DRIVEN_MINUTES).max(MAX_DRIVEN_MINUTES).multipleOf(DRIVEN_MINUTES_STEP),
  z.literal(DRIVEN_NONE),
]);

/** The session report's lap limit (#1933): whole laps from 1 to {@link MAX_SCHEDULED_LAPS}, or `null` for none. */
export const ScheduledLapsSchema = z.int().min(1).max(MAX_SCHEDULED_LAPS).nullable();

/**
 * A string the client cannot control the content of (a track's name, a car
 * class, the deck host's name): at most {@link MAX_UNCONTROLLED_STRING_LENGTH}
 * code points, no control character and no lone UTF-16 surrogate (which is no
 * valid UTF-8, so it could fail the table's write). May be empty: a sim that
 * names nothing is still a valid report. The client fits a string to it with
 * {@link truncateUncontrolled}.
 */
export const UncontrolledStringSchema = z
  .string()
  .max(MAX_UNCONTROLLED_STRING_LENGTH)
  .refine((value) => !CONTROL_CHARACTER_PATTERN.test(value), { message: "contains a control character" })
  .refine((value) => value.isWellFormed(), { message: "contains a lone surrogate" });

/**
 * `value` cut to at most `max` code points (zod's `.max` counts code points
 * too), never between the two halves of a surrogate pair. A lone surrogate
 * already in `value` becomes U+FFFD first, so the result is always well
 * formed. Control characters are left alone: the caller decides whether to
 * drop or replace them.
 *
 * @throws RangeError when `max` is not a non-negative integer.
 */
export function truncateUncontrolled(value: string, max: number = MAX_UNCONTROLLED_STRING_LENGTH): string {
  if (!Number.isInteger(max) || max < 0) throw new RangeError(`Not a length: ${max}`);

  const wellFormed = value.toWellFormed();
  let cut = 0;
  let codePoints = 0;

  for (const char of wellFormed) {
    if (codePoints === max) return wellFormed.slice(0, cut);

    codePoints += 1;
    cut += char.length;
  }

  return wellFormed;
}

/** Whether `value` is a real `YYYY-MM-DD` calendar date. */
function isCalendarDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);

  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** A UTC calendar day, `YYYY-MM-DD`. */
export const DateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isCalendarDate, { message: "not a calendar date" });

/** The Monday of an ISO week, `YYYY-MM-DD`. */
export const WeekSchema = DateSchema.refine((value) => new Date(`${value}T00:00:00Z`).getUTCDay() === 1, {
  message: "not a Monday",
});

/**
 * Refuses an array in which two entries share a key: a count split by
 * (action, mode, surface, length) holds each combination once, so the table
 * never has to guess whether two rows add up or repeat.
 */
export function uniqueBy<T>(keyOf: (entry: T) => string): (entries: readonly T[], ctx: z.RefinementCtx) => void {
  return (entries, ctx) => {
    const seen = new Set<string>();

    entries.forEach((entry, index) => {
      const key = keyOf(entry);

      if (seen.has(key)) {
        ctx.addIssue({ code: "custom", message: `duplicate entry ${key}`, path: [index] });
      }

      seen.add(key);
    });
  };
}

/** A capped array of `entry` whose entries are unique by `keyOf`. */
export function uniqueArray<S extends z.ZodType>(entry: S, max: number, keyOf: (value: z.output<S>) => string) {
  return z.array(entry).max(max).superRefine(uniqueBy(keyOf));
}
