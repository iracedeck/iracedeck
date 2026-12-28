/** What is remembered between pit entries of the other cars (issues #622, #1728). Times are session time, s. */
export type OpponentPitState = {
  /** When the positions of the last step were read; null = none yet. */
  readAt: number | null;
  /**
   * Per car: when it was last ahead of the player (#1728). A car the player
   * passed as it slowed for the pits is not called: the driver saw it.
   */
  lastAheadAt: number[];
  /**
   * Per car: until when its next entry is not called, so a car crawling back
   * and forth over the pit entry is called once.
   */
  carCooldownUntil: number[];
  /**
   * When each entry that counts was made, inside the rolling window. Pruned on
   * every step; a window without one ends the episode.
   */
  recentEntries: number[];
  /** Whether the call for the rest of the field was made in this episode. */
  aggregateAnnounced: boolean;
  /**
   * The cars whose entry is still to be judged on the next step: those whose
   * unit threw on it (#1559), and while the step runs, every car with an entry
   * on it, so that a throw in the step itself retries them all. The caller has
   * moved past such an entry, so this list is what lets the next step see it: a
   * listed car is judged while it is still where its entry was confirmed, kept
   * while it is out of the world or the places are not known, and dropped once
   * it is seen anywhere else, or anywhere on a step whose calls are closed.
   */
  pendingEdges: number[];
};

/** No entry seen and nothing pending. */
export function createOpponentPitState(): OpponentPitState {
  return {
    readAt: null,
    lastAheadAt: [],
    carCooldownUntil: [],
    recentEntries: [],
    aggregateAnnounced: false,
    pendingEdges: [],
  };
}

/**
 * The part of an {@link OpponentPitState} a replay glance keeps: the window, the
 * episode's flag, the cooldowns and the clock they run on, so a glance in the
 * middle of a pit train never has a car the one call covered called on its own.
 * The pending entries go, since the caller finds the cars' places afresh. So
 * does who was last ahead, read again on the first step back.
 */
export function resetOpponentPitForReplay(slice: OpponentPitState): OpponentPitState {
  return {
    ...createOpponentPitState(),
    readAt: slice.readAt,
    carCooldownUntil: slice.carCooldownUntil,
    recentEntries: slice.recentEntries,
    aggregateAnnounced: slice.aggregateAnnounced,
  };
}
