import { beforeAll, describe, expect, it } from "vitest";

import { AiSpotterControls } from "./ai-spotter-controls/ai-spotter-controls.js";
import { AudioControls } from "./audio-controls/audio-controls.js";
import { BlackBoxSelector } from "./black-box-selector/black-box-selector.js";
import { CameraControls } from "./camera-controls/camera-controls.js";
import { CameraEditorAdjustments } from "./camera-editor-adjustments/camera-editor-adjustments.js";
import { CameraEditorControls } from "./camera-editor-controls/camera-editor-controls.js";
import { CarControl } from "./car-control/car-control.js";
import { Chat } from "./chat/chat.js";
import { CockpitMisc } from "./cockpit-misc/cockpit-misc.js";
import { ForceFeedback } from "./force-feedback/force-feedback.js";
import { FuelService } from "./fuel-service/fuel-service.js";
import { LookDirection } from "./look-direction/look-direction.js";
import { MediaCapture } from "./media-capture/media-capture.js";
import { PitCrew } from "./pit-crew/pit-crew.js";
import { PitQuickActions } from "./pit-quick-actions/pit-quick-actions.js";
import { RaceAdmin } from "./race-admin/race-admin.js";
import { ReplayControl } from "./replay-control/replay-control.js";
import { ReplayMarkers } from "./replay-markers/replay-markers.js";
import { SessionInfo } from "./session-info/session-info.js";
import { SetupAero } from "./setup-aero/setup-aero.js";
import { SetupBrakes } from "./setup-brakes/setup-brakes.js";
import { SetupChassis } from "./setup-chassis/setup-chassis.js";
import { SetupEngine } from "./setup-engine/setup-engine.js";
import { SetupFuel } from "./setup-fuel/setup-fuel.js";
import { SetupHybrid } from "./setup-hybrid/setup-hybrid.js";
import { SetupTraction } from "./setup-traction/setup-traction.js";
import { SplitsDeltaCycle } from "./splits-delta-cycle/splits-delta-cycle.js";
import { SwitchProfile } from "./switch-profile/switch-profile.js";
import { TelemetryControl } from "./telemetry-control/telemetry-control.js";
import { TelemetryDisplay } from "./telemetry-display/telemetry-display.js";
import { TireService } from "./tire-service/tire-service.js";
import { ToggleUiElements } from "./toggle-ui-elements/toggle-ui-elements.js";
import { ViewAdjustment } from "./view-adjustment/view-adjustment.js";

/**
 * #1863: one invalid stored field must not reset a key's other settings, its
 * Mode first of all. Every action's settings read goes through its own
 * `parseSettings` (migrations included), so each row drives that method.
 */

type Parse = (raw: unknown) => object;
type Field = readonly [key: string, value: unknown];

interface Row {
  action: string;
  /** Builds one instance and returns its real settings read. */
  make: () => Parse;
  /** The Mode (or, with none, the field that decides what the key does) and a non-default value. */
  mode: Field;
  /** A sibling with a non-default valid value. */
  other: Field;
  /** A field and a value the current schema rejects. */
  bad: Field;
}

// Used where an action has no own field that fits: `windowFocus` as the
// sibling when the action's only failing own field is the bad one, and
// `flagsOverlay` (a boolean-or-string union) as the bad field when every own
// field but the Mode has a `.catch` or there is none.
const FOCUS: Field = ["windowFocus", "focus"];
const BAD_FLAGS: Field = ["flagsOverlay", 42];

const setup = (make: () => Parse, mode: string): Omit<Row, "action"> => ({
  make,
  mode: ["setting", mode],
  other: ["direction", "decrease"],
  bad: ["dualPressEnabled", 42],
});

const rows: Row[] = [
  {
    action: "ai-spotter-controls",
    make: () => {
      const a = new AiSpotterControls();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["control", "weather-report"],
    other: ["keyStyle", "edge-chevrons"],
    bad: BAD_FLAGS, // every own field has a .catch
  },
  {
    action: "audio-controls",
    make: () => {
      const a = new AudioControls();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["category", "voice-chat"],
    other: ["action", "volume-down"],
    bad: ["dial", 5], // the dial object has per-field catches, none of its own
  },
  {
    action: "black-box-selector",
    make: () => {
      const a = new BlackBoxSelector();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "next"],
    other: ["blackBox", "fuel"],
    bad: ["control", "bogus"],
  },
  {
    action: "camera-controls",
    make: () => {
      const a = new CameraControls();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["target", "cycle-camera"],
    other: ["direction", "previous"],
    bad: ["cameraState", -1],
  },
  {
    action: "camera-editor-adjustments",
    make: () => {
      const a = new CameraEditorAdjustments();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["adjustment", "longitude"],
    other: FOCUS,
    bad: ["direction", "sideways"],
  },
  {
    action: "camera-editor-controls",
    make: () => {
      const a = new CameraEditorControls();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["control", "key-10x-toggle"],
    other: FOCUS,
    bad: BAD_FLAGS, // the Mode is its only own field
  },
  {
    action: "car-control",
    make: () => {
      const a = new CarControl();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["control", "drs"],
    other: ["autoHold", true],
    bad: ["autoHoldStates", ["bogus"]],
  },
  {
    action: "chat",
    make: () => {
      const a = new Chat();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "macro"],
    other: ["macroNumber", 4],
    bad: ["fontSize", 2],
  },
  {
    action: "cockpit-misc",
    make: () => {
      const a = new CockpitMisc();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["control", "dash-page-1"],
    other: FOCUS,
    bad: ["direction", "sideways"],
  },
  {
    action: "force-feedback",
    make: () => {
      const a = new ForceFeedback();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "wheel-lfe"],
    other: FOCUS,
    bad: ["direction", "sideways"],
  },
  {
    action: "fuel-service",
    make: () => {
      const a = new FuelService();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "add-fuel"],
    other: ["unit", "g"],
    bad: ["amount", -5],
  },
  {
    action: "look-direction",
    make: () => {
      const a = new LookDirection();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["direction", "look-up"],
    other: FOCUS,
    bad: BAD_FLAGS, // the Mode is its only own field
  },
  {
    action: "media-capture",
    make: () => {
      const a = new MediaCapture();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "take-screenshot"],
    other: FOCUS,
    bad: BAD_FLAGS, // the Mode is its only own field
  },
  {
    action: "pit-crew",
    make: () => {
      // The shared read its five handlers are to use does not exist yet (#1863),
      // so the cast keeps this row compiling until it does.
      const a = new PitCrew() as unknown as { parseSettings(raw: unknown): object };

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "radar"],
    other: ["cornerNamesTap", "both"],
    bad: ["direction", "sideways"],
  },
  {
    action: "pit-quick-actions",
    make: () => {
      const a = new PitQuickActions();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "windshield-tearoff"],
    other: FOCUS,
    bad: BAD_FLAGS, // the Mode is its only own field
  },
  {
    action: "race-admin",
    make: () => {
      const a = new RaceAdmin();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "black-flag"],
    other: ["driverTarget", "specific"],
    bad: ["penaltyType", "bogus"],
  },
  {
    action: "replay-control",
    make: () => {
      const a = new ReplayControl();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "stop"],
    other: ["speed", "4"],
    bad: ["stepRate", 2.5],
  },
  {
    action: "replay-markers",
    make: () => {
      const a = new ReplayMarkers();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "delete"],
    other: ["secondsBack", 12],
    bad: BAD_FLAGS, // every own field has a .catch
  },
  {
    action: "session-info",
    make: () => {
      const a = new SessionInfo();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "fuel"],
    other: ["fuelFormat", "percentage"],
    bad: ["positionType", "bogus"],
  },
  {
    action: "setup-aero",
    ...setup(() => {
      const a = new SetupAero();

      return (raw) => a["parseSettings"](raw);
    }, "rear-wing"),
  },
  {
    action: "setup-brakes",
    ...setup(() => {
      const a = new SetupBrakes();

      return (raw) => a["parseSettings"](raw);
    }, "abs-adjust"),
  },
  {
    action: "setup-chassis",
    ...setup(() => {
      const a = new SetupChassis();

      return (raw) => a["parseSettings"](raw);
    }, "front-arb"),
  },
  {
    action: "setup-engine",
    ...setup(() => {
      const a = new SetupEngine();

      return (raw) => a["parseSettings"](raw);
    }, "boost-level"),
  },
  {
    action: "setup-fuel",
    ...setup(() => {
      const a = new SetupFuel();

      return (raw) => a["parseSettings"](raw);
    }, "fcy-mode-toggle"),
  },
  {
    action: "setup-hybrid",
    ...setup(() => {
      const a = new SetupHybrid();

      return (raw) => a["parseSettings"](raw);
    }, "hys-boost"),
  },
  {
    action: "setup-traction",
    ...setup(() => {
      const a = new SetupTraction();

      return (raw) => a["parseSettings"](raw);
    }, "tc-slot-2"),
  },
  {
    action: "splits-delta-cycle",
    make: () => {
      const a = new SplitsDeltaCycle();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "toggle-ref-car"],
    other: FOCUS,
    bad: ["direction", "sideways"],
  },
  {
    action: "switch-profile",
    make: () => {
      const a = new SwitchProfile();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["profile", "my-profile"], // no Mode: the profile is what the key does
    other: ["hostProfile", "host-profile"],
    bad: ["_deviceProfiles", 5],
  },
  {
    action: "telemetry-control",
    make: () => {
      const a = new TelemetryControl();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "mark-event"],
    other: FOCUS,
    bad: ["outputDir", 5], // its only other own field, of the wrong type
  },
  {
    action: "telemetry-display",
    make: () => {
      const a = new TelemetryDisplay();

      return (raw) => a["keyView"].readSettings(raw, "context") as Record<string, unknown>;
    },
    mode: ["template", "{{self.car_number}}"], // no Mode: the template is what the key shows
    other: ["title", "HELLO"],
    bad: ["fontSize", "abc"],
  },
  {
    action: "tire-service",
    make: () => {
      const a = new TireService();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["mode", "clear-tires"],
    other: ["toggleMode", "toggle"],
    bad: ["tires", ["xx"]],
  },
  {
    action: "toggle-ui-elements",
    make: () => {
      const a = new ToggleUiElements();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["element", "radio-display"],
    other: FOCUS,
    bad: BAD_FLAGS, // the Mode is its only own field
  },
  {
    action: "view-adjustment",
    make: () => {
      const a = new ViewAdjustment();

      return (raw) => a["parseSettings"](raw);
    },
    mode: ["adjustment", "horizon"],
    other: FOCUS,
    bad: ["direction", "sideways"],
  },
];

const field = (settings: object, key: string): unknown => (settings as Record<string, unknown>)[key];

describe("every action keeps its valid settings past one invalid field (#1863)", () => {
  it("covers all 33 actions", () => {
    expect(new Set(rows.map((row) => row.action)).size).toBe(33);
  });

  describe.each(rows)("$action", ({ make, mode, other, bad }) => {
    let parse: Parse;

    beforeAll(() => {
      parse = make();
    });

    const [modeKey, modeValue] = mode;
    const [otherKey, otherValue] = other;
    const [badKey, badValue] = bad;
    const valid = () => ({ [modeKey]: modeValue, [otherKey]: otherValue });

    it("keeps the Mode and its sibling when one own field is invalid", () => {
      const settings = parse({ ...valid(), [badKey]: badValue });

      expect(field(settings, modeKey)).toEqual(modeValue);
      expect(field(settings, otherKey)).toEqual(otherValue);
      expect(field(settings, badKey)).toEqual(field(parse(valid()), badKey));
    });

    it("keeps the Mode, its sibling and the title text when a title override is invalid", () => {
      const settings = parse({ ...valid(), titleOverrides: { titleText: "MINE", fontSize: 3 } });

      expect(field(settings, modeKey)).toEqual(modeValue);
      expect(field(settings, otherKey)).toEqual(otherValue);
      expect(field(settings, "titleOverrides")).toMatchObject({ titleText: "MINE" });
    });

    it("reads valid settings as given", () => {
      const settings = parse(valid());

      expect(field(settings, modeKey)).toEqual(modeValue);
      expect(field(settings, otherKey)).toEqual(otherValue);
    });

    it("never mutates the settings it is given", () => {
      const raw = { ...valid(), [badKey]: badValue, titleOverrides: { titleText: "MINE", fontSize: 3 } };
      const before = structuredClone(raw);

      parse(raw);

      expect(raw).toEqual(before);
    });
  });
});
