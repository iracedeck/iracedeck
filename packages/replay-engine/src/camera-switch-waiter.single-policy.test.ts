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
 * for each camera send — a method call on `getCommands().camera`, a tap of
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
    "Clears that record when a Next / Previous Car key is tapped (#1656, shared/car-cycle-focus.ts): sends nothing; the tap beside it is the switch.",
};

/** The calls that send a key binding: a camera key sent through one is a camera switch. */
const KEY_SENDERS = ["tapBinding", "holdBinding"];

/**
 * The names iRacing's camera key bindings are reached by: Next / Previous Car
 * (`shared/car-cycle-bindings.ts`) and Next / Previous Sub Camera
 * (`camera-controls/sub-camera-bindings.ts`). Each must be exported by one of
 * the scanned files, so a rename cannot leave the keystroke scan blind.
 */
const CAMERA_KEYS = [
  "CAR_CYCLE_BINDING_KEYS",
  "CAR_CYCLE_BINDING_KEY_LIST",
  "carCycleBindingKey",
  "SUB_CAMERA_BINDING_KEYS",
  "SUB_CAMERA_BINDING_KEY_LIST",
  "subCameraBindingKey",
];

/**
 * Camera sends in `iracing-actions` that may go out beside the waiter, by
 * `<file>:<function>`, each with why. None today: Set Camera State is a state
 * method above, not a switch. An entry with no reason, or one that names no
 * send the scan finds outside the waiter, fails.
 */
const EXCEPTIONS: Readonly<Record<string, string>> = {};

/**
 * The engine modules that reach the injected camera (`engineEnv().camera()`),
 * each with why. The list in CLAUDE.md's "One sender" rule; a module missing
 * here or listed here without a reach fails.
 */
const ENGINE_CAMERA_USERS: Readonly<Record<string, string>> = {
  "fastest-lap-press.ts":
    "Jump to Fastest Lap's own camera step, inside the press that holds the cursor: onto the lap's car after the record jump lands, and back to the viewed car.",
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
const TAP_NOTE = { name: "noteCameraKeyTap", file: "shared/car-cycle-focus.ts" } as const;

/** The scan of the sends alone, without the tap note: what the planted send controls run. */
const SEND_OPTIONS: CameraScanOptions = {
  stateMethods: new Set(Object.keys(STATE_METHODS)),
  keySenders: new Set(KEY_SENDERS),
  cameraKeys: new Set(CAMERA_KEYS),
  libTsconfig: ACTIONS_TSCONFIG,
};

/** The real scan: the sends and the tap note. */
const OPTIONS: CameraScanOptions = { ...SEND_OPTIONS, tapNote: TAP_NOTE };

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
  const sources = readProductionSources(ACTIONS_ROOT);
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
          "actions/replay-control/replay-control-camera-car-modes.ts",
          "actions/replay-control/replay-control-track-order-mode.ts",
          "shared/car-picks.ts",
        ]),
      );
      expect(scan.waiterCalls).toBeGreaterThanOrEqual(5);
      expect(scan.wrappers).toEqual(
        expect.arrayContaining(["requestCarStep(2)", "requestKeyCameraSwitch(3)", "requestSwitch(2)"]),
      );
      expect(scan.stateCalls).toBeGreaterThanOrEqual(3);
    });

    it("finds the real sends inside the waiter: commands of every surface, and the keystrokes", () => {
      const inside = scan.sends.filter((send) => send.inWaiter);
      const commands = inside.filter((send) => send.kind === "command");
      const keystrokes = inside.filter((send) => send.kind === "keystroke");

      // 17 and 14 since 2026-11-28 (#1806): each car pick both actions made is one shared send.
      expect(inside.length).toBeGreaterThanOrEqual(17);
      expect(commands.length).toBeGreaterThanOrEqual(14);
      // 3 since 2026-11-28: Replay Control's Next and Previous Car keys share one tap, `tapCarCycleBinding`.
      expect(keystrokes.length).toBeGreaterThanOrEqual(3);
      expect(keystrokes.map(sendKey)).toContain("actions/replay-control/replay-control.ts:tapCarCycleBinding");
      expect(new Set(commands.map((send) => send.file))).toEqual(
        new Set([
          "actions/camera-controls/auto-group.ts",
          "actions/camera-controls/camera-controls.ts",
          "actions/race-admin/race-admin.ts",
          "shared/car-picks.ts",
        ]),
      );
      // Every car pick's send is a named send in `shared/car-picks.ts` (#1806),
      // inside the waiter through its every use: each action calls it within
      // its own waiter callback. `sendCarNumber` is also the dials' Car # /
      // Position switch, reached through the dial io's `switchToCarNumber`.
      expect(commands.map(sendKey)).toEqual(
        expect.arrayContaining([
          "shared/car-picks.ts:sendCarNumber",
          "shared/car-picks.ts:sendFocusOn",
          "shared/car-picks.ts:sendSwitchByPosition",
          "shared/car-picks.ts:sendSwitchByCarNumber",
        ]),
      );
      // Camera Controls' Cycle Sub-Camera and Track Order taps, their key reaching `tapBinding` as a parameter.
      expect(keystrokes.map(sendKey)).toContain("actions/camera-controls/camera-controls.ts:tapCycleBinding");
      // Replay Control's dial Track Order turn, tapping through its io.
      expect(keystrokes.map(sendKey)).toContain("actions/replay-control/replay-control-track-order-mode.ts:tapCar");
    });

    it("names where each real keystroke's key became a camera key, starting at a camera key binding (#1846)", () => {
      const keystrokes = scan.sends.filter((send) => send.kind === "keystroke");

      expect(keystrokes.length).toBeGreaterThanOrEqual(3);
      // The known sites by name, so a site the scanner stopped seeing cannot hide behind a new one.
      expect(keystrokes.map(sendKey)).toEqual(
        expect.arrayContaining([
          "actions/replay-control/replay-control.ts:tapCarCycleBinding",
          "actions/camera-controls/camera-controls.ts:tapCycleBinding",
          "actions/replay-control/replay-control-track-order-mode.ts:tapCar",
        ]),
      );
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

    it("finds the real taps: Camera Controls' cycle, Replay Control's car keys and its dial io's plumbing", () => {
      // 3 taps on 2026-11-30: Replay Control's two keys share `tapCarCycleBinding`,
      // and the dial's Track Order send reaches the action's sender through the
      // io's `tapBinding`, whose own tap is the one judged.
      expect(scan.keyTaps.map((tap) => `${tap.file}:${tap.context}`)).toEqual(
        expect.arrayContaining([
          "actions/camera-controls/camera-controls.ts:tapCycleBinding",
          "actions/replay-control/replay-control.ts:tapCarCycleBinding",
          "actions/replay-control/replay-control.ts:tapBinding",
        ]),
      );
      expect(scan.keyTaps.length).toBeGreaterThanOrEqual(3);
      // The dial's tap is reached by following its io, not by its folder (#1805): from the Track Order send,
      // through the surface's io, to the action's host. Camera Editor Adjustments' host has a `tapBinding` of its
      // own, with no note and no camera key: it cannot stand behind Replay Control's, so it is not judged.
      expect(
        scan.keyTaps.find((tap) => tap.context === "tapBinding" && tap.file.endsWith("/replay-control.ts"))?.source,
      ).toMatch(
        /^actions\/replay-control\/replay-control-track-order-mode\.ts:\d+ → actions\/replay-control\/replay-control-dial-surface\.ts:\d+$/,
      );
      expect(scan.keyTaps.map((tap) => tap.file).filter((file) => file.includes("camera-editor"))).toEqual([]);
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
          "Camera Controls' Cycle by Track Order and Cycle Sub-Camera",
          "actions/camera-controls/camera-controls.ts",
          "noteCameraKeyTap(settingKey);",
          "tapCycleBinding",
        ],
        [
          "Replay Control's dial io",
          "actions/replay-control/replay-control.ts",
          "noteCameraKeyTap(settingKey);",
          "tapBinding",
        ],
        [
          "Replay Control's Next / Previous Car keys",
          "actions/replay-control/replay-control.ts",
          "noteCameraKeyTap(carKey);",
          "tapCarCycleBinding",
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

      describe("a tap through a dial io is followed to the plumbing that can stand behind the io (#1805)", () => {
        const scanOf = (files: Record<string, string>): CameraScan["keyTaps"] =>
          scanCameraSends(new Map(Object.entries({ "keys.ts": KEYS, "note.ts": NOTE, ...files })), PLANTED_NOTE_OPTIONS)
            .keyTaps;
        const judged = (files: Record<string, string>): string[] =>
          scanOf(files).map((tap) => `${tap.file}:${tap.line} ${tap.context} ${tap.noted}`);
        /** The Track Order turn: a camera key tapped on an io of the type `io`, imported from `types.ts` beside it. */
        const mode = (io: string): string =>
          `${WAITER_IMPORT}import { CAR_CYCLE_BINDING_KEYS } from "../../keys.js";\n` +
          `import type { ${io} } from "./types.js";\n` +
          `export function turn(io: ${io}): void {\n` +
          `  void requestCameraSwitch(() => io.tapBinding(CAR_CYCLE_BINDING_KEYS.next), ${OPTS});\n` +
          `}\n`;
        /** The dial's io and the host behind it, each with a member no other action's has. */
        const TYPES =
          `export interface XIo {\n  readonly dial: "x";\n  tapBinding(key: string): Promise<boolean>;\n}\n` +
          `export interface XHost {\n  readonly action: "x";\n  tapBinding(key: string): Promise<boolean>;\n}\n`;
        /** The surface's io: plumbing that hands the key on to its host. */
        const SURFACE =
          `import type { XHost, XIo } from "./types.js";\n` +
          `export const makeIo = (host: XHost): XIo => ({\n` +
          `  dial: "x",\n` +
          `  tapBinding: (settingKey: string) => host.tapBinding(settingKey),\n` +
          `});\n`;
        /** An action whose io object, typed by `members`, taps the action's own sender, after `note`. */
        const host = (name: string, members: string, note: string, importNote = "../../note.js"): string =>
          `import { noteCameraKeyTap } from "${importNote}";\n` +
          `export class ${name} {\n` +
          `  readonly io = {\n` +
          `${members}` +
          `    tapBinding: (settingKey: string) => {\n` +
          `${note}` +
          `      return this.tapBinding(settingKey);\n` +
          `    },\n` +
          `  };\n` +
          `}\n`;
        const NOTED = `      noteCameraKeyTap(settingKey);\n`;
        const X_HOST = `    action: "x" as const, dial: "host" as const,\n`;
        const X = { "actions/x/mode.ts": mode("XIo"), "actions/x/types.ts": TYPES, "actions/x/surface.ts": SURFACE };

        it("judges the tap of the plumbing behind the io, and names the way there", () => {
          const noted = scanOf({ ...X, "actions/x/host.ts": host("Host", X_HOST, NOTED) });

          expect(noted).toMatchObject([
            {
              file: "actions/x/host.ts",
              line: 7,
              context: "tapBinding",
              noted: true,
              source: "actions/x/mode.ts:6 → actions/x/surface.ts:4",
            },
          ]);
          expect(unnoted(scanOf({ ...X, "actions/x/host.ts": host("Host", X_HOST, "") }))).toEqual([
            "actions/x/host.ts:6 tapBinding: no noteCameraKeyTap(…) in the same function body",
          ]);
        });

        it("judges a host of the io's own shape in another folder: without the note it fails, whatever noted plumbing sits beside the send", () => {
          // The io's real host lives in another folder and makes no note. Beside the send sits another action's
          // noted plumbing: the folder rule judged that one alone, and passed. Both are judged now.
          expect(
            judged({
              ...X,
              "shared/host.ts": host("Host", X_HOST, "", "../note.js"),
              "actions/x/decoy.ts": host("Decoy", `    action: "decoy" as const,\n`, NOTED),
            }),
          ).toEqual(["actions/x/decoy.ts:7 tapBinding true", "shared/host.ts:6 tapBinding false"]);
        });

        it("judges the plumbing of an io typed by its class in whatever folder, and every wrapper of its shape beside the send", () => {
          const direct =
            `${WAITER_IMPORT}import { CAR_CYCLE_BINDING_KEYS } from "../../keys.js";\n` +
            `import type { Host } from "../../shared/host.js";\n` +
            `export function turn(host: Host): void {\n` +
            `  void requestCameraSwitch(() => host.io.tapBinding(CAR_CYCLE_BINDING_KEYS.next), ${OPTS});\n` +
            `}\n`;

          expect(
            judged({
              "actions/x/mode.ts": direct,
              "shared/host.ts": host("Host", "", "", "../note.js"),
              "actions/x/decoy.ts": host("Decoy", "", NOTED),
            }),
          ).toEqual(["actions/x/decoy.ts:6 tapBinding true", "shared/host.ts:5 tapBinding false"]);
          expect(
            judged({
              "actions/x/mode.ts": direct,
              "shared/host.ts": host("Host", "", NOTED, "../note.js"),
              "actions/x/other.ts": host("Other", "", ""),
            }),
          ).toEqual(["actions/x/other.ts:5 tapBinding false", "shared/host.ts:6 tapBinding true"]);
        });

        it("leaves alone a wrapper beside the send whose shape is another's: another action's, without the note", () => {
          // The folder rule judged every wrapper of the name in the folder, and failed this one: its `action` and
          // `dial` are another's, so it is neither this io nor its host, nor a part of either.
          expect(
            judged({
              ...X,
              "actions/x/host.ts": host("Host", X_HOST, NOTED),
              "actions/x/other.ts": host("Other", `    action: "other" as const, dial: "other" as const,\n`, ""),
              "actions/y/other.ts": host("Other", "", ""),
            }),
          ).toEqual(["actions/x/host.ts:7 tapBinding true"]);
        });

        it("judges every plumbing of the host's own shape, wherever it is: the scan cannot tell which it is", () => {
          expect(
            judged({
              ...X,
              "actions/x/host.ts": host("Host", X_HOST, NOTED),
              "actions/y/twin.ts": host("Twin", X_HOST, ""),
            }),
          ).toEqual(["actions/x/host.ts:7 tapBinding true", "actions/y/twin.ts:6 tapBinding false"]);
        });

        it("judges plumbing beside the send whose object literal is only a part of the io: spread, merged or cast into it", () => {
          // Each literal holding the plumbing lacks the host's `action`, so by its own type it is not the host: an
          // io assembled around it is. Beside the send it stands, since nothing in its shape is another's.
          const part = `{ tapBinding: (settingKey: string) => this.tapBinding(settingKey) }`;
          const built = (io: string, before = ""): string =>
            `export class Built {\n${before}  readonly io = ${io};\n}\n`;
          const judgedWith = (file: string): string[] =>
            judged({ ...X, "actions/x/host.ts": host("Host", X_HOST, NOTED), "actions/x/built.ts": file });
          const HOST = "actions/x/host.ts:7 tapBinding true";

          expect(judgedWith(built(`{ ...${part}, action: "x" as const }`))).toEqual([
            "actions/x/built.ts:2 tapBinding false",
            HOST,
          ]);
          expect(
            judgedWith(built(`{ ...this.base, action: "x" as const }`, `  private readonly base = ${part};\n`)),
          ).toEqual(["actions/x/built.ts:2 tapBinding false", HOST]);
          expect(
            judgedWith(
              `export class Built {\n` +
                `  make(): unknown {\n` +
                `    const base = ${part};\n` +
                `    return { ...base, action: "x" as const };\n` +
                `  }\n` +
                `}\n`,
            ),
          ).toEqual(["actions/x/built.ts:3 tapBinding false", HOST]);
          expect(judgedWith(built(`Object.assign(${part}, { action: "x" as const })`))).toEqual([
            "actions/x/built.ts:2 tapBinding false",
            HOST,
          ]);
          expect(judgedWith(built(`${part} as unknown as XHost`))).toEqual([
            "actions/x/built.ts:2 tapBinding false",
            HOST,
          ]);
          expect(
            judgedWith(
              `export class Built {\n` +
                `  make(): unknown {\n` +
                `    const base = ${part};\n` +
                `    return base as unknown;\n` +
                `  }\n` +
                `}\n`,
            ),
          ).toEqual(["actions/x/built.ts:3 tapBinding false", HOST]);
        });

        it("judges plumbing beside the send whose literal reaches the io from where it is not written: returned, passed in, stored, then spread", () => {
          // The second read's shape (#1805): the literal with the plumbing is a function's result, an argument or a
          // constructor's, and what is spread is that call, parameter or field. Each use of a part is traced back
          // to the literals it can hold.
          const part = `{ tapBinding: (settingKey: string) => this.tapBinding(settingKey) }`;
          const BASE = `{ tapBinding(key: string): unknown }`;
          const judgedWith = (file: string): string[] =>
            judged({ ...X, "actions/x/host.ts": host("Host", X_HOST, NOTED), "actions/x/built.ts": file });
          const HOST = "actions/x/host.ts:7 tapBinding true";
          const returned =
            `export class Built {\n` +
            `  private makeBase(): ${BASE} {\n` +
            `    return ${part};\n` +
            `  }\n` +
            `  readonly io = { ...this.makeBase(), action: "x" as const };\n` +
            `}\n`;
          const throughConst =
            `export class Built {\n` +
            `  private makeBase = (): ${BASE} => (${part});\n` +
            `  make(): unknown {\n` +
            `    const base = this.makeBase();\n` +
            `    return { ...base, action: "x" as const };\n` +
            `  }\n` +
            `}\n`;
          const passedIn =
            `const build = (base: ${BASE}) => ({ ...base, action: "x" as const });\n` +
            `export class Built {\n` +
            `  readonly io = build(${part});\n` +
            `}\n`;
          const stored =
            `class Wrap {\n` +
            `  constructor(private readonly base: ${BASE}) {}\n` +
            `  io(): unknown {\n` +
            `    return { ...this.base, action: "x" as const };\n` +
            `  }\n` +
            `}\n` +
            `export class Built {\n` +
            `  readonly wrap = new Wrap(${part});\n` +
            `}\n`;
          const assigned =
            `class Wrap {\n` +
            `  private base: ${BASE} | undefined;\n` +
            `  take(base: ${BASE}): void {\n` +
            `    this.base = base;\n` +
            `  }\n` +
            `  io(): unknown {\n` +
            `    return { ...this.base, action: "x" as const };\n` +
            `  }\n` +
            `}\n` +
            `export class Built {\n` +
            `  readonly wrap = new Wrap();\n` +
            `  start(): void {\n` +
            `    this.wrap.take(${part});\n` +
            `  }\n` +
            `}\n`;
          // A parameter's default is what it holds when the call passes nothing.
          const defaulted =
            `export class Built {\n` +
            `  private build(base: ${BASE} = ${part}): unknown {\n` +
            `    return { ...base, action: "x" as const };\n` +
            `  }\n` +
            `  readonly io = this.build();\n` +
            `}\n`;
          // A name that gets the part after its declaration: the assignment is traced like the declaration.
          const assignedLater = (assign: string, close = ""): string =>
            `export class Built {\n` +
            `  make(): unknown {\n` +
            `    let base: ${BASE} | undefined;\n` +
            `    ${assign}${part}${close};\n` +
            `    return { ...base, action: "x" as const };\n` +
            `  }\n` +
            `}\n`;
          const chosen = `export class Built {\n  readonly io = { ...(Date.now() > 0 ? ${part} : undefined), action: "x" as const };\n}\n`;
          const outside =
            `import { merge } from "@iracedeck/elsewhere";\n` +
            `export class Built {\n` +
            `  readonly io = merge(${part}, { action: "x" as const }) as unknown;\n` +
            `}\n`;

          expect({
            returned: judgedWith(returned),
            throughConst: judgedWith(throughConst),
            passedIn: judgedWith(passedIn),
            stored: judgedWith(stored),
            assigned: judgedWith(assigned),
            chosen: judgedWith(chosen),
            assignedLater: judgedWith(assignedLater("base = ")),
            assignedIfUnset: judgedWith(assignedLater("base ??= ")),
            assignedInPattern: judgedWith(assignedLater("[base] = [", "]")),
            assignedOverDefault: judgedWith(assignedLater("[base = undefined] = [", "]")),
            defaulted: judgedWith(defaulted),
            outside: judgedWith(outside),
          }).toEqual({
            returned: ["actions/x/built.ts:3 tapBinding false", HOST],
            throughConst: ["actions/x/built.ts:2 tapBinding false", HOST],
            passedIn: ["actions/x/built.ts:3 tapBinding false", HOST],
            stored: ["actions/x/built.ts:8 tapBinding false", HOST],
            assigned: ["actions/x/built.ts:13 tapBinding false", HOST],
            chosen: ["actions/x/built.ts:2 tapBinding false", HOST],
            assignedLater: ["actions/x/built.ts:4 tapBinding false", HOST],
            assignedIfUnset: ["actions/x/built.ts:4 tapBinding false", HOST],
            assignedInPattern: ["actions/x/built.ts:4 tapBinding false", HOST],
            assignedOverDefault: ["actions/x/built.ts:4 tapBinding false", HOST],
            defaulted: ["actions/x/built.ts:2 tapBinding false", HOST],
            outside: ["actions/x/built.ts:3 tapBinding false", HOST],
          });
        });

        it("leaves alone a literal of another shape beside the send, passed in and returned whole", () => {
          // The shape of every other action's dial host in the real sources: a constructor's argument, kept whole.
          const whole = `{ action: "other" as const, dial: "other" as const, tapBinding: (settingKey: string) => this.tapBinding(settingKey) }`;
          const kept =
            `class Surface {\n` +
            `  constructor(private readonly host: { readonly action: "other"; tapBinding(key: string): unknown }) {}\n` +
            `  turn(): unknown {\n` +
            `    return this.host.tapBinding("ordinaryKey");\n` +
            `  }\n` +
            `}\n` +
            `export class Other {\n` +
            `  readonly surface = new Surface(${whole});\n` +
            `  make() {\n` +
            `    return ${whole};\n` +
            `  }\n` +
            `  readonly made = this.make();\n` +
            `}\n`;

          expect(
            judged({ ...X, "actions/x/host.ts": host("Host", X_HOST, NOTED), "actions/x/other.ts": kept }),
          ).toEqual(["actions/x/host.ts:7 tapBinding true"]);
        });

        it("follows plumbing held under another name: a property holding a method", () => {
          const forwarding =
            `import { noteCameraKeyTap } from "../../note.js";\n` +
            `import { Action } from "@iracedeck/deck-iracing";\n` +
            // An arrow field, so its `this` is the action, whose sender is the base's: called as the io's
            // `tapBinding`, an unbound method's `this` would be the io, and its tap the io's own plumbing again.
            `export class Host extends Action {\n` +
            `  private readonly forward = (settingKey: string): Promise<boolean> => {\n` +
            `    return this.tapBinding(settingKey);\n` +
            `  };\n` +
            `  readonly io = { action: "x" as const, tapBinding: this.forward };\n` +
            `}\n`;

          expect(judged({ ...X, "actions/x/host.ts": forwarding })).toEqual(["actions/x/host.ts:5 forward false"]);
          expect(
            judged({
              ...X,
              "actions/x/host.ts": forwarding.replace(
                "    return this.tapBinding",
                "    noteCameraKeyTap(settingKey);\n    return this.tapBinding",
              ),
            }),
          ).toEqual(["actions/x/host.ts:6 forward true"]);
        });

        it("judges an io with a member its host's type does not name: the extra member takes nothing from what it can stand behind", () => {
          // The checker refuses a literal with an excess member where it is written; handed on, it is the host.
          expect(
            judged({
              ...X,
              "actions/x/host.ts": host("Host", X_HOST, NOTED),
              "actions/y/twin.ts": host("Twin", `${X_HOST}    label: "twin",\n`, ""),
            }),
          ).toEqual(["actions/x/host.ts:7 tapBinding true", "actions/y/twin.ts:7 tapBinding false"]);
        });

        it("follows a call on a class io itself: a this whose class declares the sender is that io, not the action", () => {
          // The io is a class with a `tapBinding` and a `holdBinding` of its own: its `this.holdBinding(…)` is its
          // own plumbing, noted or not, and the tap is the host's, behind it.
          const classIo =
            `import { noteCameraKeyTap } from "../../note.js";\n` +
            `import type { XHost } from "./types.js";\n` +
            `export class Io {\n` +
            `  readonly dial = "x" as const;\n` +
            `  constructor(private readonly host: XHost) {}\n` +
            `  tapBinding(settingKey: string): Promise<boolean> {\n` +
            `    noteCameraKeyTap(settingKey);\n` +
            `    return this.holdBinding(settingKey);\n` +
            `  }\n` +
            `  holdBinding(settingKey: string): Promise<boolean> {\n` +
            `    return this.host.tapBinding(settingKey);\n` +
            `  }\n` +
            `}\n`;
          const files = { ...X, "actions/x/surface.ts": classIo };

          expect(judged({ ...files, "actions/x/host.ts": host("Host", X_HOST, "") })).toEqual([
            "actions/x/host.ts:6 tapBinding false",
          ]);
          expect(judged({ ...files, "actions/x/host.ts": host("Host", X_HOST, NOTED) })).toEqual([
            "actions/x/host.ts:7 tapBinding true",
          ]);
        });

        it("judges a part of an io typed by a class, beside the send: the class's own noted sender does not answer for it", () => {
          const classHost =
            `import { Action } from "@iracedeck/deck-iracing";\n` +
            `import { noteCameraKeyTap } from "../../note.js";\n` +
            `export class CHost extends Action {\n` +
            `  readonly action = "x" as const;\n` +
            `  tapBinding(key: string): Promise<boolean> {\n` +
            `    noteCameraKeyTap(key);\n` +
            `    return super.tapBinding(key);\n` +
            `  }\n` +
            `}\n`;
          const direct =
            `${WAITER_IMPORT}import { CAR_CYCLE_BINDING_KEYS } from "../../keys.js";\n` +
            `import type { CHost } from "./chost.js";\n` +
            `export function turn(host: CHost): void {\n` +
            `  void requestCameraSwitch(() => host.tapBinding(CAR_CYCLE_BINDING_KEYS.next), ${OPTS});\n` +
            `}\n`;
          const built =
            `export class Built {\n` +
            `  private readonly partial = { tapBinding: (settingKey: string) => this.tapBinding(settingKey) };\n` +
            `  readonly io = { ...this.partial, action: "x" as const };\n` +
            `}\n`;
          const whole = `export class Whole {\n  readonly io = { action: "other" as const, tapBinding: (settingKey: string) => this.tapBinding(settingKey) };\n}\n`;

          expect(
            judged({ "actions/x/mode.ts": direct, "actions/x/chost.ts": classHost, "actions/x/built.ts": built }),
          ).toEqual(["actions/x/built.ts:2 tapBinding false", "actions/x/chost.ts:7 tapBinding true"]);
          // A whole literal of another shape, never made a part of anything, is still not the class's.
          expect(
            judged({ "actions/x/mode.ts": direct, "actions/x/chost.ts": classHost, "actions/x/whole.ts": whole }),
          ).toEqual(["actions/x/chost.ts:7 tapBinding true"]);
        });

        it('judges a part stored by a bracket write, beside the send: this["base"] = base is the member base', () => {
          const part = `{ tapBinding: (settingKey: string) => this.tapBinding(settingKey) }`;
          const bracketed =
            `class Wrap {\n` +
            `  private base: { tapBinding(key: string): unknown } | undefined;\n` +
            `  take(base: { tapBinding(key: string): unknown }): void {\n` +
            `    this["base"] = base;\n` +
            `  }\n` +
            `  io(): unknown {\n` +
            `    return { ...this.base, action: "x" as const };\n` +
            `  }\n` +
            `}\n` +
            `export class Built {\n` +
            `  readonly wrap = new Wrap();\n` +
            `  start(): void {\n` +
            `    this.wrap.take(${part});\n` +
            `  }\n` +
            `}\n`;

          expect(
            judged({ ...X, "actions/x/host.ts": host("Host", X_HOST, NOTED), "actions/x/built.ts": bracketed }),
          ).toEqual(["actions/x/built.ts:13 tapBinding false", "actions/x/host.ts:7 tapBinding true"]);
        });

        it("fails a host that hands the key to no key sender, though a compatible host beside it makes a noted tap", () => {
          // The io's host beside the send forwards the key through something that is no key sender, so where it
          // goes is out of sight. A twin's noted tap beside it says nothing of it.
          const silent = (forward: string, head = ""): string =>
            `${head}export class Host {\n` +
            `  readonly io = {\n` +
            `    action: "x" as const, dial: "host" as const,\n` +
            `    tapBinding: (settingKey: string) => ${forward},\n` +
            `  };\n` +
            `}\n`;
          const twin = { "actions/x/twin.ts": host("Twin", X_HOST, NOTED) };
          const why = (line: number): string =>
            `actions/x/host.ts:${line} tapBinding: it can stand behind host.tapBinding and hands the key to no key sender (reached from actions/x/mode.ts:6 → actions/x/surface.ts:4), so the note cannot be checked`;
          const emitted = { ...X, ...twin, "actions/x/host.ts": silent("this.emit({ key: settingKey })") };
          const called = {
            ...X,
            ...twin,
            "actions/x/host.ts": silent("forward(settingKey)", `import { forward } from "@iracedeck/elsewhere";\n`),
          };

          expect(judged(emitted)).toEqual([
            "actions/x/host.ts:4 tapBinding false",
            "actions/x/twin.ts:7 tapBinding true",
          ]);
          expect(unnoted(scanOf(emitted))).toEqual([why(4)]);
          expect(judged(called)).toEqual([
            "actions/x/host.ts:5 tapBinding false",
            "actions/x/twin.ts:7 tapBinding true",
          ]);
          expect(unnoted(scanOf(called))).toEqual([why(5)]);
          // Two compatible hosts, each with a noted tap of its own: every route reaches a checked tap.
          expect(judged({ ...X, ...twin, "actions/x/host.ts": host("Host", X_HOST, NOTED) })).toEqual([
            "actions/x/host.ts:7 tapBinding true",
            "actions/x/twin.ts:7 tapBinding true",
          ]);
        });

        it("holds a send to its own folder: a tap in another folder is judged and never answers for it", () => {
          // Each shape passed while the following read every folder alike, a noted host elsewhere answering for
          // the send; the folder rule before it refused them all (twin-probed against that scanner).
          const elsewhere = { "actions/y/twin.ts": host("Twin", X_HOST, NOTED) };
          const loop =
            `export class Loop {\n` +
            `  readonly io = {\n` +
            `    action: "x" as const, dial: "host" as const,\n` +
            `    tapBinding: (settingKey: string): Promise<boolean> => this.io.holdBinding(settingKey),\n` +
            `    holdBinding: (settingKey: string): Promise<boolean> => this.io.tapBinding(settingKey),\n` +
            `  };\n` +
            `}\n`;
          const superIo =
            `import { noteCameraKeyTap } from "../../note.js";\n` +
            `import type { XHost } from "./types.js";\n` +
            `export class BaseIo {\n` +
            `  readonly dial = "x" as const;\n` +
            `  constructor(protected readonly host: XHost) {}\n` +
            `  holdBinding(settingKey: string): Promise<boolean> {\n` +
            `    return this.host.tapBinding(settingKey);\n` +
            `  }\n` +
            `}\n` +
            `export class Io extends BaseIo {\n` +
            `  tapBinding(settingKey: string): Promise<boolean> {\n` +
            `    noteCameraKeyTap(settingKey);\n` +
            `    return super.holdBinding(settingKey);\n` +
            `  }\n` +
            `}\n`;
          const noTapBeside = expect.stringMatching(
            /^actions\/x\/mode\.ts:6 turn: nothing in actions\/x that can stand behind io\.tapBinding taps a key on the action's own sender/,
          );

          // A host beside the send that only hands the key back to itself, and a noted twin elsewhere.
          expect(unnoted(scanOf({ ...X, ...elsewhere, "actions/x/loop.ts": loop }))).toEqual([noTapBeside]);
          // An io that notes and calls its scanned base's `super.holdBinding(…)`: the base's plumbing, followed to
          // a host elsewhere that makes no note.
          expect(
            unnoted(scanOf({ ...X, "actions/x/surface.ts": superIo, "actions/y/host.ts": host("Host", X_HOST, "") })),
          ).toEqual([noTapBeside, "actions/y/host.ts:6 tapBinding: no noteCameraKeyTap(…) in the same function body"]);
          // The same io with its host beside it, noted: the tap is the host's, not the io's own `super` call.
          expect(
            judged({ ...X, "actions/x/surface.ts": superIo, "actions/x/host.ts": host("Host", X_HOST, NOTED) }),
          ).toEqual(["actions/x/host.ts:7 tapBinding true"]);
        });

        it("judges a part of an io beside the send however it gets there: a callback's parameter, a destructuring, an array, a cast instance", () => {
          // No trace of where a part goes: beside the send, plumbing stands unless its shape is another's.
          const part = `{ tapBinding: (settingKey: string) => this.tapBinding(settingKey) }`;
          const beside = (file: string): string[] =>
            judged({ ...X, "actions/x/host.ts": host("Host", X_HOST, NOTED), "actions/x/built.ts": file });
          const HOST = "actions/x/host.ts:7 tapBinding true";

          expect({
            callback: beside(
              `export class Built {\n  readonly ios = [${part}].map((base) => ({ ...base, action: "x" as const }));\n}\n`,
            ),
            destructured: beside(
              `export class Built {\n  make(): unknown {\n    const { base } = { base: ${part} };\n    return { ...base, action: "x" as const };\n  }\n}\n`,
            ),
            element: beside(
              `export class Built {\n  make(): unknown {\n    const parts = [${part}];\n    return { ...parts[0], action: "x" as const };\n  }\n}\n`,
            ),
            instance: beside(
              `declare function tapBinding(key: string): Promise<boolean>;\n` +
                `class OtherIo {\n  tapBinding(settingKey: string): Promise<boolean> {\n    return tapBinding(settingKey);\n  }\n}\n` +
                `export const cast = new OtherIo() as unknown;\n`,
            ),
          }).toEqual({
            callback: ["actions/x/built.ts:2 tapBinding false", HOST],
            destructured: ["actions/x/built.ts:3 tapBinding false", HOST],
            element: ["actions/x/built.ts:3 tapBinding false", HOST],
            instance: ["actions/x/built.ts:4 tapBinding false", HOST],
          });
        });

        it("follows a call on the io itself: an object-literal method's this is the io, not the action", () => {
          // The io's `tapBinding` is a method of the literal, so its `this.holdBinding(…)` is the io's own
          // plumbing, noted or not; the tap is the arrow's `this.tapBinding(…)`, whose `this` is the action.
          const viaIo = (note: string): string =>
            `import { noteCameraKeyTap } from "../../note.js";\n` +
            `export class Host {\n` +
            `  readonly io = {\n` +
            `    action: "x" as const,\n` +
            `    tapBinding(settingKey: string): Promise<boolean> {\n` +
            `      noteCameraKeyTap(settingKey);\n` +
            `      return this.holdBinding(settingKey);\n` +
            `    },\n` +
            `    holdBinding: (settingKey: string): Promise<boolean> => {\n` +
            `${note}` +
            `      return this.tapBinding(settingKey);\n` +
            `    },\n` +
            `  };\n` +
            `}\n`;

          expect(judged({ ...X, "actions/x/host.ts": viaIo("") })).toEqual(["actions/x/host.ts:10 holdBinding false"]);
          expect(judged({ ...X, "actions/x/host.ts": viaIo(NOTED) })).toEqual([
            "actions/x/host.ts:11 holdBinding true",
          ]);
        });

        it("fails a route that hands the key to a port nothing scanned stands behind, though another route reaches a noted tap", () => {
          const twin =
            // A port of a shape nothing beside the send has: the host's and the io's `dial` are another's.
            `interface Port {\n  readonly dial: "port";\n  tapBinding(key: string): Promise<boolean>;\n}\n` +
            `export class Twin {\n` +
            `  constructor(private readonly port: Port) {}\n` +
            `  readonly io = { action: "x" as const, dial: "host" as const, tapBinding: (settingKey: string) => this.port.tapBinding(settingKey) };\n` +
            `}\n`;
          const files = { ...X, "actions/x/host.ts": host("Host", X_HOST, NOTED), "actions/y/twin.ts": twin };

          expect(judged(files)).toEqual([
            "actions/x/host.ts:7 tapBinding true",
            "actions/y/twin.ts:7 tapBinding false",
          ]);
          expect(unnoted(scanOf(files))).toEqual([
            "actions/y/twin.ts:7 tapBinding: nothing that can stand behind this.port.tapBinding taps a key on the action's own sender (reached from actions/x/mode.ts:6 → actions/x/surface.ts:4), so the note cannot be checked",
          ]);
          // The same twin with a port something scanned can stand behind, noted: every route reaches a checked tap.
          expect(
            judged({
              ...files,
              "actions/y/port.ts": host("Remote", `    dial: "port" as const,\n`, NOTED),
            }),
          ).toEqual(["actions/x/host.ts:7 tapBinding true", "actions/y/port.ts:7 tapBinding true"]);
        });

        it("fails a send it cannot follow to a tap: nothing behind the io, plumbing that hands the key back, plumbing that taps nothing", () => {
          const circular =
            `import type { XHost, XIo } from "./types.js";\n` +
            `export const makeIo = (host: XHost): XIo => {\n` +
            `  const io: XIo = { dial: "x", tapBinding: (settingKey: string) => io.tapBinding(settingKey) };\n` +
            `  void host;\n` +
            `  return io;\n` +
            `};\n`;
          const silent = SURFACE.replace(
            "host.tapBinding(settingKey)",
            "Promise.resolve(settingKey.length > 0 && host !== undefined)",
          );
          const why = (through: string): string =>
            `actions/x/mode.ts:6 turn: nothing in actions/x that can stand behind io.tapBinding taps a key on the action's own sender${through}, so the note cannot be checked`;

          // No plumbing at all, another action's alone beside it and a noted one of its shape in another folder, the
          // surface with no host behind it, a cycle, and a dead end.
          expect(unnoted(scanOf({ "actions/x/mode.ts": mode("XIo"), "actions/x/types.ts": TYPES }))).toEqual([why("")]);
          expect(
            unnoted(
              scanOf({
                "actions/x/mode.ts": mode("XIo"),
                "actions/x/types.ts": TYPES,
                "actions/x/other.ts": host("Other", `    dial: "other" as const,\n`, NOTED),
                "actions/y/twin.ts": host("Twin", `    dial: "x" as const,\n`, NOTED),
              }),
            ),
            // The twin elsewhere is the io's shape and noted: followed and judged, it still does not answer for the send.
          ).toEqual([why(" (followed through actions/y/twin.ts:5)")]);
          expect(unnoted(scanOf(X))).toEqual([why(" (followed through actions/x/surface.ts:4)")]);
          expect(unnoted(scanOf({ ...X, "actions/x/surface.ts": circular }))).toEqual([
            why(" (followed through actions/x/surface.ts:3)"),
          ]);
          expect(unnoted(scanOf({ ...X, "actions/x/surface.ts": silent }))).toEqual([
            why(" (followed through actions/x/surface.ts:4)"),
          ]);
        });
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

      describe("the note names the tap's key by its binding, not by its text (#1805)", () => {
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
          ).toEqual([`shadowed: ${other} settingKey`]);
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

        it("fails a var declared twice, or read before its declaration: neither holds the name the note was given", () => {
          const names = `    void [settingKey, direction];\n    const next = CAR_CYCLE_BINDING_KEYS.next;\n    const previous = CAR_CYCLE_BINDING_KEYS.previous;\n`;
          const twice = "it is declared more than once, so its value can change between the two";

          expect(
            judged({
              // Master's text compare refused this one: the tap's `k` was followed to its first declaration.
              redeclared:
                `${names}    var k = next;\n` +
                `    noteCameraKeyTap(next);\n` +
                `    var k = previous;\n` +
                `    return this.tapBinding(k);\n`,
              redeclaredSameName:
                `${names}    var key = next;\n` +
                `    noteCameraKeyTap(key);\n` +
                `    var key = previous;\n` +
                `    return this.tapBinding(key);\n`,
              hoisted:
                `${names}    noteCameraKeyTap(next);\n` +
                `    const sent = this.tapBinding(k);\n` +
                `    var k = next;\n` +
                `    return sent;\n`,
            }),
          ).toEqual([
            `redeclared: ${unsure("k", twice)}`,
            `redeclaredSameName: ${unsure("key", twice)}`,
            `hoisted: ${other} k`,
          ]);
          expect(
            judged({
              constOfName: `${names}    const k = next;\n    noteCameraKeyTap(next);\n    return this.tapBinding(k);\n`,
              letOfName: `${names}    let k = next;\n    noteCameraKeyTap(next);\n    return this.tapBinding(k);\n`,
              varItself: `${names}    var k = next;\n    noteCameraKeyTap(k);\n    return this.tapBinding(k);\n`,
            }),
          ).toEqual(["constOfName: noted", "letOfName: noted", "varItself: noted"]);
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
            `index: ${unsure('CAR_CYCLE_BINDING_KEYS[direction === "next" ? "previous" : from]', "it is not a name or a member of one, so the scan cannot follow it")}`,
            `table: ${other} SUB_CAMERA_BINDING_KEYS.next`,
          ]);
        });

        it("passes the same binding however it is written: a const of the name, a quoted member, a wrapper, an import's two names", () => {
          expect(
            judged(
              {
                alias:
                  `    void direction;\n` +
                  `    const key = settingKey;\n` +
                  `    noteCameraKeyTap(key);\n` +
                  `    return this.tapBinding(settingKey);\n`,
                aliasOfAlias:
                  `    void direction;\n` +
                  `    const first = settingKey;\n` +
                  `    const second = first;\n` +
                  `    noteCameraKeyTap(second);\n` +
                  `    return this.tapBinding(settingKey);\n`,
                quoted:
                  `    void [settingKey, direction];\n` +
                  `    noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS["next"]);\n` +
                  `    return this.tapBinding(CAR_CYCLE_BINDING_KEYS.next);\n`,
                wrapped:
                  `    void direction;\n` +
                  `    noteCameraKeyTap(settingKey as string);\n` +
                  `    return this.tapBinding((settingKey)!);\n`,
                wrappedMember:
                  `    void [settingKey, direction];\n` +
                  `    noteCameraKeyTap((CAR_CYCLE_BINDING_KEYS as { next: string }).next);\n` +
                  `    return this.tapBinding(CAR_CYCLE_BINDING_KEYS.next);\n`,
                imported:
                  `    void [settingKey, direction];\n` +
                  `    noteCameraKeyTap(Keys.next);\n` +
                  `    return this.tapBinding(CAR_CYCLE_BINDING_KEYS.next);\n`,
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
              },
              `import { CAR_CYCLE_BINDING_KEYS as Keys } from "./keys.js";\n`,
            ),
          ).toEqual([
            "alias: noted",
            "aliasOfAlias: noted",
            "quoted: noted",
            "wrapped: noted",
            "wrappedMember: noted",
            "imported: noted",
            "indexed: noted",
            "indexedBesideAWrite: noted",
            "snapshot: noted",
          ]);
        });

        it("fails a key imported from outside the scanned files: nothing shows it is not assigned again there", () => {
          // The second read's shape (#1805): a `let` another module exports and reassigns reads as a plain name
          // here. `CAR_CYCLE_BINDING_KEYS` from a package is one such, and a const holding it follows it nowhere.
          const outside = (body: string): string =>
            `${WAITER_IMPORT}import { CAR_CYCLE_BINDING_KEYS, setKey } from "@iracedeck/elsewhere";\n` +
            `import { noteCameraKeyTap } from "./note.js";\n` +
            `export class Action {\n` +
            `  press(): void {\n` +
            `    void requestCameraSwitch(() => {\n${body}    }, ${OPTS});\n` +
            `  }\n` +
            `}\n`;
          const whyOf = (body: string): (string | undefined)[] =>
            tapsOf({ "a.ts": outside(body) }).map((tap) => (tap.noted ? "noted" : tap.why));
          const imported =
            "it is imported from outside the scanned files, where nothing shows it is not assigned again";

          expect(
            whyOf(
              `      const key = CAR_CYCLE_BINDING_KEYS;\n` +
                `      noteCameraKeyTap(key);\n` +
                `      setKey("other");\n` +
                `      return this.tapBinding(CAR_CYCLE_BINDING_KEYS);\n`,
            ),
          ).toEqual([unsure("CAR_CYCLE_BINDING_KEYS", imported)]);
          expect(
            whyOf(
              `      noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS);\n` +
                `      setKey("other");\n` +
                `      return this.tapBinding(CAR_CYCLE_BINDING_KEYS);\n`,
            ),
          ).toEqual([unsure("CAR_CYCLE_BINDING_KEYS", imported)]);
          // Read off a table of the outside module: the table's name is the import, and as unsure.
          expect(
            whyOf(
              `      noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS.next);\n` +
                `      return this.tapBinding(CAR_CYCLE_BINDING_KEYS.next);\n`,
            ),
          ).toEqual([unsure("CAR_CYCLE_BINDING_KEYS.next", imported)]);
          // A const that read it once is its own binding: the note and the tap of that const are one key.
          expect(
            whyOf(
              `      const key = CAR_CYCLE_BINDING_KEYS;\n` +
                `      noteCameraKeyTap(key);\n` +
                `      setKey("other");\n` +
                `      return this.tapBinding(key);\n`,
            ),
          ).toEqual(["noted"]);
        });

        it("passes a member another function writes: only a write in the tap's own body is in sight", () => {
          expect(
            judged({
              reads:
                `    const keys: Record<string, string> = { ...CAR_CYCLE_BINDING_KEYS };\n` +
                `    void [settingKey, direction];\n` +
                `    noteCameraKeyTap(keys.next);\n` +
                `    return this.tapBinding(keys.next);\n`,
              writes:
                `    const table: Record<string, string> = {};\n` +
                `    table.next = settingKey + direction;\n` +
                `    return Promise.resolve(true);\n`,
            }),
          ).toEqual(["reads: noted"]);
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
        ["c.ts", "export function c(): void {\n  // engineEnv().camera()\n  engineEnv().replay().pause();\n}\n"],
      ]);

      expect(engineCameraReaches(planted)).toEqual([
        { file: "a.ts", line: 2 },
        { file: "b.ts", line: 2 },
      ]);
    });

    it("only the two lap presses reach the injected camera, each named with a reason", () => {
      const reaches = engineCameraReaches(readProductionSources(ENGINE_ROOT));

      expect([...new Set(reaches.map((reach) => reach.file))].sort()).toEqual(Object.keys(ENGINE_CAMERA_USERS).sort());
      expect(Object.entries(ENGINE_CAMERA_USERS).filter(([, reason]) => reason.trim() === "")).toEqual([]);
      // 3 in fastest-lap-press.ts and 1 bound reach in race-start-press.ts on 2026-10-31.
      expect(reaches.length).toBeGreaterThanOrEqual(4);
    });
  });
});
