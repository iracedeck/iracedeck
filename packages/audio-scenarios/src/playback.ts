/**
 * Playback (issue #1514): a fire's expanded ops walked one step at a time,
 * driving `@iracedeck/audio-service`. It is the only module that calls
 * `IAudioService`, and the only writer of a playing fire's transport fields
 * (`index`, `cancelled`, `pauseTimer`, `usedChannels`, `onSettled`): whoever
 * starts a fire passes its scheduling fields (`FireStart`), and playback
 * fills in the rest.
 *
 * It decides nothing about WHETHER a fire plays — no gate, no weight, no
 * queue — and sees no bus's schedule (`TransportTable`). What arbitration
 * needs to hear reaches it through the `PlaybackListener` it is constructed
 * with: `busTaken` when a fire takes a bus, `lineHeard` when its last words
 * have been said, `fireFinished` when one runs off the end of its ops. All are called synchronously, inside playback's own
 * call stack — the scheduler is re-entered from a failed `playOnChannel`, a
 * channel-complete callback, or a `stopChannel` that completes at once — so
 * a fire being cut is marked `cancelled` BEFORE any of its channels stops. A
 * cut (`cancelActiveFire`) reports nothing: its callers drain explicitly.
 */
import type { AudioBus, IAudioService } from "@iracedeck/audio-service";
import { AudioChannel } from "@iracedeck/audio-service";
import type { ILogger } from "@iracedeck/logger";

import type { ActiveFire, ActiveFireView, BusTransport, ExecOp, TransportTable } from "./engine-types.js";
import { lineFinished } from "./line-ends.js";
import type { PoolStore } from "./pool-store.js";

/**
 * What playback reports to arbitration, synchronously and never deferred:
 * the scheduler runs inside playback's call stack (see the module comment),
 * and what it does there — clear a hold, arm one, drain the queue — must
 * have happened by the time the step that caused it returns.
 */
export type PlaybackListener = {
  /**
   * A fire took `bus` (`takeBus`). A pending hold armed at the previous
   * fire's finish is obsolete; it re-arms when this fire finishes.
   */
  busTaken(bus: AudioBus): void;
  /**
   * The line playing on `bus` has said its last words, and what is left is its
   * frame's close or a trailing pause (issue #1998). The scheduler may put the
   * call that waited for it on the bus, which cuts the rest; otherwise the
   * fire goes on. Asked before each op left, so it must be cheap.
   */
  lineHeard(bus: AudioBus): void;
  /**
   * `fire` ran off the end of its ops and left `bus`: it is no longer
   * the active fire and its `onSettled` has run. The scheduler holds the
   * drain for the contract's `pendingHoldMs`, else drains.
   */
  fireFinished(bus: AudioBus, fire: ActiveFireView): void;
};

/**
 * What whoever starts a fire passes to `takeBus`: the scheduling fields of
 * an `ActiveFire`, the resume mapping included (`sourceOps`, `sourceStart`,
 * `prerollCount`), and `onSettled` when the caller must hear the fire leave
 * the bus. Playback fills in the transport fields.
 */
export type FireStart = Pick<
  ActiveFire,
  | "id"
  | "bus"
  | "weight"
  | "ops"
  | "sourceOps"
  | "sourceStart"
  | "prerollCount"
  | "event"
  | "contextGeneration"
  | "dueAt"
  | "cutTail"
  | "ended"
  | "heardBefore"
  | "replayed"
  | "bodyRefused"
  | "onSettled"
>;

/** What playback reads of the other modules — only the members it uses. */
export type PlaybackDeps = {
  /** The live manifest, for the ambient loop (`setManifest` swaps it). */
  pools: Pick<PoolStore, "currentManifest">;
};

/** Records that a clip of the line itself did not start; one of its frame costs the driver no words. */
function noteRefused(fire: ActiveFire, op: ExecOp): void {
  if (op.kind === "play" && op.frame === undefined) fire.bodyRefused = true;
}

export class Playback {
  constructor(
    private readonly audio: IAudioService,
    private readonly logger: ILogger,
    private readonly buses: TransportTable,
    private readonly listener: PlaybackListener,
    private readonly deps: PlaybackDeps,
  ) {}

  /**
   * Put a fire on the bus and record it as the one playing. A pending hold
   * armed at the previous fire's finish is obsolete (`busTaken`); it re-arms
   * when this fire finishes. The caller starts it with `stepNext`.
   */
  takeBus(start: FireStart): void {
    const state = this.buses.get(start.bus);
    this.listener.busTaken(start.bus);
    state.transport.active = {
      id: start.id,
      bus: start.bus,
      weight: start.weight,
      ops: start.ops,
      index: 0,
      sourceOps: start.sourceOps,
      sourceStart: start.sourceStart,
      prerollCount: start.prerollCount,
      cancelled: false,
      pauseTimer: null,
      pauseEndsAt: 0,
      usedChannels: collectUsedChannels(start.ops),
      event: start.event,
      contextGeneration: start.contextGeneration,
      dueAt: start.dueAt,
      cutTail: start.cutTail,
      ended: start.ended,
      heardBefore: start.heardBefore,
      replayed: start.replayed,
      bodyRefused: start.bodyRefused,
      onSettled: start.onSettled,
    };
  }

  /** Advance to the next op in the given bus's active fire; a bus nothing has used is left alone. */
  stepNext(bus: AudioBus): void {
    const state = this.buses.peek(bus);

    if (state === undefined) return;

    const fire = state.transport.active;

    if (!fire || fire.cancelled) return;

    if (fire.index >= fire.ops.length) {
      this.finishFire(fire);

      return;
    }

    const op = fire.ops[fire.index];
    fire.index++;

    if (lineFinished(fire)) {
      this.listener.lineHeard(bus);

      if (state.transport.active !== fire || fire.cancelled) return;
    }

    try {
      if (op.kind === "play") {
        this.audio.onChannelComplete(op.channel, () => {
          if (state.transport.active === fire && !fire.cancelled) this.stepNext(bus);
        });
        const ok = this.audio.playOnChannel(op.channel, op.path);

        if (!ok) {
          this.logger.warn(`Failed to play ${op.path} on channel ${op.channel}; advancing`);
          noteRefused(fire, op);
          this.stepNext(bus);
        }

        return;
      }

      if (op.kind === "ambient") {
        if (op.action === "start")
          this.audio.playOnChannel(AudioChannel.Ambient, this.deps.pools.currentManifest().ambientLoop, true);
        else if (op.action === "stop") this.audio.stopChannel(AudioChannel.Ambient);
        else if (op.action === "seek") this.audio.seekChannelRandom(AudioChannel.Ambient);

        this.stepNext(bus);

        return;
      }

      if (op.kind === "pause") {
        if (op.ms <= 0) {
          this.stepNext(bus);

          return;
        }

        fire.pauseEndsAt = Date.now() + op.ms;
        fire.pauseTimer = setTimeout(() => {
          fire.pauseTimer = null;

          if (state.transport.active === fire && !fire.cancelled) this.stepNext(bus);
        }, op.ms);

        return;
      }
    } catch (err) {
      this.logger.error(`Scenario "${fire.id}" step threw: ${err instanceof Error ? err.message : String(err)}`);
      noteRefused(fire, op);
      this.stepNext(bus);
    }
  }

  /**
   * How long the bus's line still needs to say its last words, in ms (issue
   * #1998): the rest of the clip or pause in flight and everything up to the
   * last body clip. What follows that, the frame's close, does not count.
   * Null when it is more than `limitMs` (it stops adding there), when a
   * length cannot be read, and on a bus with no line.
   */
  timeLeftMs(bus: AudioBus, limitMs: number): number | null {
    const fire = this.buses.peek(bus)?.transport.active;

    if (!fire) return null;

    const inFlight = fire.ops[fire.index - 1];
    const last = fire.ops.findLastIndex((op) => op.kind === "play" && op.frame === undefined);
    let total = 0;

    if (inFlight?.kind === "pause") {
      total = Math.max(0, fire.pauseEndsAt - Date.now());
    } else if (inFlight?.kind === "play") {
      const left = this.audio.getChannelTimeLeftMs(inFlight.channel);

      if (left === null) return null;

      total = left;
    }

    for (let i = fire.index; i <= last && total <= limitMs; i++) {
      const op = fire.ops[i];

      if (op.kind === "pause") total += op.ms;
      else if (op.kind === "play") {
        const length = this.audio.getClipLengthMs(op.path);

        if (length === null) return null;

        total += length;
      }
    }

    return total <= limitMs ? total : null;
  }

  /**
   * Whether the driver has heard most of the bus's line (issue #1995): more
   * than half of its own clips by time, the clip in flight by the part of it
   * played, and every clip a `{{var}}` drew at least started. The frame and the
   * pauses do not count. False when a length cannot be read, when a clip of the
   * line did not start, and on a bus with no line.
   */
  heardMost(bus: AudioBus): boolean {
    const fire = this.buses.peek(bus)?.transport.active;

    if (!fire || fire.bodyRefused === true) return false;

    const inFlight = fire.index - 1;
    let total = 0;
    let heard = 0;

    for (const [i, op] of fire.ops.entries()) {
      if (op.kind !== "play" || op.frame !== undefined) continue;

      if (i > inFlight && op.fromVar === true) return false;

      const length = this.audio.getClipLengthMs(op.path);
      const left = i === inFlight ? this.audio.getChannelTimeLeftMs(op.channel) : 0;

      if (length === null || left === null) return false;

      total += length;

      if (i <= inFlight) heard += Math.max(0, length - left);
    }

    return heard * 2 > total;
  }

  /**
   * A fire ran off the end of its ops: take it off the bus, run its
   * `onSettled`, then tell the scheduler (`fireFinished`), which holds or
   * drains — in that order, so a caller's completion callback sees the bus
   * idle and runs before whatever the scheduler starts next.
   */
  private finishFire(fire: ActiveFire): void {
    this.leaveBus(this.buses.get(fire.bus));
    this.settle(fire);

    this.listener.fireFinished(fire.bus, fire);
  }

  /**
   * Cancel the currently-executing fire on the given bus. Stops only the
   * channels the fire actually referenced (from its expanded ops), so
   * scenarios running on other buses aren't disturbed. Reports nothing: the
   * callers that need the bus drained afterwards drain it themselves. A bus
   * with no active fire — one nothing has used included — is left alone,
   * and gets no table entry for the asking.
   */
  cancelActiveFire(bus: AudioBus): void {
    const state = this.buses.peek(bus);

    if (state === undefined || state.transport.active === null) return;

    const fire = state.transport.active;
    fire.cancelled = true;

    if (fire.pauseTimer) {
      clearTimeout(fire.pauseTimer);
      fire.pauseTimer = null;
    }

    for (const channel of fire.usedChannels) this.audio.stopChannel(channel);

    this.leaveBus(state);
    this.settle(fire);
  }

  /** The bus plays nothing from now on. */
  private leaveBus({ transport }: BusTransport): void {
    transport.active = null;
    transport.idleSince = Date.now();
  }

  /**
   * Cut the bus's playing fire mid-clip and put its cut tail on the bus in
   * its place (issue #1407), as a fire of its own marked `ended`: it holds
   * the bus until the tail finishes and then drains it like any fire, a
   * same-family or heavier `interrupt` arrival may cut it, and nothing
   * stashes it. A bus with no active fire is left alone — the caller has
   * already read the fire it means to end — and a bus nothing has used gets
   * no table entry.
   *
   * The old fire is marked `cancelled` BEFORE its channels stop: `stopChannel`
   * may fire the body clip's complete callback, and that guard is what keeps
   * `stepNext` from moving the cut fire into its next body op. It is not
   * `cancelActiveFire`, which would release the bus and drop the `onSettled`
   * a caller waits on; the tail inherits both instead.
   *
   * The radio's ambience bed is left running when the tail stops it itself —
   * both first-party cuts are "never mind", then the bed stops with the close
   * tick, and a frame without `cut` falls back to its `close`, which carries
   * the same stop — so "never mind" is said over the bed rather than into
   * silence. A tail with no ambience stop has the bed stopped at the cut, as
   * before: nothing else would ever stop the loop.
   */
  playCutTail(bus: AudioBus): void {
    const fire = this.buses.peek(bus)?.transport.active;

    if (!fire) return;

    fire.cancelled = true;

    if (fire.pauseTimer) {
      clearTimeout(fire.pauseTimer);
      fire.pauseTimer = null;
    }

    const tail = fire.cutTail;
    const tailStopsBed = tail.some((op) => op.kind === "ambient" && op.action === "stop");

    for (const channel of fire.usedChannels) {
      if (channel === AudioChannel.Ambient && tailStopsBed) continue;

      this.audio.stopChannel(channel);
    }

    this.takeBus({
      id: fire.id,
      bus: fire.bus,
      weight: fire.weight,
      ops: tail,
      sourceOps: tail,
      sourceStart: 0,
      prerollCount: 0,
      event: fire.event,
      contextGeneration: fire.contextGeneration,
      // The same fire, so the same due time — though an ended tail is never stashed.
      dueAt: fire.dueAt,
      cutTail: [],
      ended: true,
      onSettled: fire.onSettled,
    });

    this.stepNext(bus);
  }

  /**
   * Run a fire's `onSettled` once it has left the bus, finished or cut. A
   * callback that throws is logged and swallowed: it is the caller's
   * cleanup, and the scheduler step that ran it must still complete.
   */
  private settle(fire: ActiveFire): void {
    const onSettled = fire.onSettled;

    if (onSettled === undefined) return;

    fire.onSettled = undefined;

    try {
      onSettled();
    } catch (err) {
      this.logger.error(`"${fire.id}" completion callback threw: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** One op as the `Ops (…)` debug line shows it: its frame tag, kind, channel and clip, and the pool it was drawn from. */
export function opLabel(op: ExecOp): string {
  const tag = op.frame === undefined ? "" : `${op.frame}:`;

  // The pool a take came from is what the resume compares (issue #1136), so a
  // debug line that shows the ops shows it beside the take it drew.
  if (op.kind === "play") return `${tag}play[${op.channel}] ${op.path}${op.pool === undefined ? "" : ` (${op.pool})`}`;

  if (op.kind === "ambient") return `${tag}ambient:${op.action}`;

  return `${tag}pause:${op.ms}`;
}

/**
 * Scan the expanded op list for every `AudioChannel` the fire will touch.
 * Cancellation uses this set so we stop exactly the channels this fire can
 * play on, no more and no less.
 */
function collectUsedChannels(ops: readonly ExecOp[]): ReadonlySet<AudioChannel> {
  const channels = new Set<AudioChannel>();

  for (const op of ops) {
    if (op.kind === "play") channels.add(op.channel);
    else if (op.kind === "ambient") channels.add(AudioChannel.Ambient);
  }

  return channels;
}
