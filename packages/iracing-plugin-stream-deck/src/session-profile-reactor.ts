/**
 * Automatic profile switching by session kind (#1111).
 *
 * When the sim enters a session, every connected deck with a variant of the
 * profile the user mapped to that session's kind is switched to it; when
 * iRacing exits, each deck the reactor switched goes back to the profile it was
 * on before its first automatic switch. A deck the user left out (#1969) is
 * neither switched nor returned. Design: Decision 4 of
 * `docs/superpowers/specs/2026-09-04-issue-1111-profile-by-session-kind.md` and
 * `docs/superpowers/specs/2026-12-22-issue-1969-profile-switch-per-deck.md`.
 *
 * Sim-neutral (spec Decision 5): the kind, the tick, the exit edge, the
 * settings, the decks and the switch are all injected, so nothing here imports
 * an iRacing package. `elgato-extension.ts` wires the real ones.
 */
import {
  PROFILE_FOR_SESSION_KIND_KEYS,
  type ProfileAutoSwitchExcludedDeck,
  type ProfileSwitchSessionKind,
} from "@iracedeck/app-constants";
import { PROFILE_NAMES, resolveProfileNameForDevice } from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";

type ProfileForSessionKindKey = (typeof PROFILE_FOR_SESSION_KIND_KEYS)[ProfileSwitchSessionKind];

/** The global settings the reactor reads: the master toggle, the left-out decks and one mapped display name per kind. */
export type ProfileAutoSwitchSettings = {
  readonly profileAutoSwitchEnabled: boolean;
  readonly profileAutoSwitchExcludedDecks: readonly ProfileAutoSwitchExcludedDeck[];
} & {
  readonly [K in ProfileForSessionKindKey]: string;
};

/** A connected deck, as the reactor needs it. */
export interface SessionProfileDeck {
  readonly id: string;
  readonly type: number;
}

export interface SessionProfileReactorDeps {
  /** The current session's kind, or `null` when there is none or the sim's session type is unknown. */
  getSessionKind(): ProfileSwitchSessionKind | null;
  /** The sim's raw session type, only for the debug line naming a type that classified as nothing. */
  getRawSessionType?(): string;
  /** Subscribe to the sim's telemetry ticks; returns the unsubscribe. */
  subscribeTicks(onTick: () => void): () => void;
  /** Subscribe to the sim exiting; returns the unsubscribe. */
  onSimTerminated(listener: () => void): () => void;
  getSettings(): ProfileAutoSwitchSettings;
  /** The decks connected right now. */
  listDecks(): readonly SessionProfileDeck[];
  /** The bundled profiles' manifest names available for a device type. */
  availableProfiles(deviceType: number): readonly string[];
  /** The profile the plugin last knew the deck to be on (the profile history's top), if any. */
  getCurrentProfile(deviceId: string): string | undefined;
  /**
   * Switch a deck to a bundled profile by manifest name. `getCurrentProfile`
   * names that profile as soon as this is called, not when the promise settles.
   */
  switchProfile(deviceId: string, profile: string, page?: number): Promise<void>;
  logger: ILogger;
}

export interface SessionProfileReactor {
  start(): void;
  stop(): void;
}

/**
 * The bundled profile's display name mapped to `kind`, or `undefined` when the
 * row is "Do not change the profile" (`""`), holds no string, or `kind` is not
 * a session kind a profile can be mapped to.
 */
export function resolveProfileForKind(
  kind: string | null | undefined,
  settings: Readonly<Partial<Record<ProfileForSessionKindKey, unknown>>>,
): string | undefined {
  if (!kind || !Object.hasOwn(PROFILE_FOR_SESSION_KIND_KEYS, kind)) return undefined;

  const value = settings[PROFILE_FOR_SESSION_KIND_KEYS[kind as ProfileSwitchSessionKind]];

  return typeof value === "string" && value !== "" ? value : undefined;
}

/** What the reactor remembers about a deck it switched. */
interface SwitchedDeck {
  readonly type: number;
  /**
   * The profile the deck returns to: the one before its first automatic switch,
   * `undefined` when the plugin did not know it, or a later choice of the user's
   * (`followWhileLeftOut`).
   */
  previous: string | undefined;
  /** Whether a switch of the deck has succeeded. */
  moved: boolean;
  /** Its switches still in flight: more than one when it was turned off and on meanwhile. */
  pending: number;
}

/** The decks one pass gives a pair to. A deck belongs to the pass that marked it last. */
interface Pass {
  readonly pair: string;
}

export function createSessionProfileReactor(deps: SessionProfileReactorDeps): SessionProfileReactor {
  const { logger } = deps;

  // The (kind, mapped profile) pair the mapping currently names, as one key;
  // "" = nothing acted on yet. Each deck records the pass that last gave it one, so
  // a deck is acted on once per pair: a manual switch mid-session is never
  // fought, while a deck that connects after the pair was first seen (the
  // plugin started mid-session, before the app reported its decks) still gets
  // it.
  let currentPair = "";
  const appliedPass = new Map<string, Pass>();
  // The raw session type last named in the "classified as nothing" debug line,
  // so an unknown session logs once rather than at every tick.
  let lastUnclassifiedType = "";
  // Bumped at every exit, every new pair and turning the toggle off, so a
  // switch still in flight for a session that ended, or for a mapping that has
  // since been superseded, stops before it touches another deck or newer state.
  let epoch = 0;
  const switched = new Map<string, SwitchedDeck>();
  // The profile last seen on each switched deck the user has left out.
  const profileWhileLeftOut = new Map<string, string | undefined>();
  let unsubscribers: Array<() => void> = [];

  const resetSession = (): void => {
    currentPair = "";
    appliedPass.clear();
    lastUnclassifiedType = "";
    switched.clear();
    profileWhileLeftOut.clear();
  };

  const isLeftOut = (deckId: string): boolean =>
    deps.getSettings().profileAutoSwitchExcludedDecks.some((deck) => deck.id === deckId);

  /**
   * The profile recorded at a deck's first switch is the one it returns to for
   * the whole session, unless the user moves the deck while it is left out:
   * then it is the profile they chose last.
   */
  const followWhileLeftOut = (deckId: string): void => {
    const record = switched.get(deckId);

    if (!record) return;

    const current = deps.getCurrentProfile(deckId);

    if (profileWhileLeftOut.has(deckId) && current !== undefined && current !== profileWhileLeftOut.get(deckId)) {
      record.previous = current;
    }

    profileWhileLeftOut.set(deckId, current);
  };

  const noteLeftOut = (deckId: string): void => {
    // Turning the deck back on then switches it at once.
    appliedPass.delete(deckId);
    followWhileLeftOut(deckId);
  };

  /** Look a last time at each deck that was left out and is on again. */
  const noteTurnedOn = (): void => {
    for (const deckId of [...profileWhileLeftOut.keys()]) {
      if (isLeftOut(deckId)) continue;

      followWhileLeftOut(deckId);
      profileWhileLeftOut.delete(deckId);
    }
  };

  const noteUnclassified = (): void => {
    const raw = deps.getRawSessionType?.() ?? "";

    if (raw === "" || raw === lastUnclassifiedType) return;

    lastUnclassifiedType = raw;
    logger.debug(`Session type "${raw}" has no session kind; the profile is left as it is`);
  };

  const switchDecks = async (decks: readonly SessionProfileDeck[], profile: string, pass: Pass): Promise<void> => {
    const startedIn = epoch;

    logger.info("Switching decks to the session's profile");

    for (const deck of decks) {
      if (epoch !== startedIn) return;

      // Left out while an earlier deck's switch was in flight, and perhaps
      // turned on again since: then a later pass has it.
      if (appliedPass.get(deck.id) !== pass) continue;

      if (isLeftOut(deck.id)) {
        noteLeftOut(deck.id);
        continue;
      }

      const manifestName = resolveProfileNameForDevice(profile, deck.type, deps.availableProfiles(deck.type));

      if (!manifestName) {
        logger.debug(`Deck ${deck.id} (type ${deck.type}) has no variant of "${profile}"; skipped`);
        continue;
      }

      const record: SwitchedDeck = switched.get(deck.id) ?? {
        type: deck.type,
        previous: deps.getCurrentProfile(deck.id),
        moved: false,
        pending: 0,
      };

      switched.set(deck.id, record);
      record.pending += 1;

      try {
        await deps.switchProfile(deck.id, manifestName, 0);
        record.moved = true;
        logger.info("Deck switched to the session's profile");
        logger.debug(`Deck ${deck.id} switched to "${manifestName}"`);
      } catch (error) {
        logger.error(`Automatic profile switch failed: ${String(error)}`);
      } finally {
        record.pending -= 1;

        // A deck whose every switch failed was never moved: forget it, so the
        // exit does not "return" it to a Default it never left. After a reset
        // the deck may have a newer session's record, which stays.
        if (!record.moved && record.pending === 0 && switched.get(deck.id) === record) switched.delete(deck.id);
      }
    }
  };

  const onTick = (): void => {
    try {
      // The toggle first: it is off by default, and then a tick costs one read.
      const settings = deps.getSettings();

      if (settings.profileAutoSwitchEnabled !== true) {
        // Turning it off forgets everything, the decks to return included: the
        // switch back on exit is part of the feature being on. Turning it on
        // again applies at once.
        if (currentPair !== "" || switched.size > 0) {
          resetSession();
          epoch += 1;
        }

        return;
      }

      for (const { id } of settings.profileAutoSwitchExcludedDecks) noteLeftOut(id);

      noteTurnedOn();

      const kind = deps.getSessionKind();

      if (kind === null) {
        noteUnclassified();

        return;
      }

      const profile = resolveProfileForKind(kind, settings) ?? "";
      const pair = `${kind}\u0000${profile}`;

      if (pair !== currentPair) {
        currentPair = pair;
        epoch += 1;
        logger.debug(
          profile === ""
            ? `Session kind "${kind}" is set to not change the profile`
            : `Session kind "${kind}" maps to "${profile}"`,
        );
      }

      const pending = deps.listDecks().filter((deck) => !isLeftOut(deck.id) && appliedPass.get(deck.id)?.pair !== pair);

      if (pending.length === 0) return;

      const pass: Pass = { pair };

      for (const deck of pending) appliedPass.set(deck.id, pass);

      if (profile === "") return;

      void switchDecks(pending, profile, pass).catch((error: unknown) => {
        logger.error(`Automatic profile switch failed: ${String(error)}`);
      });
    } catch (error) {
      logger.error(`Automatic profile switch failed: ${String(error)}`);
    }
  };

  const returnDecks = async (decks: ReadonlyArray<[string, SwitchedDeck]>): Promise<void> => {
    const connected = new Set(deps.listDecks().map((deck) => deck.id));

    for (const [deckId, { type, previous }] of decks) {
      // A left-out deck stays where it is, also one the reactor switched before.
      if (isLeftOut(deckId)) continue;

      if (!connected.has(deckId)) {
        logger.debug(`Deck ${deckId} is no longer connected; not returned`);
        continue;
      }

      const target = previous ?? resolveProfileNameForDevice(PROFILE_NAMES.default, type, deps.availableProfiles(type));

      if (!target) {
        logger.debug(`Deck ${deckId} has no profile to return to`);
        continue;
      }

      try {
        // No page, like Back to previous: the app restores the page the deck was on.
        await deps.switchProfile(deckId, target);
        logger.info("Deck returned to its profile from before the session");
        logger.debug(`Deck ${deckId} returned to "${target}"`);
      } catch (error) {
        logger.error(`Returning a deck's profile failed: ${String(error)}`);
      }
    }
  };

  const onTerminated = (): void => {
    epoch += 1;
    noteTurnedOn();

    const decks = [...switched];

    resetSession();

    if (decks.length === 0) return;

    void returnDecks(decks).catch((error: unknown) => {
      logger.error(`Returning a deck's profile failed: ${String(error)}`);
    });
  };

  return {
    start: () => {
      if (unsubscribers.length > 0) return;

      unsubscribers = [deps.subscribeTicks(onTick), deps.onSimTerminated(onTerminated)];
    },
    stop: () => {
      for (const unsubscribe of unsubscribers) unsubscribe();

      unsubscribers = [];
      epoch += 1;
      resetSession();
    },
  };
}
