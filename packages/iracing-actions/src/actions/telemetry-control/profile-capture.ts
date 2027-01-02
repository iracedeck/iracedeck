/**
 * Capture CPU Profile on a key (#1338): starts the recording of the plugin's
 * own CPU use that the settings window starts too, and says on every such key
 * how it goes, whoever started it.
 */
import {
  getCpuProfileCapture,
  isCpuProfileCaptureInitialized,
  type ProfileCaptureStatus,
} from "@iracedeck/diagnostics";
import type { ILogger } from "@iracedeck/logger";

/** How long `SAVED` / `FAILED` stays on a key before its own title returns. */
export const PROFILE_CAPTURE_RESULT_MS = 3000;

const COUNTDOWN_TICK_MS = 1000;

/** What the keys say instead of their own title; `undefined` for that title. */
type CaptureTitle = string | undefined;

export interface ProfileCaptureKeysOptions {
  readonly logger: ILogger;
  readonly show: (contextId: string, title: CaptureTitle) => void;
}

export class ProfileCaptureKeys {
  private readonly contexts = new Set<string>();
  private readTitle: () => CaptureTitle = () => undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private unsubscribe: (() => void) | undefined;

  constructor(private readonly options: ProfileCaptureKeysOptions) {}

  /** Starts a capture. One that runs already is left alone, and the keys count it down as they did. */
  start(): void {
    const { logger } = this.options;

    if (!isCpuProfileCaptureInitialized()) {
      logger.warn("CPU profile capture is not available in this plugin");

      return;
    }

    // A failure is logged with its reason by the service itself.
    void getCpuProfileCapture()
      .capture()
      .then((result) => {
        if (!result.ok && result.busy) logger.info("CPU profile capture already running");
      });
  }

  /** Shows the capture on the key from now on, and again after new settings, which make it forget. */
  follow(contextId: string): void {
    this.contexts.add(contextId);

    if (!this.unsubscribe && isCpuProfileCaptureInitialized()) {
      const capture = getCpuProfileCapture();
      const status = capture.status();

      this.unsubscribe = capture.onStatus((next) => this.take(next));

      // An older outcome is not news to a key that has just appeared.
      if (status.state === "capturing") this.take(status);
    }

    this.options.show(contextId, this.readTitle());
  }

  leave(contextId: string): void {
    if (!this.contexts.delete(contextId) || this.contexts.size > 0) return;

    this.stopTimer();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.readTitle = () => undefined;
  }

  private take(status: ProfileCaptureStatus): void {
    this.stopTimer();

    if (status.state === "capturing") {
      const endsAt = status.startedAt + status.durationMs;

      this.readTitle = () => `PROFILING\n${Math.max(0, Math.ceil((endsAt - Date.now()) / 1000))} s`;
      this.timer = setInterval(() => this.showAll(), COUNTDOWN_TICK_MS);
    } else {
      this.readTitle = () => (status.state === "idle" ? undefined : status.state.toUpperCase());

      if (status.state !== "idle")
        this.timer = setTimeout(() => this.take({ state: "idle" }), PROFILE_CAPTURE_RESULT_MS);
    }

    this.showAll();
  }

  private showAll(): void {
    for (const contextId of this.contexts) this.options.show(contextId, this.readTitle());
  }

  private stopTimer(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
