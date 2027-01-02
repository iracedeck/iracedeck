/**
 * The Mode each dial on screen reads while its settings store none (#1806):
 * the one it resolved to at its appearance, and since then the newest one its
 * settings stored. So settings that drop the Mode, as a settings page writing
 * its whole form from an older view does, leave the dial as it was, never on
 * the default. How a Mode is judged is `camera-dial-default.ts`'s.
 *
 * Every settings event is noted as it arrives, before the base runs the writes
 * parked behind it again: a write then never puts an older Mode after a newer.
 */
import type { ContextSettingsUpdater } from "@iracedeck/deck-core";

import { dialModeUpdate, readDialMode, resolvedDialMode, storedDialMode } from "./camera-dial-default.js";
import type { DialMode } from "./camera-dial-settings.js";

interface Memory {
  mode: DialMode;
  /** Whether settings that store a Mode have come since the dial appeared, which makes the appearance's own old. */
  isDelivered: boolean;
}

export class DialModeMemory {
  private readonly dials = new Map<string, Memory>();

  /** A dial appeared with these settings, as the host delivered them: a stamp written since would make it read as new. */
  appear(contextId: string, delivered: unknown): void {
    this.dials.set(contextId, {
      mode: resolvedDialMode(delivered),
      isDelivered: storedDialMode(delivered) !== undefined,
    });
  }

  /** New settings came. A Mode this build doesn't know leaves the one before. */
  receive(contextId: string, delivered: unknown): void {
    const mode = storedDialMode(delivered);

    if (mode !== undefined && this.dials.has(contextId)) this.dials.set(contextId, { mode, isDelivered: true });
  }

  forget(contextId: string): void {
    this.dials.delete(contextId);
  }

  /** The Mode the dial rotates by with these settings. */
  read(contextId: string, settings: unknown): DialMode {
    return readDialMode(settings, this.dials.get(contextId)?.mode);
  }

  has(contextId: string): boolean {
    return this.dials.has(contextId);
  }

  /**
   * The write that stores the Mode the dial appeared with while its settings
   * have none. It is void once a Mode has been delivered: run again later, it
   * would put the old one over it.
   */
  appearanceUpdate(contextId: string): ContextSettingsUpdater | null {
    const memory = this.dials.get(contextId);

    if (!memory) return null;

    const write = dialModeUpdate(memory.mode);

    return (current) => (this.dials.get(contextId)?.isDelivered ? undefined : write(current));
  }

  /**
   * The Mode's part of the version stamp's write (#1840, #1794): a dial stamped
   * with this release and no Mode would read as a new one the next time. The
   * stamp is written again whenever settings drop it, so this never gets void
   * and writes the newest Mode, again only where the settings have none.
   */
  stampUpdate(contextId: string, delivered: unknown): ContextSettingsUpdater {
    const appearanceMode = resolvedDialMode(delivered);

    return (current) => {
      const memory = this.dials.get(contextId);

      return dialModeUpdate(memory?.isDelivered ? memory.mode : appearanceMode)(current);
    };
  }
}
