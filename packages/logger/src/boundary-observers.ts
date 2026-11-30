/**
 * The observers of every error boundary's caught throws (#1814).
 *
 * This registry is the one process-global in `@iracedeck/logger`. The boundaries are
 * created deep in packages that know nothing of their observers (the SDK controller,
 * the event bus, the translator's tick steps, sim presence), and threading an observer
 * through every dispatcher's options for one consumer would widen each of their public
 * surfaces; one registry with a test reset is the smaller one. Decided in
 * `docs/superpowers/specs/2026-11-28-issue-1814-usage-data.md` §5.3.
 *
 * An observer is told `(name, subKey?)`: the boundary's code-owned name and what its
 * `classify` answered for the id, never the id itself, which carries registration
 * numbers and function names.
 */

/** Told of one caught throw: the boundary's `name`, and its `classify` answer for the id. */
export type BoundaryReportObserver = (name: string, subKey?: string) => void;

const observers = new Set<BoundaryReportObserver>();

/**
 * Observe every throw any error boundary in this process catches, under either policy.
 * Returns the function that stops observing. Registering the same function twice
 * observes once. An observer that throws is contained: it never reaches the boundary,
 * its dispatch or the other observers.
 */
export function observeBoundaryReports(listener: BoundaryReportObserver): () => void {
  observers.add(listener);

  return () => {
    observers.delete(listener);
  };
}

/**
 * Tell every observer of one caught throw, asking `subKeyOf` once and only when there
 * is an observer; `subKeyOf` must not throw (the boundary wraps `classify`). Never
 * throws: an observer's throw is handed to `onObserverError`, whose own throw is dropped.
 *
 * @internal Called by the boundary's single report point only.
 */
export function notifyBoundaryReport(
  name: string,
  subKeyOf: () => string | undefined,
  onObserverError: (error: unknown) => void,
): void {
  if (observers.size === 0) return;

  // Asked only now, so a boundary nothing observes never consults its `classify`.
  const subKey = subKeyOf();

  // A snapshot, so an observer that stops observing or adds another does not change
  // who this throw reaches.
  for (const observer of [...observers]) {
    try {
      observer(name, subKey);
    } catch (error) {
      try {
        onObserverError(error);
      } catch {
        // Nothing left to tell: the boundary must not throw.
      }
    }
  }
}

/**
 * Remove every observer.
 * @internal For test isolation only.
 */
export function _resetBoundaryObservers(): void {
  observers.clear();
}
