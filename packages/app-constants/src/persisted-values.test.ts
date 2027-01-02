import { describe, expect, it } from "vitest";

import {
  CAMERA_CATALOG_KEY,
  CHANGELOG_NOTIFICATION_POLICIES,
  DEFAULT_CHANGELOG_NOTIFICATION_POLICY,
  DEFAULT_FOCUS_IRACING_MODE,
  DEFAULT_POINTER_ANCHOR_X,
  DEFAULT_POINTER_ANCHOR_Y,
  DEFAULT_POINTER_OFFSET_X,
  DEFAULT_POINTER_OFFSET_Y,
  DEFAULT_PRESS_SOUND_MODE,
  DEFAULT_REPLAY_INCIDENT_MARKER_LEVEL,
  DEFAULT_REPLAY_JUMP_PLAYBACK,
  DEFAULT_REPLAY_MARKER_VIEW,
  ENSURED_VOICE_PACK_ID,
  FOCUS_IRACING_MODES,
  PI_WARNINGS_KEY,
  POINTER_ANCHORS_X,
  POINTER_ANCHORS_Y,
  POINTER_OFFSET_LIMIT,
  PRESS_SOUND_KEY,
  PRESS_SOUND_MODES,
  PRIVACY_PANE,
  PROFILE_CAPTURE_STATUS_KEY,
  RELEASE_DOWNLOAD_BASE,
  REPLAY_INCIDENT_MARKER_LEVELS,
  REPLAY_JUMP_PLAYBACK_MODES,
  REPLAY_MARKER_VIEWS,
  SETTINGS_WINDOW_HTML,
  SETTINGS_WINDOW_OPEN_WARNING_ID,
  SETTINGS_WINDOW_SERVER_WARNING_ID,
  USAGE_DATA_ASKED_VERSION_KEY,
  USAGE_DATA_CONSENT_SCOPE_KEY,
  USAGE_DATA_ENABLED_KEY,
  USAGE_DATA_OPT_OUT_PENDING_KEY,
  VOICE_LABELS_KEY,
  VOICE_PACK_CATALOG_DEFAULT_BASE,
  VOICE_PACK_CATALOG_FILENAME,
  VOICE_PACK_DEV_BASE_URL_KEY,
  VOICE_PACK_INSTALL_PHASES,
  VOICE_PACK_OFFER_VERDICTS,
  VOICE_PACK_STATUS_KEY,
  VOICE_PACKS_KEY,
} from "./index.js";

/**
 * Every value here is a contract outside this package: a key in the user's
 * settings file, a value stored under one, a key the run-scoped enrolment
 * strips, an id a Property Inspector filters on, or a file name the build
 * writes. None may change — the literals below are written out rather than
 * derived so that a change shows up as a red test and a deliberate decision
 * (spec #1351: "No setting key, default or schema changes").
 */
describe("app-constants persisted and run-scoped values (spec #1351)", () => {
  it("keeps the run-scoped and passthrough setting keys", () => {
    expect(PI_WARNINGS_KEY).toBe("_warnings");
    expect(PROFILE_CAPTURE_STATUS_KEY).toBe("_profileCaptureStatus");
    expect(VOICE_PACKS_KEY).toBe("_voicePacks");
    expect(VOICE_LABELS_KEY).toBe("_voiceLabels");
    expect(VOICE_PACK_STATUS_KEY).toBe("_voicePackStatus");
    expect(VOICE_PACK_DEV_BASE_URL_KEY).toBe("_devBaseUrl");
    expect(CAMERA_CATALOG_KEY).toBe("_cameraCatalog");
  });

  it("keeps the usage-data keys and the Privacy pane id (issue #1814)", () => {
    expect(USAGE_DATA_ENABLED_KEY).toBe("usageDataEnabled");
    expect(USAGE_DATA_ASKED_VERSION_KEY).toBe("_usageDataAskedVersion");
    expect(USAGE_DATA_CONSENT_SCOPE_KEY).toBe("_usageDataConsentScope");
    expect(USAGE_DATA_OPT_OUT_PENDING_KEY).toBe("_usageDataOptOutPending");
    expect(PRIVACY_PANE).toBe("privacy");
  });

  it("keeps the managed voice pack's id", () => {
    expect(ENSURED_VOICE_PACK_ID).toBe("default");
  });

  it("keeps the voice-pack catalog's published location", () => {
    expect(VOICE_PACK_CATALOG_DEFAULT_BASE).toBe("https://iracedeck.com");
    expect(VOICE_PACK_CATALOG_FILENAME).toBe("voice-catalog.json");
    expect(RELEASE_DOWNLOAD_BASE).toBe("https://github.com/iracedeck/iracedeck/releases/download");
  });

  it("keeps the settings-window page name and warning ids", () => {
    expect(SETTINGS_WINDOW_HTML).toBe("settings-window.html");
    expect(SETTINGS_WINDOW_SERVER_WARNING_ID).toBe("settings-window-server");
    expect(SETTINGS_WINDOW_OPEN_WARNING_ID).toBe("settings-window-open");
  });

  it("keeps the changelog notification policies and their default", () => {
    expect(CHANGELOG_NOTIFICATION_POLICIES).toEqual(["always", "features", "monthly", "never"]);
    expect(DEFAULT_CHANGELOG_NOTIFICATION_POLICY).toBe("never");
  });

  it("keeps the Focus iRacing Window modes and their default", () => {
    expect(FOCUS_IRACING_MODES).toEqual(["always", "required", "never"]);
    expect(DEFAULT_FOCUS_IRACING_MODE).toBe("always");
  });

  it("keeps the replay jump playback modes and their default", () => {
    expect(REPLAY_JUMP_PLAYBACK_MODES).toEqual(["remember", "play", "stopped"]);
    expect(DEFAULT_REPLAY_JUMP_PLAYBACK).toBe("remember");
  });

  it("keeps the incident marker levels and their default (issue #1854)", () => {
    expect(REPLAY_INCIDENT_MARKER_LEVELS).toEqual(["off", "1x", "2x", "4x"]);
    expect(DEFAULT_REPLAY_INCIDENT_MARKER_LEVEL).toBe("off");
  });

  it("keeps the marker jump cameras and their default (issue #2023)", () => {
    expect(REPLAY_MARKER_VIEWS).toEqual(["keep", "car", "car-camera"]);
    expect(DEFAULT_REPLAY_MARKER_VIEW).toBe("keep");
  });

  it("keeps the press sound key, its modes and their default (issue #269)", () => {
    expect(PRESS_SOUND_KEY).toBe("pressSound");
    expect(PRESS_SOUND_MODES).toEqual(["none", "taps", "long-press", "both"]);
    expect(DEFAULT_PRESS_SOUND_MODE).toBe("none");
  });

  it("keeps the Mouse to Sim anchors, defaults and offset limit", () => {
    expect(POINTER_ANCHORS_X).toEqual(["left", "center", "right"]);
    expect(POINTER_ANCHORS_Y).toEqual(["top", "middle", "bottom"]);
    expect(DEFAULT_POINTER_ANCHOR_X).toBe("center");
    expect(DEFAULT_POINTER_ANCHOR_Y).toBe("top");
    expect(DEFAULT_POINTER_OFFSET_X).toBe(0);
    expect(DEFAULT_POINTER_OFFSET_Y).toBe(12.5);
    expect(POINTER_OFFSET_LIMIT).toBe(50);
  });

  it("keeps the voice-pack install phases and offer verdicts", () => {
    expect(VOICE_PACK_INSTALL_PHASES).toEqual(["downloading", "extracting", "swapping", "failed"]);
    expect(VOICE_PACK_OFFER_VERDICTS).toEqual(["install", "update", "installed", "unsupported"]);
  });
});
