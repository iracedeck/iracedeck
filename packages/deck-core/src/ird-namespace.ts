/**
 * The sim's neutral state as template variables (#2147): `{{ird.car.speed}}`.
 *
 * Every single value of the state is one, under its own group and field, and
 * nothing here names any: the catalog of `@iracedeck/sim-contract` does. A name
 * matches in any case. A plain placeholder is ready to read, in the driver's
 * units; an expression gets the value itself, whose unit never changes. A value
 * that is not available is a variable that is not there.
 */
import { type SimState, STATE_FIELDS, type StateFieldPath, stateValueText } from "@iracedeck/sim-contract";
import type { TemplateContext } from "@iracedeck/template-engine";

/** The namespace, as the docs write it. */
export const IRD_NAMESPACE = "ird";

const PATHS = new Map(Object.keys(STATE_FIELDS).map((path) => [path.toLowerCase(), path as StateFieldPath]));

/** The path within the namespace when `path` starts with its name in any case, else `undefined`. */
export function withinIrd(path: string): string | undefined {
  const start = path.slice(0, IRD_NAMESPACE.length + 1);

  return start.toLowerCase() === `${IRD_NAMESPACE}.` ? path.slice(start.length) : undefined;
}

/** The variables of the state `read` gives at each lookup; none while it is `null`. */
export function irdTemplateContext(read: () => SimState | null): TemplateContext {
  const valueAt = (typed: string): { path: StateFieldPath; value: number | string | boolean; ird: SimState } | null => {
    const path = PATHS.get(typed.toLowerCase());
    const ird = read();

    if (!path || !ird) return null;

    const [group, field] = path.split(".") as [keyof SimState, string];
    const value = (ird[group] as unknown as Record<string, number | string | boolean | null>)[field];

    return value === null || value === undefined ? null : { path, value, ird };
  };

  return {
    display: (typed) => {
      const found = valueAt(typed);

      return found
        ? stateValueText(STATE_FIELDS[found.path], found.value, found.ird.display.unitSystem ?? "metric")
        : undefined;
    },
    raw: (typed) => {
      const found = valueAt(typed);

      return found ? { found: true, value: found.value } : { found: false };
    },
  };
}
