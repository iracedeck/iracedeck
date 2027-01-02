/**
 * A stand-in for `SDKController` that a test feeds one telemetry read at a
 * time, for the tests that replay a recording through the real init
 * (`replay-recorder.equivalence.test.ts`, `race-replay.test.ts`).
 */
import {
  HEALTHY_SESSION_INFO,
  initialPauseState,
  type PauseState,
  ReplayStateTracker,
  type SessionInfoHealth,
  type TelemetryCallback,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";

import type { TranslatorController } from "./translator-controller.js";

export type SessionInfo = Record<string, unknown> | null;

/**
 * The parts of `SDKController` the translator reads (`TranslatorController`),
 * with its delivery rules: subscribers are called in subscription order (a
 * `Map` in insertion order, as `notifySubscribers` iterates), a new subscriber
 * gets the current read at once (`(null, false)` before the first connect),
 * the replay state is stepped with each fresh read before anyone is notified,
 * and a dropped connection resets it and delivers `(null, false)`.
 */
export class FakeSdkController implements TranslatorController {
  private readonly subscribers = new Map<string, TelemetryCallback>();
  private readonly replayState = new ReplayStateTracker();
  private sessionInfo: SessionInfo = null;
  private telemetry: TelemetryData | null = null;
  private connected = false;

  subscribe(id: string, callback: TelemetryCallback): void {
    this.subscribers.set(id, callback);
    callback(this.telemetry, this.connected);
  }

  unsubscribe(id: string): void {
    this.subscribers.delete(id);
  }

  getSessionInfo(): SessionInfo {
    return this.sessionInfo;
  }

  getSessionInfoHealth(): SessionInfoHealth {
    return HEALTHY_SESSION_INFO;
  }

  getReplayState(nowMs: number = Date.now()): ReturnType<ReplayStateTracker["read"]> {
    return this.replayState.read(nowMs);
  }

  noteReplayLeftForLive(nowMs: number = Date.now()): void {
    this.replayState.noteLeftForLive(nowMs);
  }

  /** The translator's pause listener (#1759): registered, never told here. */
  onPauseChange(): () => void {
    return () => undefined;
  }

  getPauseState(): PauseState {
    return initialPauseState();
  }

  /** One fresh read: the SDK's session info is current, the replay state steps, then every subscriber hears it. */
  deliver(telemetry: TelemetryData, sessionInfo: SessionInfo): void {
    this.sessionInfo = sessionInfo;
    this.telemetry = telemetry;
    this.connected = true;
    this.replayState.step(telemetry, sessionInfo, Date.now());
    this.notify(telemetry);
  }

  /** The sim went away: no session, the replay state back to live, `(null, false)` to everyone. */
  disconnect(): void {
    this.sessionInfo = null;
    this.telemetry = null;
    this.connected = false;
    this.replayState.reset();
    this.notify(null);
  }

  private notify(telemetry: TelemetryData | null): void {
    for (const callback of [...this.subscribers.values()]) {
      callback(telemetry, this.connected);
    }
  }
}
