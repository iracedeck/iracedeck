import { type Deprecation, DEPRECATIONS } from "@iracedeck/app-constants";
import { CAMERA_CONTROLS_UUID, CameraControls, SWITCH_PROFILE_UUID } from "@iracedeck/iracing-actions";
import { isUsageCatalogKey, USAGE_CATALOG } from "@iracedeck/iracing-actions/testing";
import { silentLogger } from "@iracedeck/logger";
import { usageKeyOf } from "@iracedeck/usage-data";
import { SlugSchema } from "@iracedeck/usage-report";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { SHARED_ACTIONS, STREAM_DECK_ACTIONS } from "./actions.js";

const packagesDir = join(import.meta.dirname, "..", "..");

/**
 * The logger scope each action always logged under, as the pre-#1349
 * plugin.ts (origin/master 063a80e86) registered it (UUID values written out, so a renamed constant
 * cannot move a scope silently). A support log is searched by these names.
 */
const SHARED_SCOPES: readonly (readonly [string, string])[] = [
  ["com.iracedeck.sd.core.ai-spotter-controls", "AiSpotterControls"],
  ["com.iracedeck.sd.core.audio-controls", "AudioControls"],
  ["com.iracedeck.sd.core.black-box-selector", "BlackBoxSelector"],
  ["com.iracedeck.sd.core.camera-focus", "CameraControls"],
  // Legacy UUID — existing Camera Cycle buttons continue to work after merge into Camera Controls
  ["com.iracedeck.sd.core.camera-cycle", "CameraControls"],
  ["com.iracedeck.sd.core.camera-editor-adjustments", "CameraEditorAdjustments"],
  ["com.iracedeck.sd.core.camera-editor-controls", "CameraEditorControls"],
  ["com.iracedeck.sd.core.car-control", "CarControl"],
  ["com.iracedeck.sd.core.chat", "Chat"],
  ["com.iracedeck.sd.core.cockpit-misc", "CockpitMisc"],
  ["com.iracedeck.sd.core.force-feedback", "ForceFeedback"],
  ["com.iracedeck.sd.core.fuel-service", "FuelService"],
  ["com.iracedeck.sd.core.look-direction", "LookDirection"],
  ["com.iracedeck.sd.core.media-capture", "MediaCapture"],
  ["com.iracedeck.sd.core.pit-crew", "PitCrew"],
  ["com.iracedeck.sd.core.pit-quick-actions", "PitQuickActions"],
  ["com.iracedeck.sd.core.race-admin", "RaceAdmin"],
  ["com.iracedeck.sd.core.replay-control", "ReplayControl"],
  ["com.iracedeck.sd.core.replay-markers", "ReplayMarkers"],
  ["com.iracedeck.sd.core.replay-navigation", "ReplayNavigation"],
  ["com.iracedeck.sd.core.replay-speed", "ReplaySpeed"],
  ["com.iracedeck.sd.core.replay-transport", "ReplayTransport"],
  ["com.iracedeck.sd.core.session-info", "SessionInfo"],
  ["com.iracedeck.sd.core.setup-aero", "SetupAero"],
  ["com.iracedeck.sd.core.setup-brakes", "SetupBrakes"],
  ["com.iracedeck.sd.core.setup-chassis", "SetupChassis"],
  ["com.iracedeck.sd.core.setup-engine", "SetupEngine"],
  ["com.iracedeck.sd.core.setup-fuel", "SetupFuel"],
  ["com.iracedeck.sd.core.setup-hybrid", "SetupHybrid"],
  ["com.iracedeck.sd.core.setup-traction", "SetupTraction"],
  ["com.iracedeck.sd.core.splits-delta-cycle", "SplitsDeltaCycle"],
  ["com.iracedeck.sd.core.telemetry-control", "TelemetryControl"],
  ["com.iracedeck.sd.core.telemetry-display", "TelemetryDisplay"],
  ["com.iracedeck.sd.core.tire-service", "TireService"],
  ["com.iracedeck.sd.core.toggle-ui-elements", "ToggleUiElements"],
  ["com.iracedeck.sd.core.view-adjustment", "ViewAdjustment"],
];

const STREAM_DECK_SCOPES: readonly (readonly [string, string])[] = [
  ["com.iracedeck.sd.core.switch-profile", "SwitchProfile"],
];

/** The extras each plugin's shell passes through its extension. A host-only action is added here, in its extension, and in its manifest. */
const HOST_EXTRAS: Record<string, readonly { uuid: string }[]> = {
  "iracing-plugin-stream-deck": STREAM_DECK_ACTIONS,
  "iracing-plugin-mirabox": [],
  "iracing-plugin-ulanzi": [],
};

/** One manifest `Actions` entry, as far as these tests read it. */
interface ManifestAction {
  UUID: string;
  Name: string;
  Controllers?: string[];
}

function pluginManifests(): { pkg: string; uuids: string[]; actions: ManifestAction[] }[] {
  return readdirSync(packagesDir)
    .filter((name) => name.startsWith("iracing-plugin-"))
    .map((pkg) => {
      const folder = readdirSync(join(packagesDir, pkg)).find((entry) =>
        existsSync(join(packagesDir, pkg, entry, "manifest.json")),
      );

      if (folder === undefined) throw new Error(`${pkg} has no plugin folder with a manifest.json`);

      const manifest = JSON.parse(readFileSync(join(packagesDir, pkg, folder, "manifest.json"), "utf-8")) as {
        Actions: ManifestAction[];
      };

      return { pkg, uuids: manifest.Actions.map((action) => action.UUID).sort(), actions: manifest.Actions };
    });
}

describe("the registered actions match every manifest (#1349)", () => {
  const manifests = pluginManifests();

  it("finds the three plugins, and has an extras entry for each", () => {
    expect(manifests.map((m) => m.pkg).sort()).toEqual(Object.keys(HOST_EXTRAS).sort());
  });

  it.each(manifests)("$pkg registers exactly what its manifest declares", ({ pkg, uuids }) => {
    expect([...SHARED_ACTIONS, ...HOST_EXTRAS[pkg]].map((action) => action.uuid).sort()).toEqual(uuids);
  });

  it("registers no UUID twice", () => {
    const all = [...SHARED_ACTIONS, ...STREAM_DECK_ACTIONS].map((action) => action.uuid);

    expect(new Set(all).size).toBe(all.length);
  });

  it("keeps Switch Profile Stream Deck-only (#736)", () => {
    expect(SHARED_ACTIONS.map((a) => a.uuid)).not.toContain(SWITCH_PROFILE_UUID);
    expect(STREAM_DECK_ACTIONS.map((a) => a.uuid)).toEqual([SWITCH_PROFILE_UUID]);
  });

  // The scope above is only a name: this holds what each UUID builds (#1806).
  // Camera Controls' behaviour tests then run once, on the one class both
  // UUIDs construct, rather than once per UUID.
  it.each([CAMERA_CONTROLS_UUID, "com.iracedeck.sd.core.camera-cycle"])("registers %s to Camera Controls", (uuid) => {
    const registration = SHARED_ACTIONS.find((action) => action.uuid === uuid);
    const instance = registration?.create(silentLogger);

    try {
      expect(instance).toBeInstanceOf(CameraControls);
    } finally {
      if (instance instanceof CameraControls) instance._dispose();
    }
  });

  it("keeps the logger scope every action always used", () => {
    expect(SHARED_ACTIONS).toHaveLength(SHARED_SCOPES.length);
    expect(Object.fromEntries(SHARED_ACTIONS.map((a) => [a.uuid, a.scope]))).toEqual(Object.fromEntries(SHARED_SCOPES));
    expect(STREAM_DECK_ACTIONS.map((a) => [a.uuid, a.scope])).toEqual(STREAM_DECK_SCOPES);
  });
});

/**
 * The deprecation registry's UUIDs and names (#1813). The registry lives in
 * `@iracedeck/app-constants` and writes UUIDs and the replacement's name out
 * by hand, since that package imports nothing; the banner shows `actionName`
 * as the name the deck software lists. Only this package sees the registration
 * list, so these checks live here; the schema and PI-template checks are
 * `iracing-actions`' `actions/deprecations.test.ts`.
 */
describe("the deprecation registry names registered actions (#1813)", () => {
  const manifests = pluginManifests();
  const registered = new Set([...SHARED_ACTIONS, ...STREAM_DECK_ACTIONS].map((action) => action.uuid));

  /** Every registry UUID that is not registered. */
  function unregistered(rules: readonly Deprecation[]): string[] {
    return rules
      .flatMap((rule) => [...rule.actionUuids, rule.replacement.actionUuid].map((uuid) => [rule.id, uuid] as const))
      .filter(([, uuid]) => !registered.has(uuid))
      .map(([id, uuid]) => `${id}: ${uuid}`);
  }

  /** Every manifest whose `Name` for the replacement UUID is not `replacement.actionName`. */
  function nameMismatches(rule: Deprecation): string[] {
    return manifests.flatMap(({ pkg, actions }) => {
      const action = actions.find((a) => a.UUID === rule.replacement.actionUuid);

      if (action === undefined) return [`${rule.id}: ${pkg} has no ${rule.replacement.actionUuid}`];

      return action.Name === rule.replacement.actionName
        ? []
        : [
            `${rule.id}: ${pkg} names ${rule.replacement.actionUuid} "${action.Name}", not "${rule.replacement.actionName}"`,
          ];
    });
  }

  /**
   * A setting rule's surface is one its actions offer in the Stream Deck
   * manifest: a key rule on a Keypad action, a dial rule on an Encoder one.
   * A rule on a surface the action never appears on could never be seen.
   */
  function surfaceMismatches(rule: Deprecation): string[] {
    const setting = rule.setting;

    if (setting === undefined) return [];

    const streamDeck = manifests.find((m) => m.pkg === "iracing-plugin-stream-deck");
    const controller = setting.surface === "key" ? "Keypad" : "Encoder";

    return rule.actionUuids.flatMap((uuid) => {
      const controllers = streamDeck?.actions.find((a) => a.UUID === uuid)?.Controllers ?? ["Keypad"];

      return controllers.includes(controller) ? [] : [`${rule.id}: ${uuid} has no ${controller} controller`];
    });
  }

  const named = DEPRECATIONS.map((rule) => [rule.id, rule] as const);

  it("reads a registry with entries", () => {
    expect(DEPRECATIONS.length).toBeGreaterThan(0);
  });

  it("registers every deprecated and every replacement action UUID", () => {
    expect(unregistered(DEPRECATIONS)).toEqual([]);
  });

  it.each(named)("%s names its replacement as all three manifests do", (_id, rule) => {
    expect(nameMismatches(rule)).toEqual([]);
  });

  it.each(named)("%s is on a surface its actions offer", (_id, rule) => {
    expect(surfaceMismatches(rule)).toEqual([]);
  });

  describe("planted bad entries are reported", () => {
    const base = DEPRECATIONS[0];

    it("an unregistered deprecated UUID and an unregistered replacement UUID", () => {
      const rule: Deprecation = {
        ...base,
        id: "planted",
        actionUuids: ["com.iracedeck.sd.core.no-such-action"],
        replacement: { ...base.replacement, actionUuid: "com.iracedeck.sd.core.no-such-replacement" },
      };

      expect(unregistered([rule])).toEqual([
        "planted: com.iracedeck.sd.core.no-such-action",
        "planted: com.iracedeck.sd.core.no-such-replacement",
      ]);
    });

    it("a replacement name that is not the manifests' Name, once per manifest", () => {
      const rule: Deprecation = {
        ...base,
        id: "planted",
        replacement: { ...base.replacement, actionUuid: "com.iracedeck.sd.core.replay-control", actionName: "Replay" },
      };

      expect(nameMismatches(rule)).toHaveLength(manifests.length);
      expect(nameMismatches(rule)[0]).toMatch(
        /names com\.iracedeck\.sd\.core\.replay-control "Replay Control", not "Replay"$/,
      );
    });

    it("a dial rule on a Keypad-only action", () => {
      const rule: Deprecation = {
        id: "planted",
        actionUuids: ["com.iracedeck.sd.core.replay-transport"],
        deprecatedIn: "3.10.0",
        setting: { surface: "dial", paths: ["transport"], unsetValue: "play", values: ["stop"] },
        replacement: { actionUuid: "com.iracedeck.sd.core.replay-control", actionName: "Replay Control" },
      };

      expect(surfaceMismatches(rule)).toEqual([
        "planted: com.iracedeck.sd.core.replay-transport has no Encoder controller",
      ]);
    });
  });
});

describe("usage data descriptors (#1814)", () => {
  // Mirabox and Ulanzi register the shared list; Stream Deck the shared list
  // and its extension's extras. Together, every registration of all three hosts.
  const ALL = [...SHARED_ACTIONS, ...STREAM_DECK_ACTIONS];
  const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

  it("derives a unique kebab-case key from every registration's UUID, the legacy camera-cycle among them", () => {
    const keys = ALL.map((action) => usageKeyOf(action.uuid));

    expect(keys).toHaveLength(ALL.length);
    expect(new Set(keys).size).toBe(keys.length);

    for (const key of keys) {
      expect(key, key).toMatch(KEBAB);
      expect(SlugSchema.safeParse(key).success, key).toBe(true);
    }

    expect(keys).toContain("camera-cycle");
    expect(keys).toContain("camera-focus");
  });

  it("carries, on each registration, the catalog's descriptor for its derived key", () => {
    for (const action of ALL) {
      const key = usageKeyOf(action.uuid);

      expect(isUsageCatalogKey(key), key).toBe(true);
      expect(action.usage, key).toBe(USAGE_CATALOG[key as keyof typeof USAGE_CATALOG]);
    }
  });

  it("registers every action the catalog describes", () => {
    const registered = new Set(ALL.map((action) => usageKeyOf(action.uuid)));

    expect(Object.keys(USAGE_CATALOG).filter((key) => !registered.has(key))).toEqual([]);
  });
});
