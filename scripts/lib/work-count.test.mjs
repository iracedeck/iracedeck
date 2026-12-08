import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { countWork, growth, moduleKey, overBound, probeInChild, startCounting } from "./work-count.mjs";

const LEXER = new URL("../claude-hooks/shell-lexer.mjs", import.meta.url);
const RULES = new URL("../claude-hooks/rules-bash.mjs", import.meta.url);
// Counting first, the modules after: every lexer function then compiles with its block counters.
startCounting();
const lexer = await import(LEXER.href);
await import(RULES.href);
const MERGE = lexer.cmd(/gh\s+pr\s+merge\b/);
/** The bound the hook tests hold a doubled input to: linear reads grow about ×2.0, quadratic ones ×2.9 and more. */
const BOUND = 2.25;

/** One `has` read over a fresh view, as the lexer tests read: the view memoises the last command. */
function read(command) {
  lexer.view.last = undefined;
  lexer.maskInert.last = undefined;
  return lexer.has(command, MERGE);
}

describe("moduleKey", () => {
  it("reads a path, a file URL, a URL object and a Vite /@fs/ id of one file as one key", () => {
    const file = LEXER.href;
    const keys = [
      file,
      new URL(file),
      `${file}?v=123`,
      `${file}#x`,
      `/@fs/${moduleKey(file)}`,
      `/@fs/${moduleKey(file)}?v=123`,
      moduleKey(file),
    ].map(moduleKey);
    expect(new Set(keys).size).toBe(1);
  });
  it("keeps a # in a plain path: a checkout at ir#1891 is the key of its file URL", () => {
    const file = path.join(os.tmpdir(), "ir#1891", "x.mjs");
    expect(moduleKey(file)).toMatch(/ir#1891\/x\.mjs$/i);
    expect(moduleKey(pathToFileURL(file))).toBe(moduleKey(file));
    expect(moduleKey(pathToFileURL(file).href)).toBe(moduleKey(file));
  });
  it("tells two files apart", () => expect(moduleKey(LEXER)).not.toBe(moduleKey(RULES)));
});

describe("countWork", () => {
  it("counts a lexer read in many blocks, and returns what the read returned (non-vacuity)", () => {
    const n = 200;
    const work = countWork(() => read("gh pr merge 7; ".repeat(n)), { modules: [LEXER] });
    expect(work.result).toBe(true);
    expect(work.blocks).toBeGreaterThan(10 * n);
    expect(work.runs).toBeGreaterThan(n);
    expect(work.chars).toBeGreaterThan(work.runs);
  });

  it("counts nothing from code outside the named modules", () => {
    const busy = () => {
      let s = 0;
      for (let i = 0; i < 10_000; i++) s += i % 7 ? 1 : 2;
      return read("gh pr merge 7; ".repeat(50)) && s;
    };
    const counted = countWork(busy, { modules: [LEXER] }).blocks;
    expect(counted).toBeGreaterThan(500);
    // The same work, another loaded module named (rules-bash.mjs, which the read never enters): the filter keeps it all out.
    expect(countWork(busy, { modules: [RULES] }).blocks).toBe(0);
    expect(countWork(busy, { modules: [] }).blocks).toBe(0);
    // Both named: the lexer's blocks again, give or take its lazy first-use state.
    expect(countWork(busy, { modules: [RULES, LEXER] }).blocks).toBeGreaterThan(0.99 * counted);
  });

  it("refuses a module loaded before coverage started, whose blocks it cannot see", () => {
    // This test file was parsed before it called startCounting().
    expect(() => countWork(() => 1, { modules: [import.meta.url] })).toThrow(/loaded before startCounting/);
    // A second start changes nothing: the lexer, loaded after the first, still counts.
    startCounting();
    expect(countWork(() => read("gh pr merge 7"), { modules: [LEXER] }).blocks).toBeGreaterThan(0);
  });

  it("counts nothing before startCounting()", { timeout: 40_000 }, () => {
    // A fresh process, where nothing has started counting.
    const r = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { countWork } = await import(process.argv.at(-1));
         try { countWork(() => 1, { modules: [] }); } catch (e) { process.stdout.write(e.message); }`,
        new URL("./work-count.mjs", import.meta.url).href,
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
    expect(r.stdout).toMatch(/before startCounting\(\)/);
  });

  it("leaves RegExp.prototype.exec as it found it, after a throw too", () => {
    const exec = RegExp.prototype.exec;
    expect(() =>
      countWork(
        () => {
          throw new Error("boom");
        },
        { modules: [LEXER] },
      ),
    ).toThrow("boom");
    expect(RegExp.prototype.exec).toBe(exec);
    expect(countWork(() => /a/.test("a"), { modules: [] })).toMatchObject({ runs: 1, chars: 1, result: true });
    expect(RegExp.prototype.exec).toBe(exec);
  });

  it("counts only the match of a pattern anchored in every alternative, and a whole failed scan otherwise", () => {
    // Nothing matches anywhere: an anchored run fails at once (1), an unanchored one searches the whole text.
    const text = `x${"-".repeat(999)}`;
    const chars = (re) => countWork(() => re.test(text), { modules: [] }).chars;
    for (const re of [/^y|^z/, /^(?:y|z)/, /^y[|]z/, /^y\|z/, /^y(z|w)|^w/, /y/y])
      expect(chars(re), String(re)).toBe(1);
    // The second alternative of `^y|z` searches the rest of the text; so does every `^` under `m`.
    for (const re of [/^y|z/, /^y|^z|w/, /(^y)|^z/, /^y|^z/m, /y/]) expect(chars(re), String(re)).toBe(1000);
  });

  it("starts a global run's count where the native exec starts: lastIndex as a length", () => {
    const text = `x${"-".repeat(999)}`;
    const from = (lastIndex) => {
      const re = /y/g;
      re.lastIndex = lastIndex;
      return countWork(() => re.test(text), { modules: [] }).chars;
    };
    // NaN and below zero are 0: a whole failed scan, never a NaN that overBound would pass over.
    expect([from(Number.NaN), from(-5), from(0)]).toEqual([1000, 1000, 1000]);
    expect([from(400), from(400.7)]).toEqual([600, 600]);
  });

  it("converts the text once, as the native exec does, and matches what it counted", () => {
    let conversions = 0;
    const flip = { toString: () => (conversions++ ? "b" : "a") };
    const work = countWork(() => /a/.exec(flip), { modules: [] });
    expect(work.result?.[0]).toBe("a");
    expect([conversions, work.chars]).toEqual([1, 1]);
  });

  it("refuses an async call, leaving no unhandled rejection behind, and a nested count", async () => {
    expect(() => countWork(async () => 1, { modules: [] })).toThrow(/synchronous/);
    const unhandled = [];
    const record = (reason) => unhandled.push(reason);
    process.on("unhandledRejection", record);
    try {
      expect(() =>
        countWork(
          async () => {
            throw new Error("late");
          },
          { modules: [] },
        ),
      ).toThrow(/synchronous/);
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      process.off("unhandledRejection", record);
    }
    expect(unhandled).toEqual([]);
    expect(() => countWork(() => countWork(() => 1, { modules: [] }), { modules: [] })).toThrow(/does not nest/);
    // Neither left a count running: the next one starts.
    expect(countWork(() => 2, { modules: [] }).result).toBe(2);
  });
});

describe("growth and overBound", () => {
  it("reads each measure's growth, 0 → 0 as none and 0 → more as unbounded", () => {
    expect(growth({ blocks: 10, runs: 0, chars: 0 }, { blocks: 25, runs: 0, chars: 3 })).toEqual({
      blocks: 2.5,
      runs: 1,
      chars: Infinity,
    });
    expect(overBound({ blocks: 100, runs: 10, chars: 10 }, { blocks: 290, runs: 20, chars: 22 }, BOUND)).toEqual([
      "blocks 100 → 290 (×2.90)",
    ]);
  });
});

// The positive controls: a count is evidence only once it has been seen to fail.
describe("the counts tell a super-linear read from a linear one (positive controls)", () => {
  const SIZES = [100, 200];
  const at = (shape) => SIZES.map((n) => countWork(shape(n), { modules: [LEXER] }));

  it("reads a quadratic driver over real lexer calls as super-linear in blocks, and its twin as linear", () => {
    // Reading every prefix of a chain is quadratic; reading each of its commands alone is linear.
    const prefixes = (n) => () => {
      for (let i = 1; i <= n; i++) read("gh pr merge 7; ".repeat(i));
    };
    const pieces = (n) => () => {
      for (let i = 1; i <= n; i++) read("gh pr merge 7; ");
    };
    const [qs, ql] = at(prefixes);
    expect(overBound(qs, ql, BOUND, ["blocks"])).toHaveLength(1);
    const [ls, ll] = at(pieces);
    expect(overBound(ls, ll, BOUND)).toEqual([]);
  });

  it("reads a per-token unanchored rescan as super-linear in chars but linear in runs", () => {
    // One run per token, but over the rest of the text each time; the twin walks it once.
    const rescan = (n) => () => {
      const text = "-u ".repeat(n * 10);
      for (let i = 0; i < n * 10; i++) /x/.test(text.slice(i * 3));
    };
    const walk = (n) => () => {
      const text = "-u ".repeat(n * 10);
      for (const re = /-u|x/g; re.exec(text););
    };
    const [rs, rl] = at(rescan);
    expect(overBound(rs, rl, BOUND, ["runs"])).toEqual([]);
    expect(overBound(rs, rl, BOUND, ["chars"])).toHaveLength(1);
    const [ws, wl] = at(walk);
    expect(overBound(ws, wl, BOUND, ["runs", "chars"])).toEqual([]);
  });
});

describe("probeInChild", () => {
  // Once, in a beforeAll with its own timeout (#1818): each probe spawns a node.
  let catastrophic;
  let benign;
  let counted;
  let failed;
  beforeAll(() => {
    // A planted catastrophic pattern: 2^40 ways to split the a's, none of which matches. It marks
    // stderr first, so a timeout spent starting the child is not taken for one spent in the pattern;
    // 10 s is far past a start under load, and the pattern never finishes in any deadline.
    catastrophic = probeInChild(
      ({ data, mark }) => {
        mark("matching\n");
        return /^(a+)+$/.test(`${"a".repeat(data)}!`);
      },
      { data: 40, timeoutMs: 10_000 },
    );
    benign = probeInChild(({ data }) => /^a+$/.test(`${"a".repeat(data)}!`), { data: 40, timeoutMs: 30_000 });
    // A path, not a URL, to show `imports` takes either.
    counted = probeInChild(
      ({ countWork, lexer, data }) => {
        const MERGE = lexer.cmd(/gh\s+pr\s+merge\b/);
        const at = (n) => countWork(() => lexer.has("gh pr merge 7; ".repeat(n), MERGE), { modules: [data] });
        return [at(200), at(400)];
      },
      { imports: { lexer: moduleKey(LEXER) }, data: LEXER.href, timeoutMs: 30_000 },
    );
    try {
      probeInChild(
        () => {
          throw new Error("probe failed here");
        },
        { timeoutMs: 30_000 },
      );
    } catch (e) {
      failed = e;
    }
  }, 60_000);

  it("returns the timeout marker for a pattern that cannot finish, timed out in the pattern", () =>
    expect(catastrophic).toEqual({ timedOut: true, stderr: "matching\n" }));
  it("returns the probe's value when it finishes", () => expect(benign).toEqual({ timedOut: false, value: false }));
  it("counts in the child, every block of the modules it imports", () => {
    expect(counted.timedOut).toBe(false);
    const [small, large] = counted.value;
    expect([small.result, large.result]).toEqual([true, true]);
    expect(small.blocks).toBeGreaterThan(10 * 200);
    expect(overBound(small, large, BOUND)).toEqual([]);
  });
  it("throws with the child's stderr when the probe fails", () => expect(failed?.message).toMatch(/probe failed here/));
  it("refuses a probe with no timeout", () => expect(() => probeInChild(() => 1, {})).toThrow(/timeoutMs/));
});
