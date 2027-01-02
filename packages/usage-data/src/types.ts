/**
 * The interfaces usage data reads the rest of the plugin through (spec §5.3,
 * §5.4, §5.8), so it imports none of the packages those facts come from:
 * {@link UsageSim} for the sim, {@link UsageSources} for everything else, and
 * {@link UsageActionDescriptor} for what an action declares about itself.
 */
import type { UnitSystem } from "@iracedeck/app-constants";
import type { SessionDescriptor } from "@iracedeck/event-bus";
import type { BuildInfoV1, LayoutSurface, NativeAddonEntry } from "@iracedeck/usage-report";
import type { z } from "zod";

/**
 * What an action declares for usage data (spec §5.3): its settings schema, and
 * the dotted paths to its key and dial mode fields. `ActionRegistration` in
 * `plugin-runtime` requires one, so an action cannot register without it; the
 * values live in `iracing-actions`' `usage-catalog.ts`.
 *
 * The reported mode is the field's value only when it is a member of that
 * field's closed list, read from `settings` by `usage-report`'s walker; any
 * other value is `other`, and an action (or a dial) with no mode path
 * reports `-`.
 */
export interface UsageActionDescriptor {
  /** The action's zod settings schema: its reportable leaves are the action's reported settings. */
  readonly settings: z.ZodObject;
  /** The dotted path to the key mode field (`mode`, `setting`). */
  readonly mode?: string;
  /**
   * The dotted path to the dial mode field (`dial.setting`). Absent, a dial
   * falls back to {@link mode}; `null` says the dial has no mode field of its
   * own and reports `-` (a dial that only rotates, whatever the key's mode).
   */
  readonly dialMode?: string | null;
  /**
   * The action's own stored-settings migration, for an action that migrates
   * legacy values before it parses: `raw` as the host delivered it, and the
   * surface it is on. Applied before the schema parses, so a context still
   * holding a legacy value reports what the action reads rather than no
   * settings and `other`. A throw costs that event's record, like any other
   * counting failure; the press still happens.
   */
  readonly migrate?: (raw: unknown, surface: LayoutSurface) => unknown;
}

/**
 * A descriptor with the key the action is reported under, which the caller
 * derives from the registration UUID with `usageKeyOf` and passes as
 * `{ key: usageKeyOf(uuid), ...descriptor }`.
 */
export interface KeyedUsageActionDescriptor extends UsageActionDescriptor {
  readonly key: string;
}

/** One of the player's own incidents, as the catalog's `incident.occurred` reports it (#1883). */
export interface UsageIncident {
  /** What the sim scores it. */
  readonly points: number;
  /** The points already reported for this same incident, which grew worse; null for a new one. */
  readonly replaces: number | null;
}

/** What one of the player's own pit stops did, as the catalog's `pitStop.completed` reports it; null where the sim did not say (#1883). */
export interface UsagePitStop {
  readonly refuelled: boolean | null;
  readonly tiresChanged: boolean | null;
}

/** Which race events the sim behind {@link UsageSim} can report at all (#1883). */
export interface UsageRaceFacts {
  /** The player's own incidents, by their points. */
  readonly incidents: boolean;
  /** Whether a stop took fuel. */
  readonly refuelling: boolean;
  /** Whether a stop changed tires. */
  readonly tires: boolean;
}

/**
 * The one interface usage data reads the sim through (spec §5.4). Built by
 * the sim (`iracing-runtime`'s `usage-sim.ts`) beside `HostSim`; a separate interface per
 * reader, never members added to another's surface.
 */
export interface UsageSim {
  /** The current session described, or null when there is none. */
  getSessionDescriptor(): SessionDescriptor | null;
  /** Whether the player's car is on track now; null when unknown. */
  isPlayerOnTrack(): boolean | null;
  isConnected(): boolean;
  /** The unit system the sim displays in; null before it has said. */
  getUnitSystem(): UnitSystem | null;
  /** The sim's after-tick hook (HostSim.onTick's contract). */
  onTick(listener: () => void): () => void;
  /** Each session change, as the catalog's `session.changed` reports it. */
  onSessionChanged(listener: () => void): () => void;
  /** What {@link onIncident} and {@link onPitStop} can say for this sim; the note leaves the rest empty, never "none" (#1883). */
  readonly raceFacts: UsageRaceFacts;
  /** Each of the player's own incidents (#1883). */
  onIncident(listener: (incident: UsageIncident) => void): () => void;
  /** Each pit stop the player drove into and out of (#1883). */
  onPitStop(listener: (stop: UsagePitStop) => void): () => void;
  /** Each time the sim exits. */
  onSimTerminated(listener: () => void): () => void;
}

/**
 * Everything usage data reads that is not the sim (spec §5.8), filled by
 * `plugin-runtime`'s `initUsageData`. Each value is mapped onto the wire's
 * vocabulary by the caller where the wire has one (the build, the native
 * addon kinds); every id list is filtered here again before it is reported.
 */
export interface UsageSources {
  /** `readBuildInfo(adapter)`. */
  readonly build: BuildInfoV1;
  /**
   * The `<host>` of the device model slugs (`elgato`, `mirabox`, `ulanzi`).
   * Not `build.platform`, which names the plugin (`stream-deck`) rather than
   * the deck maker.
   */
  readonly deviceHost: string;
  /**
   * How each native component loaded (`Core.nativeAddons`, #1373). Read at
   * seal: a failed load's cause (#1694) may settle after startup, and only
   * then does a Windows block read `blocked`.
   */
  nativeAddons(): readonly NativeAddonEntry[];
  /** The binding keys the settings window renders (`iracing-actions`' `key-bindings.json`). */
  readonly bindingKeys: readonly string[];
  /** The active Race Engineer voice: `<pack>::<voice>`, `custom` or `none`. Read at seal. */
  classifyVoice(): string;
  /** The registered catalog's contract ids; a started callout outside it counts as `other`. */
  readonly calloutIds: readonly string[];
  /** The scenario engine's observer of callouts starting on the Voice bus. */
  onCalloutStarted(listener: (contractId: string) => void): () => void;
  /** `@iracedeck/logger`'s `observeBoundaryReports`. */
  onBoundaryReport(listener: (name: string, subKey?: string) => void): () => void;
  /** Every producer's warning id; a raised warning outside it counts as `other`. */
  readonly warningIds: readonly string[];
  /**
   * The ids of the banners standing now. Most are raised while the global
   * settings settle, before the service listens, so it counts these once at its
   * start and {@link onWarningRaised} tells it the rest.
   */
  raisedWarnings(): readonly string[];
  /** `@iracedeck/settings`' `onWarningRaised`. */
  onWarningRaised(listener: (id: string) => void): () => void;
}
