/**
 * The usage data service (spec §5.1, §5.5–§5.8, §6.1): the composition of the
 * collection side (the recorder and the session capture) with the usage file,
 * the queue, the sender and the consent and erase state.
 *
 * {@link createUsageData} constructs only: no I/O, no subscription, no timer.
 * `service.start()` does all of it, once:
 *
 * 1. Reads the usage file (retried on the settings load's back-off) and waits
 *    for the global settings to settle, since consent is read from them.
 *    Global settings that settled without becoming ready (their file could
 *    not be read, so the cache holds schema defaults, the toggle off among
 *    them), an unreadable usage file, or a newer build's, leave the service
 *    inactive for the run: nothing counted, sent or written, the file left as
 *    it is, no consent change applied.
 * 2. Lifts the server's off switch when this build is semver-newer than the
 *    one it stopped.
 * 3. Reconciles consent: a stored scope below {@link USAGE_DATA_SCOPE}
 *    while on turns the toggle off and clears the asked marker (§6.1); on
 *    with no scope at all is a yes given now and gets the scope stamped (see
 *    `reconcileConsent`); on without an install id mints one; off with
 *    collected state applies the opt-out (§5.7).
 * 4. While collecting, restores today's aggregate (sealing it when it is an
 *    older day), the trait tallies and an open session left by a crash.
 * 5. Subscribes the recorder's observers, the capture and the toggle, arms
 *    the minute timer (only while collecting) and the send checks: the first
 *    {@link FIRST_SEND_DELAY_MS} plus up to {@link FIRST_SEND_JITTER_MS}
 *    after settling, then every {@link SEND_CHECK_INTERVAL_MS}.
 *
 * **Sending (§5.6).** A check waits while a session is open. It first sends
 * a pending erase, whatever the toggle and the off switch say; then, only
 * while collecting and not before `nextSendAt`, packs one envelope and sends
 * it, setting `nextSendAt` to the next UTC midnight before the request, so a
 * day has one attempt whatever its outcome. A `nextSendAt` more than a day
 * ahead (set under a clock running fast, since corrected) is due, clamped on
 * load and at each check. After the erase's requests the check looks again
 * (a session may have opened, or `stop()` run, while they were on their way)
 * before it packs anything or touches `nextSendAt`. After `stop()` no new
 * request goes (no further erase batch, no report); the answer to one
 * already on its way is still applied. Every request runs on one chain,
 * so two never overlap. Every outcome is one debug line.
 *
 * **Seal and send now (development, `dev-send-now.ts`).** In a development
 * build with `IRACEDECK_USAGE_DEV_SEND_NOW=1` beside an endpoint override
 * that is not iracedeck.com, the first check runs {@link MINUTE_MS} after settling and
 * then every minute, and each check (still never during a session, still only
 * while collecting) seals today's aggregate so far into a report, queues it
 * and sends, ignoring `nextSendAt` and leaving it as it is. The seal is a
 * snapshot: counting goes on in the same aggregate, so each report of a date
 * holds the whole day so far. Queueing it replaces the queued report of its
 * date (`queueInstallReport`), which never loses a count, since the newer one
 * holds everything the older did; the real seal at the UTC roll replaces an
 * unsent one the same way; so one date is never queued, or packed, twice. A
 * snapshot equal to the one last accepted in everything but its minutes
 * (which step by five on an idle day) is not queued again, so an idle day is
 * not sent again. After a send that was not accepted, the same envelope
 * (minutes aside) waits {@link DEV_SEND_BACKOFF_MS}; the endpoint's daily and
 * hourly limits would otherwise turn every minute's retry into a 429. The
 * server's `(install, date)` view then reads a whole day so far whichever row
 * it keeps.
 *
 * **Persistence (§5.2).** At every seal, every session close, every consent
 * or erase transition and every send outcome; every five minutes of elapsed
 * time while collecting (the injected `ElapsedClock`, so setting the wall
 * clock neither holds the write off nor hurries it); and at exit through
 * {@link UsageDataService.flushSync}, which the composition root registers on
 * `process.on("exit")`. Never per press.
 * Reset my ID lands on disk synchronously before it resolves, and so
 * does the state before any request goes: a kill in between cannot bring a
 * retired id back, leave the old id without its erase, or lose the id a
 * report was sent under.
 */
import {
  USAGE_DATA_ASKED_VERSION_KEY,
  USAGE_DATA_CONSENT_SCOPE_KEY,
  USAGE_DATA_ENABLED_KEY,
  USAGE_DATA_OPT_OUT_PENDING_KEY,
  type UsageDataAdditionNotice,
  type UsageDataPreview,
  type UsageDataState,
  type UsageDataStatus,
} from "@iracedeck/app-constants";
import type { ILogger } from "@iracedeck/logger";
import { silentLogger } from "@iracedeck/logger";
import { createFileSettingsStore, LOAD_ATTEMPTS, LOAD_RETRY_DELAY_MS, type SettingsStore } from "@iracedeck/settings";
import {
  type InstallReportV1,
  MAX_ERASE_INSTALL_IDS,
  type SessionReportV2,
  USAGE_ERASE_SCHEMA_VERSION,
  type UsageEnvelopeV2,
} from "@iracedeck/usage-report";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { additionsSince, USAGE_DATA_ADDITIONS, type UsageDataAddition } from "./additions.js";
import type { DayAggregate } from "./day-aggregate.js";
import { type DevSendNow, resolveDevSendNow, USAGE_DEV_SEND_NOW_ENV } from "./dev-send-now.js";
import {
  applyQueueCaps,
  dropInstallReports,
  emptyQueue,
  type PackedEnvelope,
  packEnvelope,
  queueInstallReport,
  queueSessionReport,
  removeSent,
  type UsageQueue,
} from "./queue.js";
import { UsageRecorder } from "./recorder.js";
import { systemScheduler, type UsageScheduler, type UsageTimer } from "./scheduler.js";
import { readSealInputs, sealDay, type SealInputs } from "./seal.js";
import { createUsageSender, type EndpointResolution, resolveUsageEndpoint, type SendOutcome } from "./sender.js";
import { SessionCapture } from "./session-capture.js";
import { globalSettingsPort, type UsageSettingsPort } from "./settings-port.js";
import {
  type Clock,
  DAY_MS,
  type ElapsedClock,
  systemClock,
  systemElapsedClock,
  utcDateOf,
  utcDayStart,
} from "./time.js";
import { createTraitTallies } from "./trait-tallies.js";
import type { UsageSim, UsageSources } from "./types.js";
import {
  createUsageState,
  parseUsageFile,
  retireId,
  serializeUsageFile,
  usageFileProblem,
  type UsageState,
} from "./usage-file.js";
import { isNewerVersion } from "./version.js";

/**
 * The consent scope of this build (spec §6.1). A stored consent under a lower
 * scope is treated as not given: sharing turns off and the user is asked
 * again. The yes is to one purpose and four kinds of data (#1980), so a new
 * field within them does not raise it and is told instead
 * ({@link USAGE_DATA_ADDITIONS}). It goes up for anything on the Privacy
 * page's "What is never sent" list, a new purpose, a kind of data outside the
 * four, or an ID on session notes.
 */
export const USAGE_DATA_SCOPE = 1;

/** The minute timer's period: plugin and sim minutes, the session poll, the day roll. */
export const MINUTE_MS = 60_000;

/** While collecting, the state is written at least this often. */
export const PERSIST_INTERVAL_MS = 5 * 60_000;

/** The first send check comes this long after the settings settle ... */
export const FIRST_SEND_DELAY_MS = 3 * 60_000;

/** ... plus a random share of this. */
export const FIRST_SEND_JITTER_MS = 10 * 60_000;

/** Then a check runs this often. */
export const SEND_CHECK_INTERVAL_MS = 30 * 60_000;

/**
 * Under the development switch, after a send that was not accepted, the same
 * envelope (its minutes aside) is not sent again before this much elapsed
 * time: the endpoint takes four reports per install a UTC day and twenty
 * requests a client an hour, and a check every minute would spend both.
 */
export const DEV_SEND_BACKOFF_MS = 5 * 60_000;

/** What {@link createUsageData} takes. Everything with a default is a test seam. */
export interface CreateUsageDataOptions {
  readonly sources: UsageSources;
  readonly sim: UsageSim;
  /** The usage file: `resolveUsageDataPath(resolveSettingsStorePath(…))`. */
  readonly path: string;
  /** The running plugin version. */
  readonly version: string;
  /** Read for `IRACEDECK_USAGE_ENDPOINT` and `IRACEDECK_USAGE_DEV_SEND_NOW`; `process.env` by default. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly logger?: ILogger;
  /** The wall clock: every date and every wall-clock deadline. */
  readonly clock?: Clock;
  /** Elapsed time for intervals (the five-minute write); `performance.now()` by default. */
  readonly elapsed?: ElapsedClock;
  readonly scheduler?: UsageScheduler;
  readonly fetch?: typeof fetch;
  /** In [0, 1): the first send check's jitter. */
  readonly random?: () => number;
  /** Mints install ids; `crypto.randomUUID` by default. */
  readonly randomUUID?: () => string;
  /** The global settings; {@link globalSettingsPort} by default. */
  readonly settings?: UsageSettingsPort;
  /** Test hook: what was added to the collected data; {@link USAGE_DATA_ADDITIONS} by default. */
  readonly additions?: readonly UsageDataAddition[];
  /** Test hook: the store to use instead of a file store at `path`. */
  readonly store?: SettingsStore;
  /** Test hook: the request deadline signal (`abortAfter` by default). */
  readonly signalAfter?: (ms: number) => AbortSignal | undefined;
  /** Test hook; production uses `LOAD_ATTEMPTS`. */
  readonly loadAttempts?: number;
  /** Test hook; production uses `LOAD_RETRY_DELAY_MS`, doubling. */
  readonly loadRetryDelayMs?: number;
}

/** What the composition root holds. */
export interface UsageData {
  /** The counter `withUsageCounting` writes to. */
  readonly recorder: UsageRecorder;
  readonly service: UsageDataService;
}

export interface UsageDataService {
  /**
   * Load, reconcile, subscribe and arm (see the module comment). Idempotent:
   * every call returns the one start's promise. Never rejects.
   */
  start(): Promise<void>;
  /** Cancel every timer and subscription. Does not flush; call {@link flushSync} for that. */
  stop(): void;
  /** The one-time ask card was shown (§6.3): stamp the asked marker. */
  askShown(): void;
  /** The first-run check opened Getting Started, whose block is the ask: stamp the asked marker. */
  markAskedAfterFirstRun(): void;
  /**
   * Reset my ID (§5.7). Resolves once applied and on disk, with `true`, so a
   * kill afterwards cannot bring the old ID back. `false` when there was no ID
   * to reset, or when the write failed: the new ID then holds for this run,
   * the write is retried, and nothing is sent under it until it has landed.
   * Never rejects.
   */
  reset(): Promise<boolean>;
  /** Delete my data (§5.7): queue the erase and send it at once. Resolves after that attempt. Never rejects. */
  erase(): Promise<void>;
  /**
   * What "See exactly what's sent" shows (§6.2). Never rejects. The open pane
   * asks every two seconds, so a collecting preview is cached and sealed and
   * packed again only when something it reads changed: today's counts or
   * traits, the queue, the last sent, the status, the date or the seal's
   * other inputs.
   */
  preview(): Promise<UsageDataPreview>;
  /**
   * The exit flush: close an open session (queueing its report), write the
   * state and land the write synchronously. For `process.on("exit")`, which
   * the composition root registers. Safe before {@link start} and after
   * {@link stop}.
   */
  flushSync(): void;
  /** @internal Tests: resolves once every request started so far has finished. */
  _whenIdle(): Promise<void>;
  /** @internal Tests: run one send check now. */
  _sendCheck(): Promise<void>;
}

type Phase = "idle" | "starting" | "running" | "inactive";

/**
 * What a collecting preview is built from: equal keys build equal previews.
 * The recorder's revision stands for today's aggregate and the traits; the
 * queue and the last sent are compared by identity, since every change
 * replaces them; the seal's other inputs (the global settings, the voice
 * pack, the units, the build) by value.
 */
interface PreviewKey {
  readonly revision: number;
  readonly queue: UsageQueue;
  readonly lastSent: UsageState["lastSent"];
  readonly installId: string;
  readonly installIds: readonly string[];
  readonly date: string;
  readonly status: UsageDataStatus;
  readonly inputs: Omit<SealInputs, "installId" | "traits" | "logger">;
}

function samePreviewKey(a: PreviewKey, b: PreviewKey): boolean {
  return (
    a.revision === b.revision &&
    a.queue === b.queue &&
    a.lastSent === b.lastSent &&
    a.installId === b.installId &&
    isDeepStrictEqual(a.installIds, b.installIds) &&
    a.date === b.date &&
    isDeepStrictEqual(a.status, b.status) &&
    isDeepStrictEqual(a.inputs, b.inputs)
  );
}

const UNREADABLE = Symbol("unreadable");

/** The debug line when a pending erase could not be written, so its request waits. */
const ERASE_NOT_WRITTEN =
  "Usage data: the pending erase could not be written to the usage file; the erase is not sent until it is";

/** The debug line when the state could not be written, so the report waits. */
const REPORT_NOT_WRITTEN = "Usage data: the usage file could not be written; the report is not sent until it is";

/**
 * An install report without its minutes. The reported minutes move in
 * five-minute steps on an idle day, so the development switch compares
 * snapshots without them: one that differs only there carries nothing new.
 */
function withoutMinutes(report: InstallReportV1): Omit<InstallReportV1, "minutes"> {
  const { minutes: _minutes, ...rest } = report;

  return rest;
}

/** An envelope with its install reports {@link withoutMinutes}. */
function envelopeWithoutMinutes(envelope: UsageEnvelopeV2): unknown {
  return { ...envelope, installReports: envelope.installReports.map(withoutMinutes) };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Whether an asked marker is there: anything empty means never asked, as the page reads it. */
function isVersionMarker(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

class Service implements UsageDataService {
  readonly recorder: UsageRecorder;
  private readonly capture: SessionCapture;

  private readonly sources: UsageSources;
  private readonly sim: UsageSim;
  private readonly version: string;
  private readonly logger: ILogger;
  private readonly clock: Clock;
  private readonly elapsed: ElapsedClock;
  private readonly scheduler: UsageScheduler;
  private readonly random: () => number;
  private readonly mintId: () => string;
  private readonly settings: UsageSettingsPort;
  private readonly sender: ReturnType<typeof createUsageSender>;
  private readonly endpoint: EndpointResolution;
  /** The development seal-and-send-now switch (`dev-send-now.ts`). */
  private readonly devSendNow: DevSendNow;
  private readonly options: CreateUsageDataOptions;

  private phase: Phase = "idle";
  private starting: Promise<void> | null = null;
  private store: SettingsStore | null = null;
  private state: UsageState = createUsageState();
  /** The ask was shown before the settings were ready; {@link run} stamps it once they are. */
  private askedBeforeReady = false;
  /** The toggle as last seen; the listener acts on a change of it. */
  private enabledSetting = false;
  /** `stop()` was called: no timer, request or subscription is started after it. */
  private stopped = false;
  /** The last Reset my ID is not known to be on disk; {@link landState} clears it. */
  private resetUnsaved = false;
  /** When the state was last written, on the {@link elapsed} clock. */
  private lastPersistAt = 0;
  private loggedNoEndpoint = false;
  private loggedIgnoredOverride = false;
  /** The last collecting preview and what it was built from (see {@link preview}). */
  private previewCache: { readonly key: PreviewKey; readonly preview: UsageDataPreview } | null = null;
  /**
   * The development switch's back-off: the last envelope sent and not
   * accepted (minutes aside) and when, on the {@link elapsed} clock. Null after
   * an accepted send. Never persisted: a restart may send at once.
   */
  private devBackoff: { readonly envelope: unknown; readonly at: number } | null = null;

  private chain: Promise<void> = Promise.resolve();
  private minuteTimer: UsageTimer | null = null;
  private readonly timers: UsageTimer[] = [];
  /** The waits of {@link sleep}, each cancelling its timer and resolving; `stop()` runs them. */
  private readonly sleepers = new Set<() => void>();
  private readonly unsubscribes: Array<() => void> = [];

  constructor(options: CreateUsageDataOptions) {
    this.options = options;
    this.sources = options.sources;
    this.sim = options.sim;
    this.version = options.version;
    this.logger = options.logger ?? silentLogger;
    this.clock = options.clock ?? systemClock;
    this.elapsed = options.elapsed ?? systemElapsedClock;
    this.scheduler = options.scheduler ?? systemScheduler;
    this.random = options.random ?? Math.random;
    this.mintId = options.randomUUID ?? randomUUID;
    this.settings = options.settings ?? globalSettingsPort;
    this.endpoint = resolveUsageEndpoint(options.version, options.env ?? process.env);
    this.devSendNow = resolveDevSendNow(options.version, options.env ?? process.env);
    this.sender = createUsageSender({
      fetch: options.fetch ?? ((input, init) => fetch(input, init)),
      ...(options.signalAfter === undefined ? {} : { signalAfter: options.signalAfter }),
    });
    this.recorder = new UsageRecorder({
      clock: this.clock,
      deviceHost: options.sources.deviceHost,
      calloutIds: options.sources.calloutIds,
      warningIds: options.sources.warningIds,
      onDayEnded: (day) => this.dayEnded(day),
      logger: this.logger,
    });
    this.capture = new SessionCapture({
      sim: options.sim,
      clock: this.clock,
      recorder: this.recorder,
      onReport: (report) => this.sessionReported(report),
      logger: this.logger,
    });
  }

  // -------------------------------------------------------------------------
  // Start and stop
  // -------------------------------------------------------------------------

  start(): Promise<void> {
    this.starting ??= this.run().catch((error: unknown) => {
      this.phase = "inactive";
      this.recorder.enabled = false;
      this.logger.debug(`Usage data: start failed, inactive for this run: ${describeError(error)}`);
    });

    return this.starting;
  }

  stop(): void {
    this.stopped = true;
    this.recorder.enabled = false;
    this.minuteTimer?.cancel();
    this.minuteTimer = null;

    for (const timer of this.timers.splice(0)) timer.cancel();

    for (const wake of [...this.sleepers]) wake();

    for (const unsubscribe of this.unsubscribes.splice(0)) unsubscribe();
  }

  private async run(): Promise<void> {
    this.phase = "starting";

    const store =
      this.options.store ??
      createFileSettingsStore({
        path: this.options.path,
        logger: this.logger,
        rejectedFallback: "starting without the usage data state",
        validate: usageFileProblem,
      });

    this.store = store;

    const reading = this.readWithRetries(store);

    await this.settings.whenSettled();

    // Settled is not ready: on the settings store's give-up the cache holds
    // schema defaults, and the toggle's default (off) would read as an opt-out
    // that retires the id and drops the queue. Nothing here acts on defaults,
    // so the run is inactive, and the toggle's listener is not subscribed
    // either: a settings write is not saved in such a run, so neither would
    // its stamps be. The read is still awaited, so the start settles after it
    // as before.
    if (this.stopped || !this.settings.isReady()) {
      await reading;

      if (this.stopped) return;

      this.phase = "inactive";
      this.logger.debug(
        "Usage data: the global settings could not be read; inactive for this run, usage file not written",
      );

      return;
    }

    // The toggle's listener is subscribed in every other outcome, as soon as
    // the settings are ready and before the usage file has loaded: it stamps
    // the asked marker even when the usage file leaves the service inactive,
    // and it sees a toggle switched off and on again while the file loads,
    // which the toggle's value after the load would hide (`reconcileConsent`).
    this.enabledSetting = this.settings.read()[USAGE_DATA_ENABLED_KEY] === true;
    this.unsubscribes.push(this.settings.onChange((settings) => this.settingsChanged(settings)));

    if (this.askedBeforeReady) this.askShown();

    const raw = await reading;

    if (this.stopped) return;

    const today = this.today();

    if (raw === UNREADABLE) {
      this.phase = "inactive";
      this.logger.debug(`Usage data: ${this.options.path} could not be read; inactive for this run, file untouched`);

      return;
    }

    if (raw !== undefined) {
      const parsed = parseUsageFile(raw, today);

      if (parsed.kind === "newer") {
        this.phase = "inactive";
        this.logger.debug(`Usage data: the usage file is version ${parsed.version}, newer than this build; inactive`);

        return;
      }

      this.state = parsed.state;
      this.clampNextSendAt(this.clock.now());

      if (parsed.droppedFields.length > 0 || parsed.droppedReports > 0) {
        this.logger.debug(
          `Usage data: the usage file had unreadable parts (fields: ${parsed.droppedFields.join(", ") || "none"}; reports: ${parsed.droppedReports}); they were dropped`,
        );
      }

      if (parsed.recoveredIds.length > 0 || parsed.orphanedReports > 0) {
        this.logger.debug(
          `Usage data: install ids named by the file's reports, kept as retired for Delete my data: ${parsed.recoveredIds.length}; queued install reports under another id than the current one, dropped: ${parsed.orphanedReports}`,
        );
      }
    }

    this.phase = "running";

    if (this.state.stoppedForVersion !== null && isNewerVersion(this.version, this.state.stoppedForVersion)) {
      this.logger.debug(`Usage data: the off switch of ${this.state.stoppedForVersion} is lifted by ${this.version}`);
      this.state.stoppedForVersion = null;
    }

    this.reconcileConsent();

    if (this.collecting()) {
      this.restore();
    } else {
      this.state.today = null;
      this.state.openSession = null;
    }

    this.unsubscribes.push(
      this.recorder.attach(this.sources),
      this.capture.start(),
      this.sim.onSessionChanged(() => this.persistIfSessionClosed()),
      this.sim.onSimTerminated(() => this.persistIfSessionClosed()),
    );

    this.applyCollecting();

    if (this.collecting()) this.countRaisedWarnings();

    this.armSendChecks();

    // The marker of an opt-out just applied goes only once the state without
    // the collected data is on disk; until then the next start applies it again.
    if (this.optOutPending()) this.landState();
    else this.persist();
  }

  /** Whether an opt-out is recorded whose state is not known to be on disk. */
  private optOutPending(): boolean {
    return this.settings.read()[USAGE_DATA_OPT_OUT_PENDING_KEY] !== undefined;
  }

  /**
   * The banners raised before the recorder listened (startup raises most of
   * them as the settings settle), each counted once. Called in the same tick
   * as `recorder.attach`, so none is counted twice or missed. Not on a later
   * opt-in: a banner raised while sharing was off is not counted.
   */
  private countRaisedWarnings(): void {
    try {
      for (const id of new Set(this.sources.raisedWarnings())) this.recorder.warningRaised(id);
    } catch (error: unknown) {
      this.logger.debug(`Usage data: counting the standing warnings failed: ${describeError(error)}`);
    }
  }

  private async readWithRetries(
    store: SettingsStore,
  ): Promise<Record<string, unknown> | undefined | typeof UNREADABLE> {
    const attempts = Math.max(1, this.options.loadAttempts ?? LOAD_ATTEMPTS);
    const retryDelayMs = this.options.loadRetryDelayMs ?? LOAD_RETRY_DELAY_MS;

    for (let attempt = 1; ; attempt++) {
      try {
        return await store.load();
      } catch (error: unknown) {
        if (attempt >= attempts) {
          this.logger.debug(`Usage data: last read of the usage file failed: ${describeError(error)}`);

          return UNREADABLE;
        }

        // `run` returns at once after a stop; no further read, no new timer.
        if (this.stopped) return UNREADABLE;

        await this.sleep(retryDelayMs * 2 ** (attempt - 1));

        if (this.stopped) return UNREADABLE;
      }
    }
  }

  /**
   * Resolve after `ms`, or at once when `stop()` runs first: a cancelled timer
   * never fires, so the stop wakes the wait itself. Never arms after a stop.
   */
  private sleep(ms: number): Promise<void> {
    return new Promise<void>((wake) => {
      if (this.stopped) {
        wake();

        return;
      }

      const finish = (): void => {
        this.sleepers.delete(finish);
        timer.cancel();
        wake();
      };
      const timer = this.scheduler.setTimeout(finish, ms);

      this.sleepers.add(finish);
    });
  }

  /**
   * The consent scope check, then the toggle read against the state (§6.1, §5.7).
   *
   * On with no scope stored at all is a yes given now: the scope and the
   * asked marker are stamped, over an older marker too, since what was added
   * before this yes is covered by it (#1980). Scope 1 is the first scope,
   * so no build ever recorded a yes without one on purpose; the only way to
   * that state is a toggle change the listener did not see (made while the
   * start was still loading, before it subscribed), and then the user has
   * just said yes under this build's description. Asking again would undo
   * that yes in silence. A scope that is there but lower than
   * {@link USAGE_DATA_SCOPE}, or not a number, is consent to less than this
   * build collects: the toggle goes off and the marker is cleared, so the
   * user is asked again.
   */
  private reconcileConsent(): void {
    const settings = this.settings.read();

    // An off seen with no usage state to apply it to (this run's load, or an
    // earlier run that could not read the file) is applied first, to the state
    // as loaded: the id and everything collected under it go, and an opt-in
    // since then starts afresh below with a new id.
    if (this.optOutPending() && this.hasCollectedState()) {
      this.logger.debug("Usage data: switched off before the usage file was read; that opt-out is applied first");
      this.applyOptOut();
    }

    if (settings[USAGE_DATA_ENABLED_KEY] === true) {
      const scope = settings[USAGE_DATA_CONSENT_SCOPE_KEY];

      if (scope === undefined) {
        this.logger.debug(`Usage data: on with no consent scope stored; recorded as given under ${USAGE_DATA_SCOPE}`);
        this.stampConsentScope();
        this.stampAsked();
      } else if (typeof scope !== "number" || !Number.isFinite(scope) || scope < USAGE_DATA_SCOPE) {
        this.logger.debug(
          `Usage data: consent was given under scope ${typeof scope === "number" ? scope : "unreadable"}, this build's is ${USAGE_DATA_SCOPE}; asking again`,
        );
        // Seen as off before the write, so the toggle's listener does not stamp
        // the marker this clears.
        this.enabledSetting = false;
        this.settings.update({ [USAGE_DATA_ENABLED_KEY]: false });
        this.settings.remove([USAGE_DATA_ASKED_VERSION_KEY]);
      }
    }

    this.enabledSetting = this.settings.read()[USAGE_DATA_ENABLED_KEY] === true;

    if (this.enabledSetting) {
      if (this.state.installId === null) this.state.installId = this.mintId();
    } else if (this.hasCollectedState()) {
      this.applyOptOut();
    }
  }

  /** Today's aggregate, the traits and a crashed run's open session, back into the recorder and the capture. */
  private restore(): void {
    // Read before the roll: sealing an older day persists, and a persist
    // writes the capture's open session (none yet) over the state's.
    const open = this.state.openSession;

    this.state.openSession = null;
    this.recorder.enabled = true;
    this.recorder.loadTraits(this.state.traits);

    if (this.state.today !== null) this.recorder.loadAggregate(this.state.today);

    // An older day is sealed and queued here (`dayEnded`).
    this.recorder.rollIfDayChanged();
    // The deck as it is now, the appears that came while this start loaded included.
    this.recorder.recordLiveContexts();

    if (open !== null) this.capture.closeRestored(open);
  }

  private hasCollectedState(): boolean {
    const { installId, today, openSession, queue, traits } = this.state;

    return (
      installId !== null ||
      today !== null ||
      openSession !== null ||
      queue.installReports.length > 0 ||
      queue.sessionReports.length > 0 ||
      traits.days.length > 0
    );
  }

  // -------------------------------------------------------------------------
  // Collecting
  // -------------------------------------------------------------------------

  /** Counting and sending: on, opted in with an id, the off switch not set. */
  private collecting(): boolean {
    return (
      this.phase === "running" &&
      this.enabledSetting &&
      this.state.installId !== null &&
      this.state.stoppedForVersion === null
    );
  }

  /**
   * The recorder's switch follows {@link collecting}, and so does the minute
   * timer, which also runs while a reset is unsaved: a paused run retries it too.
   * Switching on records the deck as it is into today: the recorder tracked
   * it while off, without describing it.
   */
  private applyCollecting(): void {
    const on = this.collecting() && !this.stopped;
    const switchedOn = on && !this.recorder.enabled;

    this.recorder.enabled = on;

    if (switchedOn) this.recorder.recordLiveContexts();

    const ticking = on || (this.resetUnsaved && !this.stopped);

    if (ticking && this.minuteTimer === null) {
      this.minuteTimer = this.scheduler.setInterval(() => this.minute(), MINUTE_MS);
    } else if (!ticking && this.minuteTimer !== null) {
      this.minuteTimer.cancel();
      this.minuteTimer = null;
    }
  }

  private minute(): void {
    try {
      // The opt-out or the reset this run could not write yet.
      if (this.optOutPending() || this.resetUnsaved) this.landState();

      if (!this.collecting()) {
        // Ticking only for the reset: the timer ends once that is written.
        this.applyCollecting();

        return;
      }

      const hadSession = this.capture.openSession !== null;

      this.recorder.addMinute(this.sim.isConnected());
      this.capture.poll();
      this.recorder.rollIfDayChanged();

      // Measured on elapsed time: a wall clock set back since the last write
      // does not hold the next one off, and one set forward does not hurry it.
      if (hadSession && this.capture.openSession === null) {
        this.persist();
      } else if (this.elapsed.now() - this.lastPersistAt >= PERSIST_INTERVAL_MS) {
        this.persist();
      }
    } catch (error: unknown) {
      this.logger.debug(`Usage data: the minute timer failed: ${describeError(error)}`);
    }
  }

  /** The recorder's day ended: seal it under the current id and queue it (§5.5). */
  private dayEnded(day: DayAggregate): void {
    if (!this.collecting() || this.state.installId === null) return;

    const today = this.today();

    // A day that is not before today means the clock went back; it is not sealed.
    if (day.date >= today) return;

    const report: InstallReportV1 | null = sealDay(
      day,
      readSealInputs(this.sources, this.sim, this.settings, {
        installId: this.state.installId,
        traits: this.recorder.traits,
        logger: this.logger,
      }),
    );

    this.state.queue =
      report === null ? applyQueueCaps(this.state.queue, today) : queueInstallReport(this.state.queue, report, today);
    this.persist();
  }

  private sessionReported(report: SessionReportV2): void {
    if (!this.collecting()) return;

    // The capture hands on only a report inside the endpoint's window (and has
    // tallied it), so the cap pass here keeps it: tallied iff queued.
    this.state.queue = queueSessionReport(this.state.queue, report, this.today());
    this.persist();
  }

  private persistIfSessionClosed(): void {
    // The capture's own listener ran first (it subscribed first); a reported
    // session was written by `sessionReported`, an unreported one is written here.
    if (this.collecting() && this.capture.openSession === null && this.state.openSession !== null) this.persist();
  }

  // -------------------------------------------------------------------------
  // Consent and erase (§5.7, §6.1)
  // -------------------------------------------------------------------------

  private settingsChanged(settings: Readonly<Record<string, unknown>>): void {
    try {
      const enabled = settings[USAGE_DATA_ENABLED_KEY] === true;

      if (enabled === this.enabledSetting) return;

      this.enabledSetting = enabled;
      this.stampAsked();

      // The scope records the yes itself, so it is written whatever the
      // phase: an opt-in during an inactive run must not read, at the next
      // start, as consent under an older scope. It is this build's scope even
      // when a newer build stored a higher one: the yes was given to this
      // build's description, so the newer build asks again.
      if (enabled) this.stampConsentScope();

      // No usage state to apply an off to: the file is still loading, or could
      // not be read in this run. It is remembered in the settings and applied
      // to the state once that is read (`reconcileConsent`), in this run or a
      // later one, whatever the toggle says by then.
      if (!enabled && this.phase !== "running") this.settings.update({ [USAGE_DATA_OPT_OUT_PENDING_KEY]: true });

      if (this.phase !== "running") return;

      if (enabled) this.optIn();
      else this.optOut();
    } catch (error: unknown) {
      this.logger.debug(`Usage data: applying the toggle failed: ${describeError(error)}`);
    }
  }

  private stampAsked(): void {
    if (this.settings.read()[USAGE_DATA_ASKED_VERSION_KEY] !== this.version) {
      this.settings.update({ [USAGE_DATA_ASKED_VERSION_KEY]: this.version });
    }
  }

  /**
   * An ask alone never moves a marker that is there: it may hold the version
   * of a yes, which additions are compared with (#1980). Before the settings
   * are loaded a stored marker cannot be seen, and a stamp would be laid over
   * it, so the ask is remembered and applied by {@link run}.
   */
  askShown(): void {
    try {
      if (!this.settings.isReady()) {
        this.askedBeforeReady = true;

        return;
      }

      if (!isVersionMarker(this.settings.read()[USAGE_DATA_ASKED_VERSION_KEY])) this.stampAsked();
    } catch (error: unknown) {
      this.logger.debug(`Usage data: stamping the asked marker failed: ${describeError(error)}`);
    }
  }

  markAskedAfterFirstRun(): void {
    this.askShown();
  }

  /** Record the yes as given under this build's scope. */
  private stampConsentScope(): void {
    this.settings.update({ [USAGE_DATA_CONSENT_SCOPE_KEY]: USAGE_DATA_SCOPE });
  }

  private optIn(): void {
    if (this.state.installId === null) this.state.installId = this.mintId();

    // A fresh day: nothing was counted while off. Switching on records the deck into it.
    this.recorder.discardDay();
    this.applyCollecting();
    this.logger.debug("Usage data: switched on");
    this.persist();
  }

  private optOut(): void {
    this.applyOptOut();
    this.logger.debug("Usage data: switched off; today's counts, the open session and the queue are dropped");

    // A usage file that cannot be written still holds the old id and its queue.
    // Switched on again before it can, the toggle alone would not tell the next
    // start of this off: the settings remember it until the file is written.
    if (!this.landState()) this.settings.update({ [USAGE_DATA_OPT_OUT_PENDING_KEY]: true });
  }

  /** Stop counting at once; drop today, the open session, the queue and the traits; retire the id. */
  private applyOptOut(): void {
    this.recorder.enabled = false;
    this.capture.discard();
    this.recorder.discardDay();
    this.recorder.discardTraits();

    const today = this.today();

    if (this.state.installId !== null) {
      this.state.retiredIds = retireId(this.state.retiredIds, this.state.installId, today);
      this.state.installId = null;
    }

    this.state.today = null;
    this.state.openSession = null;
    this.state.queue = emptyQueue();
    this.state.traits = createTraitTallies();
    this.applyCollecting();
  }

  async reset(): Promise<boolean> {
    try {
      await this.start();

      if (this.phase !== "running" || this.state.installId === null) {
        this.logger.debug("Usage data: Reset my ID with no current id; nothing to reset");

        return false;
      }

      this.state.retiredIds = retireId(this.state.retiredIds, this.state.installId, this.today());
      this.state.installId = this.mintId();
      // Old-id and new-id rows in one request would link them; session reports carry no id and stay.
      this.state.queue = dropInstallReports(this.state.queue);

      // On disk before this resolves, not on the store's debounce: a kill in
      // between would bring the id the user just retired back.
      const landed = this.landState();

      this.resetUnsaved = !landed;
      this.applyCollecting();

      this.logger.debug(
        landed
          ? "Usage data: the install id was reset"
          : "Usage data: the install id was reset, but the usage file could not be written yet",
      );

      return landed;
    } catch (error: unknown) {
      this.logger.debug(`Usage data: Reset my ID failed: ${describeError(error)}`);

      return false;
    }
  }

  async erase(): Promise<void> {
    try {
      await this.start();

      if (this.phase !== "running") {
        this.logger.debug("Usage data: Delete my data while the usage file is unavailable; nothing queued");

        return;
      }

      const ids = [
        ...new Set([
          ...this.state.pendingErase,
          ...(this.state.installId === null ? [] : [this.state.installId]),
          ...this.state.retiredIds.map((entry) => entry.id),
        ]),
      ];

      if (ids.length === 0) {
        this.logger.debug("Usage data: Delete my data with no id; nothing to erase");

        return;
      }

      this.state.pendingErase = ids;
      this.state.queue = emptyQueue();
      // The last sent envelope is data the user just asked to delete; "See
      // exactly what's sent" no longer shows it.
      this.state.lastSent = null;
      // Nothing observed before the Delete is reported or kept: the open
      // session goes unreported (the capture opens the sim's session afresh
      // on its next tick), and the trait tallies go too, since a trait the
      // new id reported from erased sessions would link the two ids.
      this.capture.discard();
      this.state.openSession = null;
      this.recorder.discardDay();
      this.recorder.discardTraits();
      this.state.traits = createTraitTallies();
      // Continuing under an erased id would be deleted again by the server's daily job.
      this.state.installId = this.enabledSetting ? this.mintId() : null;
      this.applyCollecting();
      this.logger.debug(`Usage data: erase of ${ids.length} install ids queued`);

      // On disk at once, not only when its turn in the request chain comes:
      // the store debounces, and a kill in between would leave the old id and
      // its queue there without the erase. A write that did not land sends
      // nothing: the erase stays pending in memory and the next check writes
      // it first. Each batch lands again at its own dispatch (`sendPendingErase`).
      if (!this.landState()) {
        this.logger.debug(ERASE_NOT_WRITTEN);

        return;
      }

      await this.exclusive(async () => {
        await this.sendPendingErase();
      });
    } catch (error: unknown) {
      this.logger.debug(`Usage data: Delete my data failed: ${describeError(error)}`);
    }
  }

  // -------------------------------------------------------------------------
  // Sending (§5.6)
  // -------------------------------------------------------------------------

  private armSendChecks(): void {
    if (this.devSendNow.kind === "active") {
      this.logger.debug(
        `Usage data: ${USAGE_DEV_SEND_NOW_ENV} is on: today is sealed and sent every minute, the once-a-day limit ignored (development only)`,
      );
    } else if (this.devSendNow.kind === "ignored") {
      this.logger.debug(`Usage data: ${USAGE_DEV_SEND_NOW_ENV} ignored: ${this.devSendNow.reason}`);
    }

    const devNow = this.devSendNow.kind === "active";
    const interval = devNow ? MINUTE_MS : SEND_CHECK_INTERVAL_MS;
    const firstDelay = devNow
      ? MINUTE_MS
      : FIRST_SEND_DELAY_MS + Math.floor(Math.max(0, Math.min(1, this.random())) * FIRST_SEND_JITTER_MS);

    this.timers.push(
      this.scheduler.setTimeout(() => {
        void this._sendCheck();

        if (this.phase === "running") {
          this.timers.push(this.scheduler.setInterval(() => void this._sendCheck(), interval));
        }
      }, firstDelay),
    );
  }

  /** Run `task` after every request already started, never two at once. Never rejects. */
  private exclusive(task: () => Promise<void>): Promise<void> {
    const next = this.chain.then(task).catch((error: unknown) => {
      this.logger.debug(`Usage data: a send failed unexpectedly: ${describeError(error)}`);
    });

    this.chain = next;

    return next;
  }

  _whenIdle(): Promise<void> {
    return this.chain;
  }

  _sendCheck(): Promise<void> {
    return this.exclusive(async () => {
      if (this.phase !== "running" || this.stopped) return;

      // No request during a session (author's call, §5.6).
      if (this.capture.openSession !== null) return;

      // Each erase batch goes only once its pending state is on disk (see
      // `sendPendingErase`); nothing is sent this time when it cannot be.
      if (!(await this.sendPendingErase())) return;

      // Checked again: a session may have opened, or stop() run, while the
      // erase was on its way. Nothing below awaits before the report's
      // request, so this check also stands before that dispatch.
      if (this.phase !== "running" || this.stopped || this.capture.openSession !== null) return;

      if (!this.collecting()) return;

      const now = this.clock.now();
      const devNow = this.devSendNow.kind === "active";

      this.clampNextSendAt(now);

      if (devNow) {
        this.devSealToday();
      } else if (this.state.nextSendAt !== null && now < this.state.nextSendAt) {
        return;
      } else {
        // A day that has ended is sealed and queued before the pack: a check
        // just after midnight can come before the minute tick that rolls it,
        // and would otherwise use up the new day's one send without it. The
        // seal refuses a day that is not before today (a clock set back).
        this.recorder.rollIfDayChanged();
      }

      if (this.endpoint.kind === "none") {
        if (!this.loggedNoEndpoint) this.logger.debug(`Usage data: not sent: ${this.endpoint.reason}`);

        this.loggedNoEndpoint = true;

        return;
      }

      this.noteIgnoredOverride();

      // A cap pass first: an item whose date or week has left the endpoint's
      // window since it was queued would only be skipped there.
      this.state.queue = applyQueueCaps(this.state.queue, this.today());

      const packed = packEnvelope(this.state.queue);

      if (packed === null) return;

      // The development switch backs off after a send that was not accepted:
      // the same envelope, its minutes aside, waits DEV_SEND_BACKOFF_MS; one
      // that changed in anything else goes at once.
      if (
        devNow &&
        this.devBackoff !== null &&
        this.elapsed.now() - this.devBackoff.at < DEV_SEND_BACKOFF_MS &&
        isDeepStrictEqual(envelopeWithoutMinutes(packed.envelope), this.devBackoff.envelope)
      ) {
        return;
      }

      // One attempt a day, whatever it ends in: the next is after midnight UTC.
      // The development switch ignores the limit and leaves it as it is.
      const nextSendAt = this.state.nextSendAt;

      if (!devNow) this.state.nextSendAt = utcDayStart(now) + DAY_MS;

      // On disk before the request: rows sent under an id this computer never
      // kept (a new one, after an opt-in or a reset) could not be named by
      // Delete my data. Not written, nothing goes and the day's attempt is
      // not used up; the next check tries again.
      if (!this.landState()) {
        this.state.nextSendAt = nextSendAt;
        this.persist();
        this.logger.debug(REPORT_NOT_WRITTEN);

        return;
      }

      // The id the envelope was packed under: Delete my data, Reset my ID or
      // an opt-out while the request is in flight replaces it.
      const packedUnder = this.state.installId;
      const outcome = await this.sender.sendReport(this.endpoint.endpoint.report, packed.envelope);

      this.reportOutcome(outcome, packed, packedUnder);

      if (devNow) {
        this.devBackoff =
          outcome.kind === "accepted"
            ? null
            : { envelope: envelopeWithoutMinutes(packed.envelope), at: this.elapsed.now() };
      }
    });
  }

  /**
   * A `nextSendAt` more than a day ahead of `now` is due. It is set to the
   * next UTC midnight, never further, so one further ahead was set under a
   * wall clock running fast that has since been corrected; held, it would
   * send nothing until then while the queue's caps drop what waits.
   */
  private clampNextSendAt(now: number): void {
    if (this.state.nextSendAt !== null && this.state.nextSendAt - now > DAY_MS) {
      this.logger.debug("Usage data: the next send was set more than a day ahead (a clock set back since); due now");
      this.state.nextSendAt = null;
    }
  }

  /**
   * The development switch's seal (see the module comment): today's aggregate
   * so far, sealed and queued in place of the queued report of its date,
   * unless it equals the report of that date last accepted, its minutes
   * aside ({@link devSnapshotToQueue}). Counting goes on
   * in the same aggregate.
   */
  private devSealToday(): void {
    // A day that has ended is sealed by the roll, as always, before today's snapshot.
    this.recorder.rollIfDayChanged();

    const installId = this.state.installId;

    if (installId === null) return;

    const report = sealDay(
      this.recorder.aggregate,
      readSealInputs(this.sources, this.sim, this.settings, {
        installId,
        traits: this.recorder.traits,
        logger: this.logger,
      }),
    );

    const snapshot = this.devSnapshotToQueue(report);

    if (snapshot === null) return;

    this.state.queue = queueInstallReport(this.state.queue, snapshot, this.today());
    this.persist();
  }

  /**
   * The development switch's rule for a snapshot of today: it is queued (in
   * place of the queued report of its date) unless there is none or it equals
   * the report of that date last accepted in everything but its minutes, so
   * an idle day is not sent again as its minutes step on.
   * Shared by {@link devSealToday} and the preview, so the preview shows what
   * the next check would send.
   */
  private devSnapshotToQueue(report: InstallReportV1 | null): InstallReportV1 | null {
    if (report === null) return null;

    const lastAccepted = this.state.lastSent?.envelope.installReports.find(
      (sent) => sent.date === report.date && sent.installId === report.installId,
    );

    // Minutes aside: they step by five on an idle day, and a snapshot that
    // differs only there would spend one of the endpoint's four daily reports.
    return lastAccepted !== undefined && isDeepStrictEqual(withoutMinutes(lastAccepted), withoutMinutes(report))
      ? null
      : report;
  }

  /**
   * Apply a send's outcome. `packedUnder` is the install id the envelope was
   * packed under: an accepted envelope becomes `lastSent` only while that id
   * is still the current one, so a send that was in flight when the id was
   * erased, reset or retired by an opt-out never shows afterwards as what
   * this computer last sent.
   */
  private reportOutcome(outcome: SendOutcome, packed: PackedEnvelope, packedUnder: string | null): void {
    const what = `${packed.installReports.length} install and ${packed.sessionReports.length} session reports`;

    switch (outcome.kind) {
      case "accepted":
        this.state.queue = removeSent(this.state.queue, packed);

        if (packedUnder !== null && packedUnder === this.state.installId) {
          this.state.lastSent = { date: this.today(), envelope: packed.envelope };
          this.logger.debug(`Usage data: sent ${what}`);
        } else {
          this.logger.debug(
            `Usage data: sent ${what}; not kept as last sent, its id was replaced while it was on its way`,
          );
        }

        break;
      case "refused":
        this.state.queue = removeSent(this.state.queue, packed);
        this.logger.debug(`Usage data: ${what} refused (HTTP ${outcome.status}) and dropped`);
        break;
      case "stop":
        this.applyOffSwitch();
        this.logger.debug(`Usage data: iracedeck.com stopped intake (HTTP ${outcome.status}); paused until an update`);
        break;
      case "failed":
        this.logger.debug(`Usage data: sending ${what} failed (${outcome.reason}); kept for tomorrow`);
        break;
    }

    this.persist();
  }

  /** The server's off switch: stop counting and sending and drop the queue until a newer build (§5.6). */
  private applyOffSwitch(): void {
    this.state.stoppedForVersion = this.version;
    this.recorder.enabled = false;
    this.capture.discard();
    this.recorder.discardDay();
    this.state.queue = emptyQueue();
    this.state.today = null;
    this.state.openSession = null;
    this.applyCollecting();
  }

  /** One debug line per run when a release build's environment set an endpoint it does not read. */
  private noteIgnoredOverride(): void {
    if (this.endpoint.kind !== "endpoint" || this.endpoint.ignored === undefined || this.loggedIgnoredOverride) return;

    this.loggedIgnoredOverride = true;
    this.logger.debug(`Usage data: ${this.endpoint.ignored}; sending to ${this.endpoint.endpoint.report}`);
  }

  /**
   * Send the pending erase in requests of at most `MAX_ERASE_INSTALL_IDS` ids,
   * until one is not accepted. After `stop()` no further batch is sent; the
   * answer to the one already on its way is still applied, and the unsent
   * batches stay pending for the next run.
   *
   * Each batch is dispatched only once the state holding it as pending has
   * landed on disk ({@link landState}), checked at that batch's own boundary:
   * a Delete made while an earlier batch was on its way may have added ids
   * whose write failed, and sent then and lost to a kill, the next start
   * would not know they were asked for. When the write does not land the
   * batch stays pending for the next check, and the answer is false: nothing
   * else is sent this time. True otherwise, whatever the erase's outcome.
   */
  private async sendPendingErase(): Promise<boolean> {
    while (this.state.pendingErase.length > 0) {
      if (this.stopped) {
        this.logger.debug(`Usage data: stopped; the erase of ${this.state.pendingErase.length} install ids waits`);

        return true;
      }

      if (this.endpoint.kind === "none") {
        this.logger.debug(`Usage data: erase not sent: ${this.endpoint.reason}`);

        return true;
      }

      this.noteIgnoredOverride();

      if (!this.landState()) {
        this.logger.debug(ERASE_NOT_WRITTEN);

        return false;
      }

      const batch = this.state.pendingErase.slice(0, MAX_ERASE_INSTALL_IDS);
      const outcome = await this.sender.sendErase(this.endpoint.endpoint.erase, {
        schema: USAGE_ERASE_SCHEMA_VERSION,
        installIds: batch,
      });

      if (outcome.kind !== "accepted") {
        this.logger.debug(
          `Usage data: erase of ${batch.length} install ids not accepted (${outcome.kind === "failed" ? outcome.reason : `${outcome.kind}, HTTP ${outcome.status}`}); sent again at the next opportunity`,
        );

        return true;
      }

      const erased = new Set(batch);

      this.state.pendingErase = this.state.pendingErase.filter((id) => !erased.has(id));
      this.state.retiredIds = this.state.retiredIds.filter((entry) => !erased.has(entry.id));
      this.logger.debug(`Usage data: erase of ${batch.length} install ids accepted`);
      this.persist();
    }

    return true;
  }

  // -------------------------------------------------------------------------
  // Preview, persistence, exit
  // -------------------------------------------------------------------------

  private statusState(): UsageDataState {
    if (this.phase !== "running" || !this.enabledSetting) return "off";

    return this.state.stoppedForVersion === null ? "collecting" : "paused";
  }

  /**
   * What was added since the user said yes (#1980): the additions newer than
   * the asked marker, which holds the version the toggle last changed in. By
   * the toggle rather than the state, so a run the usage file left inactive
   * still tells them.
   */
  private additionsSinceYes(): readonly UsageDataAdditionNotice[] {
    if (!this.enabledSetting) return [];

    return additionsSince(
      this.options.additions ?? USAGE_DATA_ADDITIONS,
      this.settings.read()[USAGE_DATA_ASKED_VERSION_KEY],
    );
  }

  /**
   * What a user quotes to ask for their data: the current id, then the retired
   * ones, newest first, then any other whose erase has not been accepted yet,
   * since the server still holds its summaries.
   */
  private installIds(): string[] {
    const { installId, retiredIds, pendingErase } = this.state;
    const retired = retiredIds.map((entry) => entry.id).reverse();

    return [...new Set([...(installId === null ? [] : [installId]), ...retired, ...pendingErase])];
  }

  async preview(): Promise<UsageDataPreview> {
    try {
      if (this.starting !== null) await this.starting;
    } catch {
      // `start` never rejects; the status below says what there is.
    }

    const state = this.statusState();
    const status = {
      state,
      lastSentDate: this.state.lastSent?.date ?? null,
      erasePending: this.state.pendingErase.length > 0,
      hasId: this.state.installId !== null || this.state.retiredIds.length > 0,
      resetUnsaved: this.resetUnsaved && this.state.installId !== null,
      additions: this.additionsSinceYes(),
    };
    const installIds = this.installIds();
    const lastSent = this.state.lastSent === null ? null : { ...this.state.lastSent };

    if (state !== "collecting" || this.state.installId === null) {
      this.previewCache = null;

      return { status, installIds, nextSend: null, today: null, lastSent };
    }

    let inputs: SealInputs;

    try {
      inputs = readSealInputs(this.sources, this.sim, this.settings, {
        installId: this.state.installId,
        traits: this.recorder.traits,
        logger: this.logger,
      });
    } catch (error: unknown) {
      this.logger.debug(`Usage data: reading today's preview failed: ${describeError(error)}`);
      this.previewCache = null;

      return { status, installIds, nextSend: null, today: null, lastSent };
    }

    const key: PreviewKey = {
      revision: this.recorder.revision,
      queue: this.state.queue,
      lastSent: this.state.lastSent,
      installId: this.state.installId,
      installIds,
      date: this.today(),
      status,
      inputs: {
        build: inputs.build,
        globalSettings: inputs.globalSettings,
        bindingKeys: inputs.bindingKeys,
        voicePack: inputs.voicePack,
        displayUnits: inputs.displayUnits,
        nativeAddons: inputs.nativeAddons,
      },
    };

    // The open pane asks every two seconds; seal and pack only when something they read changed.
    if (this.previewCache !== null && samePreviewKey(this.previewCache.key, key)) return this.previewCache.preview;

    let today: InstallReportV1 | null = null;

    try {
      today = sealDay(this.recorder.aggregate, inputs);
    } catch (error: unknown) {
      this.logger.debug(`Usage data: building today's preview failed: ${describeError(error)}`);
    }

    // What the next send would carry: it packs after the same cap pass. Under
    // the development switch the next check first queues today so far, so the
    // preview does the same, on a copy: the real queue is never touched here.
    let queue = applyQueueCaps(this.state.queue, key.date);

    if (this.devSendNow.kind === "active") {
      const snapshot = this.devSnapshotToQueue(today);

      if (snapshot !== null) queue = queueInstallReport(queue, snapshot, key.date);
    }

    const nextSend = packEnvelope(queue)?.envelope ?? null;
    const preview = { status, installIds, nextSend, today, lastSent };

    // The compared inputs are snapshotted, so a source that changes an object in place still misses.
    this.previewCache = { key: { ...key, inputs: structuredClone(key.inputs) }, preview };

    return preview;
  }

  /**
   * Hand the state to the store (debounced by it). Only while running: an
   * inactive run never writes. Whether the store took it; never throws.
   */
  private persist(): boolean {
    if (this.phase !== "running" || this.store === null) return false;

    if (this.collecting()) {
      this.state.today = this.recorder.aggregate;
      this.state.traits = this.recorder.traits;
      this.state.openSession = this.capture.openSession;
    } else {
      this.state.today = null;
      this.state.openSession = null;
    }

    let saved = true;

    try {
      this.store.save(serializeUsageFile(this.state) as unknown as Record<string, unknown>);
    } catch (error: unknown) {
      saved = false;
      this.logger.debug(`Usage data: saving the usage file failed: ${describeError(error)}`);
    }

    this.recorder.markClean();
    this.lastPersistAt = this.elapsed.now();

    return saved;
  }

  /**
   * Write the state and land it now, synchronously: whether the store's save
   * went through and its synchronous flush reported the write landed (the
   * file store catches a failed write and answers `false`; a throw counts as
   * a failure too). Never throws. What every request waits for (see
   * {@link erase} and {@link _sendCheck}) and Reset my ID resolves on, and what ends a pending opt-out, whose state it wrote.
   */
  private landState(): boolean {
    if (!this.persist() || this.store === null) return false;

    try {
      if (this.store.flushSync()) {
        this.resetUnsaved = false;

        if (this.optOutPending()) this.settings.remove([USAGE_DATA_OPT_OUT_PENDING_KEY]);

        return true;
      }

      this.logger.debug("Usage data: writing the usage file failed");

      return false;
    } catch (error: unknown) {
      this.logger.debug(`Usage data: writing the usage file failed: ${describeError(error)}`);

      return false;
    }
  }

  flushSync(): void {
    try {
      // Before the load (or in an inactive run) there is nothing of ours to write.
      if (this.phase !== "running") return;

      if (this.collecting()) this.capture.closeForExit();

      this.persist();
      this.store?.flushSync();
    } catch (error: unknown) {
      this.logger.debug(`Usage data: the exit flush failed: ${describeError(error)}`);
    }
  }

  private today(): string {
    return utcDateOf(this.clock.now());
  }
}

/**
 * The usage data client (spec §5.8): the recorder `registerActions` wraps
 * every action with, and the service `startServices` starts. Constructs
 * only: no I/O, no subscription, no timer.
 */
export function createUsageData(options: CreateUsageDataOptions): UsageData {
  const impl = new Service(options);
  // Every member bound, so a caller may hand one on detached (`{ get: service.preview }`).
  const service: UsageDataService = {
    start: () => impl.start(),
    stop: () => impl.stop(),
    askShown: () => impl.askShown(),
    markAskedAfterFirstRun: () => impl.markAskedAfterFirstRun(),
    reset: () => impl.reset(),
    erase: () => impl.erase(),
    preview: () => impl.preview(),
    flushSync: () => impl.flushSync(),
    _whenIdle: () => impl._whenIdle(),
    _sendCheck: () => impl._sendCheck(),
  };

  return { recorder: impl.recorder, service };
}
