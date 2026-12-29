/**
 * Who answers which template namespace (#1736).
 *
 * A template path starts with its namespace, `{{self.name}}`, and every
 * namespace has exactly one owner, so there is no precedence to decide and no
 * shadowing to explain. The connected sim claims the names it answers; the
 * deck layer registers the ones that belong to no sim, or that a sim only
 * feeds. A clash throws, whichever of the two comes first.
 *
 * This module imports nothing else from deck-core: `sim-connection.ts` and
 * `template-context.ts` both build on it. Who needs to hear of a registration
 * listens to {@link onTemplateNamespacesChange}; the registry calls nobody else.
 */
import { isTemplateNamespaceName, type TemplateContext } from "@iracedeck/template-engine";

/** A namespace the deck layer owns. */
export interface DeckTemplateNamespace {
  /**
   * Answers the path after `<name>.`. Live: each lookup reads the current
   * value, so the context is built once and never per tick.
   */
  readonly context: TemplateContext;
  /** Calls `listener` when a value it answers may have changed; returns the remover. */
  readonly onChange?: (listener: () => void) => () => void;
  /**
   * The sim feeds these values. Reading one then counts as reading the sim: a
   * key that shows only this looks, with the sim closed, as one that reads the
   * sim's own namespaces does. A change it reports during a sim tick is told
   * with that tick, so that one update refreshes templates once.
   */
  readonly fedBySim?: boolean;
  /**
   * The name is matched in any case, `{{IRD.x}}` as `{{ird.x}}`. The context
   * gets the rest of the path as typed and matches that itself.
   */
  readonly anyCase?: boolean;
}

/** A registration came (`namespace` set) or went (`undefined`). */
export type TemplateNamespacesListener = (name: string, namespace: DeckTemplateNamespace | undefined) => void;

/** The names the installed sim answers. */
let simNamespaces: ReadonlySet<string> = new Set();

const deckNamespaces = new Map<string, DeckTemplateNamespace>();

/** Which registration holds each name: one object may be registered more than once over time. */
const registrations = new Map<string, symbol>();
const listeners = new Set<TemplateNamespacesListener>();

function assertName(name: string): void {
  if (!isTemplateNamespaceName(name)) {
    throw new Error(`"${name}" cannot be a template namespace: it must be one segment of letters, digits and _`);
  }
}

/** The registered name that `name` would be confused with, given whether `name` itself matches in any case. */
function registeredClash(name: string, anyCase: boolean): string | undefined {
  for (const [registered, namespace] of deckNamespaces) {
    if (registered === name) return registered;

    if ((anyCase || namespace.anyCase) && registered.toLowerCase() === name.toLowerCase()) return registered;
  }

  return undefined;
}

/**
 * Registers a namespace the deck layer owns; returns the function that removes it.
 *
 * @throws Error on a name no template can reach, one already registered, one
 *   the installed sim answers, or one that differs from such a name only in
 *   case while either is matched in any case
 */
export function registerTemplateNamespace(name: string, namespace: DeckTemplateNamespace): () => void {
  assertName(name);

  const registered = registeredClash(name, namespace.anyCase === true);

  if (registered !== undefined) {
    throw new Error(`Template namespace "${name}" clashes with the registered "${registered}"`);
  }

  const claimed = [...simNamespaces].find(
    (sim) => sim === name || (namespace.anyCase === true && sim.toLowerCase() === name.toLowerCase()),
  );

  if (claimed !== undefined) {
    throw new Error(`Template namespace "${name}" clashes with "${claimed}", which the sim answers`);
  }

  const registration = Symbol(name);

  registrations.set(name, registration);
  deckNamespaces.set(name, namespace);
  notify(name, namespace);

  return () => {
    // Only this registration: the name may have been registered again since.
    if (registrations.get(name) === registration) remove(name);
  };
}

/**
 * @internal Claims the sim's names, for `initializeSimConnection`.
 *
 * @throws Error on a name no template can reach, one listed twice, or one that
 *   clashes with a registered namespace. Nothing is claimed then.
 */
export function claimSimTemplateNamespaces(names: readonly string[]): void {
  const claimed = new Set<string>();

  for (const name of names) {
    assertName(name);

    if (claimed.has(name)) throw new Error(`The sim lists the template namespace "${name}" twice`);

    const registered = registeredClash(name, false);

    if (registered !== undefined) {
      throw new Error(`The sim's template namespace "${name}" clashes with the registered "${registered}"`);
    }

    claimed.add(name);
  }

  simNamespaces = claimed;
}

/** @internal The names the installed sim answers; empty before one is installed. */
export function simTemplateNamespaces(): ReadonlySet<string> {
  return simNamespaces;
}

/** @internal The deck layer's own namespaces by name. */
export function deckTemplateNamespaces(): ReadonlyMap<string, DeckTemplateNamespace> {
  return deckNamespaces;
}

/** @internal Calls `listener` on every registration and removal from now on; returns the remover. */
export function onTemplateNamespacesChange(listener: TemplateNamespacesListener): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function remove(name: string): void {
  registrations.delete(name);
  deckNamespaces.delete(name);
  notify(name, undefined);
}

function notify(name: string, namespace: DeckTemplateNamespace | undefined): void {
  for (const listener of [...listeners]) listener(name, namespace);
}

/** @internal For `_resetSimConnection`: the sim is gone, and its names with it. */
export function releaseSimTemplateNamespaces(): void {
  simNamespaces = new Set();
}

/** @internal For tests: forgets every registered namespace, telling the listeners. */
export function _resetTemplateNamespaces(): void {
  for (const name of [...deckNamespaces.keys()]) {
    remove(name);
  }
}
