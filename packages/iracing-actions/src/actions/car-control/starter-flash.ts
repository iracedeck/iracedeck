/**
 * The Starter key's badge flashing while the key is held (#1438). Only the
 * badge flashes: the status bar and the border keep telling what the engine
 * does.
 */
import type { ILogger } from "@iracedeck/logger";

/**
 * How long each frame of the cranking flash lasts: slow first, then faster, like
 * a starter spinning up. The last one repeats for as long as the key is held,
 * and stays under ten images a second.
 *
 * The first is short, so that the first blink comes right after the press: one
 * of 450 ms showed nothing before an engine that caught quickly (#1516).
 *
 * @internal Exported for testing
 */
export const STARTER_CRANK_FRAMES_MS = [200, 180, 160, 145, 130, 120] as const;

/**
 * The one dimmed blink of a press while the engine runs already: the one "chuk"
 * of a starter tried on a running engine.
 *
 * @internal Exported for testing
 */
export const STARTER_CHUK_MS = 200;

/** `crank` runs while the key is held; `chuk` is the one blink on a running engine. */
export type StarterFlashKind = "crank" | "chuk";

export interface StarterFlashHost {
  readonly logger: ILogger;
  /** Draws the badge lit or dimmed, or as the engine has it for `null`. */
  readonly show: (contextId: string, isLit: boolean | null) => void;
}

interface Flash {
  readonly kind: StarterFlashKind;
  /** The next frame, or the end of a chuk. */
  timer: ReturnType<typeof setTimeout>;
}

export class StarterFlashes {
  private readonly flashes = new Map<string, Flash>();

  constructor(private readonly host: StarterFlashHost) {}

  /** The first frame waits for the press to go out first. */
  start(contextId: string, kind: StarterFlashKind): void {
    this.forget(contextId);

    const flash: Flash = { kind, timer: setTimeout(() => this.showFrame(contextId, flash, 0), 0) };

    this.flashes.set(contextId, flash);
    this.host.logger.debug(`Starter flash started: ${kind}`);
  }

  /** Nothing cranks once the key is let go or the engine runs. */
  endCrank(contextId: string, reason: string): void {
    if (this.flashes.get(contextId)?.kind === "crank") this.end(contextId, reason);
  }

  /** {@link endCrank} on every key. */
  endCranks(reason: string): void {
    for (const contextId of [...this.flashes.keys()]) this.endCrank(contextId, reason);
  }

  /** Ends a flash whose key has gone or shows something else now. */
  forget(contextId: string): void {
    clearTimeout(this.flashes.get(contextId)?.timer);
    this.flashes.delete(contextId);
  }

  private showFrame(contextId: string, flash: Flash, frame: number): void {
    this.host.show(contextId, flash.kind === "crank" && frame % 2 === 0);

    flash.timer =
      flash.kind === "chuk"
        ? setTimeout(() => this.end(contextId, "chuk done"), STARTER_CHUK_MS)
        : setTimeout(
            () => this.showFrame(contextId, flash, frame + 1),
            STARTER_CRANK_FRAMES_MS[Math.min(frame, STARTER_CRANK_FRAMES_MS.length - 1)],
          );
  }

  private end(contextId: string, reason: string): void {
    this.forget(contextId);
    this.host.logger.debug(`Starter flash ended: ${reason}`);
    this.host.show(contextId, null);
  }
}
