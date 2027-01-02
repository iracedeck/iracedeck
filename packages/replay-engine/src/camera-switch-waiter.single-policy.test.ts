import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

import {
  type CameraScan,
  type CameraScanOptions,
  type CameraSend,
  engineCameraReaches,
  exceptionProblems,
  publicMethodsOf,
  readProductionSources,
  scanCameraSends,
  sendKey,
} from "./camera-switch-waiter.single-policy.test-support.js";

/**
 * Every camera switch an action makes goes through the engine's one
 * camera-switch waiter, `requestCameraSwitch` (#1467, Decision 3; the "One
 * camera policy" in this package's `CLAUDE.md`): a switch sent beside it
 * lands in the middle of a position jump, and a lap walk it should interrupt
 * never hears of it. This scans every production source of `iracing-actions`
 * and `deck-iracing` for each camera send — a method call on `getCommands().camera`, a tap of
 * iRacing's camera key bindings, and any use of the camera surface the scan
 * cannot follow — and fails on one that does not run only inside a callback
 * handed to the waiter (#1502). What counts as a send and as "inside" is in
 * the scanner's header, `camera-switch-waiter.single-policy.test-support.ts`.
 * Every camera key tap it resolves must also call `noteCameraKeyTap` with
 * its key before it on every path (#1656, {@link TAP_NOTE}).
 *
 * The engine's own camera moves are not the waiter's: the two lap presses
 * make theirs through the injected `camera()` while they hold the cursor. The
 * last block pins that list, so a third engine module reaching the camera
 * fails here too.
 */

const ENGINE_ROOT = import.meta.dirname;
const ACTIONS_ROOT = join(import.meta.dirname, "..", "..", "iracing-actions", "src");
/** iRacing's side of the deck, whose commander sends the camera intents and which holds the car picks (#2141). */
const DECK_IRACING_ROOT = join(import.meta.dirname, "..", "..", "deck-iracing", "src");
/** How `iracing-actions` imports the car picks. */
const CAR_PICKS_IMPORT = '"@iracedeck/deck-iracing/car-picks"';
const CAMERA_COMMAND = join(import.meta.dirname, "..", "..", "iracing-sdk", "src", "commands", "CameraCommand.ts");
/** The config `iracing-actions` compiles with: the scan reads the sources against its lib. */
const ACTIONS_TSCONFIG = join(import.meta.dirname, "..", "..", "iracing-actions", "tsconfig.json");

/**
 * The SDK camera methods that are not a switch, each with why. Every other
 * public method of `CameraCommand` counts as one, so a method the SDK adds is
 * a switch until it is named here. An entry the SDK does not have fails.
 */
const STATE_METHODS: Readonly<Record<string, string>> = {
  setState:
    "Flags on the camera (UI hidden and so on), not a target: Camera Controls' Set Camera State sends it at once, never through the waiter (CLAUDE.md, One camera policy).",
  hideUI: "Sets the camera's UI-hidden flag through setState (Toggle UI Elements): flags, not a switch.",
  showUI: "Clears the camera's UI-hidden flag through setState (Toggle UI Elements): flags, not a switch.",
  focusModeInEffect:
    "Reads the director focus the SDK recorded from the plugin's last switch (#1656; Auto Group reads it at its send): sends nothing.",
  noteCarKeyTapped:
    "Clears that record when a Next / Previous Car key is tapped (#1656, deck-iracing's car-picks/car-cycle-focus.ts): sends nothing; the tap beside it is the switch.",
};

/**
 * The calls that send a key binding: a camera key sent through one is a camera switch. The scan reads the key from
 * the first argument, which is `tapBinding`'s; `holdBinding`'s is its second, so a held camera key is not seen (#1893).
 */
const KEY_SENDERS = ["tapBinding", "holdBinding"];

/**
 * The names iRacing's camera key bindings are reached by: Next / Previous Car
 * (`car-cycle-bindings.ts` in `deck-iracing`). Each must be exported by one of
 * the scanned files, so a rename cannot leave the keystroke scan blind. Next /
 * Previous Sub Camera has none since #2146: only its two intents name it, and
 * `deck-iracing`'s `camera-senders.test.ts` holds every camera command a
 * binding carries out to a guard of its own.
 */
const CAMERA_KEYS = ["CAR_CYCLE_BINDING_KEYS", "CAR_CYCLE_BINDING_KEY_LIST", "carCycleBindingKey"];

/** A camera key of the planted controls alone, which stands for any other than the two car keys. */
const PLANTED_KEY = "SUB_CAMERA_BINDING_KEYS";

/**
 * Camera sends in `iracing-actions` and `deck-iracing` that may go out beside
 * the waiter, by `<file>:<function>`, each with why. Set Camera State is a state
 * method above, not a switch. An entry with no reason, or one that names no
 * send the scan finds outside the waiter, fails.
 */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  "deck-iracing/car-picks/car-picks.ts:sendMarkerView":
    "The camera step of a jump to a replay marker (#2023): the replay engine calls it inside the jump, which the waiter itself waits for.",
};

/**
 * The engine modules that reach the injected camera (`engineEnv().camera()`),
 * each with why. The list in CLAUDE.md's "One sender" rule; a module missing
 * here or listed here without a reach fails.
 */
const ENGINE_CAMERA_USERS: Readonly<Record<string, string>> = {
  "fastest-lap-press.ts":
    "Jump to Fastest Lap's own camera step, inside the press that holds the cursor: onto the lap's car after the record jump lands, and back to the viewed car.",
  "replay-marker-view.ts":
    "Previous / Next Marker (#2023): onto the marker's car and camera after the jump lands, inside the jump, which holds the cursor.",
  "replay-incident-step.ts":
    "Next / Previous Incident of the driver's own car (#1641): onto that car after the jump lands, inside the jump, which holds the cursor.",
  "race-start-press.ts":
    "Jump to Race Start's walk borrows the camera for the pole car and puts it back, inside the press that holds the cursor.",
};

/**
 * What a camera key tap calls first, with the same key (#1656): iRacing's Next /
 * Previous Car bindings pick the camera's car past the SDK's `CameraCommand`,
 * so a tap must end the director focus it records, or Auto Group would keep
 * the director on after the user picked a car. Every camera key is held to it,
 * Sub Camera included, where the note is a no-op: the rule is the key, not
 * which key it happens to be.
 */
const TAP_NOTE = { name: "noteCameraKeyTap", file: "deck-iracing/car-picks/car-cycle-focus.ts" } as const;

/** The scan of the sends alone, without the tap note: what the planted send controls run. */
const SEND_OPTIONS: CameraScanOptions = {
  stateMethods: new Set(Object.keys(STATE_METHODS)),
  keySenders: new Set(KEY_SENDERS),
  cameraKeys: new Set([...CAMERA_KEYS, PLANTED_KEY]),
  libTsconfig: ACTIONS_TSCONFIG,
};

/** The real scan: the sends and the tap note. */
const OPTIONS: CameraScanOptions = { ...SEND_OPTIONS, cameraKeys: new Set(CAMERA_KEYS), tapNote: TAP_NOTE };

/** The tap note as the planted tap controls define it, in their own `note.ts`. */
const PLANTED_NOTE_OPTIONS: CameraScanOptions = { ...SEND_OPTIONS, tapNote: { name: TAP_NOTE.name, file: "note.ts" } };

/** Scans planted sources, one file per entry. */
function scanPlanted(files: Record<string, string>): readonly CameraSend[] {
  return scanCameraSends(new Map(Object.entries(files)), SEND_OPTIONS).sends;
}

/** The planted sends outside the waiter, as `<file>:<line> <detail>`. */
function outsideOf(files: Record<string, string>): string[] {
  return scanPlanted(files)
    .filter((send) => !send.inWaiter)
    .map((send) => `${send.file}:${send.line} ${send.detail}`);
}

/**
 * The production sources of both packages as one tree, those of `deck-iracing`
 * under `deck-iracing/`, so the scan follows a car pick from the action or the
 * commander that asks the waiter to the send itself.
 */
function readScannedSources(): Map<string, string> {
  const scanned = new Map<string, string>();

  for (const [file, source] of readProductionSources(ACTIONS_ROOT)) {
    const toRoot = "../".repeat(file.split("/").length - 1) || "./";

    scanned.set(file, source.replaceAll(CAR_PICKS_IMPORT, `"${toRoot}deck-iracing/car-picks/index.js"`));
  }

  for (const [file, source] of readProductionSources(DECK_IRACING_ROOT)) {
    // The accessors themselves: what the scan takes `getCommands()` by, so not scanned for a use of it.
    if (file !== "sdk-singleton.ts") scanned.set(`deck-iracing/${file}`, source);
  }

  return scanned;
}

/** The names a source exports by declaration (`export const`, `export function`). */
function exportedDeclarations(source: string): string[] {
  const file = ts.createSourceFile("x.ts", source, ts.ScriptTarget.ESNext, true);
  const names: string[] = [];

  for (const statement of file.statements) {
    const exported = (ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : []).some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    );

    if (!exported) continue;

    if (ts.isFunctionDeclaration(statement) && statement.name) names.push(statement.name.text);

    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) names.push(declaration.name.text);
      }
    }
  }

  return names;
}

const WAITER_IMPORT = `import { requestCameraSwitch } from "@iracedeck/replay-engine";\nimport { getCommands } from "@iracedeck/deck-iracing";\n`;

/**
 * The budget of the beforeAll that runs the positive controls' scans of the
 * whole of `iracing-actions`, six of them: one scan builds a TypeScript
 * program over every production source and walks it, 0.3–0.6 s alone once
 * the scans share the files the plant leaves unchanged (#1190; 2.1–2.9 s
 * each before, 2026-11-29), and several times that under a full parallel
 * `pnpm test`. Whole-tree work runs once in a hook with this bound and the
 * tests read its results (#1818, `testing.md`).
 */
const FULL_SCAN_TIMEOUT_MS = 60_000;
const OPTS = `{ by: "x", label: "X", name: "x", asked: "x", surface: "the key", stillValid: () => true }`;

describe("camera switches go through the camera-switch waiter (#1502)", () => {
  const sources = readScannedSources();
  const scan = scanCameraSends(sources, OPTIONS);
  const cameraMethods = publicMethodsOf(readFileSync(CAMERA_COMMAND, "utf8"), "CameraCommand");
  const switchMethods = cameraMethods.filter((method) => STATE_METHODS[method] === undefined);

  describe("what it scans for", () => {
    it("names only state methods the SDK's CameraCommand has, each with a reason", () => {
      expect(Object.keys(STATE_METHODS).filter((method) => !cameraMethods.includes(method))).toEqual([]);
      expect(Object.entries(STATE_METHODS).filter(([, reason]) => reason.trim() === "")).toEqual([]);
    });

    it("counts every other camera method as a switch", () => {
      // 8 switches of 11 public methods on 2026-10-31.
      expect(switchMethods).toEqual(expect.arrayContaining(["switchNum", "switchPos", "focusOnLeader", "cycleCar"]));
      expect(switchMethods.length).toBeGreaterThanOrEqual(8);
    });

    it("names camera key bindings the scanned files export", () => {
      const exported = new Set([...sources.values()].flatMap(exportedDeclarations));

      expect(CAMERA_KEYS.filter((name) => !exported.has(name))).toEqual([]);
    });

    it("scans the whole of iracing-actions, not an empty or narrowed glob", () => {
      // 137 production sources, 5 waiter calls, 3 wrappers, 23 camera sends
      // (19 commands, 4 keystrokes) and 3 state calls, on 2026-10-31; 150
      // sources, 6 waiter calls, 3 wrappers, 17 sends (14 commands, 3
      // keystrokes) and 6 state calls on 2026-11-28, once every car pick's
      // send had moved into `shared/car-picks.ts` (#1806).
      expect(scan.files.length).toBeGreaterThan(100);
      expect(scan.files).toEqual(
        expect.arrayContaining([
          "actions/camera-controls/camera-controls.ts",
          "actions/race-admin/race-admin.ts",
          "actions/replay-control/replay-control.ts",
          "deck-iracing/camera-senders.ts",
          "deck-iracing/car-picks/car-picks.ts",
        ]),
      );
      // Auto Group, the camera commander and the track-order steps (#2146).
      expect(scan.waiterCalls).toBeGreaterThanOrEqual(3);
      // The commander's alone: Replay Control's went with its dial (#2143), Camera Controls' with its commands (#2146).
      expect(scan.wrappers).toEqual(["requestSwitch(2)"]);
      expect(scan.stateCalls).toBeGreaterThanOrEqual(3);
    });

    it("finds the real sends inside the waiter: commands of every surface, and the keystrokes", () => {
      const inside = scan.sends.filter((send) => send.inWaiter);
      const commands = inside.filter((send) => send.kind === "command");
      const keystrokes = inside.filter((send) => send.kind === "keystroke");

      // 17 and 14 since 2026-11-28 (#1806): each car pick both actions made is one shared send.
      // 16 and 13 since 2026-12-25 (#1989): the Car Selector's focus press is the shared send too.
      // 15 since 2026-12-29 (#2141): Replay Control's keys tap theirs in `deck-iracing/camera-senders.ts`, below.
      // 14 since 2026-12-31 (#2143): the car picks of its dial are the commander's too, one send less.
      // 13 since #2146: Camera Controls' switches are the commander's, and its two keys the guards' (see the tap test below).
      expect(inside.length).toBeGreaterThanOrEqual(13);
      expect(commands.length).toBeGreaterThanOrEqual(12);
      expect(keystrokes.length).toBeGreaterThanOrEqual(1);
      expect(new Set(commands.map((send) => send.file))).toEqual(
        new Set([
          "actions/camera-controls/auto-group.ts",
          "deck-iracing/camera-group-switches.ts",
          "deck-iracing/car-picks/car-picks.ts",
        ]),
      );
      // Every car pick's send is a named send in `car-picks/car-picks.ts` (#1806),
      // inside the waiter through its every use, as every switch of the group is.
      expect(commands.map(sendKey)).toEqual(
        expect.arrayContaining([
          "deck-iracing/car-picks/car-picks.ts:sendCarNumber",
          "deck-iracing/car-picks/car-picks.ts:sendFocusOn",
          "deck-iracing/car-picks/car-picks.ts:sendSwitchByPosition",
          "deck-iracing/car-picks/car-picks.ts:sendSwitchByCarNumber",
          "deck-iracing/camera-group-switches.ts:switchGroup",
          "deck-iracing/camera-group-switches.ts:sendDrivingCameraStep",
        ]),
      );
      // The dials' Track Order turn, which the commander taps (#2143).
      expect(keystrokes.map(sendKey)).toContain("deck-iracing/camera-senders.ts:tapCarStep");
    });

    it("names where each real keystroke's key became a camera key, starting at a camera key binding (#1846)", () => {
      const keystrokes = scan.sends.filter((send) => send.kind === "keystroke");

      // The known site by name, so one the scanner stopped seeing cannot hide behind a new one.
      expect(keystrokes.map(sendKey)).toContain("deck-iracing/camera-senders.ts:tapCarStep");
      expect(keystrokes.filter((send) => !/^camera key \w+ \([^)]+:\d+\)/.test(send.source ?? ""))).toEqual([]);
    });

    it("sees only SDK camera methods in the commands it finds", () => {
      const commands = scan.sends.filter((send) => send.kind === "command").map((send) => send.detail);

      expect(commands.filter((method) => !switchMethods.includes(method))).toEqual([]);
    });
  });

  it("every camera send in iracing-actions goes through requestCameraSwitch", () => {
    expect(exceptionProblems(EXCEPTIONS, scan.sends)).toEqual([]);
  });

  it("nothing it scans names the marker jump's send beside its definition and its export: only the replay engine may send it", () => {
    const named = [...sources].flatMap(([file, text]) => (text.match(/\bsendMarkerView\b/g) ?? []).map(() => file));

    expect(named.sort()).toEqual(["deck-iracing/car-picks/car-picks.ts", "deck-iracing/car-picks/index.ts"]);
  });

  describe("positive controls: planted sources through the same scanner", () => {
    it("reports a bare switch outside a waiter callback, and not the same switch inside one", () => {
      const bare = `${WAITER_IMPORT}export function onKeyDown(): void {\n  getCommands().camera.switchNum(12, 0, 0);\n}\n`;
      const inside = `${WAITER_IMPORT}export function onKeyDown(): void {\n  void requestCameraSwitch(() => getCommands().camera.switchNum(12, 0, 0), ${OPTS});\n}\n`;

      expect(outsideOf({ "bare.ts": bare })).toEqual(["bare.ts:4 switchNum"]);
      expect(outsideOf({ "inside.ts": inside })).toEqual([]);
      expect(scanPlanted({ "inside.ts": inside })).toMatchObject([
        { kind: "command", detail: "switchNum", inWaiter: true },
      ]);
    });

    it("reports every way to reach the camera: bound commands, destructured, aliased, through the SDK", () => {
      const planted = [
        "export function a(): void {\n  const c = getCommands();\n  c.camera.switchPos(1, 0, 0);\n}",
        "export function b(): void {\n  const { camera } = getCommands();\n  camera.cycleCar(3, 1);\n}",
        "export function c(): void {\n  const cam = getCommands().camera;\n  cam?.focusOnLeader(0, 0);\n}",
        "export function d(): void {\n  getSDK().commands.camera.switchNum(1, 0, 0);\n}",
        "export function e(): void {\n  const { commands: { camera: cam } } = getSDK();\n  cam.switchNum(1, 0, 0);\n}",
      ].join("\n");

      expect(outsideOf({ "forms.ts": `${WAITER_IMPORT}${planted}\n` })).toEqual([
        "forms.ts:5 switchPos",
        "forms.ts:9 cycleCar",
        "forms.ts:13 focusOnLeader",
        "forms.ts:16 switchNum",
        "forms.ts:20 switchNum",
      ]);
    });

    it("reaches the camera through a namespace import, or getCommands / getSDK called on any object", () => {
      const imports = `import { requestCameraSwitch } from "@iracedeck/replay-engine";\nimport * as di from "@iracedeck/deck-iracing";\n`;
      const planted =
        `${imports}export function a(): void {\n  di.getCommands().camera.switchNum(1, 0, 0);\n}\n` +
        `export function b(): void {\n  di.getSDK().commands.camera.switchPos(1, 0, 0);\n}\n` +
        `export function c(): void {\n  const { camera } = di.getCommands();\n  camera.cycleCar(3, 1);\n}\n` +
        `export function d(): void {\n  void requestCameraSwitch(() => di.getCommands().camera.switchNum(2, 0, 0), ${OPTS});\n}\n` +
        `export function e(host: { getCommands(): any }): void {\n  host.getCommands().camera.focusOnLeader(0, 0);\n}\n`;
      const sends = scanPlanted({ "ns.ts": planted });

      expect(sends.filter((send) => !send.inWaiter).map((send) => `${send.line} ${send.detail}`)).toEqual([
        "4 switchNum",
        "7 switchPos",
        "11 cycleCar",
        "17 focusOnLeader",
      ]);
      expect(sends.filter((send) => send.inWaiter).map((send) => `${send.line} ${send.detail}`)).toEqual([
        "14 switchNum",
      ]);
    });

    it("follows a switch into a named method and a wrapper, and reports it once a caller outside the waiter appears", () => {
      const action = (extra: string): string =>
        `${WAITER_IMPORT}export class Action {\n` +
        `  private requestSwitch(name: string, send: () => unknown): void {\n` +
        `    void requestCameraSwitch(send, ${OPTS});\n` +
        `  }\n` +
        `  onKeyDown(): void {\n` +
        `    this.requestSwitch("x", () => this.sendSwitch());\n` +
        `  }\n` +
        `  private sendSwitch(): void {\n` +
        `    getCommands().camera.switchNum(7, 0, 0);\n` +
        `  }\n${extra}}\n`;

      expect(outsideOf({ "action.ts": action("") })).toEqual([]);
      expect(scanCameraSends(new Map([["action.ts", action("")]]), SEND_OPTIONS).wrappers).toEqual([
        "requestSwitch(1)",
      ]);

      const leaked = scanPlanted({ "action.ts": action(`  onDialDown(): void {\n    this.sendSwitch();\n  }\n`) });

      expect(leaked.filter((send) => !send.inWaiter)).toMatchObject([
        { line: 11, detail: "switchNum", context: "sendSwitch", why: expect.stringContaining("action.ts:14") },
      ]);
    });

    it("reports a switch in a function used only from itself or a cycle nothing in the waiter reaches", () => {
      const recursive = `${WAITER_IMPORT}export function retry(): void {
  getCommands().camera.switchNum(1, 0, 0);
  retry();
}
`;
      const hook =
        `${WAITER_IMPORT}class Base {
  onWillAppear(): void {}
}
` +
        `export class Action extends Base {
  override onWillAppear(): void {
    super.onWillAppear();
    this.updateDisplay();
  }
` +
        `  private updateDisplay(): void {
    getCommands().camera.switchNum(2, 0, 0);
  }
}
`;
      const cycle =
        `${WAITER_IMPORT}function ping(): void {
  getCommands().camera.switchNum(3, 0, 0);
  pong();
}
` +
        `function pong(): void {
  ping();
}
`;

      expect(outsideOf({ "recursive.ts": recursive })).toEqual(["recursive.ts:4 switchNum"]);
      expect(outsideOf({ "hook.ts": hook })).toEqual(["hook.ts:12 switchNum"]);
      expect(outsideOf({ "cycle.ts": cycle })).toEqual(["cycle.ts:4 switchNum"]);
      // The same cycle entered from a waiter callback is inside.
      expect(
        outsideOf({
          "cycle.ts": `${cycle}export function press(): void {
  void requestCameraSwitch(() => ping(), ${OPTS});
}
`,
        }),
      ).toEqual([]);
    });

    it("follows a switch handed through an io object's property, as the dial's Car # mode does", () => {
      const host = `${WAITER_IMPORT}export const io = {\n  switchToCar: (n: number) => getCommands().camera.switchNum(n, 0, 0),\n};\n`;
      const mode = (extra: string): string =>
        `${WAITER_IMPORT}function step(io: { switchToCar(n: number): boolean }): void {\n` +
        `  void requestCameraSwitch(() => switchTo(io, 4), ${OPTS});\n` +
        `}\n` +
        `function switchTo(io: { switchToCar(n: number): boolean }, n: number): void {\n` +
        `  io.switchToCar(n);\n` +
        `}\n${extra}`;
      const direct =
        "export function direct(io: { switchToCar(n: number): boolean }): void {\n  io.switchToCar(1);\n}\n";

      expect(outsideOf({ "host.ts": host, "mode.ts": mode("") })).toEqual([]);
      expect(outsideOf({ "host.ts": host, "mode.ts": mode(direct) })).toEqual(["host.ts:4 switchNum"]);
    });

    it("counts an exported function's imports in other files as its uses", () => {
      const helper = `${WAITER_IMPORT}export function focusCar(n: number): void {\n  getCommands().camera.switchNum(n, 0, 0);\n}\n`;
      const viaWaiter = `${WAITER_IMPORT}import { focusCar } from "./helper.js";\nexport function press(): void {\n  void requestCameraSwitch(() => focusCar(2), ${OPTS});\n}\n`;
      const direct = `import { focusCar } from "./helper.js";\nexport function press(): void {\n  focusCar(2);\n}\n`;

      expect(outsideOf({ "helper.ts": helper, "press.ts": viaWaiter })).toEqual([]);
      expect(outsideOf({ "helper.ts": helper, "press.ts": viaWaiter, "other.ts": direct })).toEqual([
        "helper.ts:4 switchNum",
      ]);
    });

    it("reports a camera key tapped outside the waiter, directly, through a const or through a parameter", () => {
      const keys = `export const CAR_CYCLE_BINDING_KEYS = { next: "replayControlNextCar", previous: "replayControlPrevCar" } as const;\n`;
      const action =
        `${WAITER_IMPORT}import { CAR_CYCLE_BINDING_KEYS } from "./keys.js";\n` +
        `export class Action {\n` +
        `  inside(): void {\n` +
        `    void requestCameraSwitch(() => this.tapBinding(CAR_CYCLE_BINDING_KEYS.next), ${OPTS});\n` +
        `  }\n` +
        `  direct(): void {\n` +
        `    this.tapBinding(CAR_CYCLE_BINDING_KEYS.previous);\n` +
        `  }\n` +
        `  viaConst(direction: "next" | "previous"): void {\n` +
        `    const key = CAR_CYCLE_BINDING_KEYS[direction];\n` +
        `    void this.tapBinding(key);\n` +
        `  }\n` +
        `  cycle(): void {\n` +
        `    this.tapCycle(CAR_CYCLE_BINDING_KEYS.next);\n` +
        `  }\n` +
        `  private tapCycle(settingKey: string): void {\n` +
        `    void this.tapBinding(settingKey);\n` +
        `  }\n` +
        `  other(): void {\n` +
        `    void this.tapBinding("blackBoxNext");\n` +
        `  }\n` +
        `  tapBinding(key: string): Promise<void> {\n` +
        `    return this.keyboard.tapBinding(key);\n` +
        `  }\n` +
        `}\n`;
      const sends = scanPlanted({ "keys.ts": keys, "action.ts": action });

      expect(sends.filter((send) => send.kind === "keystroke").map((send) => `${send.line} ${send.inWaiter}`)).toEqual([
        "6 true",
        "9 false",
        "13 false",
        "19 false",
      ]);
    });

    it("reports a camera key tapped on deck-core's dispatcher outside the waiter, and takes no scanned `tap` for it", () => {
      const planted = (from: string): string =>
        `${WAITER_IMPORT}import { getBindingDispatcher } from "${from}";\n` +
        `import { CAR_CYCLE_BINDING_KEYS } from "./keys.js";\n` +
        `export function inside(): void {\n` +
        `  void requestCameraSwitch(() => getBindingDispatcher().tap(CAR_CYCLE_BINDING_KEYS.next), ${OPTS});\n` +
        `}\n` +
        `export function outside(): void {\n` +
        `  void getBindingDispatcher().tap(CAR_CYCLE_BINDING_KEYS.next);\n` +
        `}\n`;
      const keys = `export const CAR_CYCLE_BINDING_KEYS = { next: "replayControlNextCar" } as const;\n`;
      // An action's helper of the same name, which taps an ordinary key.
      const other = `export class Other {\n  deps = { tap: (key: string) => this.tapBinding(key) };\n}\n`;
      const keystrokes = (from: string): string[] =>
        scanPlanted({ "keys.ts": keys, "a.ts": planted(from), "other.ts": other })
          .filter((send) => send.kind === "keystroke")
          .map((send) => `${send.file}:${send.line} ${send.inWaiter}`);

      expect(keystrokes("@iracedeck/deck-core")).toEqual(["a.ts:6 true", "a.ts:9 false"]);
      // A dispatcher from anywhere else is not deck-core's: its `tap` may be any scanned one.
      expect(keystrokes("./dispatcher.js")).toEqual(["other.ts:2 false"]);
    });

    it("reports a camera surface that escapes, even inside a waiter callback", () => {
      const escapes =
        `${WAITER_IMPORT}export function a(register: (x: unknown) => void): void {\n` +
        `  register(getCommands().camera);\n` +
        `}\n` +
        `export function b(): unknown {\n` +
        `  return getCommands();\n` +
        `}\n` +
        `export function c(): void {\n` +
        `  void requestCameraSwitch(() => {\n` +
        `    const { switchNum } = getCommands().camera;\n` +
        `    switchNum(1, 0, 0);\n` +
        `  }, ${OPTS});\n` +
        `}\n` +
        `export function d(later: (f: unknown) => void): void {\n` +
        `  later(getCommands().camera.switchNum);\n` +
        `}\n`;

      expect(
        scanPlanted({ "escapes.ts": escapes })
          .filter((send) => send.kind === "escape")
          .map((send) => send.line),
      ).toEqual([4, 7, 11, 16]);
    });

    it("ignores comments, strings, state methods and other commands", () => {
      const quiet =
        `${WAITER_IMPORT}// getCommands().camera.switchNum(1, 0, 0);\n` +
        `/** Calls \`getCommands().camera.switchPos\`. */\n` +
        `export function a(): string {\n` +
        `  getCommands().camera.setState(4);\n` +
        `  getCommands().camera.hideUI(0);\n` +
        `  getCommands().pit.fuel(10);\n` +
        `  const settings = { camera: { switchNum: () => 1 } };\n` +
        `  settings.camera.switchNum();\n` +
        `  return "getCommands().camera.switchNum(1, 0, 0)";\n` +
        `}\n`;

      expect(scanPlanted({ "quiet.ts": quiet })).toEqual([]);
    });

    it("recognises the waiter under an import alias", () => {
      const aliased = `import { requestCameraSwitch as whenQuiet } from "@iracedeck/replay-engine";\nexport function a(): void {\n  void whenQuiet(() => getCommands().camera.switchNum(1, 0, 0), {});\n}\n`;

      expect(outsideOf({ "aliased.ts": aliased })).toEqual([]);
      expect(scanPlanted({ "aliased.ts": aliased })).toHaveLength(1);
    });

    it("recognises the waiter through a namespace import of the engine", () => {
      const namespaced = `import * as engine from "@iracedeck/replay-engine";\nimport { getCommands } from "@iracedeck/deck-iracing";\nexport function a(): void {\n  void engine.requestCameraSwitch(() => getCommands().camera.switchNum(1, 0, 0), {});\n}\n`;

      expect(outsideOf({ "namespaced.ts": namespaced })).toEqual([]);
      expect(scanCameraSends(new Map([["namespaced.ts", namespaced]]), SEND_OPTIONS).waiterCalls).toBe(1);
    });

    it("takes no call for the waiter that is not the engine's requestCameraSwitch", () => {
      const commands = `import { getCommands } from "@iracedeck/deck-iracing";\n`;
      // A local function of the same name, which runs its callback at once.
      const local =
        `${commands}function requestCameraSwitch(send: () => unknown): void {\n  send();\n}\n` +
        `export function a(): void {\n  requestCameraSwitch(() => getCommands().camera.switchNum(1, 0, 0));\n}\n`;
      // A method of the same name on some object.
      const member = `${commands}export function b(someObj: { requestCameraSwitch(send: () => unknown): void }): void {\n  someObj.requestCameraSwitch(() => getCommands().camera.switchNum(1, 0, 0));\n}\n`;
      // The name imported from somewhere other than the engine.
      const elsewhere = `${commands}import { requestCameraSwitch } from "./my-waiter.js";\nexport function c(): void {\n  void requestCameraSwitch(() => getCommands().camera.switchNum(1, 0, 0));\n}\n`;
      // The engine's namespace, but another of its exports.
      const otherExport = `${commands}import * as engine from "@iracedeck/replay-engine";\nexport function d(): void {\n  void engine.requestSomething(() => getCommands().camera.switchNum(1, 0, 0));\n}\n`;

      expect(outsideOf({ "local.ts": local })).toEqual(["local.ts:6 switchNum"]);
      expect(outsideOf({ "member.ts": member })).toEqual(["member.ts:3 switchNum"]);
      expect(outsideOf({ "elsewhere.ts": elsewhere })).toEqual(["elsewhere.ts:4 switchNum"]);
      expect(outsideOf({ "other.ts": otherExport })).toEqual(["other.ts:4 switchNum"]);

      for (const source of [local, member, elsewhere, otherExport]) {
        expect(scanCameraSends(new Map([["x.ts", source]]), SEND_OPTIONS).waiterCalls).toBe(0);
      }
    });
  });

  describe("positive controls: a camera key follows the function that returns it, not every function of its name (#1846)", () => {
    const KEYS = `export const CAR_CYCLE_BINDING_KEYS = { next: "replayControlNextCar", previous: "replayControlPrevCar" } as const;\n`;
    const KEYS_IMPORT = `import { CAR_CYCLE_BINDING_KEYS } from "./keys.js";\n`;
    /**
     * The planted keystroke sends, as `<file>:<line> <context>`. Every planted
     * tap here is outside the waiter, and each is asserted so: a tap the
     * scanner wrongly put inside one fails here, not hidden by the projection.
     */
    const keystrokes = (files: Record<string, string>): string[] => {
      const sends = scanPlanted({ "keys.ts": KEYS, ...files }).filter((send) => send.kind === "keystroke");

      expect(sends.filter((send) => send.inWaiter).map((send) => `${send.file}:${send.line}`)).toEqual([]);

      return sends.map((send) => `${send.file}:${send.line} ${send.context}`);
    };

    it("taps another class's parseSettings result as the ordinary key it is, and its own camera key as a camera key (#1806)", () => {
      // Class A's parseSettings returns a camera key in a literal; B and C each parse their own ordinary key.
      const a =
        KEYS_IMPORT +
        `export class A {\n` +
        `  parseSettings(): { settingKey: string } {\n` +
        `    return { settingKey: CAR_CYCLE_BINDING_KEYS.next };\n` +
        `  }\n` +
        `  press(): void {\n` +
        `    const settings = this.parseSettings();\n` +
        `    void this.tapBinding(settings.settingKey);\n` +
        `  }\n` +
        `}\n`;
      // Black Box Selector's shape: the key read off the parsed settings into a const.
      const b =
        `export class B {\n` +
        `  parseSettings(): { settingKey: string } {\n` +
        `    return { settingKey: "blackBoxNext" };\n` +
        `  }\n` +
        `  press(): void {\n` +
        `    const settings = this.parseSettings();\n` +
        `    const settingKey = settings.settingKey;\n` +
        `    void this.tapBinding(settingKey);\n` +
        `  }\n` +
        `}\n`;
      const c =
        `export class C {\n` +
        `  private parseSettings(): { settingKey: string } {\n` +
        `    return { settingKey: "setupBrakeBiasUp" };\n` +
        `  }\n` +
        `  press(): void {\n` +
        `    void this.tapBinding(this.parseSettings().settingKey);\n` +
        `  }\n` +
        `}\n`;

      expect(keystrokes({ "a.ts": a, "b.ts": b, "c.ts": c })).toEqual(["a.ts:8 press"]);
    });

    it("follows an import to the module it names, not to every export of its name: the chain that tainted #1806", () => {
      // Replay Control's DIAL_MODES holds a camera key; Camera Controls' DIAL_MODES, a different export of the same
      // name, does not, and its parseSettings returns a Mode read from it.
      const replayModes = `import { CAR_CYCLE_BINDING_KEYS } from "../keys.js";\nexport const DIAL_MODES = { order: CAR_CYCLE_BINDING_KEYS.next };\n`;
      const cameraModes = `export const DIAL_MODES = ["camera", "car"] as const;\n`;
      const cameraDefault = `import { DIAL_MODES } from "./modes.js";\nexport function readDialMode(mode: string): string {\n  return DIAL_MODES.find((known) => known === mode) ?? "camera";\n}\n`;
      const cameraAction =
        `import { readDialMode } from "./default.js";\n` +
        `export class CameraAction {\n` +
        `  parseSettings(mode: string): { mode: string; settingKey: string } {\n` +
        `    return { mode: readDialMode(mode), settingKey: "cameraKey" };\n` +
        `  }\n` +
        `  press(): void {\n` +
        `    void this.tapBinding(this.parseSettings("car").settingKey);\n` +
        `  }\n` +
        `}\n`;
      const otherAction =
        `export class OtherAction {\n` +
        `  parseSettings(_raw: unknown): { settingKey: string } {\n` +
        `    return { settingKey: "blackBoxNext" };\n` +
        `  }\n` +
        `  press(): void {\n` +
        `    const settings = this.parseSettings({});\n` +
        `    void this.tapBinding(settings.settingKey);\n` +
        `  }\n` +
        `}\n`;
      const replayUse = `import { DIAL_MODES } from "./modes.js";\nexport class ReplayAction {\n  press(): void {\n    void this.tapBinding(DIAL_MODES.order);\n  }\n}\n`;
      const tree = {
        "replay/modes.ts": replayModes,
        "camera/modes.ts": cameraModes,
        "camera/default.ts": cameraDefault,
        "camera/action.ts": cameraAction,
        "other/action.ts": otherAction,
      };

      expect(keystrokes(tree)).toEqual([]);
      expect(keystrokes({ ...tree, "replay/action.ts": replayUse })).toEqual(["replay/action.ts:4 press"]);
    });

    it("gives a Map's get nothing of another class's get that returns a camera key", () => {
      const registry = `${KEYS_IMPORT}export class Registry {\n  get(_id: string): string {\n    return CAR_CYCLE_BINDING_KEYS.next;\n  }\n}\n`;
      const action =
        `import { Registry } from "./registry.js";\n` +
        `export class Action {\n` +
        `  private readonly keys = new Map<string, string>();\n` +
        `  private readonly registry = new Registry();\n` +
        `  fromMap(id: string): void {\n` +
        `    const key = this.keys.get(id) ?? "blackBoxNext";\n` +
        `    void this.tapBinding(key);\n` +
        `  }\n` +
        `  fromRegistry(id: string): void {\n` +
        `    void this.tapBinding(this.registry.get(id));\n` +
        `  }\n` +
        `}\n`;

      expect(keystrokes({ "registry.ts": registry, "action.ts": action })).toEqual(["action.ts:10 fromRegistry"]);
    });

    it("counts a scanned class that can stand behind a lib type: one extending Map, implementing Iterator, or shaped like one", () => {
      const HOST = `host: { tapBinding(key: string): void }`;
      const planted =
        KEYS_IMPORT +
        `export class Keys extends Map<string, string> {\n` +
        `  override get(_key: string): string {\n` +
        `    return CAR_CYCLE_BINDING_KEYS.next;\n` +
        `  }\n` +
        `}\n` +
        `export class Steps implements Iterator<string> {\n` +
        `  next(): IteratorResult<string> {\n` +
        `    return { value: CAR_CYCLE_BINDING_KEYS.previous, done: false };\n` +
        `  }\n` +
        `}\n` +
        `export function viaMap(${HOST}): void {\n` +
        `  const keys: Map<string, string> = new Keys();\n` +
        `  host.tapBinding(keys.get("x") ?? "blackBoxNext");\n` +
        `}\n` +
        `export function viaIterator(${HOST}): void {\n` +
        `  const steps: Iterator<string> = new Steps();\n` +
        `  host.tapBinding(steps.next().value);\n` +
        `}\n` +
        // Another Map's type: Keys cannot stand behind a Map of numbers.
        `export function otherMap(${HOST}): void {\n` +
        `  const counts = new Map<string, number>();\n` +
        `  host.tapBinding(String(counts.get("x")));\n` +
        `}\n`;
      // Shaped like an Iterator without naming it: a structural match stands behind the type just the same.
      const shaped =
        KEYS_IMPORT +
        `export class Shaped {\n` +
        `  next(): IteratorResult<string> {\n` +
        `    return { value: CAR_CYCLE_BINDING_KEYS.next, done: false };\n` +
        `  }\n` +
        `}\n` +
        `export function viaShape(${HOST}): void {\n` +
        `  const steps: Iterator<string> = new Shaped();\n` +
        `  host.tapBinding(steps.next().value);\n` +
        `}\n`;

      expect(keystrokes({ "a.ts": planted })).toEqual(["a.ts:14 viaMap", "a.ts:18 viaIterator"]);
      expect(keystrokes({ "shaped.ts": shaped })).toEqual(["shaped.ts:9 viaShape"]);

      // A class over a package's base the scan cannot see may inherit Map's members, so it may stand behind a Map.
      const opaque =
        KEYS_IMPORT +
        `import { PackageBase } from "@iracedeck/some-package";\n` +
        `export class Opaque extends PackageBase {\n` +
        `  get(_key: string): string {\n` +
        `    return CAR_CYCLE_BINDING_KEYS.next;\n` +
        `  }\n` +
        `}\n` +
        `export function viaOpaque(keys: Map<string, string>, ${HOST}): void {\n` +
        `  host.tapBinding(keys.get("x") ?? "blackBoxNext");\n` +
        `}\n`;

      expect(keystrokes({ "opaque.ts": opaque })).toEqual(["opaque.ts:9 viaOpaque"]);
    });

    it("still reports a camera key returned through a method of the class, a free function, an override or an abstract member", () => {
      const planted =
        KEYS_IMPORT +
        `function previousKey(): string {\n` +
        `  return CAR_CYCLE_BINDING_KEYS.previous;\n` +
        `}\n` +
        `export class Helper {\n` +
        `  private nextKey(): string {\n` +
        `    return CAR_CYCLE_BINDING_KEYS.next;\n` +
        `  }\n` +
        `  viaMethod(): void {\n` +
        `    void this.tapBinding(this.nextKey());\n` +
        `  }\n` +
        `  viaFunction(): void {\n` +
        `    void this.tapBinding(previousKey());\n` +
        `  }\n` +
        `}\n` +
        // An override: `this` in Base may be a Sub, whose keyOf returns a camera key.
        `class Base {\n` +
        `  keyOf(): string {\n` +
        `    return "blackBoxNext";\n` +
        `  }\n` +
        `  viaOverride(): void {\n` +
        `    void this.tapBinding(this.keyOf());\n` +
        `  }\n` +
        `}\n` +
        `export class Sub extends Base {\n` +
        `  override keyOf(): string {\n` +
        `    return CAR_CYCLE_BINDING_KEYS.next;\n` +
        `  }\n` +
        `}\n` +
        `abstract class Shape {\n` +
        `  abstract keyOf(): string;\n` +
        `  viaAbstract(): void {\n` +
        `    void this.tapBinding(this.keyOf());\n` +
        `  }\n` +
        `}\n` +
        `export class Shaped extends Shape {\n` +
        `  keyOf(): string {\n` +
        `    return CAR_CYCLE_BINDING_KEYS.previous;\n` +
        `  }\n` +
        `}\n` +
        // Same name, no relation to Sub or Shaped: its own keyOf is all it runs.
        `export class Plain {\n` +
        `  keyOf(): string {\n` +
        `    return "blackBoxNext";\n` +
        `  }\n` +
        `  press(): void {\n` +
        `    void this.tapBinding(this.keyOf());\n` +
        `  }\n` +
        `}\n`;

      expect(keystrokes({ "a.ts": planted })).toEqual([
        "a.ts:10 viaMethod",
        "a.ts:13 viaFunction",
        "a.ts:21 viaOverride",
        "a.ts:32 viaAbstract",
      ]);
    });

    describe("a scanned class's member runs whatever can stand behind the receiver's type, not only its subclasses", () => {
      const HOST = `host: { tapBinding(key: string): void }`;
      const KEY_SOURCE =
        KEYS_IMPORT +
        `export class KeySource {\n` +
        `  key(): string {\n` +
        `    return "blackBoxNext";\n` +
        `  }\n` +
        `}\n`;

      it("a class implementing it", () => {
        const planted =
          KEY_SOURCE +
          `export class CameraSource implements KeySource {\n` +
          `  key(): string {\n` +
          `    return CAR_CYCLE_BINDING_KEYS.next;\n` +
          `  }\n` +
          `}\n` +
          `export function press(src: KeySource, ${HOST}): void {\n` +
          `  host.tapBinding(src.key());\n` +
          `}\n` +
          `export function run(${HOST}): void {\n` +
          `  press(new CameraSource(), host);\n` +
          `}\n`;

        expect(keystrokes({ "a.ts": planted })).toEqual(["a.ts:13 press"]);
      });

      it("an object literal typed by it", () => {
        // Passed in, not held by a const: a const whose initializer names a camera key is tainted whole.
        const planted =
          KEY_SOURCE +
          `export function press(src: KeySource, ${HOST}): void {\n` +
          `  host.tapBinding(src.key());\n` +
          `}\n` +
          `export function run(${HOST}): void {\n` +
          `  press({ key: () => CAR_CYCLE_BINDING_KEYS.next }, host);\n` +
          `}\n`;

        expect(keystrokes({ "a.ts": planted })).toEqual(["a.ts:8 press"]);
      });

      it("a receiver typed by Pick or Readonly of it", () => {
        const planted =
          KEY_SOURCE +
          `export class CameraSource implements KeySource {\n` +
          `  key(): string {\n` +
          `    return CAR_CYCLE_BINDING_KEYS.next;\n` +
          `  }\n` +
          `}\n` +
          `export function viaPick(src: Pick<KeySource, "key">, ${HOST}): void {\n` +
          `  host.tapBinding(src.key());\n` +
          `}\n` +
          `export function viaReadonly(src: Readonly<KeySource>, ${HOST}): void {\n` +
          `  host.tapBinding(src.key());\n` +
          `}\n`;

        expect(keystrokes({ "a.ts": planted })).toEqual(["a.ts:13 viaPick", "a.ts:16 viaReadonly"]);
      });

      it("a parameter: the call through the implemented class's type reaches the implementation's tap", () => {
        const planted =
          KEYS_IMPORT +
          `export class Sender {\n` +
          `  send(_key: string): void {}\n` +
          `}\n` +
          `export class KeySender implements Sender {\n` +
          `  constructor(private readonly host: { tapBinding(key: string): void }) {}\n` +
          `  send(key: string): void {\n` +
          `    this.host.tapBinding(key);\n` +
          `  }\n` +
          `}\n` +
          `export function press(sender: Sender): void {\n` +
          `  sender.send(CAR_CYCLE_BINDING_KEYS.next);\n` +
          `}\n`;

        expect(keystrokes({ "a.ts": planted })).toEqual(["a.ts:8 send"]);
      });

      it("a generic class over a lib type, whatever its type parameter", () => {
        const planted =
          KEYS_IMPORT +
          `type Mode = "a" | "b";\n` +
          `export class KeyMap<K> extends Map<K, string> {\n` +
          `  override get(key: K): string {\n` +
          `    return super.get(key) ?? CAR_CYCLE_BINDING_KEYS.next;\n` +
          `  }\n` +
          `}\n` +
          `export function press(modes: Map<Mode, string>, ${HOST}): void {\n` +
          `  host.tapBinding(modes.get("a") ?? "blackBoxNext");\n` +
          `}\n`;

        expect(keystrokes({ "a.ts": planted })).toEqual(["a.ts:9 press"]);
      });

      it("never an unrelated class of another shape, nor, through this, another class over a package's base", () => {
        const shapes =
          KEYS_IMPORT +
          `export class Camera {\n` +
          `  key(): string {\n` +
          `    return CAR_CYCLE_BINDING_KEYS.next;\n` +
          `  }\n` +
          `}\n` +
          `export class BlackBox {\n` +
          `  key(): string {\n` +
          `    return "blackBoxNext";\n` +
          `  }\n` +
          `  slots(): number {\n` +
          `    return 4;\n` +
          `  }\n` +
          `}\n` +
          `export function press(box: BlackBox, ${HOST}): void {\n` +
          `  host.tapBinding(box.key());\n` +
          `}\n`;
        // The #1806 shape as the actions have it: every action class extends a package's base the scan cannot see.
        const actions =
          KEYS_IMPORT +
          `import { PackageBase } from "@iracedeck/some-package";\n` +
          `export class CameraAction extends PackageBase {\n` +
          `  parseSettings(): { settingKey: string } {\n` +
          `    return { settingKey: CAR_CYCLE_BINDING_KEYS.next };\n` +
          `  }\n` +
          `}\n` +
          `export class BlackBoxAction extends PackageBase {\n` +
          `  parseSettings(): { settingKey: string } {\n` +
          `    return { settingKey: "blackBoxNext" };\n` +
          `  }\n` +
          `  press(): void {\n` +
          `    void this.tapBinding(this.parseSettings().settingKey);\n` +
          `  }\n` +
          `}\n`;

        expect(keystrokes({ "shapes.ts": shapes })).toEqual([]);
        expect(keystrokes({ "actions.ts": actions })).toEqual([]);
      });

      // A field or property that holds a function by its name (`key = cameraKey`, `key = this.previous`) is no
      // function of its own, but it stands in for the member as much as a method does.
      const ALIAS_BASE =
        KEYS_IMPORT +
        `function cameraKey(): string {\n` +
        `  return CAR_CYCLE_BINDING_KEYS.next;\n` +
        `}\n` +
        `export class Base {\n` +
        `  key: () => string = () => "blackBoxNext";\n` +
        `  label(): string {\n` +
        `    return "base";\n` +
        `  }\n` +
        `}\n`;

      it("a subclass's field holding a function by its name, or a member", () => {
        const planted =
          ALIAS_BASE +
          `export class Child extends Base {\n` +
          `  override key = cameraKey;\n` +
          `}\n` +
          `export function press(src: Base, ${HOST}): void {\n` +
          `  host.tapBinding(src.key());\n` +
          `}\n` +
          `export function direct(child: Child, ${HOST}): void {\n` +
          `  host.tapBinding(child.key());\n` +
          `}\n`;
        const member =
          ALIAS_BASE +
          `export class Other extends Base {\n` +
          `  override key = this.previous;\n` +
          `  previous(): string {\n` +
          `    return CAR_CYCLE_BINDING_KEYS.previous;\n` +
          `  }\n` +
          `}\n` +
          `export function press(src: Base, ${HOST}): void {\n` +
          `  host.tapBinding(src.key());\n` +
          `}\n`;

        expect(keystrokes({ "a.ts": planted })).toEqual(["a.ts:15 press", "a.ts:18 direct"]);
        expect(keystrokes({ "member.ts": member })).toEqual(["member.ts:18 press"]);
      });

      it("an object literal's property holding a function by its name", () => {
        const planted =
          ALIAS_BASE +
          `export function press(src: Base, ${HOST}): void {\n` +
          `  host.tapBinding(src.key());\n` +
          `}\n` +
          `export function run(${HOST}): void {\n` +
          `  press({ key: cameraKey, label: () => "literal" }, host);\n` +
          `}\n`;

        expect(keystrokes({ "a.ts": planted })).toEqual(["a.ts:12 press"]);
      });

      it("never an alias field or property of a class or literal that cannot stand behind the receiver", () => {
        const planted =
          ALIAS_BASE +
          `export class Unrelated {\n` +
          `  key = cameraKey;\n` +
          `}\n` +
          `export const loose = { key: cameraKey };\n` +
          `export function press(src: Base, ${HOST}): void {\n` +
          `  host.tapBinding(src.key());\n` +
          `}\n`;

        expect(keystrokes({ "a.ts": planted })).toEqual([]);
      });

      it("a member's static and instance sides apart: neither stands in for the other", () => {
        const planted =
          KEYS_IMPORT +
          `export class Keys {\n` +
          `  static key(): string {\n` +
          `    return CAR_CYCLE_BINDING_KEYS.next;\n` +
          `  }\n` +
          `  key(): string {\n` +
          `    return "blackBoxNext";\n` +
          `  }\n` +
          `  press(): void {\n` +
          `    void this.tapBinding(this.key());\n` +
          `  }\n` +
          `  static pressStatic(): void {\n` +
          `    void this.tapBinding(this.key());\n` +
          `  }\n` +
          `}\n` +
          `export class MoreKeys extends Keys {\n` +
          `  override key(): string {\n` +
          `    return CAR_CYCLE_BINDING_KEYS.previous;\n` +
          `  }\n` +
          `}\n` +
          `export function viaInstance(keys: Keys, ${HOST}): void {\n` +
          `  host.tapBinding(keys.key());\n` +
          `}\n` +
          `export function viaClass(keys: typeof Keys, ${HOST}): void {\n` +
          `  host.tapBinding(keys.key());\n` +
          `}\n`;
        const plain = planted.replace(/export class MoreKeys[\s\S]*?\n}\n/, "");

        // Without the subclass, only the static side's taps take the static key.
        expect(keystrokes({ "a.ts": plain })).toEqual(["a.ts:13 pressStatic", "a.ts:20 viaClass"]);
        // An instance override in a subclass still stands in for the instance member.
        expect(keystrokes({ "a.ts": planted })).toEqual([
          "a.ts:10 press",
          "a.ts:13 pressStatic",
          "a.ts:22 viaInstance",
          "a.ts:25 viaClass",
        ]);
      });

      it("an alias property behind a type literal's signature, which takes every function of the name", () => {
        const planted =
          KEYS_IMPORT +
          `function cameraKey(): string {\n` +
          `  return CAR_CYCLE_BINDING_KEYS.next;\n` +
          `}\n` +
          `export function press(src: { keyOf(): string }, ${HOST}): void {\n` +
          `  host.tapBinding(src.keyOf());\n` +
          `}\n` +
          `export function run(${HOST}): void {\n` +
          `  press({ keyOf: cameraKey }, host);\n` +
          `}\n`;

        expect(keystrokes({ "a.ts": planted })).toEqual(["a.ts:6 press"]);
      });

      it("a field that reads the member it stands in for: resolved once, not until the stack runs out", () => {
        const planted =
          KEYS_IMPORT +
          `export class Base {\n` +
          `  key = (): string => CAR_CYCLE_BINDING_KEYS.next;\n` +
          `}\n` +
          `export const base = new Base();\n` +
          `export class Derived extends Base {\n` +
          `  override key = base.key;\n` +
          `}\n` +
          `export function press(${HOST}): void {\n` +
          `  host.tapBinding(base.key());\n` +
          `}\n`;

        expect(keystrokes({ "a.ts": planted })).toEqual(["a.ts:10 press"]);
      });
    });

    it("follows a re-export a barrel makes of a renamed import, called through a namespace import of the barrel", () => {
      const impl = `import { CAR_CYCLE_BINDING_KEYS } from "../keys.js";\nexport function nextKey(): string {\n  return CAR_CYCLE_BINDING_KEYS.next;\n}\n`;
      const barrel = `import { nextKey as key } from "./impl.js";\nexport { key };\n`;
      const action = `import * as keys from "./barrel.js";\nexport function press(host: { tapBinding(key: string): void }): void {\n  host.tapBinding(keys.key());\n}\n`;

      expect(keystrokes({ "nav/impl.ts": impl, "nav/barrel.ts": barrel, "nav/action.ts": action })).toEqual([
        "nav/action.ts:3 press",
      ]);
    });

    it("takes any object of the declared type behind a this a function's this parameter binds", () => {
      const HOST = `host: { tapBinding(key: string): void }`;
      const BASE =
        KEYS_IMPORT +
        `export class Base {\n` +
        `  key(): string {\n` +
        `    return "blackBoxNext";\n` +
        `  }\n` +
        `  label(): string {\n` +
        `    return "base";\n` +
        `  }\n` +
        `}\n` +
        `export function press(this: Base, ${HOST}): void {\n` +
        `  host.tapBinding(this.key());\n` +
        `}\n`;
      // A plain object of Base's shape, its key a camera key, bound as this.
      const shaped = `export function run(${HOST}): void {\n  press.call({ key: () => CAR_CYCLE_BINDING_KEYS.next, label: () => "shaped" }, host);\n}\n`;
      // The same camera key in a class lacking label: it cannot be bound as a Base.
      const loose = `export class Loose {\n  key(): string {\n    return CAR_CYCLE_BINDING_KEYS.previous;\n  }\n}\n`;

      expect(keystrokes({ "a.ts": BASE + shaped })).toEqual(["a.ts:11 press"]);
      expect(keystrokes({ "a.ts": BASE + loose })).toEqual([]);
    });

    describe("a method another object borrows: its this is whatever borrows it", () => {
      const H = `{ tapBinding(key: string): void }`;
      /** Base with a press that taps `this.key()`, through an arrow inside it when `viaArrow`. */
      const base = (viaArrow: boolean, extra = ""): string =>
        KEYS_IMPORT +
        `export class Base {\n` +
        `  key(): string {\n` +
        `    return "blackBoxNext";\n` +
        `  }\n` +
        `  press(host: ${H}): void {\n` +
        (viaArrow
          ? `    const read = (): string => this.key();\n    host.tapBinding(read());\n`
          : `    host.tapBinding(this.key());\n`) +
        `  }\n` +
        extra +
        `}\n`;

      it("a literal holding the method off the prototype", () => {
        const borrowed = `export const borrowed = { press: Base.prototype.press, key: (): string => CAR_CYCLE_BINDING_KEYS.next };\n`;

        expect(keystrokes({ "a.ts": base(false) + borrowed })).toEqual(["a.ts:7 press"]);
      });

      it("a literal holding this.press, the tap reached through an arrow inside the method", () => {
        const lend =
          `  lend(): { press: (host: ${H}) => void; key: () => string } {\n` +
          `    return { press: this.press, key: (): string => CAR_CYCLE_BINDING_KEYS.next };\n` +
          `  }\n`;

        expect(keystrokes({ "a.ts": base(true, lend) })).toEqual(["a.ts:8 press"]);
      });

      it("the method called on another object off the prototype", () => {
        const run = `export function run(host: ${H}): void {\n  Base.prototype.press.call({ key: (): string => CAR_CYCLE_BINDING_KEYS.next }, host);\n}\n`;

        expect(keystrokes({ "a.ts": base(false) + run })).toEqual(["a.ts:7 press"]);
      });

      it("never a method nothing reads as a value: its this stays the class's", () => {
        // Camera keys in an unrelated class and a loose literal, and press only ever called.
        const unrelated =
          `export class Camera {\n` +
          `  key(): string {\n` +
          `    return CAR_CYCLE_BINDING_KEYS.next;\n` +
          `  }\n` +
          `}\n` +
          `export const loose = { key: (): string => CAR_CYCLE_BINDING_KEYS.previous };\n` +
          `export function run(host: ${H}): void {\n` +
          `  new Base().press(host);\n` +
          `}\n`;

        expect(keystrokes({ "a.ts": base(false) + unrelated })).toEqual([]);
        expect(keystrokes({ "a.ts": base(true) + unrelated })).toEqual([]);
      });
    });

    it("takes an inherited member through the subclass that can stand behind the receiver", () => {
      const HOST = `host: { tapBinding(key: string): void }`;
      const BASES =
        KEYS_IMPORT +
        `export class Expected {\n` +
        `  key(): string {\n` +
        `    return "blackBoxNext";\n` +
        `  }\n` +
        `  label(): string {\n` +
        `    return "expected";\n` +
        `  }\n` +
        `}\n` +
        `export class CameraBase {\n` +
        `  key(): string {\n` +
        `    return CAR_CYCLE_BINDING_KEYS.next;\n` +
        `  }\n` +
        `}\n` +
        `export function press(src: Expected, ${HOST}): void {\n` +
        `  host.tapBinding(src.key());\n` +
        `}\n`;
      // Child declares no key: it runs CameraBase's, and with its label it can stand behind an Expected.
      const child = `export class Child extends CameraBase {\n  label(): string {\n    return "child";\n  }\n}\n`;
      // The same inherited key, but no label: it cannot stand behind an Expected.
      const other = `export class Other extends CameraBase {}\n`;

      expect(keystrokes({ "a.ts": BASES + child })).toEqual(["a.ts:16 press"]);
      expect(keystrokes({ "a.ts": BASES + other })).toEqual([]);
    });

    it("follows a named import or a local name of a const holding a function to the function it holds", () => {
      const HOST = `host: { tapBinding(key: string): void }`;
      const navImpl =
        `import { CAR_CYCLE_BINDING_KEYS } from "../keys.js";\n` +
        `export function cameraKey(): string {\n` +
        `  return CAR_CYCLE_BINDING_KEYS.next;\n` +
        `}\n` +
        `export const o = { f: (): string => CAR_CYCLE_BINDING_KEYS.previous };\n` +
        `export function tap(key: string, ${HOST}): void {\n` +
        `  host.tapBinding(key);\n` +
        `}\n`;
      const navKeys =
        `import { cameraKey, o, tap } from "./impl.js";\n` +
        `export const nextKey = cameraKey;\n` +
        `export const previousKey = o.f;\n` +
        `export const tapAlias = tap;\n`;
      const navAction =
        `import { CAR_CYCLE_BINDING_KEYS } from "../keys.js";\n` +
        `import { cameraKey } from "./impl.js";\n` +
        `import { nextKey, previousKey, tapAlias } from "./keys.js";\n` +
        `const localKey = cameraKey;\n` +
        `export function press(${HOST}): void {\n` +
        `  host.tapBinding(nextKey());\n` +
        `  host.tapBinding(previousKey());\n` +
        `  host.tapBinding(localKey());\n` +
        `  tapAlias(CAR_CYCLE_BINDING_KEYS.next, host);\n` +
        `}\n`;
      // A const of the same name in another module, holding an ordinary function, imported by name.
      const otherImpl = `export function ordinary(): string {\n  return "blackBoxNext";\n}\n`;
      const otherKeys = `import { ordinary } from "./impl.js";\nexport const nextKey = ordinary;\n`;
      const otherAction = `import { nextKey } from "./keys.js";\nexport function press(${HOST}): void {\n  host.tapBinding(nextKey());\n}\n`;

      expect(
        keystrokes({
          "nav/impl.ts": navImpl,
          "nav/keys.ts": navKeys,
          "nav/action.ts": navAction,
          "other/impl.ts": otherImpl,
          "other/keys.ts": otherKeys,
          "other/action.ts": otherAction,
        }),
      ).toEqual(["nav/action.ts:6 press", "nav/action.ts:7 press", "nav/action.ts:8 press", "nav/impl.ts:7 tap"]);
    });

    it("resolves a name many files alias through callable consts once, not once per path through them", () => {
      // Each file holds an `any` read under the same property name: every one is a callable const whose member
      // falls back to every function of the name, which is each other file's const again.
      const files: Record<string, string> = {};

      for (let index = 0; index < 14; index++) {
        files[`f${index}.ts`] =
          `export function make(obj: any): { adjustment: unknown } {\n` +
          `  const legacy = obj.adjustment;\n` +
          `  return { adjustment: legacy };\n` +
          `}\n`;
      }

      files["camera.ts"] =
        KEYS_IMPORT +
        `function cameraKey(): string {\n` +
        `  return CAR_CYCLE_BINDING_KEYS.next;\n` +
        `}\n` +
        `export const io = { adjustment: cameraKey };\n`;
      files["press.ts"] =
        `export function press(src: any, host: { tapBinding(key: string): void }): void {\n` +
        `  host.tapBinding(src.adjustment());\n` +
        `}\n`;

      expect(keystrokes(files)).toEqual(["press.ts:2 press"]);
    });

    it("follows a namespace import's call of an exported const holding a function by its name or as a member", () => {
      const HOST = `host: { tapBinding(key: string): void }`;
      const navImpl =
        `import { CAR_CYCLE_BINDING_KEYS } from "../keys.js";\n` +
        `export function cameraKey(): string {\n` +
        `  return CAR_CYCLE_BINDING_KEYS.next;\n` +
        `}\n` +
        `export const o = { f: (): string => CAR_CYCLE_BINDING_KEYS.previous };\n` +
        `export function tap(key: string, ${HOST}): void {\n` +
        `  host.tapBinding(key);\n` +
        `}\n`;
      const navKeys =
        `import { cameraKey, o, tap } from "./impl.js";\n` +
        `export const nextKey = cameraKey;\n` +
        `export const previousKey = o.f;\n` +
        `export const tapAlias = tap;\n`;
      const navAction =
        `import { CAR_CYCLE_BINDING_KEYS } from "../keys.js";\n` +
        `import * as keys from "./keys.js";\n` +
        `export function press(${HOST}): void {\n` +
        `  host.tapBinding(keys.nextKey());\n` +
        `  host.tapBinding(keys.previousKey());\n` +
        `  keys.tapAlias(CAR_CYCLE_BINDING_KEYS.next, host);\n` +
        `}\n`;
      // A const of the same name in another module, holding an ordinary function.
      const otherImpl = `export function ordinary(): string {\n  return "blackBoxNext";\n}\n`;
      const otherKeys = `import { ordinary } from "./impl.js";\nexport const nextKey = ordinary;\n`;
      const otherAction = `import * as keys from "./keys.js";\nexport function press(${HOST}): void {\n  host.tapBinding(keys.nextKey());\n}\n`;

      expect(
        keystrokes({
          "nav/impl.ts": navImpl,
          "nav/keys.ts": navKeys,
          "nav/action.ts": navAction,
          "other/impl.ts": otherImpl,
          "other/keys.ts": otherKeys,
          "other/action.ts": otherAction,
        }),
      ).toEqual(["nav/action.ts:4 press", "nav/action.ts:5 press", "nav/impl.ts:7 tap"]);
    });

    it("follows a namespace import's call to the module it names: an exported arrow, its return and its parameter", () => {
      const navKeys = `import { CAR_CYCLE_BINDING_KEYS } from "../keys.js";\nexport const nextKey = (): string => CAR_CYCLE_BINDING_KEYS.next;\n`;
      const navTap = `export const tap = (key: string, host: { tapBinding(key: string): void }): void => {\n  host.tapBinding(key);\n};\n`;
      const navAction =
        `import { CAR_CYCLE_BINDING_KEYS } from "../keys.js";\n` +
        `import * as keys from "./keys.js";\n` +
        `import * as taps from "./tap.js";\n` +
        `export function press(host: { tapBinding(key: string): void }): void {\n` +
        `  host.tapBinding(keys.nextKey());\n` +
        `  taps.tap(CAR_CYCLE_BINDING_KEYS.previous, host);\n` +
        `}\n`;
      // Same-named exports in another module, ordinary keys: neither is the one the other action's namespace names.
      const otherKeys = `export const nextKey = (): string => "blackBoxNext";\n`;
      const otherTap = `export const tap = (key: string, host: { tapBinding(key: string): void }): void => {\n  host.tapBinding(key);\n};\n`;
      const otherAction =
        `import * as keys from "./keys.js";\n` +
        `import * as taps from "./tap.js";\n` +
        `export function press(host: { tapBinding(key: string): void }): void {\n` +
        `  host.tapBinding(keys.nextKey());\n` +
        `  taps.tap("blackBoxNext", host);\n` +
        `}\n`;

      expect(
        keystrokes({
          "nav/keys.ts": navKeys,
          "nav/tap.ts": navTap,
          "nav/action.ts": navAction,
          "other/keys.ts": otherKeys,
          "other/tap.ts": otherTap,
          "other/action.ts": otherAction,
        }),
      ).toEqual(["nav/action.ts:5 press", "nav/tap.ts:2 tap"]);
    });

    it("follows a function stored under another name: a property holding it by name or as a member", () => {
      const planted =
        KEYS_IMPORT +
        `function nextKey(): string {\n` +
        `  return CAR_CYCLE_BINDING_KEYS.next;\n` +
        `}\n` +
        `export class Action {\n` +
        `  private readonly io = { key: nextKey, keyOf: () => "blackBoxNext", previous: this.previousKey };\n` +
        `  previousKey(): string {\n` +
        `    return CAR_CYCLE_BINDING_KEYS.previous;\n` +
        `  }\n` +
        `  byName(): void {\n` +
        `    void this.tapBinding(this.io.key());\n` +
        `  }\n` +
        `  asMember(): void {\n` +
        `    void this.tapBinding(this.io.previous());\n` +
        `  }\n` +
        `  ordinary(): void {\n` +
        `    void this.tapBinding(this.io.keyOf());\n` +
        `  }\n` +
        `}\n`;

      expect(keystrokes({ "a.ts": planted })).toEqual(["a.ts:11 byName", "a.ts:14 asMember"]);
    });

    it("follows a parameter to the calls of that method only, not of every method of its name", () => {
      const planted =
        KEYS_IMPORT +
        `export class Camera {\n` +
        `  tap(settingKey: string): void {\n` +
        `    void this.tapBinding(settingKey);\n` +
        `  }\n` +
        `  press(): void {\n` +
        `    this.tap(CAR_CYCLE_BINDING_KEYS.next);\n` +
        `  }\n` +
        `}\n` +
        `export class BlackBox {\n` +
        `  tap(settingKey: string): void {\n` +
        `    void this.tapBinding(settingKey);\n` +
        `  }\n` +
        `  press(): void {\n` +
        `    this.tap("blackBoxNext");\n` +
        `  }\n` +
        `}\n`;

      expect(keystrokes({ "a.ts": planted })).toEqual(["a.ts:4 tap"]);
    });

    it("counts every function of the name where the checker cannot tell: a receiver typed any or by an interface", () => {
      const source = `${KEYS_IMPORT}export class Source {\n  keyOf(): string {\n    return CAR_CYCLE_BINDING_KEYS.next;\n  }\n}\n`;
      const press =
        `interface KeySource {\n` +
        `  keyOf(): string;\n` +
        `  label(): string;\n` +
        `}\n` +
        `export function viaAny(source: any, host: { tapBinding(key: string): void }): void {\n` +
        `  host.tapBinding(source.keyOf());\n` +
        `}\n` +
        `export function viaInterface(source: KeySource, host: { tapBinding(key: string): void }): void {\n` +
        `  host.tapBinding(source.keyOf());\n` +
        `}\n` +
        `export function otherName(source: any, host: { tapBinding(key: string): void }): void {\n` +
        `  host.tapBinding(source.label());\n` +
        `}\n`;

      expect(keystrokes({ "source.ts": source, "press.ts": press })).toEqual([
        "press.ts:6 viaAny",
        "press.ts:9 viaInterface",
      ]);
    });

    it("names where the key became a camera key, in the send and in the failure", () => {
      const planted =
        KEYS_IMPORT +
        `function nextKey(): string {\n` +
        `  return CAR_CYCLE_BINDING_KEYS.next;\n` +
        `}\n` +
        `export class Action {\n` +
        `  press(): void {\n` +
        `    const key = nextKey();\n` +
        `    this.tap(key);\n` +
        `  }\n` +
        `  private tap(settingKey: string): void {\n` +
        `    void this.tapBinding(settingKey);\n` +
        `  }\n` +
        `}\n`;
      const source =
        "camera key CAR_CYCLE_BINDING_KEYS (a.ts:3) → nextKey() (a.ts:2) → key (a.ts:7) → passed to tap(settingKey) (a.ts:8)";
      const sends = scanPlanted({ "keys.ts": KEYS, "a.ts": planted });

      expect(sends).toMatchObject([{ file: "a.ts", line: 11, kind: "keystroke", inWaiter: false, source }]);
      expect(exceptionProblems({}, sends)).toEqual([expect.stringContaining(`; the key comes from ${source}`)]);
    });
  });

  describe("every camera key tap notes the tap first (#1656)", () => {
    /** The taps not noted, as `<file>:<line> <context>: <why>`. */
    const unnoted = (taps: CameraScan["keyTaps"]): string[] =>
      taps.filter((tap) => !tap.noted).map((tap) => `${tap.file}:${tap.line} ${tap.context}: ${tap.why}`);

    it("every camera key tap in iracing-actions calls noteCameraKeyTap with its key first", () => {
      expect(unnoted(scan.keyTaps)).toEqual([]);
    });

    it("finds the real tap: the Track Order steps of a dial", () => {
      // The dials' steps are tapped in `deck-iracing/camera-senders.ts` (#2143). A camera key an
      // intent names (the two car keys, #2141, and the two sub-camera keys, #2146) is tapped by the
      // commander, which no scan follows: `deck-iracing`'s own tests hold its
      // guard in `camera-senders.ts` to the waiter and to the note.
      expect(scan.keyTaps.map((tap) => `${tap.file}:${tap.context}`)).toEqual([
        "deck-iracing/camera-senders.ts:tapCarStep",
      ]);
    });

    describe("positive controls on the real sources: each note removed or made conditional fails, naming its site", () => {
      /**
       * Each control's scan, run in this block's beforeAll, read by its test.
       * A scan that threw (the exactly-once guard below included) rethrows
       * from the getter, so the failure lands on that control's test with its
       * message; a scan the hook never reached throws saying so.
       */
      const pending: (() => void)[] = [];
      const precompute = (compute: () => string[]): (() => string[]) => {
        let read = (): string[] => {
          throw new Error(
            `this control's scan was never run: the beforeAll did not reach it (it timed out after ${FULL_SCAN_TIMEOUT_MS} ms), or has not run yet`,
          );
        };

        pending.push(() => {
          try {
            const value = compute();

            read = () => value;
          } catch (error) {
            read = () => {
              throw error;
            };
          }
        });

        return () => read();
      };

      beforeAll(() => {
        for (const run of pending) run();
      }, FULL_SCAN_TIMEOUT_MS);

      /** The taps not noted once `call`, which must occur exactly once in `file`, is replaced with `by`. */
      const mutated = (file: string, call: string, by: string): string[] => {
        const text = sources.get(file);

        if (text === undefined) throw new Error(`${file} is not scanned`);

        // The replace must match exactly once, or the control proves nothing.
        expect(text.split(call)).toHaveLength(2);

        const changed = new Map(sources);

        changed.set(file, text.replace(call, by));

        return unnoted(scanCameraSends(changed, OPTIONS).keyTaps);
      };

      const SITES = [
        [
          "The Track Order steps of a dial",
          "deck-iracing/camera-senders.ts",
          "noteCameraKeyTap(key);",
          "tapCarStep",
        ],
      ] as const;

      /** A site's two scans: its note removed, and its note under a condition. */
      type PlantedScans = { readonly removed: () => string[]; readonly conditional: () => string[] };

      /** Each site's two scans by the site's name. */
      const planted = new Map<string, PlantedScans>(
        SITES.map(([name, file, call]) => [
          name,
          {
            removed: precompute(() => mutated(file, call, "")),
            conditional: precompute(() => mutated(file, call, `if (Date.now() > 0) ${call}`)),
          },
        ]),
      );
      const plantedOf = (name: string): PlantedScans => {
        const scans = planted.get(name);

        if (scans === undefined) throw new Error(`no planted scans for ${name}`);

        return scans;
      };

      it.each(SITES)("%s: removed", (name, file, _call, context) => {
        expect(plantedOf(name).removed()).toEqual([expect.stringMatching(new RegExp(`^${file}:\\d+ ${context}: `))]);
      });

      it.each(SITES)("%s: under a condition", (name, file, _call, context) => {
        expect(plantedOf(name).conditional()).toEqual([
          expect.stringMatching(new RegExp(`^${file}:\\d+ ${context}: .*does not run on every path`)),
        ]);
      });
    });

    describe("positive controls: planted sources", () => {
      const KEYS = `export const CAR_CYCLE_BINDING_KEYS = { next: "replayControlNextCar", previous: "replayControlPrevCar" } as const;\nexport const SUB_CAMERA_BINDING_KEYS = { next: "cameraNextSub", previous: "cameraPrevSub" } as const;\n`;
      /** The note itself: a call counts as the note only when it resolves to this export. */
      const NOTE = `export function noteCameraKeyTap(settingKey: string): void {\n  void settingKey;\n}\n`;
      const HEAD = `${WAITER_IMPORT}import { CAR_CYCLE_BINDING_KEYS, SUB_CAMERA_BINDING_KEYS } from "./keys.js";\nimport { noteCameraKeyTap } from "./note.js";\n`;
      const action = (body: string): string => `${HEAD}export class Action {\n${body}}\n`;
      const tapsOf = (files: Record<string, string>): CameraScan["keyTaps"] =>
        scanCameraSends(new Map(Object.entries({ "keys.ts": KEYS, "note.ts": NOTE, ...files })), PLANTED_NOTE_OPTIONS)
          .keyTaps;

      it("passes a tap with the note, same key, earlier in the same body", () => {
        const noted = action(
          `  press(): void {\n` +
            `    void requestCameraSwitch(() => {\n` +
            `      noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS.next);\n` +
            `      return this.tapBinding(CAR_CYCLE_BINDING_KEYS.next);\n` +
            `    }, ${OPTS});\n` +
            `  }\n`,
        );

        expect(tapsOf({ "a.ts": noted })).toMatchObject([{ file: "a.ts", line: 9, noted: true }]);
      });

      it("fails a tap with no note, a note after it, a note of another key or a note in another function", () => {
        const planted = action(
          `  none(): void {\n` +
            `    void requestCameraSwitch(() => this.tapBinding(CAR_CYCLE_BINDING_KEYS.next), ${OPTS});\n` +
            `  }\n` +
            `  after(): void {\n` +
            `    void requestCameraSwitch(() => {\n` +
            `      void this.tapBinding(CAR_CYCLE_BINDING_KEYS.next);\n` +
            `      noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS.next);\n` +
            `    }, ${OPTS});\n` +
            `  }\n` +
            `  otherKey(): void {\n` +
            `    void requestCameraSwitch(() => {\n` +
            `      noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS.next);\n` +
            `      void this.tapBinding(CAR_CYCLE_BINDING_KEYS.previous);\n` +
            `    }, ${OPTS});\n` +
            `  }\n` +
            `  outerNote(): void {\n` +
            `    noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS.next);\n` +
            `    void requestCameraSwitch(() => this.tapBinding(CAR_CYCLE_BINDING_KEYS.next), ${OPTS});\n` +
            `  }\n`,
        );

        expect(unnoted(tapsOf({ "a.ts": planted }))).toEqual([
          "a.ts:7 none: no noteCameraKeyTap(…) in the same function body",
          "a.ts:11 after: noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS.next) comes after the tap",
          "a.ts:18 otherKey: noteCameraKeyTap(…) there names another key than CAR_CYCLE_BINDING_KEYS.previous",
          "a.ts:23 outerNote: no noteCameraKeyTap(…) in the same function body",
        ]);
      });

      it("holds a Sub Camera tap to it too, and follows a key through a parameter, and the note under an alias", () => {
        const planted =
          `${WAITER_IMPORT}import { SUB_CAMERA_BINDING_KEYS } from "./keys.js";\nimport { noteCameraKeyTap as note } from "./note.js";\n` +
          `export class Action {\n` +
          `  press(): void {\n` +
          `    this.cycle(SUB_CAMERA_BINDING_KEYS.next);\n` +
          `  }\n` +
          `  private cycle(settingKey: string): void {\n` +
          `    void requestCameraSwitch(() => {\n` +
          `      note(settingKey);\n` +
          `      return this.tapBinding(settingKey);\n` +
          `    }, ${OPTS});\n` +
          `  }\n` +
          `  bare(): void {\n` +
          `    void requestCameraSwitch(() => this.tapBinding(SUB_CAMERA_BINDING_KEYS.previous), ${OPTS});\n` +
          `  }\n` +
          `}\n`;

        expect(tapsOf({ "a.ts": planted }).map((tap) => `${tap.line} ${tap.context} ${tap.noted}`)).toEqual([
          "12 cycle true",
          "16 bare false",
        ]);
      });

      it("judges a tap through a dial io by the plumbing in the send's action folder, and fails one with none there", () => {
        const mode =
          `${WAITER_IMPORT}import { CAR_CYCLE_BINDING_KEYS } from "../../keys.js";\n` +
          `export function turn(io: { tapBinding(key: string): Promise<boolean> }): void {\n` +
          `  void requestCameraSwitch(() => io.tapBinding(CAR_CYCLE_BINDING_KEYS.next), ${OPTS});\n` +
          `}\n`;
        const surface = `export const io = (host: { tapBinding(key: string): Promise<boolean> }) => ({\n  tapBinding: (settingKey: string) => host.tapBinding(settingKey),\n});\n`;
        const host = (note: string): string =>
          `import { noteCameraKeyTap } from "../../note.js";\n` +
          `export class Host {\n` +
          `  readonly io = {\n` +
          `    tapBinding: (settingKey: string) => {\n` +
          `${note}` +
          `      return this.tapBinding(settingKey);\n` +
          `    },\n` +
          `  };\n` +
          `}\n`;
        // Another action's plumbing, in another folder: no camera key reaches it, so it is not judged.
        const other = `export class Other {\n  readonly io = { tapBinding: (settingKey: string) => this.tapBinding(settingKey) };\n}\n`;
        const keys = { "keys.ts": KEYS, "note.ts": NOTE };
        const scanOf = (files: Record<string, string>): CameraScan["keyTaps"] =>
          scanCameraSends(new Map(Object.entries({ ...keys, ...files })), PLANTED_NOTE_OPTIONS).keyTaps;

        const noted = scanOf({
          "actions/x/mode.ts": mode,
          "actions/x/surface.ts": surface,
          "actions/x/host.ts": host("      noteCameraKeyTap(settingKey);\n"),
          "actions/y/other.ts": other,
        });

        expect(noted.map((tap) => `${tap.file}:${tap.line} ${tap.context} ${tap.noted}`)).toEqual([
          "actions/x/host.ts:6 tapBinding true",
        ]);
        expect(
          unnoted(
            scanOf({ "actions/x/mode.ts": mode, "actions/x/surface.ts": surface, "actions/x/host.ts": host("") }),
          ),
        ).toEqual(["actions/x/host.ts:5 tapBinding: no noteCameraKeyTap(…) in the same function body"]);
        expect(unnoted(scanOf({ "actions/x/mode.ts": mode, "actions/y/other.ts": other }))).toEqual([
          "actions/x/mode.ts:5 turn: no tapBinding plumbing in actions/x that taps the key on the action's own sender, so the note cannot be checked",
        ]);
      });

      it("passes a note that runs on every path to the tap: an early return before it, the tap nested after it", () => {
        const planted = action(
          `  early(settingKey: string, missing: boolean): Promise<boolean> {\n` +
            `    if (missing) return Promise.resolve(false);\n` +
            `    noteCameraKeyTap(settingKey);\n` +
            `    return this.tapBinding(settingKey);\n` +
            `  }\n` +
            `  nested(): void {\n` +
            `    void requestCameraSwitch(async () => {\n` +
            `      void noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS.next);\n` +
            `      if (Date.now() > 0) {\n` +
            `        await this.tapBinding(CAR_CYCLE_BINDING_KEYS.next);\n` +
            `      }\n` +
            `    }, ${OPTS});\n` +
            `  }\n` +
            `  press(): void {\n` +
            `    void requestCameraSwitch(() => this.early(CAR_CYCLE_BINDING_KEYS.next, false), ${OPTS});\n` +
            `  }\n`,
        );

        expect(tapsOf({ "a.ts": planted }).map((tap) => `${tap.line} ${tap.context} ${tap.noted}`)).toEqual([
          "9 early true",
          "15 nested true",
        ]);
      });

      it("fails a note that does not run on every path to the tap: under a condition, in a loop, in a try or a short-circuit", () => {
        const planted = action(
          `  condition(settingKey: string, enabled: boolean): Promise<boolean> {\n` +
            `    if (enabled) noteCameraKeyTap(settingKey);\n` +
            `    return this.tapBinding(settingKey);\n` +
            `  }\n` +
            `  loop(settingKey: string, keys: string[]): Promise<boolean> {\n` +
            `    for (const _k of keys) {\n` +
            `      noteCameraKeyTap(settingKey);\n` +
            `    }\n` +
            `    return this.tapBinding(settingKey);\n` +
            `  }\n` +
            `  guarded(settingKey: string): Promise<boolean> {\n` +
            `    try {\n` +
            `      noteCameraKeyTap(settingKey);\n` +
            `    } catch {}\n` +
            `    return this.tapBinding(settingKey);\n` +
            `  }\n` +
            `  shortCircuit(settingKey: string, enabled: boolean): Promise<boolean> {\n` +
            `    enabled && noteCameraKeyTap(settingKey);\n` +
            `    return this.tapBinding(settingKey);\n` +
            `  }\n` +
            `  press(): void {\n` +
            `    void requestCameraSwitch(() => this.condition(CAR_CYCLE_BINDING_KEYS.next, true), ${OPTS});\n` +
            `    void requestCameraSwitch(() => this.loop(CAR_CYCLE_BINDING_KEYS.next, []), ${OPTS});\n` +
            `    void requestCameraSwitch(() => this.guarded(CAR_CYCLE_BINDING_KEYS.next), ${OPTS});\n` +
            `    void requestCameraSwitch(() => this.shortCircuit(CAR_CYCLE_BINDING_KEYS.next, true), ${OPTS});\n` +
            `  }\n`,
        );
        const why = "noteCameraKeyTap(settingKey) does not run on every path to the tap";

        expect(unnoted(tapsOf({ "a.ts": planted }))).toEqual([
          `a.ts:8 condition: ${why} (under a condition, a loop, a try or a short-circuit)`,
          `a.ts:14 loop: ${why} (under a condition, a loop, a try or a short-circuit)`,
          `a.ts:20 guarded: ${why} (under a condition, a loop, a try or a short-circuit)`,
          `a.ts:24 shortCircuit: ${why} (under a condition, a loop, a try or a short-circuit)`,
        ]);
      });

      describe("a loop that repeats the tap must repeat the note (#1805)", () => {
        /** Methods of one planted action, each called with a camera key from a waiter callback. */
        const looped = (methods: Record<string, string>): string =>
          action(
            Object.entries(methods)
              .map(
                ([name, body]) => `  async ${name}(settingKey: string, turns: number[]): Promise<void> {\n${body}  }\n`,
              )
              .join("") +
              `  press(): void {\n` +
              Object.keys(methods)
                .map(
                  (name) =>
                    `    void requestCameraSwitch(() => this.${name}(CAR_CYCLE_BINDING_KEYS.next, []), ${OPTS});\n`,
                )
                .join("") +
              `  }\n`,
          );
        const judged = (methods: Record<string, string>): string[] =>
          tapsOf({ "a.ts": looped(methods) }).map((tap) => `${tap.context}: ${tap.noted ? "noted" : tap.why}`);
        const NOTE_LINE = `    noteCameraKeyTap(settingKey);\n`;
        const why = "noteCameraKeyTap(settingKey) runs once, outside a loop that repeats the tap";

        it("fails a note before the loop the tap is in: for-of, for, while, do-while, and a tap in the loop's own header", () => {
          expect(
            judged({
              forOf: `${NOTE_LINE}    for (const _turn of turns) {\n      await this.tapBinding(settingKey);\n    }\n`,
              forIn: `${NOTE_LINE}    for (const _turn in turns) await this.tapBinding(settingKey);\n`,
              counted: `${NOTE_LINE}    for (let i = 0; i < turns.length; i++) {\n      await this.tapBinding(settingKey);\n    }\n`,
              header: `${NOTE_LINE}    for (let i = 0; i < turns.length; i++, void this.tapBinding(settingKey)) {}\n`,
              whilst: `${NOTE_LINE}    while (turns.pop() !== undefined) {\n      await this.tapBinding(settingKey);\n    }\n`,
              condition: `${NOTE_LINE}    while (await this.tapBinding(settingKey)) {}\n`,
              doWhile: `${NOTE_LINE}    do {\n      await this.tapBinding(settingKey);\n    } while (turns.pop() !== undefined);\n`,
              deep: `${NOTE_LINE}    if (turns.length > 0) {\n      for (const _turn of turns) {\n        try {\n          await this.tapBinding(settingKey);\n        } catch {}\n      }\n    }\n`,
            }),
          ).toEqual([
            `forOf: ${why}`,
            `forIn: ${why}`,
            `counted: ${why}`,
            `header: ${why}`,
            `whilst: ${why}`,
            `condition: ${why}`,
            `doWhile: ${why}`,
            `deep: ${why}`,
          ]);
        });

        it("fails a note an outer loop repeats when an inner loop repeats the tap", () => {
          expect(
            judged({
              nested:
                `    for (const _outer of turns) {\n` +
                `  ${NOTE_LINE}` +
                `      for (const _inner of turns) {\n` +
                `        await this.tapBinding(settingKey);\n` +
                `      }\n` +
                `    }\n`,
            }),
          ).toEqual([`nested: ${why}`]);
        });

        it("fails a note the loop's body makes when the tap is in the loop's header, which that body does not come before", () => {
          expect(
            judged({
              header: `    for (let i = 0; i < turns.length; i++, void this.tapBinding(settingKey)) {\n  ${NOTE_LINE}    }\n`,
              condition: `    do {\n  ${NOTE_LINE}    } while (await this.tapBinding(settingKey));\n`,
            }),
          ).toEqual([
            "header: noteCameraKeyTap(settingKey) comes after the tap",
            "condition: noteCameraKeyTap(settingKey) does not run on every path to the tap (under a condition, a loop, a try or a short-circuit)",
          ]);
        });

        it("passes a note each turn of the loop makes before its tap, and a note before a loop the tap is not in", () => {
          expect(
            judged({
              inside: `    for (const _turn of turns) {\n  ${NOTE_LINE}      await this.tapBinding(settingKey);\n    }\n`,
              insideNested:
                `    while (turns.pop() !== undefined) {\n` +
                `      for (const _turn of turns) {\n` +
                `    ${NOTE_LINE}` +
                `        if (turns.length > 0) await this.tapBinding(settingKey);\n` +
                `      }\n` +
                `    }\n`,
              beside: `${NOTE_LINE}    for (const _turn of turns) void _turn;\n    await this.tapBinding(settingKey);\n`,
            }),
          ).toEqual(["inside: noted", "insideNested: noted", "beside: noted"]);
        });
      });

      describe("the note names the tap's key by its binding too, not by its text alone (#1805)", () => {
        /** Methods of one planted action, each called with a camera key from a waiter callback. */
        const keyed = (methods: Record<string, string>, head = ""): string =>
          `${HEAD}${head}export class Action {\n` +
          Object.entries(methods)
            .map(
              ([name, body]) =>
                `  ${name}(settingKey: string, direction: "next" | "previous"): Promise<boolean> {\n${body}  }\n`,
            )
            .join("") +
          `  press(): void {\n` +
          Object.keys(methods)
            .map(
              (name) =>
                `    void requestCameraSwitch(() => this.${name}(CAR_CYCLE_BINDING_KEYS.next, "next"), ${OPTS});\n`,
            )
            .join("") +
          `  }\n}\n`;
        const judged = (methods: Record<string, string>, head = ""): string[] =>
          tapsOf({ "a.ts": keyed(methods, head) }).map((tap) => `${tap.context}: ${tap.noted ? "noted" : tap.why}`);
        const other = "noteCameraKeyTap(…) there names another key than";
        const unsure = (key: string, reason: string): string =>
          `the scan cannot tell which key ${key} is at the tap and at noteCameraKeyTap(…): ${reason}`;

        it("fails a note of another binding written the same: a block's own const of the parameter's name", () => {
          expect(
            judged({
              shadowed:
                `    noteCameraKeyTap(settingKey);\n` +
                `    {\n` +
                `      const settingKey = CAR_CYCLE_BINDING_KEYS.previous;\n` +
                `      return this.tapBinding(settingKey);\n` +
                `    }\n`,
            }),
          ).toEqual([`shadowed: ${other} settingKey, though written the same`]);
        });

        it("fails a key assigned again: a parameter, a let, through a destructuring, a loop's variable or a closure", () => {
          const reassigned = "it is assigned again, so its value can change between the two";

          expect(
            judged({
              parameter:
                `    noteCameraKeyTap(settingKey);\n` +
                `    settingKey = CAR_CYCLE_BINDING_KEYS.previous;\n` +
                `    return this.tapBinding(settingKey);\n`,
              letKey:
                `    let key: string = CAR_CYCLE_BINDING_KEYS.next;\n` +
                `    noteCameraKeyTap(key);\n` +
                `    key = CAR_CYCLE_BINDING_KEYS.previous;\n` +
                `    return this.tapBinding(key);\n`,
              destructured:
                `    let key: string = CAR_CYCLE_BINDING_KEYS.next;\n` +
                `    noteCameraKeyTap(key);\n` +
                `    [key] = [CAR_CYCLE_BINDING_KEYS.previous];\n` +
                `    return this.tapBinding(key);\n`,
              shorthand:
                `    let key: string = CAR_CYCLE_BINDING_KEYS.next;\n` +
                `    noteCameraKeyTap(key);\n` +
                `    ({ key } = { key: CAR_CYCLE_BINDING_KEYS.previous });\n` +
                `    return this.tapBinding(key);\n`,
              loopVariable:
                `    let key: string = CAR_CYCLE_BINDING_KEYS.next;\n` +
                `    noteCameraKeyTap(key);\n` +
                `    for (key of [CAR_CYCLE_BINDING_KEYS.previous]);\n` +
                `    return this.tapBinding(key);\n`,
              closure:
                `    let key: string = CAR_CYCLE_BINDING_KEYS.next;\n` +
                `    const flip = (): void => {\n` +
                `      key = CAR_CYCLE_BINDING_KEYS.previous;\n` +
                `    };\n` +
                `    noteCameraKeyTap(key);\n` +
                `    flip();\n` +
                `    return this.tapBinding(key);\n`,
            }),
          ).toEqual([
            `parameter: ${unsure("settingKey", reassigned)}`,
            `letKey: ${unsure("key", reassigned)}`,
            `destructured: ${unsure("key", reassigned)}`,
            `shorthand: ${unsure("key", reassigned)}`,
            `loopVariable: ${unsure("key", reassigned)}`,
            `closure: ${unsure("key", reassigned)}`,
          ]);
        });

        it("fails a key written any other way: compounded, its index moved, an object or an array rest over its table", () => {
          const reassigned = "it is assigned again, so its value can change between the two";
          const list = `    const list: string[] = [CAR_CYCLE_BINDING_KEYS.next, CAR_CYCLE_BINDING_KEYS.previous];\n    void [settingKey, direction];\n`;

          expect(
            judged({
              compound:
                `    noteCameraKeyTap(settingKey);\n` +
                `    settingKey ||= CAR_CYCLE_BINDING_KEYS.previous;\n` +
                `    return this.tapBinding(settingKey);\n`,
              incremented:
                `${list}    let i = 0;\n` +
                `    noteCameraKeyTap(list[i]);\n` +
                `    i++;\n` +
                `    return this.tapBinding(list[i]);\n`,
              added:
                `${list}    let i = 0;\n` +
                `    noteCameraKeyTap(list[i]);\n` +
                `    i += 1;\n` +
                `    return this.tapBinding(list[i]);\n`,
              indexAssigned:
                `    noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS[direction]);\n` +
                `    direction = "previous";\n` +
                `    return this.tapBinding(CAR_CYCLE_BINDING_KEYS[direction]);\n`,
              objectRest:
                `    let keys: Record<string, string> = { ...CAR_CYCLE_BINDING_KEYS };\n` +
                `    noteCameraKeyTap(keys.next);\n` +
                `    ({ ...keys } = { next: keys.previous });\n` +
                `    return this.tapBinding(keys.next);\n`,
              arrayRest:
                `    let keys: string[] = [CAR_CYCLE_BINDING_KEYS.next, CAR_CYCLE_BINDING_KEYS.previous];\n` +
                `    noteCameraKeyTap(keys[0]);\n` +
                `    [...keys] = [keys[1], keys[0]];\n` +
                `    return this.tapBinding(keys[0]);\n`,
            }),
          ).toEqual([
            `compound: ${unsure("settingKey", reassigned)}`,
            `incremented: ${unsure("list[i]", reassigned)}`,
            `added: ${unsure("list[i]", reassigned)}`,
            `indexAssigned: ${unsure("CAR_CYCLE_BINDING_KEYS[direction]", reassigned)}`,
            `objectRest: ${unsure("keys.next", reassigned)}`,
            `arrayRest: ${unsure("keys[0]", reassigned)}`,
          ]);
        });

        it("fails an index of another binding written the same, and a let its own module assigns again", () => {
          expect(
            judged({
              indexShadowed:
                `    noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS[direction]);\n` +
                `    {\n` +
                `      const direction = "previous" as const;\n` +
                `      return this.tapBinding(CAR_CYCLE_BINDING_KEYS[direction]);\n` +
                `    }\n`,
            }),
          ).toEqual([`indexShadowed: ${other} CAR_CYCLE_BINDING_KEYS[direction], though written the same`]);
          const live =
            `import { CAR_CYCLE_BINDING_KEYS } from "./keys.js";\n` +
            `export let liveKey: string = CAR_CYCLE_BINDING_KEYS.next;\n` +
            `export function swap(): void {\n  liveKey = CAR_CYCLE_BINDING_KEYS.previous;\n}\n`;
          const using = keyed(
            {
              live: `    void [settingKey, direction];\n    noteCameraKeyTap(liveKey);\n    swap();\n    return this.tapBinding(liveKey);\n`,
            },
            `import { liveKey, swap } from "./live.js";\n`,
          );

          expect(
            tapsOf({ "live.ts": live, "a.ts": using }).map((tap) => `${tap.context}: ${tap.noted ? "noted" : tap.why}`),
          ).toEqual([
            `live: ${unsure("liveKey", "it is assigned again, so its value can change between the two")}`,
          ]);
        });

        it("fails a key read off a member the same body writes, by name, by index or by deleting it", () => {
          const written = (name: string): string =>
            `the same function body writes a member named ${name}, so its value can change between the two`;
          const table = `    const keys: Record<string, string> = { ...CAR_CYCLE_BINDING_KEYS };\n    void settingKey;\n`;

          expect(
            judged({
              member:
                `${table}    noteCameraKeyTap(keys.next);\n` +
                `    keys.next = keys.previous;\n` +
                `    return this.tapBinding(keys.next);\n`,
              quoted:
                `${table}    noteCameraKeyTap(keys.next);\n` +
                `    keys["next"] = keys.previous;\n` +
                `    return this.tapBinding(keys.next);\n`,
              indexed:
                `${table}    noteCameraKeyTap(keys.next);\n` +
                `    keys[direction] = keys.previous;\n` +
                `    return this.tapBinding(keys.next);\n`,
              computedRead:
                `${table}    noteCameraKeyTap(keys[direction]);\n` +
                `    keys.next = keys.previous;\n` +
                `    return this.tapBinding(keys[direction]);\n`,
              computedBoth:
                `${table}    noteCameraKeyTap(keys[direction]);\n` +
                `    keys[direction] = keys.previous;\n` +
                `    return this.tapBinding(keys[direction]);\n`,
              deleted:
                `${table}    noteCameraKeyTap(keys.next);\n` +
                `    delete keys.next;\n` +
                `    return this.tapBinding(keys.next);\n`,
              nested:
                `${table}    noteCameraKeyTap(keys.next);\n` +
                `    const flip = (): void => {\n` +
                `      keys.next = keys.previous;\n` +
                `    };\n` +
                `    flip();\n` +
                `    return this.tapBinding(keys.next);\n`,
            }),
          ).toEqual([
            `member: ${unsure("keys.next", written("next"))}`,
            `quoted: ${unsure("keys.next", written("next"))}`,
            `indexed: ${unsure("keys.next", "the same function body writes a member by a computed name, so its value can change between the two")}`,
            `computedRead: ${unsure("keys[direction]", "it is read by a computed name and the same function body writes a member, so its value can change between the two")}`,
            `computedBoth: ${unsure("keys[direction]", "the same function body writes a member by a computed name, so its value can change between the two")}`,
            `deleted: ${unsure("keys.next", written("next"))}`,
            `nested: ${unsure("keys.next", written("next"))}`,
          ]);
        });

        it("fails a var declared twice under one name, and passes one declared once", () => {
          const names = `    void [settingKey, direction];\n`;

          expect(
            judged({
              twice:
                `${names}    var key: string = CAR_CYCLE_BINDING_KEYS.next;\n` +
                `    noteCameraKeyTap(key);\n` +
                `    var key: string = CAR_CYCLE_BINDING_KEYS.previous;\n` +
                `    return this.tapBinding(key);\n`,
              once: `${names}    var key = CAR_CYCLE_BINDING_KEYS.next;\n    noteCameraKeyTap(key);\n    return this.tapBinding(key);\n`,
            }),
          ).toEqual([
            `twice: ${unsure("key", "it is declared more than once, so its value can change between the two")}`,
            "once: noted",
          ]);
        });

        it("fails a key a call works out, twice: the two calls need not return the same key", () => {
          const computed = keyed({
            computed:
              `    void direction;\n` +
              `    noteCameraKeyTap(this.keyFor(settingKey));\n` +
              `    return this.tapBinding(this.keyFor(settingKey));\n`,
          }).replace(
            "  press(): void {",
            "  private keyFor(key: string): string {\n    return CAR_CYCLE_BINDING_KEYS.next + key;\n  }\n  press(): void {",
          );

          expect(tapsOf({ "a.ts": computed }).map((tap) => `${tap.context}: ${tap.why}`)).toEqual([
            `computed: ${unsure("this.keyFor(settingKey)", "it is not a name or a member of one, so the scan cannot follow it")}`,
          ]);
        });

        it("still fails another member, another index or another table", () => {
          expect(
            judged({
              member:
                `    void [settingKey, direction];\n` +
                `    noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS.next);\n` +
                `    return this.tapBinding(CAR_CYCLE_BINDING_KEYS.previous);\n`,
              index:
                `    const from: "next" | "previous" = direction;\n` +
                `    void settingKey;\n` +
                `    noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS[from]);\n` +
                `    return this.tapBinding(CAR_CYCLE_BINDING_KEYS[direction === "next" ? "previous" : from]);\n`,
              table:
                `    void [settingKey, direction];\n` +
                `    noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS.next);\n` +
                `    return this.tapBinding(SUB_CAMERA_BINDING_KEYS.next);\n`,
            }),
          ).toEqual([
            `member: ${other} CAR_CYCLE_BINDING_KEYS.previous`,
            `index: ${other} CAR_CYCLE_BINDING_KEYS[direction === "next" ? "previous" : from]`,
            `table: ${other} SUB_CAMERA_BINDING_KEYS.next`,
          ]);
        });

        it("passes the same text reading the same binding: a name under a wrapper, an index, a const that read the key once", () => {
          expect(
            judged({
              wrapped:
                `    void direction;\n` +
                `    noteCameraKeyTap(settingKey as string);\n` +
                `    return this.tapBinding((settingKey)!);\n`,
              indexed:
                `    void settingKey;\n` +
                `    noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS[direction]);\n` +
                `    return this.tapBinding(CAR_CYCLE_BINDING_KEYS[direction]);\n`,
              indexedBesideAWrite:
                `    const keys: Record<string, string> = { ...CAR_CYCLE_BINDING_KEYS };\n` +
                `    let turns = settingKey.length;\n` +
                `    noteCameraKeyTap(keys[direction]);\n` +
                `    turns += 1;\n` +
                `    void turns;\n` +
                `    return this.tapBinding(keys[direction]);\n`,
              snapshot:
                `    void direction;\n` +
                `    let key: string = CAR_CYCLE_BINDING_KEYS.next + settingKey;\n` +
                `    const kept = key;\n` +
                `    key = CAR_CYCLE_BINDING_KEYS.previous;\n` +
                `    noteCameraKeyTap(kept);\n` +
                `    void key;\n` +
                `    return this.tapBinding(kept);\n`,
            }),
          ).toEqual([
            "wrapped: noted",
            "indexed: noted",
            "indexedBesideAWrite: noted",
            "snapshot: noted",
          ]);
        });

        it("cannot see a member another function writes in between: only a write in the tap's own body is in sight", () => {
          expect(
            judged(
              {
                reads:
                  `    void [settingKey, direction];\n` +
                  `    noteCameraKeyTap(TABLE.next);\n` +
                  `    swap();\n` +
                  `    return this.tapBinding(TABLE.next);\n`,
              },
              `const TABLE: Record<string, string> = { ...CAR_CYCLE_BINDING_KEYS };\n` +
                `function swap(): void {\n  TABLE.next = TABLE.previous;\n}\n`,
            ),
          ).toEqual(["reads: noted"]);
        });
      });

      describe("it only ever tightens: every shape the #1656 rule refused is refused (#1805)", () => {
        // Each row but the "more than the rule did" ones was run through that rule's scanner too, which refuses it. #1805 tried following a dial io to the
        // plumbing behind it, and taking two texts of one binding for one key; each row passed under one version of
        // that or stands beside one that did. A row that starts to pass is a loosening: do not delete it.
        const refuses = (files: Record<string, string>): boolean =>
          scanCameraSends(
            new Map(Object.entries({ "keys.ts": KEYS, "note.ts": NOTE, ...files })),
            PLANTED_NOTE_OPTIONS,
          ).keyTaps.some((tap) => !tap.noted);

        /** The Track Order turn: a camera key tapped on an io, imported from `types.ts` beside it. */
        const MODE =
          `${WAITER_IMPORT}import { CAR_CYCLE_BINDING_KEYS } from "../../keys.js";\n` +
          `import type { XIo } from "./types.js";\n` +
          `export function turn(io: XIo): void {\n` +
          `  void requestCameraSwitch(() => io.tapBinding(CAR_CYCLE_BINDING_KEYS.next), ${OPTS});\n` +
          `}\n`;
        const TYPES =
          `export interface XIo {\n  readonly dial: "x";\n  tapBinding(key: string): Promise<boolean>;\n}\n` +
          `export interface XHost {\n  readonly action: "x";\n  tapBinding(key: string): Promise<boolean>;\n}\n`;
        const SURFACE =
          `import type { XHost, XIo } from "./types.js";\n` +
          `export const makeIo = (host: XHost): XIo => ({\n` +
          `  dial: "x",\n` +
          `  tapBinding: (settingKey: string) => host.tapBinding(settingKey),\n` +
          `});\n`;
        const X = { "actions/x/mode.ts": MODE, "actions/x/types.ts": TYPES, "actions/x/surface.ts": SURFACE };
        const NOTE_IMPORT = `import { noteCameraKeyTap } from "../../note.js";\n`;
        const SHAPE = `action: "x" as const, dial: "host" as const,`;
        const NOTED = `noteCameraKeyTap(settingKey); `;
        const host = (note: string, members = SHAPE): string =>
          `${NOTE_IMPORT}export class Host {\n` +
          `  readonly io = { ${members} tapBinding: (settingKey: string) => { ${note}return this.tapBinding(settingKey); } };\n` +
          `}\n`;
        const PART = `{ tapBinding: (settingKey: string) => this.tapBinding(settingKey) }`;
        const BASE = `{ tapBinding(key: string): unknown }`;
        const FORWARD = `declare function forward(key: string): Promise<boolean>;\nconst FIXED = "ordinaryKey";\n`;
        const BARE = `declare function tapBinding(key: string): Promise<boolean>;\n`;
        const OWN_METHOD = `tapBinding(settingKey: string): Promise<boolean> { return tapBinding(settingKey); }`;
        /** Beside a noted host in the send's folder, a file of its own. */
        const beside = (file: string): Record<string, string> => ({
          ...X,
          "actions/x/host.ts": host(NOTED),
          "actions/x/built.ts": file,
        });
        /** A noted twin in another folder, and a file in the send's own. */
        const twinElsewhere = (file: string): Record<string, string> => ({
          ...X,
          "actions/y/twin.ts": host(NOTED),
          "actions/x/host.ts": file,
        });
        const cls = (body: string): string => `export class Built {\n${body}}\n`;

        it("keeps its controls: a noted host is taken, an un-noted one is not", () => {
          expect(refuses({ ...X, "actions/x/host.ts": host(NOTED) })).toBe(false);
          expect(refuses({ ...X, "actions/x/host.ts": host("") })).toBe(true);
        });

        it.each<[string, Record<string, string>]>([
          ["nothing behind the io", X],
          ["an un-noted host in another folder, nothing beside the send", { ...X, "actions/y/host.ts": host("") }],
          ["a noted host in another folder, nothing beside the send", { ...X, "actions/y/host.ts": host(NOTED) }],
          [
            "another action's un-noted wrapper beside the send, of another shape",
            beside(host("", `action: "other" as const, dial: "other" as const,`).replace("class Host", "class Other")),
          ],
          [
            "another action's un-noted wrapper beside the send, whose shape fits the io alone",
            beside(host("", `action: "other" as const, dial: "x" as const,`).replace("class Host", "class Other")),
          ],
          ["an un-noted twin beside the send", beside(host("").replace("class Host", "class Twin"))],
          [
            "an un-noted twin in a file after the noted host's",
            {
              ...X,
              "actions/x/host.ts": host(NOTED),
              "actions/x/zz-twin.ts": host("").replace("class Host", "class Twin"),
            },
          ],
          [
            "an un-noted sender that calls its base's, beside a noted host",
            beside(
              `import { Action } from "@iracedeck/deck-iracing";\nexport class Over extends Action {\n  tapBinding(key: string): Promise<boolean> { return super.tapBinding(key); }\n}\n`,
            ),
          ],
          [
            "an un-noted twin beside the send with a member its type does not name",
            beside(host("", `${SHAPE} label: "twin",`).replace("class Host", "class Twin")),
          ],
          ["a part spread inline", beside(cls(`  readonly io = { ...${PART}, action: "x" as const };\n`))],
          [
            "a part spread from a field",
            beside(
              cls(`  private readonly base = ${PART};\n  readonly io = { ...this.base, action: "x" as const };\n`),
            ),
          ],
          [
            "a part spread from a const",
            beside(
              cls(
                `  make(): unknown {\n    const base = ${PART};\n    return { ...base, action: "x" as const };\n  }\n`,
              ),
            ),
          ],
          [
            "a part merged by Object.assign",
            beside(cls(`  readonly io = Object.assign(${PART}, { action: "x" as const });\n`)),
          ],
          ["a part cast", beside(cls(`  readonly io = ${PART} as unknown;\n`))],
          [
            "a part a method returns, then spread",
            beside(
              cls(
                `  private makeBase(): ${BASE} {\n    return ${PART};\n  }\n  readonly io = { ...this.makeBase(), action: "x" as const };\n`,
              ),
            ),
          ],
          [
            "a part passed to a builder that spreads it",
            beside(
              `const build = (base: ${BASE}) => ({ ...base, action: "x" as const });\n${cls(`  readonly io = build(${PART});\n`)}`,
            ),
          ],
          [
            "a part that is a parameter's default",
            beside(
              cls(
                `  private build(base: ${BASE} = ${PART}): unknown {\n    return { ...base, action: "x" as const };\n  }\n  readonly io = this.build();\n`,
              ),
            ),
          ],
          [
            "a part assigned after its declaration",
            beside(
              cls(
                `  make(): unknown {\n    let base: ${BASE} | undefined;\n    base = ${PART};\n    return { ...base, action: "x" as const };\n  }\n`,
              ),
            ),
          ],
          [
            "a part assigned through a pattern with a default",
            beside(
              cls(
                `  make(): unknown {\n    let base: ${BASE} | undefined;\n    [base = undefined] = [${PART}];\n    return { ...base, action: "x" as const };\n  }\n`,
              ),
            ),
          ],
          [
            "a part stored by a bracket write",
            beside(
              `class Wrap {\n  private base: ${BASE} | undefined;\n  take(base: ${BASE}): void {\n    this["base"] = base;\n  }\n  io(): unknown {\n    return { ...this.base, action: "x" as const };\n  }\n}\n` +
                cls(`  readonly wrap = new Wrap();\n  start(): void {\n    this.wrap.take(${PART});\n  }\n`),
            ),
          ],
          [
            "a part through a callback's parameter",
            beside(cls(`  readonly ios = [${PART}].map((base) => ({ ...base, action: "x" as const }));\n`)),
          ],
          [
            "a part through a destructuring",
            beside(
              cls(
                `  make(): unknown {\n    const { base } = { base: ${PART} };\n    return { ...base, action: "x" as const };\n  }\n`,
              ),
            ),
          ],
          [
            "a part through an array element",
            beside(
              cls(
                `  make(): unknown {\n    const parts = [${PART}];\n    return { ...parts[0], action: "x" as const };\n  }\n`,
              ),
            ),
          ],
          [
            "a part a helper elsewhere builds on, its literal beside the send",
            {
              ...beside(`import { build } from "../../shared/build.js";\n${cls(`  readonly io = build(${PART});\n`)}`),
              "shared/build.ts": `export const build = (base: ${BASE}): unknown => ({ ...base, action: "x" as const });\n`,
            },
          ],
          [
            "a class instance cast in",
            beside(`${BARE}class OtherIo { ${OWN_METHOD} }\nexport const cast = new OtherIo() as unknown;\n`),
          ],
          [
            "a class expression's instance cast in",
            beside(`${BARE}const OtherIo = class { ${OWN_METHOD} };\nexport const cast = new OtherIo() as unknown;\n`),
          ],
          [
            "a part of an io typed by a class with a noted sender of its own",
            {
              "actions/x/mode.ts":
                `${WAITER_IMPORT}import { CAR_CYCLE_BINDING_KEYS } from "../../keys.js";\n` +
                `import type { CHost } from "./chost.js";\n` +
                `export function turn(host: CHost): void {\n` +
                `  void requestCameraSwitch(() => host.tapBinding(CAR_CYCLE_BINDING_KEYS.next), ${OPTS});\n` +
                `}\n`,
              "actions/x/chost.ts":
                `import { Action } from "@iracedeck/deck-iracing";\n${NOTE_IMPORT}` +
                `export class CHost extends Action {\n  readonly action = "x" as const;\n` +
                `  tapBinding(key: string): Promise<boolean> { noteCameraKeyTap(key); return super.tapBinding(key); }\n}\n`,
              "actions/x/built.ts": cls(
                `  private readonly partial = ${PART};\n  readonly io = { ...this.partial, action: "x" as const };\n`,
              ),
            },
          ],
          [
            "an object literal's method that calls itself on this",
            beside(
              `export const loop = { ${SHAPE} tapBinding(settingKey: string): Promise<boolean> { return this.tapBinding(settingKey); } };\n`,
            ),
          ],
          [
            "a class whose sender calls itself on this",
            beside(
              `export class Loop {\n  readonly action = "x" as const;\n  readonly dial = "host" as const;\n  tapBinding(key: string): Promise<boolean> { return this.tapBinding(key); }\n}\n`,
            ),
          ],
          [
            "an io and its class's sender that call each other",
            beside(
              `export class Loop {\n  readonly io = { ${SHAPE} tapBinding: (key: string): Promise<boolean> => this.tapBinding(key) };\n  tapBinding(key: string): Promise<boolean> { return this.io.tapBinding(key); }\n}\n`,
            ),
          ],
          [
            "a sender that calls itself, and sends the key out of sight",
            beside(
              `${FORWARD}export class Loop {\n  readonly action = "x" as const;\n  readonly dial = "host" as const;\n  retry = false;\n  tapBinding(key: string): Promise<boolean> { if (this.retry) return this.tapBinding(key); return forward(key); }\n}\n`,
            ),
          ],
          [
            "an io that hands the key back to itself, a noted twin in another folder",
            twinElsewhere(
              `export class Loop {\n  readonly io = { ${SHAPE} tapBinding: (key: string): Promise<boolean> => this.io.tapBinding(key) };\n}\n`,
            ),
          ],
          [
            "two senders that hand the key to each other, a noted twin in another folder",
            twinElsewhere(
              `export class Loop {\n  readonly io = { ${SHAPE} tapBinding: (key: string): Promise<boolean> => this.io.holdBinding(key), holdBinding: (key: string): Promise<boolean> => this.io.tapBinding(key) };\n}\n`,
            ),
          ],
          [
            "a host that emits the key, a noted twin in another folder",
            twinElsewhere(
              `export class Host {\n  readonly io = { ${SHAPE} tapBinding: (key: string) => this.emit({ key }) };\n}\n`,
            ),
          ],
          [
            "a host that hands the key to a function out of sight, a noted twin in another folder",
            twinElsewhere(
              `${FORWARD}export class Host {\n  readonly io = { ${SHAPE} tapBinding: (key: string) => forward(key) };\n}\n`,
            ),
          ],
          [
            "a host that sends the key out of sight and notes and holds another",
            {
              ...X,
              "actions/x/host.ts": `${NOTE_IMPORT}${FORWARD}export class Host {\n  readonly io = { ${SHAPE} tapBinding: (key: string) => { void forward(key); noteCameraKeyTap(FIXED); return this.holdBinding(FIXED); } };\n}\n`,
            },
          ],
          [
            "a literal's method that sends the key out of sight and calls its own noted sender with another",
            {
              ...X,
              "actions/x/host.ts": `${NOTE_IMPORT}${FORWARD}export class Host {\n  readonly io = { ${SHAPE}\n    tapBinding(key: string): Promise<boolean> { void forward(key); return this.holdBinding(FIXED); },\n    holdBinding: (key: string): Promise<boolean> => { noteCameraKeyTap(key); return this.tapBinding(key); },\n  };\n}\n`,
            },
          ],
          [
            "an io that sends the key out of sight and taps another through a noted override",
            {
              ...X,
              "actions/x/host.ts": `${NOTE_IMPORT}${FORWARD}import { Action } from "@iracedeck/deck-iracing";\nexport class Host extends Action {\n  readonly io = { ${SHAPE} tapBinding: (key: string) => { void forward(key); return this.tapBinding(FIXED); } };\n  tapBinding(key: string): Promise<boolean> { noteCameraKeyTap(key); return super.tapBinding(key); }\n}\n`,
            },
          ],
          [
            "a class io that notes and calls its own other sender, over an un-noted host",
            {
              ...X,
              "actions/x/host.ts": host(""),
              "actions/x/surface.ts": `${NOTE_IMPORT}import type { XHost } from "./types.js";\nexport class Io {\n  readonly dial = "x" as const;\n  constructor(private readonly host: XHost) {}\n  tapBinding(key: string): Promise<boolean> { noteCameraKeyTap(key); return this.holdBinding(key); }\n  holdBinding(key: string): Promise<boolean> { return this.host.tapBinding(key); }\n}\n`,
            },
          ],
          [
            "an io that notes and calls its scanned base's sender, over an un-noted host",
            {
              ...X,
              "actions/x/host.ts": host(""),
              "actions/x/surface.ts": `${NOTE_IMPORT}import type { XHost } from "./types.js";\nexport class BaseIo {\n  readonly dial = "x" as const;\n  constructor(protected readonly host: XHost) {}\n  holdBinding(key: string): Promise<boolean> { return this.host.tapBinding(key); }\n}\nexport class Io extends BaseIo {\n  tapBinding(key: string): Promise<boolean> { noteCameraKeyTap(key); return super.holdBinding(key); }\n}\n`,
            },
          ],
          [
            "a noted host in a folder below the send's",
            { ...X, "actions/x/sub/host.ts": host(NOTED).replace("../../note.js", "../../../note.js") },
          ],
          [
            "only a noted plumbing of the other sender",
            {
              ...X,
              "actions/x/host.ts": host(NOTED)
                .replace("tapBinding: (", "holdBinding: (")
                .replace("this.tapBinding(", "this.holdBinding("),
            },
          ],
          [
            "an un-noted call on a sender in parentheses, beside a noted host",
            beside(cls(`  readonly io = { tapBinding: (key: string) => (this.tapBinding)(key) };\n`)),
          ],
          [
            "an un-noted call on a sender asserted non-null, beside a noted host",
            beside(cls(`  readonly io = { tapBinding: (key: string) => this.tapBinding!(key) };\n`)),
          ],
          [
            "nothing behind the io, all in the scan's root",
            { "mode.ts": MODE.replace("../../keys.js", "./keys.js"), "types.ts": TYPES },
          ],
          [
            "plumbing that calls its host by a bracket, over an un-noted host",
            {
              ...X,
              "actions/x/host.ts": host(""),
              "actions/x/surface.ts": SURFACE.replace("host.tapBinding(", `host["tapBinding"](`),
            },
          ],
        ])("a dial io: %s", (_name, files) => {
          expect(refuses(files)).toBe(true);
        });

        it.each<[string, string]>([
          [
            "a const of the key, noted",
            `    const key = settingKey;\n    noteCameraKeyTap(key);\n    return this.tapBinding(settingKey);\n`,
          ],
          [
            "a quoted member",
            `    noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS["next"]);\n    return this.tapBinding(CAR_CYCLE_BINDING_KEYS.next);\n`,
          ],
          [
            "a cast object",
            `    noteCameraKeyTap((CAR_CYCLE_BINDING_KEYS as { next: string }).next);\n    return this.tapBinding(CAR_CYCLE_BINDING_KEYS.next);\n`,
          ],
          [
            "another member",
            `    noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS.next);\n    return this.tapBinding(CAR_CYCLE_BINDING_KEYS.previous);\n`,
          ],
          [
            "an indexed alias of the table",
            `    const keys = CAR_CYCLE_BINDING_KEYS;\n    noteCameraKeyTap(keys.next);\n    return this.tapBinding(CAR_CYCLE_BINDING_KEYS.next);\n`,
          ],
          [
            "a var declared twice",
            `    const next = CAR_CYCLE_BINDING_KEYS.next;\n    var k: string = next;\n    noteCameraKeyTap(next);\n    var k: string = CAR_CYCLE_BINDING_KEYS.previous;\n    return this.tapBinding(k);\n`,
          ],
          [
            "a var read before its initializer",
            `    const next = CAR_CYCLE_BINDING_KEYS.next;\n    noteCameraKeyTap(next);\n    const sent = this.tapBinding(k);\n    var k = next;\n    return sent;\n`,
          ],
          [
            "a const of a var the note read before its initializer, tapped",
            `    noteCameraKeyTap(key!);\n    var key: string | undefined = CAR_CYCLE_BINDING_KEYS.next;\n    const k = key;\n    return this.tapBinding(k);\n`,
          ],
          [
            "a const of a var read before its initializer, noted",
            `    const k = key!;\n    var key: string | undefined = CAR_CYCLE_BINDING_KEYS.next;\n    noteCameraKeyTap(k);\n    return this.tapBinding(key);\n`,
          ],
          [
            "a const of a var, noted, in correct code",
            `    var key: string | undefined = CAR_CYCLE_BINDING_KEYS.next;\n    const k = key;\n    noteCameraKeyTap(k);\n    return this.tapBinding(key);\n`,
          ],
        ])("a key: %s", (_name, body) => {
          const file =
            `${HEAD}export class Action {\n` +
            `  send(settingKey: string): Promise<boolean> {\n    void settingKey;\n${body}  }\n` +
            `  press(): void {\n    void requestCameraSwitch(() => this.send(CAR_CYCLE_BINDING_KEYS.next), ${OPTS});\n  }\n}\n`;

          expect(refuses({ "a.ts": file })).toBe(true);
        });

        /** One planted action over keys of its own, judged with its table of tables a camera key too. */
        const planted = (body: string, { head = "", base = "" } = {}): Record<string, string> => ({
          "keys.ts":
            `export const CAR_CYCLE_BINDING_KEYS = { next: "a", previous: "b" } as const;\n` +
            `export const SUB_CAMERA_BINDING_KEYS = { next: "e", previous: "f" } as const;\n` +
            `export const LIST: readonly string[] = [CAR_CYCLE_BINDING_KEYS.next, CAR_CYCLE_BINDING_KEYS.previous];\n` +
            `export const TABLES = { car: { next: "a", previous: "b" }, sub: { next: "c", previous: "d" } };\n`,
          "a.ts":
            `${WAITER_IMPORT}import { CAR_CYCLE_BINDING_KEYS, LIST, TABLES } from "./keys.js";\n` +
            `import { noteCameraKeyTap } from "./note.js";\n${head}export class Action${base} {\n` +
            `  async send(settingKey: string, direction: "next" | "previous", turns: number[]): Promise<unknown> {\n` +
            `    void [settingKey, direction, turns, TABLES, LIST];\n${body}  }\n` +
            `  press(): void {\n    void requestCameraSwitch(() => this.send(CAR_CYCLE_BINDING_KEYS.next, "next", []), ${OPTS});\n  }\n}\n`,
        });
        const TABLE_OPTIONS: CameraScanOptions = {
          ...PLANTED_NOTE_OPTIONS,
          cameraKeys: new Set([...PLANTED_NOTE_OPTIONS.cameraKeys, "LIST", "TABLES"]),
        };
        const refusesPlanted = (files: Record<string, string>): boolean =>
          scanCameraSends(new Map(Object.entries({ "note.ts": NOTE, ...files })), TABLE_OPTIONS).keyTaps.some(
            (tap) => !tap.noted,
          );
        const K = "CAR_CYCLE_BINDING_KEYS";
        const note = (key: string): string => `    noteCameraKeyTap(${key});\n`;
        const tap = (key: string): string => `    return this.tapBinding(${key});\n`;
        /** The note and the tap of one key, with a statement between. */
        const between = (key: string, statement: string, before = ""): Record<string, string> =>
          planted(`${before}${note(key)}    ${statement}\n${tap(key)}`);

        it("keeps its control: the note and the tap of one key in one planted action are taken", () => {
          expect(refusesPlanted(planted(note("settingKey") + tap("settingKey")))).toBe(false);
          expect(refusesPlanted(planted(tap("settingKey")))).toBe(true);
        });

        it.each<[string, Record<string, string>]>([
          [
            "sent on super, with no note",
            planted("    return super.tapBinding(settingKey);\n", {
              head: `import { Base } from "@iracedeck/deck-iracing";\n`,
              base: " extends Base",
            }),
          ],
          [
            "sent bare, with no note",
            planted("    return tapBinding(settingKey);\n", {
              head: "declare function tapBinding(key: string): Promise<boolean>;\n",
            }),
          ],
          [
            "sent in a function expression the note is outside",
            planted(
              `${note("settingKey")}    const later = function (this: Action) { return this.tapBinding(settingKey); };\n    return later.call(this);\n`,
            ),
          ],
          [
            "noted in a conditional expression",
            planted(`    turns.length ? noteCameraKeyTap(settingKey) : undefined;\n${tap("settingKey")}`),
          ],
          [
            "noted as another call's argument",
            planted(`    maybe(noteCameraKeyTap(settingKey));\n${tap("settingKey")}`, {
              head: "declare function maybe(x: unknown): void;\n",
            }),
          ],
          [
            "noted as an optional call's argument",
            planted(`    turns.at?.(noteCameraKeyTap(settingKey) as never);\n${tap("settingKey")}`),
          ],
          [
            "noted in one case of a switch before the tap",
            planted(
              `    switch (direction) {\n      case "next":\n        noteCameraKeyTap(settingKey);\n        break;\n      default:\n    }\n${tap("settingKey")}`,
            ),
          ],
          ["written with another quote", planted(note(`${K}["next"]`) + tap(`${K}['next']`))],
          ["written with other white space", planted(note(`${K} .next`) + tap(`${K}.next`))],
          ["written with an optional chain", planted(note(`${K}?.next`) + tap(`${K}.next`))],
          ["written with a non-null assertion", planted(note(`${K}!.next`) + tap(`${K}.next`))],
        ])("a tap: %s", (_name, files) => {
          expect(refusesPlanted(files)).toBe(true);
        });

        // Not the #1656 rule's refusals, which took these: the loop's and the binding's own, pinned the same way.
        it.each<[string, Record<string, string>]>([
          [
            "written through a renamed property of a pattern",
            between("settingKey", `({ a: settingKey } = { a: ${K}.previous as string });`),
          ],
          ["written under a cast", between("settingKey", `(settingKey as string) = ${K}.previous;`)],
          ["written under parentheses", between("settingKey", `(settingKey) = ${K}.previous;`)],
          ["written by ??=", between("settingKey", `settingKey ??= ${K}.previous;`)],
          ["written by a for-in", between("settingKey", "for (settingKey in { a: 1 }) void 0;")],
          ["its index moved by a prefix ++", between("LIST[i]", "++i;", "    let i = 0;\n")],
          ["its index moved by --", between("LIST[i]", "i--;", "    let i = 1;\n")],
          ["an element of its list written by a number", between("LIST[0]", `(LIST as string[])[0] = ${K}.previous;`)],
          ["deleted by a quoted index", between(`${K}.next`, `delete (${K} as { next?: string })["next"];`)],
          [
            "its table replaced in the table of tables",
            between("TABLES.car.next", `TABLES.car = { next: "b", previous: "a" };`),
          ],
          [
            "a table of tables read by a computed name, one written",
            between(
              "TABLES[kind].next",
              `TABLES.sub = { next: "b", previous: "a" };`,
              `    const kind = direction === "next" ? "car" : "sub";\n`,
            ),
          ],
          ["a conditional, written the same twice", between(`(Math.random() > 0.5 ? ${K}.next : ${K}.previous)`, "")],
          ["a template, written the same twice", between("`${" + K + ".next}`", "")],
          [
            "a block's own table of the name",
            planted(
              `${note(`${K}.next`)}    {\n      const ${K} = TABLES.sub;\n      return this.tapBinding(${K}.next);\n    }\n`,
            ),
          ],
          [
            "repeated by a labelled loop",
            planted(
              `${note("settingKey")}    spin: for (;;) {\n      if (await this.tapBinding(settingKey)) break spin;\n    }\n`,
            ),
          ],
          [
            "repeated by a for await",
            planted(`${note("settingKey")}    for await (const _turn of turns) await this.tapBinding(settingKey);\n`),
          ],
        ])("more than the rule did: a key %s", (_name, files) => {
          expect(refusesPlanted(files)).toBe(true);
        });

        it("a sender overridden with the note inside, sent on this", () => {
          const file =
            `${HEAD}import { Base } from "@iracedeck/deck-iracing";\nexport class Action extends Base {\n` +
            `  tapBinding(key: string): Promise<boolean> {\n    noteCameraKeyTap(key);\n    return super.tapBinding(key);\n  }\n` +
            `  press(): void {\n    void requestCameraSwitch(() => this.tapBinding(CAR_CYCLE_BINDING_KEYS.next), ${OPTS});\n  }\n}\n`;

          expect(refuses({ "a.ts": file })).toBe(true);
        });
      });

      it("takes only the exported note for the note: not a member, a local function or another module's import of the name", () => {
        const body = (note: string): string =>
          `  press(): void {\n` +
          `    void requestCameraSwitch(() => {\n` +
          `      ${note}(CAR_CYCLE_BINDING_KEYS.next);\n` +
          `      return this.tapBinding(CAR_CYCLE_BINDING_KEYS.next);\n` +
          `    }, ${OPTS});\n` +
          `  }\n`;
        const bare = (head: string, note: string): string =>
          `${WAITER_IMPORT}import { CAR_CYCLE_BINDING_KEYS } from "./keys.js";\n${head}export class Action {\n${body(note)}}\n`;
        const member = bare(
          `const audit = { noteCameraKeyTap(settingKey: string): void {\n  void settingKey;\n} };\n`,
          "audit.noteCameraKeyTap",
        );
        const local = bare(
          `function noteCameraKeyTap(settingKey: string): void {\n  void settingKey;\n}\n`,
          "noteCameraKeyTap",
        );
        const elsewhere = bare(`import { noteCameraKeyTap } from "./other.js";\n`, "noteCameraKeyTap");
        const aliased = bare(`import { noteCameraKeyTap as endFocus } from "./note.js";\n`, "endFocus");
        const other = `export function noteCameraKeyTap(settingKey: string): void {\n  void settingKey;\n}\n`;

        expect(unnoted(tapsOf({ "a.ts": member }))).toEqual([
          expect.stringMatching(
            /^a\.ts:\d+ press: audit\.noteCameraKeyTap\(CAR_CYCLE_BINDING_KEYS\.next\) is not the noteCameraKeyTap exported by note\.ts/,
          ),
        ]);
        expect(unnoted(tapsOf({ "a.ts": local }))).toEqual([
          expect.stringMatching(
            /^a\.ts:\d+ press: noteCameraKeyTap\(CAR_CYCLE_BINDING_KEYS\.next\) is not the noteCameraKeyTap/,
          ),
        ]);
        // The same name exported by another file than the one the scan's note lives in.
        expect(unnoted(tapsOf({ "other.ts": other, "a.ts": elsewhere }))).toEqual([
          expect.stringMatching(
            /^a\.ts:\d+ press: noteCameraKeyTap\(CAR_CYCLE_BINDING_KEYS\.next\) is not the noteCameraKeyTap/,
          ),
        ]);
        expect(unnoted(tapsOf({ "a.ts": aliased }))).toEqual([]);
      });

      it("throws when the file it is told of exports no such note: a broken scan is loud", () => {
        expect(() =>
          scanCameraSends(new Map(Object.entries({ "keys.ts": KEYS, "a.ts": action("") })), PLANTED_NOTE_OPTIONS),
        ).toThrow("camera scan: note.ts exports no function noteCameraKeyTap");
      });

      it("checks nothing without a tap note", () => {
        const bare = action(`  none(): void {\n    void this.tapBinding(CAR_CYCLE_BINDING_KEYS.next);\n  }\n`);
        const { tapNote: _ignored, ...withoutNote } = PLANTED_NOTE_OPTIONS;

        expect(
          scanCameraSends(
            new Map([
              ["keys.ts", KEYS],
              ["a.ts", bare],
            ]),
            withoutNote,
          ).keyTaps,
        ).toEqual([]);
      });
    });
  });

  describe("the exception list", () => {
    const outside: CameraSend = {
      file: "actions/x/x.ts",
      line: 10,
      kind: "command",
      detail: "switchNum",
      context: "press",
      inWaiter: false,
    };
    const inside: CameraSend = { ...outside, line: 20, context: "send", inWaiter: true };

    it("fails on a send outside the waiter that no entry names, and passes once one does", () => {
      expect(exceptionProblems({}, [outside, inside])).toEqual([
        expect.stringContaining("actions/x/x.ts:10 command switchNum in press is not sent through requestCameraSwitch"),
      ]);
      expect(exceptionProblems({ "actions/x/x.ts:press": "Sent at once on purpose." }, [outside, inside])).toEqual([]);
    });

    it("fails on an entry that names no send outside the waiter (stale)", () => {
      expect(exceptionProblems({ "actions/x/x.ts:send": "Gone." }, [inside])).toEqual([
        "stale exception actions/x/x.ts:send: the scan finds no camera send outside the waiter there",
      ]);
    });

    it("fails on an entry with no reason", () => {
      expect(exceptionProblems({ "actions/x/x.ts:press": " " }, [outside])).toEqual([
        "exception actions/x/x.ts:press has no reason",
      ]);
    });
  });

  describe("the engine's own camera moves", () => {
    it("finds a planted reach of the injected camera, and not of the replay (positive control)", () => {
      const planted = new Map([
        ["a.ts", "export function a(): void {\n  engineEnv().camera().switchNum(1, 0, 0);\n}\n"],
        ["b.ts", "export function b(): void {\n  const { camera } = engineEnv();\n  camera().switchNum(1, 0, 0);\n}\n"],
        [
          "d.ts",
          "export function d(): void {\n  const { showView } = engineEnv().markerCamera;\n  showView(1, null);\n}\n",
        ],
        ["e.ts", "export function e(): void {\n  const { markerCamera: m } = engineEnv();\n}\n"],
        ["c.ts", "export function c(): void {\n  // engineEnv().camera()\n  engineEnv().replay().pause();\n}\n"],
      ]);

      expect(engineCameraReaches(planted)).toEqual([
        { file: "a.ts", line: 2 },
        { file: "b.ts", line: 2 },
        { file: "d.ts", line: 2 },
        { file: "e.ts", line: 2 },
      ]);
    });

    it("only the listed modules reach the injected camera, each named with a reason", () => {
      const reaches = engineCameraReaches(readProductionSources(ENGINE_ROOT));

      expect([...new Set(reaches.map((reach) => reach.file))].sort()).toEqual(Object.keys(ENGINE_CAMERA_USERS).sort());
      expect(Object.entries(ENGINE_CAMERA_USERS).filter(([, reason]) => reason.trim() === "")).toEqual([]);
      // 3 in fastest-lap-press.ts and 1 bound reach in race-start-press.ts on 2026-10-31.
      expect(reaches.length).toBeGreaterThanOrEqual(4);
    });
  });
});
