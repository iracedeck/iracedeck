/**
 * The scheduler (issue #1514): arbitration over the buses — whether a fire
 * may take its bus now, waits for it, or is dropped — and the schedule half
 * of every bus's state: its queue, its holds and its drain timer. It
 * owns the context state — `contextGeneration`, each bump's reason and the
 * `paused` flag (issue #1759) — stamps every contract's `lastFireAt`, asks the
 * speak-time gate and commits the pool picks (issue #1138), and starts and
 * cuts fires only by calling playback, which reports a bus take and a finish
 * back through `PlaybackListener`, synchronously.
 *
 * Scheduling rules (weight model, issue #652):
 *   - Only one scenario plays at a time on a given bus.
 *   - Higher `weight` wins a busy bus. A winner with `interrupt: true` cuts
 *     the in-flight lower-weight fire immediately; without it, it waits in
 *     the bus's queue for the current line to finish.
 *   - A fire that can't take the bus (equal/lower weight, or a hold in its
 *     way) is deferred for idle-replay when
 *     `queueable: true`, else dropped. The deferred fire replays
 *     unconditionally — `where:` is NOT re-run, since it decided at event
 *     time; what must hold at speak time is the contract's `speakGate`
 *     (issue #1138), asked again on replay; freshness of the words comes
 *     from var resolvers at speak time. This preserves the former
 *     `low`-priority deferred-replay behaviour.
 *   - Same-`family` fires replace each other wholesale regardless of weight.
 *   - A bus has a list of holds (issue #2109, `bus-holds.ts`), each with an
 *     owner, a kind and a weight floor. A hold keeps lighter fires off the
 *     bus, except its owner's own and those whose contract passes its kind —
 *     and, while the sim is paused, a `playsWhilePaused` fire (issue #1759,
 *     below). `heldBy` is the one function that answers for holds: a fire,
 *     the drain, the key-press clips and the preview all go by it.
 *     `acquireFocus`/`releaseFocus` place and lift the `focus` kind.
 *   - A quiet window (issue #1996, `openQuietWindow`) is a hold no weight
 *     clears, lifted by a timer, and the one hold that also cuts the line
 *     playing as it is placed, unless that line passes its kind. A line the
 *     other voice is about to say itself is ended, playing or waiting. A line at or
 *     above the kind's `waitsFrom` is kept for afterwards even when it is not
 *     `queueable`, for as long as its contract lets it wait.
 *   - `mayCut` is the one place a cut by weight is decided, for contracts and
 *     clip lists alike. Its answer may be "when the line ends" (issue #1998):
 *     a line with little left to say (the user's limit) is left to say it, and
 *     the call waits in `schedule.next`, one per bus, ahead of the whole queue.
 *     It starts in the step in which the last words end, in place of the
 *     frame's close and of any `pendingHoldMs`, asked again for holds, gate and
 *     words then. A timer cuts a line that did not end in time. A newer call
 *     about the same subject takes the waiting one's place whatever the
 *     weights, and a heavier one pushes it to its own rules. A `cutsAtOnce`
 *     contract never waits, and nothing but a cut by weight does.
 *   - A `resumable` queueable fire cut by an `interrupt` stashes its expanded
 *     ops + position; the idle-replay re-expands and, when the expansion is
 *     unchanged, continues from the interrupted clip (re-keying the radio
 *     frame) instead of re-firing from the top (issue #758). A changed
 *     expansion falls back to a full fresh replay (#481 freshness). One
 *     whose contract declares `dropWhenCut` is not stashed at all: the cut
 *     ends it (issue #1681). One with `cutReplay` comes back once, whole, when
 *     the bus has been quiet for a while (issue #1995): the drain passes it by
 *     until then (`quietLeftMs`) and arms a timer for it (`awaitQuiet`).
 *   - Deferred fires wait in a bounded per-bus queue (`PendingQueue`, issue
 *     #1185): heaviest first, then the longest-waiting, then arrival order.
 *     A lighter newcomer waits rather than being dropped, and a heavier one
 *     evicts nothing. A newer fire replaces a waiting one of its
 *     `supersedeGroup` (the contract id by default); an arrival above
 *     `PENDING_QUEUE_CAPACITY` roots drops the lightest, then oldest — one
 *     entry per arrival, so a follower that drop frees stays;
 *     a fire not started within its `maxQueueWaitMs` of its due time is
 *     dropped when the queue is next read. The due time is when the fire was
 *     first offered to its bus, and a cut fire keeps its due time (issue
 *     #1681): the stash an interrupt makes carries it, so a cut line already
 *     past its max wait is refused by the queue at the cut, and one still
 *     inside it orders and falls to the cap by it. Every such drop is logged.
 *   - The bus drains its queue one fire at a time as it idles, replaying
 *     each through `attemptFire`: a replay that does not take the bus (gate
 *     refused, expansion aborted, no script, cooldown, disabled) drains the
 *     next at once, and one deferred again stops the drain. While a hold is
 *     on the bus the drain skips what it holds back, in place.
 *   - A finishing fire with `pendingHoldMs` delays the drain of the whole
 *     queue by that window, so a train of fires (count-in marks) doesn't let
 *     the displaced line stutter back into its gaps (issue #758).
 *   - A fire whose contract names a waiting fire in `queueBehind` is placed
 *     right after it whatever the weights (issue #1108), and does not count
 *     toward the cap; a follower never plays ahead of its waiting leader,
 *     even on an idle bus; a leader that leaves without playing, or fails to
 *     take the bus at replay, leaves its follower to play as an ordinary
 *     entry.
 *   - A context edge (issue #1759, `context-edges.ts`) runs before any
 *     contract on its event. `session.changed` clears every bus's queue (and
 *     any armed hold), so nothing from the session that ended is spoken in
 *     the new one; a live-view exit (`sim.liveViewChanged → true`) does the
 *     same except for a `keepOnLiveViewExit` fire, whose bus keeps an armed
 *     hold to drain it after the `pendingHoldMs` gap, and leaves the playing
 *     line to finish. Each bumps `contextGeneration`, recording its reason:
 *     a fire records the generation it started in, and an interrupt that
 *     cuts it after a later bump drops it with that bump's reason instead of
 *     stashing it — unless every bump since is a live-view exit and its
 *     contract keeps it. Every drop is logged with the edge's reason.
 *   - A pause (`sim.pauseChanged → true`) cuts the playing fire on every bus
 *     with no closing tail, clears everything as a session change does, kept
 *     fires included, ends the holds whose kind says so (the focus floor
 *     stays), and sets `paused`: until the
 *     resume every fire is refused and none is queued, whether a bus event,
 *     an imperative `fire()` or a `triggerDelay` / `settle` coming due
 *     offered it. The sounds the driver starts are not refused: a clip list
 *     (`playClips`), the frame preview, and a fire whose contract sets
 *     `playsWhilePaused` (the Session Info readouts), which skips the
 *     refusal and passes every hold, and nothing else: a spotter floor
 *     kept from a car alongside at the pause would otherwise hold the
 *     readout until its max wait, since the frozen spotter never lowers it,
 *     and no spotter call can come while paused for the floor to protect.
 *     The resume replays nothing, and the floor holds a readout again.
 *   - A code-owned clip list (`playClips`, issue #1696 — the radio check)
 *     takes a free Voice bus, cutting a frame preview as a callout does, and
 *     then holds it at its weight like a contract's fire; its id names no
 *     contract, so an interrupt that cuts it stashes nothing. On a bus that
 *     is not free, `whenBusy: "skip"` plays nothing, and `"interrupt"` (a
 *     key-press acknowledgment, issue #1698) cuts the running fire as an
 *     `interrupt` contract does — stashing it when queueable — unless that
 *     fire is heavier than the clips' weight, or a hold is in their way.
 *
 * It expands nothing itself (`expansion.prepare` hands back an uncommitted
 * fire) and plays nothing itself (`playback`). The per-bus loops here —
 * `stopAll`, `cancelDisabled`, a context-change clear, the pause cut — run
 * over the one bus table, in its order, calling playback once per bus.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import type { SimEventName, SimEventOf } from "@iracedeck/event-bus";
import type { ILogger } from "@iracedeck/logger";

import {
  type BusHold,
  type HeldLine,
  HOLD_KINDS,
  holdInTheWay,
  type HoldRules,
  HOLDS_FOR_A_COMING_CALL,
  holdsAfter,
  QUIET_WINDOW_HOLD,
  withHold,
  withoutHold,
} from "./bus-holds.js";
import type { ContractRegistry } from "./contract-registry.js";
import type { ScenarioContext, ScenarioContract, SpeakGate } from "./dsl.js";
import { DEFAULT_MAX_QUEUE_WAIT_MS, DEFAULT_WEIGHT } from "./dsl.js";
import {
  type ActiveFireView,
  type BusTableView,
  type BusView,
  type CompiledScenario,
  type ExecOp,
  FRAME_PREVIEW_ID,
  type NextCall,
  type PreparedFire,
  type ResumeState,
  type WaitingFire,
} from "./engine-types.js";
import type { Expansion } from "./expansion.js";
import type { FramePreviewResult, PlayClipsOptions, PlayClipsResult } from "./interpreter.js";
import { lineFinished } from "./line-ends.js";
import type { ContextChangeReason, QueuedFire, QueueDrop, QueueDropReason } from "./pending-queue.js";
import { opLabel, type Playback, type PlaybackListener } from "./playback.js";
import type { PoolStore } from "./pool-store.js";
import { buildResumeState, planResume } from "./resume.js";
import type { ScriptSet } from "./script-set.js";

/** What the scheduler reads of the other modules — only the members it uses. */
export type SchedulerDeps = {
  /** The registered contracts, for the running fire's and a waiting fire's contract. */
  contracts: Pick<ContractRegistry, "get">;
  /** The expansion generation a stash stamps, and the compile and compiled frames the preview reads. */
  scripts: Pick<ScriptSet, "generation" | "ensureCompiled" | "compiled" | "isScripted">;
  /** The live manifest's open tick for a resume, and the put-back of a resumed head's takes. */
  pools: Pick<PoolStore, "currentManifest" | "restoreHeadPoolIndices">;
  /** A fire's and the preview's expansion, each handed back uncommitted. */
  expansion: Pick<Expansion, "prepare" | "prepareFrame">;
  /** The only way a fire starts or is cut. */
  playback: Pick<Playback, "takeBus" | "stepNext" | "cancelActiveFire" | "timeLeftMs" | "heardMost">;
  /** How much a line may have left to say and still finish before a heavier one cuts in, in ms; 0 for never (issue #1998). */
  letLineFinishMs: () => number;
};

/** How much longer than the time it was promised a line gets before the waiting call cuts it. */
const LINE_END_GRACE_MS = 500;

/** The group a contract's waiting fires replace each other in: its id by default, `null` when they stack (#1979). */
const groupOf = (raw: ScenarioContract): string | null =>
  raw.supersedeGroup === undefined ? raw.id : raw.supersedeGroup;

/**
 * The buses that carry speech (issue #2109): a callout counts as heard when
 * it starts on one of them (`onCalloutStarted`).
 */
const SPEECH_BUSES: ReadonlySet<AudioBus> = new Set([AudioBus.Voice]);

/**
 * Whether a fire may start now. `refused` is the paused sim's answer (issue
 * #1759), and unlike `held` the fire does not wait: nothing plays at the
 * resume that was offered before it.
 */
type StartAnswer = { kind: "free" } | { kind: "held"; hold: BusHold } | { kind: "refused" };

/** A line that asks to cut a running one: a contract's fire, or a clip list (`playClips`, `whenBusy: "interrupt"`). */
type CuttingLine =
  { source: "contract"; weight: number; interrupt: boolean; cutsAtOnce: boolean } | { source: "clips"; weight: number };

/** Whether a line may cut a running one: no, now, or when that line has said its last words (issue #1998). */
type CutAnswer = { kind: "no" } | { kind: "now" } | { kind: "at line end"; leftMs: number };

/**
 * Whether `incoming` has the weight to cut a line of `weight` (issue #2109).
 * The two differ on a tie: a contract needs `interrupt` and more weight, so
 * an equal line waits its turn, while a clip list answers a key press, so it
 * is the newer line and cuts an equal one (issue #1698).
 */
function outweighs(incoming: CuttingLine, weight: number): boolean {
  return incoming.source === "clips" ? incoming.weight >= weight : incoming.interrupt && incoming.weight > weight;
}

/** A contract as it asks to cut. */
const asCutting = (raw: ScenarioContract, weight: number): Extract<CuttingLine, { source: "contract" }> => ({
  source: "contract",
  weight,
  interrupt: raw.interrupt === true,
  cutsAtOnce: typeof raw.cutsAtOnce === "function" ? raw.cutsAtOnce() : raw.cutsAtOnce === true,
});

/** A waiting call's id, for a log line. */
export const nextId = (next: NextCall): string => (next.source === "contract" ? next.fire.id : next.id);

/** A waiting call's weight. */
export const nextWeight = (next: NextCall): number =>
  next.source === "contract" ? next.fire.weight : next.options.weight;

/** Why a waiting fire was dropped, as its log line says it. */
function dropWords(reason: QueueDropReason): string {
  switch (reason.kind) {
    case "superseded":
      return `superseded by "${reason.by}"`;
    case "queue-full":
      return "queue full (lightest)";
    case "expired":
      return `waited ${reason.waitedMs} ms (max ${reason.maxWaitMs} ms)`;
    case "ended":
      return "ended";
    default:
      return reason.reason;
  }
}

/** How a reason names a hold in the way. */
const holdName = (hold: BusHold): string => `${hold.kind} floor held by "${hold.owner}"`;

/** A hold's kind as a log line starts with it. */
const holdLabel = ({ kind }: Pick<BusHold, "kind">): string => kind.charAt(0).toUpperCase() + kind.slice(1);

/** Whether a fire's line was heard in full: in this play, or in one that was cut in its frame's close. */
function wasHeard(fire: ActiveFireView): boolean {
  return fire.heardBefore === true || (fire.bodyRefused !== true && lineFinished(fire));
}

/**
 * The scheduler's context state as `describeState` reports it (issue #1759):
 * whether fires are refused for a paused sim, the context generation, and
 * the reason of the last bump (`null` before the first).
 */
export type SchedulerContextState = {
  paused: boolean;
  contextGeneration: number;
  lastContextChange: ContextChangeReason | null;
};

export class Scheduler implements PlaybackListener {
  /**
   * Bumped by every context edge (issue #1185 for a session change, #1759
   * for a live-view exit and a pause). A clear cannot reach a line still
   * playing when the edge comes, so the fire records the generation it
   * started in and an interrupt cutting it after a bump drops it instead of
   * stashing it (see `staleReason`).
   */
  private contextGeneration = 0;
  /**
   * The reason of each bump, keyed by the generation it opened. Only a bump
   * some playing fire predates can still decide a stash, so every bump
   * prunes the entries no playing fire predates (`bumpContext`): the map
   * holds the edges of one line's playing time at most.
   */
  private readonly bumpReasons = new Map<number, ContextChangeReason>();
  /** The reason of the last bump, for `describeState`; `null` before the first. */
  private lastContextChange: ContextChangeReason | null = null;
  /**
   * Set by `cutForPause`, cleared by `endPause` (issue #1759): while set,
   * `attemptFire` refuses every fire and queues none, except a
   * `playsWhilePaused` one (a readout the driver asked for), which also
   * passes every hold while it is set (`heldBy`).
   */
  private paused = false;
  /**
   * The line the waiting call is being started over (issue #1998), set only
   * while it is offered its bus: `mayCut` lets it cut that line now. `heard`
   * when the line has said its last words, and so has nothing to come back for.
   */
  private givingWay: { fire: ActiveFireView; heard: boolean } | null = null;
  /** The `onCalloutStarted` listeners (#1814), told of each contract fire that starts on a speech bus. */
  private readonly calloutStartedListeners = new Set<(contractId: string) => void>();

  constructor(
    private readonly logger: ILogger,
    /** Resolves the active Race Engineer voice key at fire time; `null` when none is selected. */
    private readonly getActiveVoice: () => string | null,
    /**
     * The one table of per-bus state (`BusTable`), seen here through
     * `BusTableView`: the schedule half is this module's to write, the
     * active fire is read-only and changed only through playback.
     */
    private readonly buses: BusTableView,
    private readonly deps: SchedulerDeps,
    /** What ends a hold of each kind; a test hands in kinds of its own. */
    private readonly holdRules: HoldRules = HOLD_KINDS,
  ) {}

  // ── Playback's listener ──

  /** Playback's `busTaken`: a fire took the bus, so a hold armed at the previous fire's finish is obsolete. */
  busTaken(bus: AudioBus): void {
    this.clearPendingHold(this.buses.get(bus));
  }

  /**
   * Playback's `fireFinished`: the fire has left the bus and its `onSettled`
   * has run. Take back the claim of a line that was not heard whole, before a
   * waiting fire's gate reads it. Hold the drain for the contract's
   * `pendingHoldMs`, else drain.
   */
  fireFinished(bus: AudioBus, fire: ActiveFireView): void {
    const state = this.buses.get(bus);
    const scenarioId = fire.id;

    if (fire.bodyRefused === true && fire.heardBefore !== true) this.releaseClaim(fire);

    // The call that waited for this line (issue #1998) goes first, with no hold in between.
    if (this.startNext(state)) return;

    // A finishing fire in a train of related fires (count-in marks) holds the
    // drain of the whole queue for its declared window, so the displaced line
    // doesn't stutter back into the gaps between the train's members (issue
    // #758).
    const holdMs = this.deps.contracts.get(scenarioId)?.raw.pendingHoldMs ?? 0;

    if (state.schedule.queue.size > 0 && holdMs > 0) {
      this.clearPendingHold(state);
      this.logger.debug(`Pending drain held for ${holdMs} ms after "${scenarioId}"`);
      state.schedule.holdTimer = setTimeout(() => {
        state.schedule.holdTimer = null;
        this.drainPending(state);
      }, holdMs);

      return;
    }

    this.drainPending(state);
  }

  /**
   * Playback's `lineHeard`: the line has said its last words, so the call
   * that waited for it starts now, over the line's close (issue #1998). One
   * that turns out to have nothing to say leaves the close to play.
   */
  lineHeard(bus: AudioBus): void {
    const state = this.buses.get(bus);

    if (state.schedule.next !== null) this.startNext(state, true);
  }

  // ── The call waiting for a line to end (issue #1998) ──

  /**
   * Whether `incoming` may cut the running line (issue #2109), and if so
   * whether it waits for that line's last words first (issue #1998): when
   * they end within the user's limit, unless the incoming line `cutsAtOnce`.
   * A clip list that cuts another answers a newer key press, so it never
   * waits. The one place the time left is asked. A fire replacing an older one
   * of its `family` is not decided here: that is no contest of weight.
   */
  private mayCut(running: ActiveFireView, incoming: CuttingLine): CutAnswer {
    if (running === this.givingWay?.fire) return { kind: "now" };

    if (!outweighs(incoming, running.weight)) return { kind: "no" };

    const waits =
      incoming.source === "contract" ? !incoming.cutsAtOnce : this.deps.contracts.get(running.id) !== undefined;
    const limitMs = waits && !lineFinished(running) ? this.deps.letLineFinishMs() : 0;
    const leftMs = limitMs > 0 ? this.deps.playback.timeLeftMs(running.bus, limitMs) : null;

    return leftMs === null ? { kind: "now" } : { kind: "at line end", leftMs };
  }

  /**
   * Give a call the waiting place on its bus. Whatever held it is replaced
   * (`retireNext`). The timer bounds the wait: a line that is not over by
   * then is cut like any other.
   */
  private waitForLineEnd(
    bus: AudioBus,
    state: BusView,
    call: { source: "contract"; fire: WaitingFire } | Omit<Extract<NextCall, { source: "clips" }>, "timer">,
    leftMs: number,
  ): void {
    const replaced = this.takeNext(state);
    const timer = setTimeout(() => {
      this.logger.debug(`"${state.transport.active?.id ?? ""}" did not end in time`);
      this.startNext(state, false);
    }, leftMs + LINE_END_GRACE_MS);
    const next: NextCall = { ...call, timer };
    state.schedule.next = next;
    this.logger.debug(
      `"${nextId(next)}" waits for "${state.transport.active?.id ?? ""}" to end on bus ${bus} (${Math.round(leftMs)} ms left)`,
    );

    if (replaced !== null) this.retireNext(state, replaced, next);
  }

  /** Take the waiting call out of its place, its timer stopped. */
  private takeNext(state: BusView): NextCall | null {
    const { next } = state.schedule;

    if (next === null) return null;

    clearTimeout(next.timer);
    state.schedule.next = null;

    return next;
  }

  /**
   * Offer the waiting call its bus. `heard` is given when the line it waited
   * for still holds the bus: `true` when that line has said its last words,
   * `false` when its time is up. Returns whether a line now plays that did
   * not before, so the caller has nothing left to start.
   */
  private startNext(state: BusView, heard?: boolean): boolean {
    const next = this.takeNext(state);

    if (next === null) return false;

    const expired = next.source === "contract" ? this.expiry(next.fire) : null;

    if (expired !== null) {
      this.dropNext(next, expired);

      return false;
    }

    const before = state.transport.active;
    this.givingWay = before !== null && heard !== undefined ? { fire: before, heard } : null;

    try {
      if (next.source === "contract") this.replayWaiting(next.fire);
      else if (this.playClips(next.id, next.paths, next.options) === "bus-busy") this.complete(next);
    } finally {
      this.givingWay = null;
    }

    return state.transport.active !== null && state.transport.active !== before;
  }

  /**
   * A waiting call lost its place to `by`. One about the same subject is
   * over; any other goes by its own rules, into the queue or not at all.
   */
  private retireNext(state: BusView, next: NextCall, by: { id: string; raw?: ScenarioContract } | NextCall): void {
    const id = "source" in by ? nextId(by) : by.id;
    const raw = "source" in by ? this.deps.contracts.get(id)?.raw : by.raw;

    // A clip list has no contract, so it is never news about the same subject.
    if (next.source === "contract" && (raw === undefined || !this.sameSubject(raw, next))) {
      const entry = this.deps.contracts.get(next.fire.id);

      if (entry !== undefined) {
        const { event, weight, resume, admitted, dueAt } = next.fire;
        this.queueOrDrop(entry, event, weight, state, `"${id}" goes first`, resume, admitted, dueAt);

        return;
      }
    }

    this.dropNext(next, `superseded by "${id}"`);
  }

  /** The end of a waiting call that will not play. Its caller has taken it out of its place. */
  private dropNext(next: NextCall, why: string): void {
    this.logger.debug(`"${nextId(next)}" dropped while waiting for a line to end — ${why}`);

    if (next.source === "contract") this.releaseWaiting(next.fire);
    else this.complete(next);
  }

  /** Tells the caller of a clip list that never played that it is over. As in playback, one that throws costs only itself. */
  private complete({ id, options }: Extract<NextCall, { source: "clips" }>): void {
    try {
      options.onComplete?.();
    } catch (err) {
      this.logger.error(`"${id}" completion callback threw: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Why a waiting call is too old to start, by the max wait the queue holds its contract to; `null` = it is not. */
  private expiry({ id, dueAt }: WaitingFire): string | null {
    const maxWaitMs = this.deps.contracts.get(id)?.raw.maxQueueWaitMs ?? DEFAULT_MAX_QUEUE_WAIT_MS;
    const waitedMs = Date.now() - dueAt;

    return waitedMs > maxWaitMs ? dropWords({ kind: "expired", waitedMs, maxWaitMs }) : null;
  }

  /** Whether a contract's fire is newer news about what the waiting call says: its family, or its `supersedeGroup`. */
  private sameSubject(raw: ScenarioContract, next: NextCall): boolean {
    const other = next.source === "contract" ? this.deps.contracts.get(next.fire.id)?.raw : undefined;

    if (other === undefined) return false;

    const group = groupOf(raw);

    return (raw.family !== undefined && raw.family === other.family) || (group !== null && group === groupOf(other));
  }

  /**
   * Whether the active voice has a line for a call at all. One without may
   * not take the waiting place: it would keep a call that speaks out of it
   * and then say nothing (issue #835's rule, for a call not expanded yet).
   */
  private hasLine(entry: CompiledScenario): boolean {
    if (entry.resolvedSequence !== null || this.deps.scripts.isScripted(entry.raw.id)) return true;

    this.logger.debug(`Scenario "${entry.raw.id}" skipped — the voice has no line for it`);

    return false;
  }

  /** The id of the call waiting for a bus's line to end, or `null`. A pure read. */
  waitingForLineEnd(bus: AudioBus): string | null {
    const next = this.buses.peek(bus)?.schedule.next ?? null;

    return next === null ? null : nextId(next);
  }

  /** See `IScenarioEngine.withdraw` (issue #1998). */
  withdraw(bus: AudioBus, id: string): boolean {
    const state = this.buses.peek(bus);

    if (state === undefined || state.schedule.next === null || nextId(state.schedule.next) !== id) return false;

    const next = this.takeNext(state);

    if (next !== null) this.dropNext(next, "withdrawn");

    return true;
  }

  // ── Runtime API ──

  /**
   * See `IScenarioEngine.onCalloutStarted` (#1814). The one place that
   * counts is `executeFire`, for a fire that was never on the bus before.
   */
  onCalloutStarted(listener: (contractId: string) => void): () => void {
    this.calloutStartedListeners.add(listener);

    return () => {
      this.calloutStartedListeners.delete(listener);
    };
  }

  /**
   * A disabled contract's fires, wherever they are (`setEnabled(false)`):
   * cancel in-flight execution on any bus + remove its waiting entry. A fire
   * that waited behind it (issue #1108) stays, as an ordinary entry (issue
   * #1185). The disable's timer clear is the triggers' and runs before this.
   */
  cancelDisabled(scenarioId: string): void {
    for (const [bus, state] of this.buses.entries()) {
      const wasActive = state.transport.active?.id === scenarioId;

      if (wasActive) {
        this.releaseUnheard(state);
        this.deps.playback.cancelActiveFire(bus);
      }

      const { queue, next } = state.schedule;

      if (next !== null && nextId(next) === scenarioId) {
        this.takeNext(state);
        this.dropNext(next, "disabled");
      }

      // More than one only for a contract whose fires stack (`supersedeGroup: null`).
      for (let waiting = queue.remove(scenarioId); waiting !== null; waiting = queue.remove(scenarioId)) {
        this.logger.debug(`Scenario "${scenarioId}" dropped — disabled`);
        this.releaseWaiting(waiting.fire);
      }

      // Disabling the in-flight scenario idled the bus — play whatever was
      // waiting behind it rather than stranding it (issue #652 review).
      if (wasActive && state.transport.active === null) this.drainPending(state);
    }
  }

  /**
   * See `IScenarioEngine.playFramePreview`. A separate entry point rather
   * than a contract: a frame wraps speech, so `applyFrame` gives a body with
   * no clip no frame, and the preview is the one legitimate frame around
   * silence. It owns no cooldown, gate or resume — it is never stashed, so a
   * cut preview is over. `attemptFire` is what makes it yield: it treats a
   * bus the preview holds as idle and cuts the preview (`yieldPreview`) only
   * once the arriving fire has expanded to something to play.
   */
  playFramePreview(frameName: string, holdMs: number, onComplete?: () => void): FramePreviewResult {
    this.deps.scripts.ensureCompiled();

    const voice = this.getActiveVoice();
    const script = voice === null ? undefined : this.deps.scripts.compiled(voice);

    if (voice === null || script === undefined || !script.frames.has(frameName)) {
      this.logger.debug(`Frame preview "${frameName}" unavailable for voice "${voice ?? "(none)"}"`);

      return "no-frame";
    }

    const state = this.buses.get(AudioBus.Voice);

    // The driver asked for it, so the hold before a coming call does not count (#1999).
    // The preview starts only on a free bus, never over another preview:
    // anything on the bus, waiting for it or holding it keeps it off.
    if (this.whyNotFree(state, false, HOLDS_FOR_A_COMING_CALL) !== null) {
      this.logger.debug(`Frame preview "${frameName}" skipped — the Voice bus is in use`);

      return "bus-busy";
    }

    const prepared = this.deps.expansion.prepareFrame(frameName, voice, script);

    if (prepared === null) return "no-frame";

    // No gate stands between the preview and the bus: its picks are committed
    // at once, before the empty check below.
    prepared.commit();

    const { frame } = prepared;

    if (frame.open.length === 0 && frame.close.length === 0) {
      // Both switches off: nothing to audition, and no reason to hold the
      // bus for a silent window.
      onComplete?.();

      return "playing";
    }

    const ops: ExecOp[] = [...frame.open, { kind: "pause", ms: holdMs }, ...frame.close];

    this.deps.playback.takeBus({
      id: FRAME_PREVIEW_ID,
      bus: AudioBus.Voice,
      // Never compared: an arriving fire treats the preview's bus as idle.
      weight: 0,
      ops,
      sourceOps: ops,
      sourceStart: 0,
      prerollCount: 0,
      event: null,
      contextGeneration: this.contextGeneration,
      // Never stashed, so never read: the preview's own start.
      dueAt: Date.now(),
      cutTail: [],
      ended: false,
      onSettled: onComplete,
    });

    this.logger.info(`Playing frame preview "${frameName}" for voice "${voice}"`);
    this.logger.debug(`Ops (${ops.length}): ${ops.map(opLabel).join(" | ")}`);

    this.deps.playback.stepNext(AudioBus.Voice);

    return "playing";
  }

  /**
   * See `IScenarioEngine.playClips` (issue #1696). A code-owned clip list
   * played as a fire of its own on the Voice bus, so arbitration orders it:
   * no frame, no expansion, no gate, no cooldown. Once it holds the bus
   * `attemptFire` arbitrates it by its `weight` like any running fire, and
   * because its `id` names no contract every lookup by it misses — no
   * family, no `pendingHoldMs`, nothing to stash when an interrupt cuts it
   * (`stashRunningIfQueueable` stashes only a running contract). That is
   * why an id naming a contract is refused: the clip fire would be taken for
   * it — stashed, held, matched by family, ended or disabled as it.
   */
  playClips(id: string, paths: readonly string[], options: PlayClipsOptions): PlayClipsResult {
    if (id === FRAME_PREVIEW_ID) throw new Error(`playClips: "${id}" is the frame preview's id`);

    if (this.deps.contracts.get(id) !== undefined)
      throw new Error(`playClips: "${id}" names a registered contract — a clip fire must not stand in for one`);

    if (paths.length === 0) throw new Error(`playClips: "${id}" has no clips to play`);

    const state = this.buses.get(AudioBus.Voice);
    // The frame preview yields to a clip fire as to any callout (issue #1124).
    const inUse = this.whyNotFree(state, true, options.passes);

    if (inUse !== null) {
      switch (options.whenBusy) {
        case "skip":
          this.logger.debug(`Clips "${id}" skipped — the Voice bus is in use (${inUse})`);

          return "bus-busy";
        case "interrupt": {
          // The ack cuts in (issue #1698) — unless something heavier holds
          // the radio: a safety-band line, or a hold such as the spotter's.
          const heavier = this.whyClipsMayNotCut(state, options);

          if (heavier !== null) {
            this.logger.debug(`Clips "${id}" skipped — ${heavier}`);

            return "bus-busy";
          }

          const running = state.transport.active;
          const cut: CutAnswer =
            running === null || running.id === FRAME_PREVIEW_ID
              ? { kind: "now" }
              : this.mayCut(running, { source: "clips", weight: options.weight });

          if (cut.kind === "at line end") {
            this.waitForLineEnd(AudioBus.Voice, state, { source: "clips", id, paths, options }, cut.leftMs);

            return "playing";
          }

          const replaced = this.takeNext(state);

          if (replaced !== null) this.retireNext(state, replaced, { id });

          this.cutForClips(id, state);

          // The cut fire's `onSettled` ran inside the cut, and a caller's
          // completion may have changed the bus meanwhile — put a fire on it,
          // or placed a hold: decide again on the bus as it is now.
          // Only an active fire or a hold counts here — the queue now holds
          // the stash itself, which plays after the clips.
          const taken = state.transport.active;
          const changed =
            taken !== null && taken.id !== FRAME_PREVIEW_ID
              ? `"${taken.id}" took the bus while cutting`
              : this.whyClipsMayNotCut(state, options);

          if (changed !== null) {
            this.logger.debug(`Clips "${id}" skipped — ${changed}`);

            // The cut left the bus idle when only a hold was placed: drain
            // what may play under it (a fire it does not hold back, the cut
            // line's stash once it is lifted), as after any fire, rather
            // than leave the queue stalled until the next arrival.
            if (state.transport.active === null) this.drainPending(state);

            return "bus-busy";
          }

          break;
        }
        default: {
          const unhandled: never = options.whenBusy;

          throw new Error(`playClips: unknown whenBusy "${String(unhandled)}"`);
        }
      }
    }

    this.yieldPreview(AudioBus.Voice, state);

    const ops: ExecOp[] = paths.map((path) => ({ kind: "play", channel: AudioChannel.Voice, path }));

    this.deps.playback.takeBus({
      id,
      bus: AudioBus.Voice,
      weight: options.weight,
      ops,
      sourceOps: ops,
      sourceStart: 0,
      prerollCount: 0,
      event: null,
      contextGeneration: this.contextGeneration,
      // Never stashed (its id names no contract), so never read: its own start.
      dueAt: Date.now(),
      cutTail: [],
      ended: false,
      onSettled: options.onComplete,
    });

    this.logger.info(`Playing clips "${id}"`);
    this.logger.debug(`Ops (${ops.length}): ${ops.map(opLabel).join(" | ")}`);

    this.deps.playback.stepNext(AudioBus.Voice);

    return "playing";
  }

  /**
   * What keeps a `whenBusy: "interrupt"` clip fire off the Voice bus (issue
   * #1698), as the reason its skip line names, or `null` when it may cut in:
   * a running fire it may not cut (`mayCut`; the frame preview never counts,
   * it yields to anything), or a hold in its way (`heldBy`).
   */
  private whyClipsMayNotCut(state: BusView, { weight, passes }: PlayClipsOptions): string | null {
    const active = state.transport.active;

    const clips: CuttingLine = { source: "clips", weight };

    if (active !== null && active.id !== FRAME_PREVIEW_ID && this.mayCut(active, clips).kind === "no")
      return `"${active.id}" is playing at weight ${active.weight}, above ${weight}`;

    const { next } = state.schedule;

    if (next !== null && !outweighs(clips, nextWeight(next)))
      return `"${nextId(next)}" is waiting to play at weight ${nextWeight(next)}, above ${weight}`;

    const hold = this.heldBy(state, { passes }, weight);

    return hold === null ? null : `${holdName(hold)} at ${hold.floor}, above ${weight}`;
  }

  /**
   * Cut the Voice bus's running fire for a `whenBusy: "interrupt"` clip fire
   * (issue #1698), through the path an `interrupt` contract takes: stash it
   * when it is queueable (`stashRunningIfQueueable` — a `resumable` one
   * continues from the cut clip after the clips, another replays whole; a
   * clip fire, the cut tail of an ended fire or a line from an earlier
   * session is never stashed), then cancel it, so its fire settles and the
   * bus is free. A bus with no running fire, or only the frame preview, is
   * left to `yieldPreview`; fires waiting in the queue stay where they are
   * and play after the clips.
   */
  private cutForClips(id: string, state: BusView): void {
    const active = state.transport.active;

    if (active === null || active.id === FRAME_PREVIEW_ID) return;

    this.logger.debug(`Clips "${id}" cut "${active.id}" (weight ${active.weight})`);
    this.stashOrRelease(state, this.deps.contracts.get(active.id));
    this.deps.playback.cancelActiveFire(AudioBus.Voice);
  }

  /**
   * Why a bus is not wholly free, as the reason a skip line names, or `null`
   * when it is: a fire playing, a fire waiting for the bus, or any hold. The
   * question `playFramePreview` and a `whenBusy: "skip"` clip list ask, and
   * stricter than `heldBy`: a hold counts whatever its floor, short of a
   * kind the caller passes (issue #1999), and so does a line waiting for one. With
   * `previewYields` a running frame preview counts as free, as it does for
   * an arriving callout (`attemptFire`); the preview itself passes `false`,
   * so it never starts over another preview.
   */
  private whyNotFree(state: BusView, previewYields: boolean, passes?: HeldLine["passes"]): string | null {
    const active = state.transport.active;

    if (active !== null && !(previewYields && active.id === FRAME_PREVIEW_ID)) return `"${active.id}" is playing`;

    const { queue } = state.schedule;
    // A cut line that only waits for quiet (#1995), and a follower behind it, leave the radio free meanwhile.
    const waiting = queue
      .ordered()
      .find((e) => this.quietLeftMs(state, e.fire) === 0 && !queue.hasLeaderFor(e.id, Date.now()));

    if (waiting !== undefined) return `"${waiting.id}" is waiting`;

    const hold = state.schedule.holds.find(({ kind }) => passes?.includes(kind) !== true);

    return hold === undefined ? null : holdName(hold);
  }

  /**
   * Cut the frame preview if it holds the bus (issue #1124), so a fire that
   * is about to play takes the bus as if it were idle. Called only once
   * that fire has expanded to something to play: one that aborts leaves
   * the preview running.
   */
  private yieldPreview(bus: AudioBus, state: BusView): void {
    if (state.transport.active?.id === FRAME_PREVIEW_ID) this.deps.playback.cancelActiveFire(bus);
  }

  /**
   * Cancel every in-flight fire on all buses and clear every bus's queue of
   * deferred replays (unlogged per entry: the reset is the reason). Used when the Race Engineer master gate flips off so a callout
   * caught mid-playback is stopped immediately — including its looping
   * ambient bed (in each fire's `usedChannels`) — and the active fire is
   * cleared so the bus isn't wedged. Without this the gate-off path only
   * mutes the buses: the ambient loop is orphaned (and becomes audible again
   * on re-enable) and the stuck active fire makes `attemptFire` drop every
   * later callout as "bus busy" for the rest of the session (issue #587).
   *
   * `cancelActiveFire` is a no-op on a bus with no active fire, so this is
   * safe to call whether or not anything is playing.
   */
  stopAll(): void {
    for (const [bus, state] of this.buses.entries()) {
      const next = this.takeNext(state);

      if (next !== null) this.dropNext(next, "stopped");

      this.releaseUnheard(state);
      this.deps.playback.cancelActiveFire(bus);

      for (const { fire } of state.schedule.queue.discardAll()) this.releaseWaiting(fire);

      this.clearPendingHold(state);
      // End the holds too, the focus floor among them, so none can outlive
      // the reset and block every later callout on re-enable (issue #652
      // review). Unlogged, like the queue: the reset is the reason.
      state.schedule.holds = holdsAfter(state.schedule.holds, "stop all", this.holdRules);
    }
  }

  /** Cancel every bus's drain timer (`pendingHoldMs`), quiet timer and waiting call, for `dispose`: no timer outlives the engine. */
  clearHolds(): void {
    for (const state of this.buses.values()) {
      this.clearPendingHold(state);
      this.clearQuietTimer(state);
      this.takeNext(state);
    }
  }

  acquireFocus(bus: AudioBus, ownerId: string, floorWeight: number): void {
    this.placeHold(bus, { owner: ownerId, kind: "focus", floor: floorWeight });
  }

  releaseFocus(bus: AudioBus, ownerId: string): void {
    this.liftHold(bus, { owner: ownerId, kind: "focus" });
  }

  /**
   * Put a hold on a bus (issue #2109), or give the one already there its new
   * floor. The playing line is not touched: a hold decides what may start.
   */
  placeHold(bus: AudioBus, hold: BusHold): void {
    const { schedule } = this.buses.get(bus);
    const before = schedule.holds;
    schedule.holds = withHold(before, hold);

    // A lower floor may let a cut line through: its quiet time starts here, as when a hold leaves (#1995).
    if (before.some((h) => h.owner === hold.owner && h.kind === hold.kind && h.floor > hold.floor)) {
      schedule.holdLeftAt = Date.now();
    }

    this.logger.debug(`${holdLabel(hold)} acquired on bus ${bus} by "${hold.owner}" (floor ${hold.floor})`);
  }

  /** Take a hold off a bus and drain what it held back. A no-op when it is not there. */
  liftHold(bus: AudioBus, hold: Pick<BusHold, "owner" | "kind">): void {
    const state = this.buses.get(bus);
    const left = withoutHold(state.schedule.holds, hold);

    if (left === state.schedule.holds) return;

    state.schedule.holds = left;
    state.schedule.holdLeftAt = Date.now();
    this.logger.debug(`${holdLabel(hold)} released on bus ${bus} by "${hold.owner}"`);

    // A fire the hold kept waiting may now be playable.
    if (state.transport.active === null) this.drainPending(state);
  }

  /**
   * See `IScenarioEngine.openQuietWindow` (issue #1996). The hold goes on
   * before the cut, so a completion the cut runs (a clip list's, the
   * preview's) cannot start a line into the silence.
   */
  openQuietWindow(bus: AudioBus, ms: number, toldByOther: readonly string[] = []): void {
    const state = this.buses.get(bus);

    for (const id of toldByOther) this.dropWaiting(bus, id, { kind: "ended" });

    this.placeHold(bus, QUIET_WINDOW_HOLD);
    this.clearQuietTimer(state);
    state.schedule.quietTimer = setTimeout(() => {
      state.schedule.quietTimer = null;
      this.liftHold(bus, QUIET_WINDOW_HOLD);
    }, ms);

    const active = state.transport.active;

    if (active === null) return;

    const running = this.deps.contracts.get(active.id);

    if (running?.raw.passes?.includes(QUIET_WINDOW_HOLD.kind) === true) return;

    this.logger.debug(`"${active.id}" cut for a quiet window of ${ms} ms on bus ${bus}`);

    // A line heard in full, in its frame's close, has nothing left to come back for.
    if (toldByOther.includes(active.id)) this.releaseUnheard(state);
    else if (!wasHeard(active)) this.stashOrRelease(state, running, this.waitsFor(QUIET_WINDOW_HOLD, active.weight));

    this.deps.playback.cancelActiveFire(bus);

    // A line that passes the window may have waited behind the one just cut.
    if (state.transport.active === null) this.drainPending(state);
  }

  /** End the holds on a bus whose kind says this context edge ends them. Drains nothing: the caller decides. */
  private endHolds(bus: AudioBus, state: BusView, reason: ContextChangeReason): void {
    const { holds } = state.schedule;
    state.schedule.holds = holdsAfter(holds, reason, this.holdRules);

    for (const hold of holds) {
      if (state.schedule.holds.includes(hold)) continue;

      state.schedule.holdLeftAt = Date.now();
      this.logger.debug(`${holdLabel(hold)} of "${hold.owner}" ended on bus ${bus} — ${reason}`);
    }
  }

  // ── The line ends' two calls ──

  /**
   * Remove a contract's waiting fires from a bus's queue, and from the place
   * of the call that waits for a line to end (issue #1998), and log each drop
   * with `reason` (an end, issue #1407). Returns whether one was waiting.
   * The queue is this module's; the line ends see no bus's schedule.
   */
  dropWaiting(bus: AudioBus, id: string, reason: QueueDropReason): boolean {
    const state = this.buses.get(bus);
    const { queue, next } = state.schedule;
    let dropped = false;

    if (next !== null && nextId(next) === id) {
      this.takeNext(state);
      this.dropNext(next, dropWords(reason));
      dropped = true;
    }

    // More than one only for a contract whose fires stack (`supersedeGroup: null`).
    for (let waiting = queue.remove(id); waiting !== null; waiting = queue.remove(id)) {
      this.logQueueDrops([{ entry: waiting, reason }]);
      dropped = true;
    }

    return dropped;
  }

  /** Drain a bus's queue now that a silent stop idled it (see `drainPending`). */
  drain(bus: AudioBus): void {
    this.drainPending(this.buses.get(bus));
  }

  // ── Firing pipeline ──

  /**
   * Offer a fire to its bus: the pause, the cooldown, the holds, the weight
   * model against what is playing, the `queueBehind` leader check, the
   * expansion and the gate, then the bus take. `event` is `null` for an
   * imperative fire. The last three parameters are the idle-replay's
   * (`replayWaiting`): the stash to continue from, whether the fire already
   * passed its gate (`WaitingFire.admitted`), and its due time. A fresh
   * fire is due now, the moment it is first offered to its bus (issue
   * #1681); the due time travels with it from here, into the queue and onto
   * the bus, so a stash made when an interrupt cuts it keeps it.
   */
  attemptFire(
    entry: CompiledScenario,
    event: SimEventOf<SimEventName> | null,
    resume?: ResumeState,
    admitted: WaitingFire["admitted"] = false,
    replayDueAt?: number,
  ): void {
    // A paused sim (issue #1759): nothing the sim triggers starts and nothing
    // waits for the resume, whoever offers the fire — a bus event, a catalog
    // engine's `fire()`, a `triggerDelay` / `settle` coming due, or a replay.
    // A waiting fire would play on resume as a line of unknown age. The
    // driver's own sounds (`playClips`, the frame preview) do not come here;
    // a contract the driver asks for himself (a Session Info readout) sets
    // `playsWhilePaused` and skips this refusal, and passes every hold
    // (`heldBy`) — otherwise it is arbitrated, queued, gated and cooled
    // down as with the sim running.
    const bus = entry.raw.bus;
    const weight = entry.raw.weight ?? DEFAULT_WEIGHT;
    const start = this.mayStart(bus, entry.raw, weight);

    if (start.kind === "refused") {
      this.logger.debug(`Scenario "${entry.raw.id}" refused — sim paused`);

      return;
    }

    const now = Date.now();
    const dueAt = replayDueAt ?? now;

    // A resume is a continuation of a fire that already passed (and stamped)
    // the cooldown — re-checking it here would drop the tail of an
    // interrupted line (issue #758). So is a whole replay of a cut line: an
    // `admitted` fire is a stash (`stashRunningIfQueueable`), which started
    // playing and stamped its own cooldown, so the check would drop the line
    // it is meant to bring back (issue #1698, where any key-press ack can
    // cut a queueable line inside its cooldown).
    if (
      !resume &&
      !admitted &&
      entry.raw.cooldown &&
      entry.lastFireAt > 0 &&
      now - entry.lastFireAt < entry.raw.cooldown
    )
      return;

    const state = this.buses.get(bus);

    // A hold in the way (issues #652, #2109): the fire waits for it. Fires AT
    // OR ABOVE its floor break through and schedule normally below — so a
    // focus floor set to the SAFETY band admits the safety-flag callouts
    // while holding back routine chatter.
    if (start.kind === "held") {
      const reason = `below ${start.hold.kind} floor (${start.hold.owner})`;

      if (this.waitsFor(start.hold, weight)) {
        this.enqueue(entry.raw.id, event, weight, state, `deferred (${reason})`, resume, admitted, dueAt);
      } else {
        this.queueOrDrop(entry, event, weight, state, reason, resume, admitted, dueAt);
      }

      return;
    }

    // A bus the frame preview holds counts as idle: the preview yields to
    // every callout (issue #1124), and is cut below once this fire has
    // expanded to something to play.
    const playingId = state.transport.active?.id ?? null;

    if (playingId !== null && playingId !== FRAME_PREVIEW_ID) {
      const running = this.deps.contracts.get(playingId);
      const runningWeight = state.transport.active?.weight ?? DEFAULT_WEIGHT;

      // Same-family preemption: a new event in a family invalidates the
      // in-flight callout for that family (e.g. tire-set switch mid-playback).
      // A wholesale replacement regardless of weight — the new fire is fresher
      // info about the same subject, so the old one is not stashed for replay.
      const sameFamily =
        entry.raw.family !== undefined && running !== undefined && entry.raw.family === running.raw.family;

      // A call already waiting for this line to end (issue #1998) is next on
      // the bus: only newer news about its subject, or a line that would cut
      // it, takes its place. Any other fire goes by its own rules, one of the
      // playing line's family too: it will not be heard now, so it stops
      // nothing, and that line has only its last words left.
      const cutting = asCutting(entry.raw, weight);
      const { next } = state.schedule;
      const replacesNext = next !== null && this.sameSubject(entry.raw, next);
      const goesFirst = next === null || replacesNext || outweighs(cutting, nextWeight(next));

      const playing = state.transport.active;
      const cut: CutAnswer =
        sameFamily && goesFirst
          ? { kind: "now" }
          : playing !== null && (goesFirst || cutting.cutsAtOnce)
            ? this.mayCut(playing, cutting)
            : { kind: "no" };

      const takesPlace = cut.kind === "at line end" || replacesNext || (next !== null && cut.kind === "now");

      if (takesPlace && !this.hasLine(entry)) return;

      if (!goesFirst && cut.kind === "now") {
        // A line that `cutsAtOnce` can't go ahead of the heavier waiting
        // call, but it need not wait for the playing line as well: that one
        // ends now, and this fire then meets the call.
        this.startNext(state, false);
        this.attemptFire(entry, event, resume, admitted, dueAt);

        return;
      }

      const fire: WaitingFire = { id: entry.raw.id, event, weight, resume, admitted, dueAt };

      if (cut.kind === "at line end") {
        this.waitForLineEnd(bus, state, { source: "contract", fire }, cut.leftMs);

        return;
      }

      if (cut.kind === "no" && replacesNext && next.source === "contract") {
        // Newer news in the same place: the wait it takes over is unchanged.
        state.schedule.next = { ...next, fire };
        this.dropNext(next, `superseded by "${entry.raw.id}"`);

        return;
      }

      if (cut.kind === "now") {
        // This fire silences the in-flight one — expand FIRST (issue
        // #835), so a fire that aborts (or expands empty) never cancels
        // what's playing.
        const expanded = this.prepareOps(entry, event, admitted);

        if (expanded === null) return;

        // Higher weight + interrupt: cut the in-flight fire immediately. If
        // that fire is queueable, stash it so it replays once we're done.
        // (A same-family replacement never stashes — the new fire is fresher
        // info about the same subject.)
        if (sameFamily) this.releaseUnheard(state);
        else this.stashOrRelease(state, running);

        const replaced = this.takeNext(state);

        if (replaced !== null) this.retireNext(state, replaced, { id: entry.raw.id, raw: entry.raw });

        this.deps.playback.cancelActiveFire(bus);

        if (!resume) entry.lastFireAt = now;

        if (!admitted) this.supersedeWaitingOfGroup(state, entry);

        this.executeFire(entry, event, expanded, resume, dueAt, admitted);

        return;
      }

      if (weight > runningWeight && (goesFirst || entry.raw.interrupt !== true)) {
        // Higher weight, no interrupt: win the bus but let the current line
        // finish — wait in the queue, queueable or not.
        const reason = "waiting for bus (higher weight, no interrupt)";
        this.enqueue(entry.raw.id, event, weight, state, reason, resume, admitted, dueAt);

        return;
      }

      // Equal or lower weight: can't take the bus now.
      this.queueOrDrop(entry, event, weight, state, "bus busy", resume, admitted, dueAt);

      return;
    }

    // An idle bus can still have fires waiting — held back by a
    // `pendingHoldMs` hold, or parked behind a hold this fire clears.
    // A fire whose contract waits behind one of THOSE must not play past it
    // (issue #1108): it is queued behind it here exactly as it would be on a
    // busy bus, and the drain plays the two in order.
    if (state.schedule.queue.hasLeaderFor(entry.raw.id, now)) {
      const reason = "the fire it waits behind is pending";
      this.enqueue(entry.raw.id, event, weight, state, reason, resume, admitted, dueAt);

      return;
    }

    const expanded = this.prepareOps(entry, event, admitted);

    if (expanded === null) return;

    this.yieldPreview(bus, state);

    if (!resume) entry.lastFireAt = now;

    if (!admitted) this.supersedeWaitingOfGroup(state, entry);

    this.executeFire(entry, event, expanded, resume, dueAt, admitted);
  }

  /**
   * A fire that is about to take the bus is the newest of its
   * `supersedeGroup`: what still waits of that group is older and would
   * play stale after it (issue #1185) — fuel-laps-left-5 waiting below a
   * floor or out a `pendingHoldMs` hold, behind a fuel-laps-left-3 that
   * cleared it. Each is dropped, logged as superseded; their followers stay
   * as ordinary entries. Not called for an interrupt's stash coming back
   * (`admitted`): it is the older fire, and a newer one of its group would
   * already have replaced it, or made it yield, in the queue. A contract
   * whose fires stack (`supersedeGroup: null`) replaces none.
   */
  private supersedeWaitingOfGroup(state: BusView, entry: CompiledScenario): void {
    this.logQueueDrops(state.schedule.queue.removeGroup(groupOf(entry.raw), entry.raw.id));
  }

  /**
   * The hold in the way of a line of `weight` on a bus, or `null` (issue
   * #2109, `holdInTheWay`). The one function that answers for holds:
   * `attemptFire` (through `mayStart`), the drain and an interrupting clip
   * list ask it, so the drain never takes off the queue a fire that
   * `attemptFire` would only park again. The preview and a `whenBusy:
   * "skip"` clip list need a bus nothing they do not pass holds, which covers this
   * question, and read that from the same list (`whyNotFree`).
   */
  private heldBy(state: BusView, line: HeldLine, weight: number): BusHold | null {
    return holdInTheWay(state.schedule.holds, line, weight, this.paused);
  }

  /**
   * Whether a contract's fire may start on a bus as it is now: the pause
   * first, then the holds. Only `attemptFire` asks: a clip list and the
   * preview play while the sim is paused, so for them there is no `refused`.
   * Reads the bus with `peek`: a fire refused here adds no table entry.
   */
  private mayStart(bus: AudioBus, line: HeldLine, weight: number): StartAnswer {
    if (this.paused && line.playsWhilePaused !== true) return { kind: "refused" };

    const state = this.buses.peek(bus);
    const hold = state === undefined ? null : this.heldBy(state, line, weight);

    return hold === null ? { kind: "free" } : { kind: "held", hold };
  }

  /** Whether a line of `weight` waits for this hold even when it is not `queueable` (`HoldRule.waitsFrom`). */
  private waitsFor(hold: Pick<BusHold, "kind">, weight: number): boolean {
    return weight >= (this.holdRules[hold.kind].waitsFrom ?? Number.POSITIVE_INFINITY);
  }

  /** Defer a fire for idle-replay when `queueable`, otherwise drop it. */
  private queueOrDrop(
    entry: CompiledScenario,
    event: SimEventOf<SimEventName> | null,
    weight: number,
    state: BusView,
    reason: string,
    resume: ResumeState | undefined,
    admitted: WaitingFire["admitted"],
    dueAt: number,
  ): void {
    if (entry.raw.queueable === true) {
      this.enqueue(entry.raw.id, event, weight, state, `deferred (${reason})`, resume, admitted, dueAt);
    } else {
      this.logger.debug(`Scenario "${entry.raw.id}" dropped (${reason})`);
    }
  }

  /**
   * Offer a fire to the bus's queue (issue #1185). The queue places it —
   * heaviest first, then the longest-waiting, a `queueBehind` follower right
   * after its leader — supersedes any waiting fire of its group, applies the
   * cap and drops what has waited too long — the newcomer itself when it is
   * already past its max wait; this logs every drop and the newcomer's
   * place. `dueAt` is the fire's due time (issue #1681): a replay deferred
   * again passes its own and an interrupt's stash the one it played with, so
   * the max wait runs from when the fire was first offered to its bus.
   * `admitted` travels with the fire (see `WaitingFire.admitted`).
   * `yieldsToGroup` marks an interrupt's stash, which gives way to a newer
   * waiting fire of its group instead of replacing it.
   */
  private enqueue(
    id: string,
    event: SimEventOf<SimEventName> | null,
    weight: number,
    state: BusView,
    reason: string,
    resume: ResumeState | undefined,
    admitted: WaitingFire["admitted"],
    dueAt: number,
    yieldsToGroup = false,
  ): void {
    const raw = this.deps.contracts.get(id)?.raw;
    const result = state.schedule.queue.offer(
      {
        id,
        weight,
        group: raw === undefined ? id : groupOf(raw),
        dueAt,
        maxWaitMs: raw?.maxQueueWaitMs ?? DEFAULT_MAX_QUEUE_WAIT_MS,
        fire: { id, event, weight, resume, admitted, dueAt },
        yieldsToGroup,
      },
      Date.now(),
    );

    this.logQueueDrops(result.drops);

    if (result.position !== null) {
      const behind = result.behind !== null ? ` behind "${result.behind}"` : "";
      this.logger.debug(`Scenario "${id}" pending (${result.position} of ${result.size})${behind} — ${reason}`);
    }
  }

  /**
   * One debug line per fire that left a queue without playing, naming why
   * (issue #1185). One that had passed its gate — a cut line that will not
   * come back — gives its claim up (`SpeakGate.release`, issue #1199).
   */
  private logQueueDrops(drops: readonly QueueDrop<WaitingFire>[]): void {
    for (const { entry, reason } of drops) {
      this.logger.debug(`Scenario "${entry.id}" dropped — ${dropWords(reason)}`);

      this.releaseWaiting(entry.fire);
    }
  }

  /**
   * Gives up the claim of a waiting fire that will not play: only one that
   * had been on the bus has one, and one heard to its last clip keeps it.
   */
  private releaseWaiting(fire: Pick<WaitingFire, "id" | "event" | "admitted">): void {
    if (fire.admitted === true) this.releaseClaim(fire);
  }

  /**
   * Gives up the claim of the bus's playing fire, which is about to be cut
   * for good. One heard in full, in its frame's close, keeps it, and so does a
   * `cutReplay` line of which most was heard (issue #1995).
   */
  private releaseUnheard(state: BusView): void {
    const active = state.transport.active;

    if (active === null || active.ended || wasHeard(active)) return;

    const comesBack = this.deps.contracts.get(active.id)?.raw.cutReplay !== undefined;

    if (comesBack && this.deps.playback.heardMost(active.bus)) return;

    this.releaseClaim(active);
  }

  /** The playing fire is about to be cut: keep it for later, or else give its claim up. */
  private stashOrRelease(state: BusView, running: CompiledScenario | undefined, waits = false): void {
    // A line that gave way after its last words has nothing to come back for (issue #1998).
    const over = this.givingWay?.heard === true && this.givingWay.fire === state.transport.active;

    if (over || !this.stashRunningIfQueueable(state, running, waits)) this.releaseUnheard(state);
  }

  /** Tells the fire's gate its line will not be heard whole. A release that throws is logged and costs only itself. */
  private releaseClaim({ id, event }: Pick<WaitingFire, "id" | "event">): void {
    try {
      this.deps.contracts.get(id)?.raw.speakGate?.release?.(event);
    } catch (err) {
      this.logger.error(
        `Scenario "${id}" speak-time gate release failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * A context edge (issue #1185, #1759): what was waiting is no longer about
   * the sim on screen. Opens a new `contextGeneration` recording `reason`, so
   * a line still playing is not stashed if an interrupt cuts it later (see
   * `stashRunningIfQueueable`), ends the holds whose kind says so
   * (`HOLD_KINDS`), and clears every bus's queue, stashes
   * included, logging each fire with `reason`. `"session changed"` and `"sim
   * paused"` clear everything; `"live view left"` keeps a fire whose contract
   * sets `keepOnLiveViewExit`. A bus whose queue the clear emptied has its
   * pending hold cancelled, since the hold has nothing left to drain — every
   * bus, after a session change or a pause. A bus where a kept fire still
   * waits keeps its hold, which drains it when it elapses, so a kept result
   * still waits out the `pendingHoldMs` gap after the line that just
   * finished; one left idle with no hold armed drains at once rather than
   * strand the kept fire until the next arrival. The playing line is not
   * touched: it finishes. Runs before the edge event's own contracts
   * (`context-edges.ts` subscribes ahead of every module that subscribes).
   */
  clearForContextChange(reason: ContextChangeReason): void {
    this.bumpContext(reason);

    const keep =
      reason === "live view left"
        ? (e: QueuedFire<WaitingFire>) => this.deps.contracts.get(e.id)?.raw.keepOnLiveViewExit === true
        : undefined;

    const ended: NextCall[] = [];

    for (const [bus, state] of this.buses.entries()) {
      // First, so that a kept fire drained below meets the holds as they now are.
      this.endHolds(bus, state, reason);
      this.logQueueDrops(state.schedule.queue.clear(reason, keep));

      const { next } = state.schedule;

      if (next !== null && !(reason === "live view left" && this.survivesLiveViewExit(next))) {
        this.takeNext(state);
        ended.push(next);
      }

      if (state.schedule.queue.size === 0) {
        this.clearPendingHold(state);
      } else if (state.transport.active === null && state.schedule.holdTimer === null) {
        this.drainPending(state);
      }
    }

    // Last: a clip list's completion may offer a line, and every queue must be clear by then.
    for (const next of ended) this.dropNext(next, reason);
  }

  /** A waiting call the driver asked for, or one its contract keeps, outlives the live view (issue #1998). */
  private survivesLiveViewExit(next: NextCall): boolean {
    return next.source === "clips" || this.deps.contracts.get(next.fire.id)?.raw.keepOnLiveViewExit === true;
  }

  /**
   * The sim's clock stopped (issue #1759, `sim.pauseChanged → true`): stop
   * every sound the engine owns and refuse every fire until `endPause`.
   *
   * The order is what keeps the edge whole, because a cut runs the cut
   * fire's `onSettled` (a clip fire's or a frame preview's completion) in
   * the middle of it, and that caller may start a fire or drain a bus
   * (`releaseFocus` does). So everything the edge decides is settled before
   * the first cut:
   *
   * 1. `paused` is set, so a completion cannot start a callout.
   * 2. The clear for `"sim paused"` drops every waiting fire and stash,
   *    `keepOnLiveViewExit` ones included, and every pending hold. A drain a
   *    completion causes finds nothing: a `playsWhilePaused` readout queued
   *    before the edge would otherwise pass both the refusal and the floor
   *    and take the bus during the cut, where no later clear could reach it.
   *    The bump comes while the fires it is about still play, so its pruning
   *    keeps their generations (`bumpContext`); the cut below stashes
   *    nothing, so none is ever asked.
   * 3. The fires playing at that instant are cut (`cancelActiveFire`: every
   *    channel the fire used, the frame's ambient bed and walkie clips
   *    included, and no closing tail), each logged as `cut — sim paused` and
   *    never stashed — a line the pause cuts is dropped, not replayed
   *    (Niklas, 2026-11-22). A bus whose fire a completion already replaced
   *    is skipped: a sound the driver starts after the edge is heard.
   *
   * The clear also ends the holds whose kind says a pause ends them. The
   * focus floor stays: it describes the sim, which is frozen, not over.
   */
  cutForPause(): void {
    this.paused = true;
    this.clearForContextChange("sim paused");

    const playing = [...this.buses.entries()].flatMap(([bus, state]) =>
      state.transport.active === null ? [] : [{ bus, state, fire: state.transport.active }],
    );

    for (const { bus, state, fire } of playing) {
      if (state.transport.active !== fire) continue;

      this.logger.debug(`Scenario "${fire.id}" cut — sim paused`);
      this.releaseUnheard(state);
      this.deps.playback.cancelActiveFire(bus);
    }
  }

  /**
   * The sim's clock runs again (issue #1759, `sim.pauseChanged → false`):
   * fires are accepted from now on. Nothing is replayed — the pause emptied
   * every queue — and no line is said about it.
   */
  endPause(): void {
    if (!this.paused) return;

    this.paused = false;
    this.logger.debug("Sim resumed — callouts accepted again");
  }

  /** The context state, for `describeState` (issue #1759). A pure read. */
  describeContext(): SchedulerContextState {
    return {
      paused: this.paused,
      contextGeneration: this.contextGeneration,
      lastContextChange: this.lastContextChange,
    };
  }

  /**
   * Open a new context generation for `reason` and record it, then forget
   * the bumps no playing fire predates: a fire that takes a bus from now on
   * starts in the new generation, so only a fire playing now can ever ask
   * about an older bump (`staleReason`).
   */
  private bumpContext(reason: ContextChangeReason): void {
    this.contextGeneration++;
    this.lastContextChange = reason;
    this.bumpReasons.set(this.contextGeneration, reason);

    let oldest = this.contextGeneration;

    for (const state of this.buses.values()) {
      const started = state.transport.active?.contextGeneration;

      if (started !== undefined && started < oldest) oldest = started;
    }

    for (const generation of [...this.bumpReasons.keys()]) {
      if (generation <= oldest) this.bumpReasons.delete(generation);
    }
  }

  /**
   * Why a fire that started in context generation `started` must not be
   * stashed now, or `null` when it may be (issue #1759): the first bump
   * since it started that its contract does not survive. A fire whose
   * contract sets `keepOnLiveViewExit` survives a live-view exit and nothing
   * else; any other fire survives no bump. A bump a playing fire predates is
   * never pruned while it plays (`bumpContext`), so the fallback reason is
   * unreachable; it errs towards the drop.
   */
  private staleReason(started: number, keepOnLiveViewExit: boolean): ContextChangeReason | null {
    for (let generation = started + 1; generation <= this.contextGeneration; generation++) {
      const reason = this.bumpReasons.get(generation) ?? "session changed";

      if (!(keepOnLiveViewExit && reason === "live view left")) return reason;
    }

    return null;
  }

  /**
   * When an interrupt cut a queueable fire, keep it for idle-replay. It was
   * playing, so it had passed its gate: the stash is marked `admitted`
   * whether it resumes from the cut (`resumable`) or replays whole, and the
   * replay is not asked again (issue #1138). It keeps its due time (issue
   * #1681), so the time it waited and played before the cut counts against
   * its max wait: one already past it is refused by the queue and logged as
   * `waited`, and one inside it plays ahead of an equal-weight fire deferred
   * while it played, and is the first equal-weight victim of a full queue's
   * cap. Either drop is logged like any other and discards its resume with
   * it.
   *
   * A fire of its `supersedeGroup` already waiting arrived while this one
   * played, so it is the newer: the stash yields to it and is dropped,
   * logged as superseded by it (issue #1185). Replacing it instead would
   * replay the cut line over the newer one — and in a group whose `where:`
   * writes one stash a resolver reads (the #922 shape), speak the newer
   * fire's subject in the older line.
   *
   * A fire that began before a later context edge is not stashed at all: it
   * is dropped, logged with that edge's reason (`session changed`, `live
   * view left`; see `staleReason`) — unless every edge since is a live-view
   * exit and its contract sets `keepOnLiveViewExit` (issue #1759), when it is
   * stashed as before. Neither is the cut tail of an ended fire (issue
   * #1407), which is never re-queued, nor a fire whose contract declares
   * `dropWhenCut` (issue #1681): the cut ends it, logged as `cut`.
   *
   * `waits` keeps a fire that is not queueable too (issue #1996): a flag a
   * quiet window cuts (`waitsFor`).
   *
   * One whose contract has `cutReplay` (issue #1995) is stashed the first
   * time only, and not when most of it was heard.
   *
   * Returns whether the fire's claim is settled: the queue was offered the
   * fire, and a drop is the queue's to report, or the driver heard enough for
   * the claim to stand. If not, the fire ends with the cut, unheard.
   */
  private stashRunningIfQueueable(state: BusView, running: CompiledScenario | undefined, waits = false): boolean {
    const active = state.transport.active;

    if (!active || !running || (running.raw.queueable !== true && !waits)) return false;

    // An ended fire's cut tail (issue #1407) is never re-queued: the line it
    // abandons stopped being true, whatever `queueable` says.
    if (active.ended) return false;

    if (active.contextGeneration !== this.contextGeneration) {
      const stale = this.staleReason(active.contextGeneration, running.raw.keepOnLiveViewExit === true);

      if (stale !== null) {
        this.logger.debug(`Scenario "${active.id}" dropped — ${stale}`);

        return false;
      }
    }

    // A long one-off line the driver has already half heard (the briefs) is
    // never replayed after a cut (issue #1681); only its cut is its end.
    if (running.raw.dropWhenCut === true) {
      this.logger.debug(`Scenario "${active.id}" dropped — cut`);

      return false;
    }

    // A line that comes back once after a quiet moment (issue #1995), and not
    // when the driver has the news already: then the line is as good as played,
    // and what its gate claimed stands.
    if (running.raw.cutReplay !== undefined) {
      if (wasHeard(active) || this.deps.playback.heardMost(active.bus)) {
        this.logger.debug(`Scenario "${active.id}" dropped — mostly heard`);

        return true;
      }

      if (active.replayed === true) {
        this.logger.debug(`Scenario "${active.id}" dropped — cut twice`);

        return false;
      }
    }

    const resume =
      running.raw.resumable === true
        ? buildResumeState(active, this.getActiveVoice(), this.deps.scripts.generation)
        : undefined;
    this.enqueue(
      active.id,
      active.event,
      active.weight,
      state,
      "stashed (preempted)",
      resume,
      wasHeard(active) ? "heard" : true,
      active.dueAt,
      true,
    );

    return true;
  }

  /**
   * Expand a fire (`expansion.prepare` — the abort decision point, issue
   * #835), ask its contract's speak-time gate, and commit its pool picks, in
   * that order. Returns `null` when the fire must not play: for every reason
   * the expansion has (no script for the voice, a required step resolving to
   * nothing, a throw, an empty body — each logged there), and for a gate
   * that refused. `attemptFire` calls this BEFORE any bus cancellation, so an
   * aborting or refused fire can't silence an in-flight one, and stamps no
   * cooldown.
   *
   * The speak-time gate (issue #1138) runs LAST, once the body has expanded
   * to something to play: the contract's `speakGate.admit` is asked with the
   * fire's context — the resolved vars included — and `false` returns `null`
   * exactly like a required-step abort, so the fire stamps no cooldown,
   * takes no bus and cancels nothing in flight. It runs after expansion so
   * that a claim committed inside it (#1137) is committed for a callout that
   * will play, and so a body that aborts never reaches it. A fire deferred
   * before it ever expanded re-enters here at idle-replay and is asked
   * then, for the first time; a fire that already passed the gate — cut and
   * stashed, resumed, or replayed whole — is not asked again, which is what
   * `admitted` says (see `WaitingFire.admitted`): a gate that committed a
   * claim on the way in must not be asked to claim the same fire twice, and
   * one that reads live state must not drop the tail of a line the engineer
   * has already begun. Note what that covers: `executeFire` continues from
   * the interrupted clip only when the fresh expansion still matches the
   * stashed one and otherwise replays the whole body from the top (the #481
   * freshness fallback), and a non-`resumable` fire the cut stashed replays
   * whole with no resume at all — every one of those is the same fire, which
   * passed the gate once, so none is asked again. A contract that is both
   * `queueable` and gated must be able to tolerate that, or give the gate a
   * `readmit` (issue #1199), which is asked of those instead. A fire lost
   * here on its way back is off the queue already, so its claim is given up
   * here (`SpeakGate.release`).
   */
  private prepareOps(
    entry: CompiledScenario,
    event: SimEventOf<SimEventName> | null,
    admitted: WaitingFire["admitted"] = false,
  ): PreparedFire | null {
    const prepared = this.deps.expansion.prepare(entry, event);

    if (prepared === null) {
      this.releaseWaiting({ id: entry.raw.id, event, admitted });

      return null;
    }

    // The speak-time gate (issue #1138): the contract's second look, in code,
    // after the body expanded and before the ops take the bus — so it holds
    // for every voice, whatever its script says. A fire that already passed
    // the gate — cut and stashed, resumed, or replayed whole — is the same
    // fire (and may have committed its claim there), so it is not asked
    // again, unless the gate has a `readmit` for that; a fire deferred before
    // it expanded re-enters here and is.
    const gate = entry.raw.speakGate;

    if (gate !== undefined && !this.admits(gate, entry.raw.id, prepared.ctx, admitted)) {
      this.logger.debug(`Scenario "${entry.raw.id}" skipped — speak-time gate: ${gate.description}`);

      this.releaseWaiting({ id: entry.raw.id, event, admitted });

      return null;
    }

    // Accepted: the takes this fire drew are now the ones the driver hears.
    prepared.commit();

    return prepared.fire;
  }

  /**
   * Ask a speak-time gate (issue #1138). A gate that throws is logged at
   * error and treated as a refusal: the fire it was asked about is dropped
   * like any other refused one, never played on the strength of a check
   * that did not complete. A fire it `admitted` before is put to its
   * `readmit`, and passes without one (issue #1199).
   */
  private admits(
    gate: SpeakGate,
    scenarioId: string,
    ctx: ScenarioContext,
    admitted: WaitingFire["admitted"],
  ): boolean {
    try {
      return admitted ? (gate.readmit?.(ctx, admitted === "heard") ?? true) : gate.admit(ctx);
    } catch (err) {
      this.logger.error(
        `Scenario "${scenarioId}" speak-time gate failed: ${err instanceof Error ? err.message : String(err)}`,
      );

      return false;
    }
  }

  private executeFire(
    entry: CompiledScenario,
    event: SimEventOf<SimEventName> | null,
    prepared: PreparedFire,
    resume: ResumeState | undefined,
    dueAt: number,
    /** `WaitingFire.admitted`: the fire was on the bus before, cut and stashed, so it has started already. */
    admitted: WaitingFire["admitted"],
  ): void {
    const expanded = prepared.ops;

    // Resume from an interrupt cut (issue #758): `planResume` continues from
    // the interrupted clip when the fresh expansion is unchanged from the
    // stashed one, and falls back to the full fresh replay (the #481
    // freshness guarantee) when the state moved on while stashed.
    let ops = expanded;
    let sourceStart = 0;
    let prerollCount = 0;

    const plan = planResume(resume, expanded, entry.resolvedSequence !== null, {
      activeVoice: () => this.getActiveVoice(),
      generation: () => this.deps.scripts.generation,
      openTick: () => this.deps.pools.currentManifest().ticks.open,
    });

    if (plan.kind === "resume") {
      ({ ops, sourceStart, prerollCount } = plan);
      // `ops` is everything still to be heard — the re-key included — so
      // the pools it does NOT draw are the ones whose fresh commit is
      // about to be sliced away unheard (issue #1136).
      this.deps.pools.restoreHeadPoolIndices(plan.head, ops);
    } else if (plan.kind === "whole") {
      this.logger.debug(`Scenario "${entry.raw.id}" replays whole — ${plan.blocked}`);
    }

    const bus = entry.raw.bus;
    this.deps.playback.takeBus({
      id: entry.raw.id,
      bus,
      weight: entry.raw.weight ?? DEFAULT_WEIGHT,
      ops,
      sourceOps: expanded,
      sourceStart,
      prerollCount,
      event,
      contextGeneration: this.contextGeneration,
      dueAt,
      cutTail: prepared.cutTail,
      ended: false,
      heardBefore: admitted === "heard",
      replayed: admitted !== false,
      bodyRefused: plan.kind === "resume" ? resume?.bodyRefused : undefined,
    });

    // A callout heard (#1814): told once per fire, the first time it takes
    // the bus. A stash coming back (`admitted`, resumed or replayed whole)
    // was told when it first started, so it is not told again. Before the
    // first step, so a fire that finishes inside it and drains the next one
    // is never told after that one.
    if (!admitted && SPEECH_BUSES.has(bus)) this.notifyCalloutStarted(entry.raw.id);

    if (sourceStart > 0) {
      this.logger.info(`Resuming scenario "${entry.raw.id}"`);
      this.logger.debug(`Resumed at op ${sourceStart}/${expanded.length}`);
    } else {
      this.logger.info(`Playing scenario "${entry.raw.id}"`);
    }

    this.logger.debug(`Ops (${ops.length}): ${ops.map(opLabel).join(" | ")}`);

    this.deps.playback.stepNext(bus);
  }

  /** Tell every `onCalloutStarted` listener; one that throws is contained and noted at debug. */
  private notifyCalloutStarted(contractId: string): void {
    if (this.calloutStartedListeners.size === 0) return;

    for (const listener of [...this.calloutStartedListeners]) {
      try {
        listener(contractId);
      } catch (err) {
        this.logger.debug(
          `onCalloutStarted listener threw for "${contractId}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  /** Cancel a quiet window's timer (no-op when none runs). Its hold stays: the caller decides. */
  private clearQuietTimer(state: BusView): void {
    if (state.schedule.quietTimer === null) return;

    clearTimeout(state.schedule.quietTimer);
    state.schedule.quietTimer = null;
  }

  /** Cancel an armed pending-hold timer (no-op when none is armed). */
  private clearPendingHold(state: BusView): void {
    if (state.schedule.holdTimer === null) return;

    clearTimeout(state.schedule.holdTimer);
    state.schedule.holdTimer = null;
  }

  /**
   * Play what waits in the bus's queue, one fire at a time, now that the bus
   * is idle (issue #1185). Each fire replays unconditionally — `where:` is
   * NOT re-evaluated: it decided at event time; what must hold at speak time
   * is the contract's `speakGate` (issue #1138), which the replay's
   * `prepareOps` asks of a fire deferred before it ever expanded — and never
   * again of one that already passed it (see `WaitingFire.admitted`) — and a
   * claim belongs there rather than in `where:` (issue #1137). Freshness of
   * the words is preserved by the var resolvers, which read live state at
   * replay expansion rather than from the frozen event payload.
   *
   * The queue hands out the first entry, in play order, that `attemptFire`
   * would let take an idle bus: not one a hold is in the way of (the same
   * function, `heldBy`), not a cut line still waiting for its quiet moment
   * (`quietLeftMs`, issue #1995), and not a fire one of whose `queueBehind`
   * leaders is still waiting (the idle-bus check in `attemptFire`). Skipped
   * entries keep their places, and a follower is never handed out ahead of
   * the leader it is linked behind. What the queue expired on the way is
   * logged.
   *
   * A replay that takes the bus ends the drain; the next one runs when it
   * finishes. A replay that does not — its expansion aborted, its gate
   * refused, its cooldown or a disable stopped it, the voice has no script
   * for it — leaves the bus idle and the loop takes the next entry at once,
   * so a refused head never stalls the queue and a leader's follower plays
   * next. A replay that is deferred again (re-offered with its original
   * `dueAt`) stops the drain rather than taking it off the queue again.
   */
  private drainPending(state: BusView): void {
    this.clearPendingHold(state);

    // The line a call waited for was stopped: the call goes first (issue #1998).
    if (state.transport.active === null) this.startNext(state);

    while (state.transport.active === null) {
      const { entry, drops } = state.schedule.queue.next(Date.now(), (e) => this.playableAtIdle(state, e));

      this.logQueueDrops(drops);

      if (entry === null) {
        this.awaitQuiet(state);

        return;
      }

      const stillWaiting = new Set(state.schedule.queue.ordered());
      this.replayWaiting(entry.fire);

      // Deferred again: it is back in the queue with its original `dueAt`
      // — stop, rather than take the same fire off the queue in a loop. A
      // defensive bound: `playableAtIdle` filters out every idle-bus
      // re-deferral `attemptFire` knows today (a hold in the way, a waiting
      // `queueBehind` leader), so this should not trigger; it is what keeps
      // a future disagreement between the two from looping.
      // Only an entry the replay added counts: another fire of the same
      // contract may wait behind a refused one (`supersedeGroup: null`, #1979).
      if (state.schedule.queue.ordered().some((e) => e.id === entry.id && !stillWaiting.has(e))) return;
    }
  }

  /**
   * Whether `attemptFire` would let this waiting fire take an idle bus now,
   * rather than park it again: the drain's filter (see `drainPending`).
   */
  private playableAtIdle(state: BusView, e: QueuedFire<WaitingFire>): boolean {
    if (this.heldBy(state, this.deps.contracts.get(e.id)?.raw ?? {}, e.weight) !== null) return false;

    if (this.quietLeftMs(state, e.fire) > 0) return false;

    return !state.schedule.queue.hasLeaderFor(e.id, Date.now());
  }

  /**
   * How much longer an idle bus has to stay quiet before a line that was cut
   * may come back on it (`cutReplay`, issue #1995), in ms; 0 for any other.
   * Asked after the holds: the time under one is not quiet time.
   */
  private quietLeftMs({ transport, schedule }: BusView, fire: WaitingFire): number {
    const quietMs = fire.admitted === false ? undefined : this.deps.contracts.get(fire.id)?.raw.cutReplay?.quietMs;

    if (quietMs === undefined) return 0;

    return Math.max(0, quietMs - (Date.now() - Math.max(transport.idleSince, schedule.holdLeftAt)));
  }

  /**
   * Nothing may play on the idle bus now: drain it again when the first line
   * that waits for a quiet moment has had it (issue #1995). A hold in a line's
   * way drains the bus itself as it leaves.
   */
  private awaitQuiet(state: BusView): void {
    const waits = state.schedule.queue
      .ordered()
      .filter((e) => this.heldBy(state, this.deps.contracts.get(e.id)?.raw ?? {}, e.weight) === null)
      .map((e) => this.quietLeftMs(state, e.fire))
      .filter((ms) => ms > 0);

    if (waits.length === 0) return;

    state.schedule.holdTimer = setTimeout(
      () => {
        state.schedule.holdTimer = null;
        this.drainPending(state);
      },
      Math.min(...waits),
    );
  }

  /** Replay one parked fire, unless its scenario has been disabled meanwhile. */
  private replayWaiting(waiting: WaitingFire): void {
    const entry = this.deps.contracts.get(waiting.id);

    if (!entry?.enabled) {
      this.logger.debug(`Scenario "${waiting.id}" dropped — disabled`);
      this.releaseWaiting(waiting);

      return;
    }

    this.logger.debug(`Replaying pending scenario "${waiting.id}"`);
    this.attemptFire(entry, waiting.event, waiting.resume, waiting.admitted, waiting.dueAt);
  }
}
