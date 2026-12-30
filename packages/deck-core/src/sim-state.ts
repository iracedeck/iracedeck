/**
 * The deck layer's view of the sim's neutral state (#714): the installed
 * {@link SimStateSource} of `@iracedeck/sim-contract`. The composition root
 * installs one source once, and the wrapper, the views and the `ird` template
 * variables (#2147) read it here.
 */
import type { SimState, SimStateSource } from "@iracedeck/sim-contract";

import { IRD_NAMESPACE, irdTemplateContext } from "./ird-namespace.js";
import { registerTemplateNamespace } from "./template-namespace-registry.js";

let source: SimStateSource | null = null;
let removeNamespace: (() => void) | null = null;

/** Subscriptions made before a source exists, made on it when it is installed. A key can appear before the sim. */
const pending = new Set<Subscription>();

interface Subscription {
  readonly listener: () => void;
  /** Ends it on the source; `null` while it waits for one. */
  end: (() => void) | null;
}

/**
 * Installs the source and the template variables over it, then makes every
 * subscription that waited for one.
 *
 * @throws Error on a second call
 */
export function initializeSimState(installed: SimStateSource): void {
  if (source) throw new Error("Sim state already initialized. initializeSimState() should only be called once.");

  // Set first: registering refreshes the texts on screen, and they read it.
  source = installed;

  try {
    removeNamespace = registerTemplateNamespace(IRD_NAMESPACE, {
      context: irdTemplateContext(getSimState),
      onChange: onSimStateChange,
      fedBySim: true,
      anyCase: true,
    });
  } catch (error) {
    source = null;

    throw error;
  }

  for (const subscription of pending) subscription.end = installed.subscribe(subscription.listener);

  pending.clear();
}

/** The state now, or `null` with no sim. */
export function getSimState(): SimState | null {
  return source?.current() ?? null;
}

/** Calls `listener` after every change of the state, the sim going and coming included. Returns what ends it. */
export function onSimStateChange(listener: () => void): () => void {
  if (source) return source.subscribe(listener);

  const subscription: Subscription = { listener, end: null };

  pending.add(subscription);

  return () => {
    pending.delete(subscription);
    subscription.end?.();
    subscription.end = null;
  };
}

/** @internal For tests. */
export function _resetSimState(): void {
  source = null;
  removeNamespace?.();
  removeNamespace = null;
  pending.clear();
}
