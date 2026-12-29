/**
 * The flashes of a Session Info key: red when the driver's incidents go up, and
 * in the flag's own color when another flag comes out. A key that appears with a
 * flag already out shows it steadily, as does one with new settings.
 */
import type { LocalHandle } from "@iracedeck/deck-core";
import type { SimState } from "@iracedeck/sim-contract";

import type { SessionInfoSettings } from "./session-info-settings.js";
import { shownFlag } from "./session-info-view.js";

/** What a key remembers beside the sim's state. */
export interface SessionInfoFlash {
  /** Whether a flash has its color on just now, or `steady` with none going. */
  readonly phase: "steady" | "lit" | "unlit";
  /** The driver's incidents when they were last known, for the Incidents item. */
  readonly incidentCount?: number;
}

type FlashKey = LocalHandle<SessionInfoFlash>;

/** A flash changes this often, this many times, starting lit. */
const FLASH_INTERVAL_MS = 250;
const FLASH_STEPS = 12;
/** A flag the driver has to act on goes on until it is gone. */
const PULSE_INTERVAL_MS = 500;

export class SessionInfoFlashes {
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();

  /** Runs on every update, so that a flag shown for less than a drawing's wait still flashes. */
  onState(ird: SimState | null, previous: SimState | null, settings: SessionInfoSettings, key: FlashKey): void {
    if (settings.mode === "incidents") this.watchIncidents(ird, key);
    else if (settings.mode === "flags") this.watchFlag(ird, previous, key);
  }

  /** Ends the key's flash without drawing: it is gone or has new settings. */
  stop(contextId: string): void {
    clearInterval(this.timers.get(contextId));
    this.timers.delete(contextId);
  }

  /**
   * The count is compared with the last one known, over any time without one
   * (a replay on screen, the sim gone), so that coming back is no increase.
   */
  private watchIncidents(ird: SimState | null, key: FlashKey): void {
    const count = ird?.session.incidentCount ?? null;

    if (count === null) return this.settle(key);

    const before = key.local?.incidentCount;

    if (count === before) return;

    key.setLocal({ phase: key.local?.phase ?? "steady", incidentCount: count });

    if (before !== undefined && count > before) this.flash(key);
  }

  private watchFlag(ird: SimState | null, previous: SimState | null, key: FlashKey): void {
    const flag = shownFlag(ird);

    if (flag === shownFlag(previous)) return;

    if (!flag) this.settle(key);
    else if (flag.pulse) this.blink(key, PULSE_INTERVAL_MS, Infinity);
    else this.flash(key);
  }

  private flash(key: FlashKey): void {
    this.blink(key, FLASH_INTERVAL_MS, FLASH_STEPS);
  }

  private blink(key: FlashKey, intervalMs: number, steps: number): void {
    this.stop(key.contextId);

    let step = 0;
    const show = (): void => setPhase(key, step % 2 === 0 ? "lit" : "unlit");

    show();
    this.timers.set(
      key.contextId,
      setInterval(() => {
        step += 1;

        if (step < steps - 1) show();
        else this.settle(key);
      }, intervalMs),
    );
  }

  private settle(key: FlashKey): void {
    this.stop(key.contextId);
    setPhase(key, "steady");
  }
}

function setPhase(key: FlashKey, phase: SessionInfoFlash["phase"]): void {
  if (key.local?.phase !== phase) key.setLocal({ ...key.local, phase });
}
