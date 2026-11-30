/**
 * Timers, injected like the {@link Clock}: the service arms every timer
 * through a {@link UsageScheduler}, so the tests drive the minute timer, the
 * send checks and the load back-off on a fake one. The real scheduler
 * `unref`s every timer, so usage data never keeps the plugin process alive.
 */

/** A timer that can be cancelled. Cancelling twice, or after it ran, does nothing. */
export interface UsageTimer {
  cancel(): void;
}

export interface UsageScheduler {
  /** Run `run` once, `ms` from now. */
  setTimeout(run: () => void, ms: number): UsageTimer;
  /** Run `run` every `ms`. */
  setInterval(run: () => void, ms: number): UsageTimer;
}

/** The real scheduler: Node's timers, each `unref`'d. */
export const systemScheduler: UsageScheduler = {
  setTimeout(run, ms) {
    const handle = setTimeout(run, ms);

    handle.unref?.();

    return { cancel: () => clearTimeout(handle) };
  },
  setInterval(run, ms) {
    const handle = setInterval(run, ms);

    handle.unref?.();

    return { cancel: () => clearInterval(handle) };
  },
};
