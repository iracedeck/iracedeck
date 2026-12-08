/**
 * Counts the work a call does, so a test can hold code to a complexity bound
 * without a clock (#1891).
 *
 * Why it exists: the hook lexer's linear-time tests compared wall-clock times
 * at `n` and `2n`, and under full-suite load a doubled input missed a
 * `3 × t1 + 25 ms` bound by half a millisecond on a branch that touched no
 * hook file. Load stretches time; it does not change how many times a block of
 * code runs. So a complexity claim is asserted on a count:
 *
 * - `blocks`: V8's precise block coverage (`node:inspector`), the run count of
 *   every function and block, summed over the scripts of the named modules
 *   only. It is deterministic up to lazy first-use state (a repeat read
 *   differs by about two in a million), so compare ratios, never equality.
 * - `runs` and `chars`: what coverage cannot see, the work inside the regex
 *   engine. Every `exec` (and so every `test`, `match`, `replace`, `split` and
 *   `matchAll`) is one run, and the text it scans is counted as the
 *   merge-gate test counts it (#1820): from where it starts to the end of its
 *   match, or to the end of the input when it fails, and only its match (at
 *   least one character) when it is anchored where it starts: sticky, or,
 *   without `m`, a `^` leading every top-level alternative (`/^a|^b/`, not
 *   `/^a|b/`, whose second alternative searches the rest of the text). A loop
 *   that runs an unanchored regex over the rest of the text once per token is
 *   linear in `runs` and quadratic in `chars`.
 *
 * What none of them sees is work inside the engine that is not a regex run's
 * scan. One regex run's own backtracking: a guard against an exponential (or
 * polynomial) pattern therefore runs in a child process at a size such a
 * pattern could never finish, killed by a timeout ({@link probeInChild}), so a
 * regression fails by the timeout instead of hanging the test worker. And a
 * builtin search (`indexOf`, `lastIndexOf`, `includes` of a string or an
 * array): a loop that calls `text.indexOf(x, i)` once per token runs one
 * block per token and no regex, so it reads as linear however far each call
 * scans. Code held to a count walks its text in its own loops or in regex
 * runs.
 *
 * **Call {@link startCounting} before the modules it counts are loaded.** V8
 * gives a function block counters only when it compiles the function while
 * block coverage is on, and drops them when coverage stops: a function
 * compiled earlier reports its calls but none of its loops, and starting
 * coverage again does not bring them back (measured on Node 24: a loop of
 * 10 000 read 20 001 under a first coverage, 2 after a stop and a restart).
 * So coverage starts once and runs for the rest of the process, each count
 * resetting it, and `countWork` refuses a module whose script was already
 * parsed when it started, rather than count it blind. A test file therefore
 * calls `startCounting()` and then imports the code under test dynamically
 * (`await import(…)`): a static import would be evaluated first, whatever
 * its place in the list. A vitest worker runs one test file, so the coverage
 * ends with it. Precise coverage keeps code unoptimised, which costs that
 * file some speed and changes no result. It shares the isolate's one coverage
 * mode with anything else that drives the profiler, so it does not belong in
 * a run under `vitest --coverage` with the v8 provider. Importing this module
 * starts nothing: {@link probeInChild} alone needs no coverage here.
 */
import { spawnSync } from "node:child_process";
import { Session } from "node:inspector";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The measures `countWork` returns, in the order a failure lists them. */
export const MEASURES = Object.freeze(["blocks", "runs", "chars"]);

/**
 * A module named as a path or a URL, or a script URL as V8 reports it, reduced
 * to one comparable form: a filesystem path without a URL's query or hash or a
 * Vite id's `/@fs/` prefix and `?` query, or a leading slash before a drive
 * letter, with forward slashes, and in lower case on Windows, whose paths
 * ignore case. A plain path keeps every character, so a checkout at
 * `ir#1891` is the same key as its file URL's `ir%231891`.
 */
export function moduleKey(id) {
  let s = String(id instanceof URL ? id.href : id);
  // A file URL's path is its pathname alone: the query and hash fall away.
  if (s.startsWith("file:")) s = fileURLToPath(s);
  else if (s.startsWith("/@fs/")) s = s.slice("/@fs".length).replace(/\?.*$/s, "");
  if (/^\/[A-Za-z]:[\\/]/.test(s)) s = s.slice(1);
  s = path.resolve(s).replaceAll("\\", "/");
  return process.platform === "win32" ? s.toLowerCase() : s;
}

/** The inspector session coverage runs in, once {@link startCounting} opened it. */
let session;

/** One inspector call: the inspector answers on this thread before `post` returns. */
function post(method, params) {
  let error;
  let answer;
  session.post(method, params, (e, r) => {
    error = e;
    answer = r;
  });
  if (error) throw error;
  return answer;
}

/** The keys of every script parsed before coverage started: their functions may have compiled without counters. */
const parsedBefore = new Set();

/**
 * Starts precise block coverage for the rest of the process, so every function
 * compiled from here on carries its block counters; a second call does
 * nothing. Call it before loading the modules `countWork` is to count.
 */
export function startCounting() {
  if (session) return;
  session = new Session();
  session.connect();
  // Enabling the debugger reports every script parsed so far, before `post` returns.
  const record = ({ params }) => params.url && parsedBefore.add(moduleKey(params.url));
  session.on("Debugger.scriptParsed", record);
  try {
    post("Debugger.enable");
    post("Debugger.disable");
  } finally {
    session.off("Debugger.scriptParsed", record);
  }
  post("Profiler.enable");
  post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
}

/** {@link anchoredSource}'s answer per regex source: the counted code runs the same few patterns millions of times. */
const anchoredSources = new Map();

/**
 * Whether every top-level alternative of a regex `source` starts with `^`, so
 * that without `m` the pattern can only match where a run starts: `^a|^b` and
 * `^(?:a|b)` are, `^a|b` is not. A `|` escaped, in a class or in a group
 * separates no top-level alternative.
 */
function anchoredSource(source) {
  let answer = anchoredSources.get(source);
  if (answer !== undefined) return answer;
  let depth = 0;
  let inClass = false;
  let atAlternative = true;
  answer = true;
  for (let i = 0; i < source.length && answer; i++) {
    const c = source[i];
    if (atAlternative) {
      answer = c === "^";
      atAlternative = false;
    }
    if (c === "\\") i++;
    else if (inClass) inClass = c !== "]";
    else if (c === "[") inClass = true;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "|" && depth === 0) atAlternative = true;
  }
  anchoredSources.set(source, answer);
  return answer;
}

/** Set while a `countWork` call runs: two at once would share the counters and stack their `exec` patches. */
let counting = false;

/**
 * Runs `fn` once and returns the work it did: `blocks`, the coverage count
 * over the scripts of `modules` (paths or URLs; an empty list counts none);
 * `runs` and `chars`, its regex work wherever it ran; and `result`, what `fn`
 * returned. `fn` must be synchronous: the counters stop when it returns.
 * Throws before {@link startCounting}, and for a module loaded before it,
 * whose blocks the count could not see.
 */
export function countWork(fn, { modules }) {
  if (!session) throw new Error("countWork counts nothing before startCounting(): call it before loading the modules");
  if (counting) throw new Error("countWork does not nest: one call counts at a time");
  const keys = new Set(modules.map(moduleKey));
  for (const key of keys)
    if (parsedBefore.has(key))
      throw new Error(
        `countWork cannot see the blocks of ${key}: it was loaded before startCounting(), so its functions may lack counters`,
      );
  const exec = RegExp.prototype.exec;
  let runs = 0;
  let chars = 0;
  counting = true;
  try {
    // Taking coverage resets the counts, so the next take holds only `fn`'s.
    post("Profiler.takePreciseCoverage");
    RegExp.prototype.exec = function (s) {
      runs++;
      // Converted once, as the native `exec` converts it, so the text counted is the text matched.
      const text = `${s}`;
      // Where the native `exec` starts: `lastIndex` as a length (NaN and below zero are 0), for a global or sticky pattern only.
      const last = Math.trunc(Number(this.lastIndex));
      const from = (this.global || this.sticky) && last > 0 ? last : 0;
      // A `v` class may nest another, which the source reader does not follow: such a pattern counts as unanchored, the larger count.
      const anchored = this.sticky || (!this.multiline && !this.unicodeSets && anchoredSource(this.source));
      const found = exec.call(this, text);
      const span = anchored ? (found?.[0].length ?? 0) : (found ? found.index + found[0].length : text.length) - from;
      chars += Math.max(1, span);
      return found;
    };
    let result;
    try {
      result = fn();
    } finally {
      RegExp.prototype.exec = exec;
    }
    if (typeof result?.then === "function") {
      // Its rejection, if it rejects, is this misuse's too: handled here, so only the error below is reported.
      result.then(undefined, () => {});
      throw new Error("countWork counts a synchronous call: `fn` returned a promise");
    }
    const { result: scripts } = post("Profiler.takePreciseCoverage");
    let blocks = 0;
    for (const script of scripts)
      if (keys.has(moduleKey(script.url)))
        for (const fun of script.functions) for (const range of fun.ranges) blocks += range.count;
    return { blocks, runs, chars, result };
  } finally {
    RegExp.prototype.exec = exec;
    counting = false;
  }
}

/** How many times each measure grew from `small` to `large`: `large / small`, 1 when both are 0, `Infinity` from 0 to more. */
export function growth(small, large, measures = MEASURES) {
  const out = {};
  for (const m of measures) out[m] = small[m] === 0 ? (large[m] === 0 ? 1 : Infinity) : large[m] / small[m];
  return out;
}

/**
 * The measures that grew more than `bound` times from `small` to `large`, each
 * described as `"blocks 1000 → 2900 (×2.90)"`; empty when none did. With
 * `large` measured on an input `step` times the size of `small`'s, a linear
 * read grows about `step` times and a quadratic one about `step²`, so a bound a
 * little over `step` (2.25 for a doubling) tells them apart.
 */
export function overBound(small, large, bound, measures = MEASURES) {
  const g = growth(small, large, measures);
  return measures.filter((m) => g[m] > bound).map((m) => `${m} ${small[m]} → ${large[m]} (×${g[m].toFixed(2)})`);
}

/**
 * Runs `probe` in a fresh `node` child, killed after `timeoutMs`, and returns
 * `{ timedOut: false, value }` with what it returned, or `{ timedOut: true,
 * stderr }` when it did not finish in time, with what it wrote to stderr
 * first: a probe that calls `mark(text)` (a synchronous write to stderr)
 * just before its slow step shows the timeout came there, not in the child's
 * start. A child that fails otherwise throws, with its stderr.
 *
 * `probe` travels as source, so it must be self-contained: it closes over
 * nothing and reaches everything through its one argument, which holds this
 * module's exports (`countWork`, `overBound`, …), `mark`, each module of
 * `imports` (a name to a file URL or path) under its name, and `data`, any
 * JSON value. It cannot `import()` for itself: Vite rewrites a test file's
 * `import()` to a helper the child does not have. The child starts counting
 * before it imports them, so `countWork` sees every block of the `imports`.
 * `probe` may be async; its value must be JSON. `data` and `imports` go
 * through stdin, so neither is bound by the command line's length.
 */
export function probeInChild(probe, { imports = {}, data = null, timeoutMs }) {
  if (!(timeoutMs > 0)) throw new Error("probeInChild needs a positive timeoutMs");
  const script = `
    import { readFileSync, writeSync } from "node:fs";
    import { pathToFileURL } from "node:url";
    const workCount = await import(${JSON.stringify(import.meta.url)});
    workCount.startCounting();
    const { imports, data } = JSON.parse(readFileSync(0, "utf8"));
    const arg = { ...workCount, data, mark: (text) => writeSync(2, String(text)) };
    for (const [name, id] of Object.entries(imports))
      arg[name] = await import(id.startsWith("file:") ? id : pathToFileURL(id).href);
    const value = await (${probe})(arg);
    process.stdout.write(JSON.stringify(value ?? null));
  `;
  const id = (m) => (m instanceof URL ? m.href : String(m));
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    input: JSON.stringify({ imports: Object.fromEntries(Object.entries(imports).map(([k, v]) => [k, id(v)])), data }),
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error?.code === "ETIMEDOUT") return { timedOut: true, stderr: r.stderr ?? "" };
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`the probe exited with ${r.status ?? r.signal}: ${r.stderr}`);
  return { timedOut: false, value: JSON.parse(r.stdout) };
}
