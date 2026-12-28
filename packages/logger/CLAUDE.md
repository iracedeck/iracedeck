# @iracedeck/logger

The `ILogger` interface every package logs through, the console and silent loggers, and the error boundary every dispatcher puts around the callbacks it calls (#1558). The Node-only `./file-sink` entry is the per-day log file the Mirabox and Ulanzi adapters write (#1375); log levels and conventions are in `.claude/rules/logging.md`, retention and each host's gate in `logging-internals.md`.

## The error boundary

`createErrorBoundary` (`src/error-boundary.ts`) composes the bounded reporter (`src/bounded-error-reporter.ts`), which decides what a caught throw writes to the log, and owns the per-call try/catch, the `succeeded` / `report` bookkeeping and the policy (`"report"` in production, `"rethrow"` for a loud test). The dispatchers using it: `SDKController` (`iracing-sdk`), the translator's tick steps (`sim-events-iracing`), the event bus, sim presence (`deck-core`) and the harness's mock controller. Decided in `docs/superpowers/specs/2026-10-31-issue-1558-sdk-subscriber-isolation.md`.

Every boundary takes a required, code-owned `name` (`"sdk-controller"`, `"event-bus"`, `"translator-step"`, `"sim-presence"`, `"harness-sdk-controller"`) and an optional `classify(id)` answered from the dispatcher's own tables (the event bus: the event name stored with the subscription). Never build `name` or a `classify` answer from a callback id: ids carry registration numbers and function names.

## The one process-global: boundary report observers

`observeBoundaryReports(listener)` (`src/boundary-observers.ts`, #1814) is the only process-global state in this package, with `_resetBoundaryObservers()` for test isolation; a test that registers an observer resets it in `afterEach` or a `finally`. Process-global because the boundaries are created deep in packages that know nothing of their observers, and threading one through every dispatcher's options for one consumer (usage data, `docs/superpowers/specs/2026-11-28-issue-1814-usage-data.md` §5.3) would widen each of their public surfaces.

- Observers are told `(name, subKey?)` from the boundary's single report point (`caught()`), for every caught throw from `call`, `callEach` and `run`, under either policy: the throw happened whether it is reported or held. Every throw, not only those the reporter writes a line for; counting is the observer's job.
- `classify` is asked only when something observes, and one that throws counts as `undefined`.
- An observer that throws is contained: the dispatch, the log line and the other observers are untouched, and the throw is noted at `debug` on the boundary's logger. Each report reaches the observers registered when it began.
