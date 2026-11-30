/**
 * Every audio owner stops its own sound at a pause (issue #1759, spec
 * decision 4): each module that plays on a mixer channel outside the scenario
 * engine subscribes to `sim.pauseChanged` on the bus it registers with and
 * stops its channel there, never relying on another owner to stop it. A new
 * imperative engine that plays and forgets the subscription keeps sounding
 * over a frozen screen — the gap this issue closed for five engines — and
 * nothing else would go red. This scans every non-test module under `src/`
 * and fails on one that calls an `IAudioService` play method without
 * subscribing to `sim.pauseChanged`, unless {@link ALLOWED} names it with
 * its reason.
 *
 * What counts, read through the TypeScript AST so comments never count:
 *   - **plays**: any identifier or string literal spelling a play method —
 *     every `IAudioService` member whose name starts with `play`, read from
 *     the interface itself so a method the service adds is covered. An
 *     over-approximation on purpose: a call, a destructuring
 *     (`const { playOnChannel } = audio`), an element access
 *     (`audio["playOnChannel"]`) or a type naming the method all count.
 *   - **subscribes**: a call `<anything>.subscribe("sim.pauseChanged", …)`
 *     with the event name as a string literal.
 *
 * The allow-list is checked the other way too: an entry that no longer plays
 * anything, or no longer exists, fails as stale.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

const SRC = import.meta.dirname;
const AUDIO_SERVICE = join(SRC, "..", "..", "audio-service", "src", "audio-service.ts");
const PAUSE_EVENT = "sim.pauseChanged";

/**
 * Modules that play on a mixer channel without subscribing to the pause
 * themselves, keyed by their path under `src/` (forward slashes), each with
 * why that is right.
 */
const ALLOWED: Readonly<Record<string, string>> = {
  "playback.ts":
    "The scenario engine's op walk: every fire it plays is cut by the scheduler's `cutForPause`, which `context-edges.ts` calls on `sim.pauseChanged`.",
  "catalog/pit-crew/timed-audio.test-util.ts":
    "A test utility that simulates clip timing over the fake audio service; it plays nothing at runtime.",
};

/** Every non-test `.ts` module under `src/`, by its path relative to `src/` with forward slashes. */
function productionSources(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);

      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".d.ts"))
        out.push(relative(SRC, path).split(sep).join("/"));
    }
  };

  walk(SRC);

  return out.sort();
}

/** The `IAudioService` members whose name starts with `play`, read off the interface. */
function playMethods(): Set<string> {
  const file = ts.createSourceFile(AUDIO_SERVICE, readFileSync(AUDIO_SERVICE, "utf8"), ts.ScriptTarget.Latest, true);
  const service = file.statements.find(
    (s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === "IAudioService",
  );

  if (!service) throw new Error("interface IAudioService not found in audio-service.ts");

  return new Set(
    service.members
      .map((m) => (m.name !== undefined && ts.isIdentifier(m.name) ? m.name.text : ""))
      .filter((name) => name.startsWith("play")),
  );
}

type ModuleScan = { plays: boolean; subscribesToPause: boolean };

/** What one module's source does, by the rules in the header. */
function scanModule(fileName: string, source: string, plays: ReadonlySet<string>): ModuleScan {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const result: ModuleScan = { plays: false, subscribesToPause: false };

  const visit = (node: ts.Node): void => {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && plays.has(node.text)) result.plays = true;

    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "subscribe" &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      node.arguments[0].text === PAUSE_EVENT
    )
      result.subscribesToPause = true;

    ts.forEachChild(node, visit);
  };

  visit(file);

  return result;
}

/** The modules that play without subscribing and are not allowed to. */
function offenders(scans: ReadonlyMap<string, ModuleScan>, allowed: Readonly<Record<string, string>>): string[] {
  return [...scans]
    .filter(([path, scan]) => scan.plays && !scan.subscribesToPause && !(path in allowed))
    .map(([path]) => path);
}

let PLAYS: Set<string>;
let scans: Map<string, ModuleScan>;

beforeAll(() => {
  PLAYS = playMethods();
  scans = new Map(
    productionSources().map((path) => [path, scanModule(path, readFileSync(join(SRC, path), "utf8"), PLAYS)]),
  );
}, 60_000);

describe("every audio owner stops its own sound at a pause (issue #1759)", () => {
  it("reads the play methods off IAudioService, so the scan is not vacuous", () => {
    expect([...PLAYS].sort()).toEqual(expect.arrayContaining(["playOnChannel", "playVoiceSequence"]));
    // The modules known to play: if none is found the scan reads nothing.
    expect([...scans].filter(([, s]) => s.plays).length).toBeGreaterThanOrEqual(5);
  });

  it("every module that plays on a channel subscribes to sim.pauseChanged, or is allowed with its reason", () => {
    expect(offenders(scans, ALLOWED)).toEqual([]);
  });

  it("the five imperative audio owners are among the modules it checks, each subscribed", () => {
    const owners = [
      "catalog/pit-crew/background-test.ts",
      "catalog/pit-crew/limiter-cue-engine.ts",
      "catalog/pit-crew/pit-exit-cue-engine.ts",
      "catalog/pit-crew/pit-speeding-engine.ts",
      "catalog/pit-crew/radar-engine.ts",
    ];

    expect(owners.map((path) => scans.get(path))).toEqual(owners.map(() => ({ plays: true, subscribesToPause: true })));
  });

  it("names no stale entry: every allowed module exists and still plays", () => {
    const stale = Object.keys(ALLOWED).filter((path) => scans.get(path)?.plays !== true);

    expect(stale).toEqual([]);
  });

  it("flags a planted module that plays without subscribing, and passes one that subscribes", () => {
    const planted = new Map(scans);
    planted.set(
      "catalog/pit-crew/planted-engine.ts",
      scanModule(
        "planted-engine.ts",
        `export function beep(audio: { playOnChannel(c: number, p: string): boolean }) { audio.playOnChannel(3, "x.mp3"); }`,
        PLAYS,
      ),
    );
    planted.set(
      "catalog/pit-crew/planted-owner.ts",
      scanModule(
        "planted-owner.ts",
        `export function wire(bus: any, audio: any) { bus.subscribe("sim.pauseChanged", () => {}); audio["playOnChannel"](3, "x.mp3"); }`,
        PLAYS,
      ),
    );
    planted.set(
      "catalog/pit-crew/planted-comment.ts",
      scanModule(
        "planted-comment.ts",
        `// audio.playOnChannel(3, "x.mp3") in a comment only\nexport const x = 1;`,
        PLAYS,
      ),
    );

    expect(offenders(planted, ALLOWED)).toEqual(["catalog/pit-crew/planted-engine.ts"]);
  });

  it("an allow-list entry for a module that plays nothing is reported stale", () => {
    const withStale = { ...ALLOWED, "context-edges.ts": "planted" };

    expect(Object.keys(withStale).filter((path) => scans.get(path)?.plays !== true)).toEqual(["context-edges.ts"]);
  });
});
