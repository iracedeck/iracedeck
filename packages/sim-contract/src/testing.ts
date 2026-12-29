/**
 * Test support for every sim's package (#714); never imported by production
 * code. Reached as `@iracedeck/sim-contract/testing`. Nothing here imports
 * `vitest`: each check returns what is wrong, and a test expects none.
 */
import type { SimRouteTable } from "./commander.js";
import { SIM_INTENTS } from "./intents.js";
import { STATE_FIELDS } from "./state-fields.js";
import type { SimStateSource } from "./state-source.js";
import type { CarState, ReplayState, SimState, SimStateGroup } from "./state.js";

/** What a sim's route table gets wrong: an intent with no answer, or a binding the settings don't know. */
export function routeTableProblems(table: SimRouteTable, isKnownBinding: (key: string) => boolean): string[] {
  const listed = new Set<string>(SIM_INTENTS);
  const extra = Object.keys(table).filter((intent) => !listed.has(intent));

  return [
    ...extra.map((intent) => `"${intent}" is no intent`),
    ...SIM_INTENTS.flatMap((intent) => {
      const route = table[intent] as SimRouteTable[typeof intent] | undefined;

      if (!route) return [`"${intent}" has no answer`];

      return route.method === "binding" && !isKnownBinding(route.binding)
        ? [`"${intent}" names the binding "${route.binding}", which the settings don't know`]
        : [];
    }),
  ];
}

/**
 * What a state gets wrong: something not frozen at any depth, a field the contract has and
 * the state lacks or the other way round, or a value a reader must never see
 * (`undefined`, `NaN`, an infinity).
 */
export function stateProblems(state: SimState): string[] {
  const problems: string[] = [];
  const paths = new Set<string>(Object.keys(STATE_FIELDS));
  const seen = new Set<string>();

  const check = (path: string, value: unknown): void => {
    if (typeof value === "object" && value !== null) {
      if (!Object.isFrozen(value)) problems.push(`"${path}" is not frozen`);

      for (const [key, own] of Object.entries(value)) check(`${path}.${key}`, own);
    } else if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) {
      problems.push(`"${path}" is ${String(value)}, not a value or null`);
    }
  };

  if (!Object.isFrozen(state)) problems.push("the state is not frozen");

  for (const [group, fields] of Object.entries(state) as [string, object][]) {
    check(group, fields);

    for (const [field, value] of Object.entries(fields)) {
      const path = `${group}.${field}`;

      seen.add(path);

      // A list or an object is no single value, so the catalog has no entry for it.
      if (!paths.has(path) && (typeof value !== "object" || value === null)) {
        problems.push(`"${path}" is not in the contract`);
      }
    }
  }

  return [...problems, ...[...paths].filter((path) => !seen.has(path)).map((path) => `"${path}" is missing`)];
}

/**
 * What a source gets wrong with its sim gone: it must say `null` rather than
 * throw or hand out the last state. Call it with the sim's telemetry ended.
 */
export function goneSourceProblems(source: SimStateSource): string[] {
  try {
    return source.current() === null ? [] : ["the state is not null with no sim"];
  } catch (error) {
    return [`reading the state with no sim threw: ${String(error)}`];
  }
}

/** A state source a test drives. */
export interface FakeStateSource extends SimStateSource {
  /** Replaces the state and tells every listener, as one update of a sim does. `null` is the sim gone. */
  set(next: SimState | null): void;
  /** How many are listening. */
  listenerCount(): number;
}

/** A car with nothing on it but what `values` names. */
export function carState(values: Partial<CarState> = {}): CarState {
  return Object.freeze({
    tractionControlOn: null,
    tractionControl1: null,
    tractionControl2: null,
    tractionControl3: null,
    tractionControl4: null,
    ...values,
  });
}

/** A replay the sim says nothing about but what `values` names. */
export function replayState(values: Partial<ReplayState> = {}): ReplayState {
  return Object.freeze({ speed: null, hasRace: null, ...values });
}

/** A frozen state the sim says nothing in but what `groups` names, each with only the fields a test is about. */
export function simState({
  car,
  replay,
}: { readonly [Group in SimStateGroup]?: Partial<SimState[Group]> } = {}): SimState {
  return Object.freeze({ car: carState(car), replay: replayState(replay) });
}

/** A source that holds what the test gives it. */
export function createFakeStateSource(initial: SimState | null = null): FakeStateSource {
  const listeners = new Set<() => void>();
  let state = initial;

  return {
    current: () => state,
    subscribe: (listener) => {
      const own = (): void => listener();

      listeners.add(own);

      return () => {
        listeners.delete(own);
      };
    },
    set: (next) => {
      state = next;

      for (const listener of [...listeners]) listener();
    },
    listenerCount: () => listeners.size,
  };
}
