/**
 * The required `Merge gate` check (#2011): what it posts for each kind of PR,
 * and that its workflow never runs a PR's own code. How the review itself is
 * judged is tested with the gate (`claude-hooks/merge-gate.test.mjs`).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { DEPENDABOT_COMMIT_AUTHOR, GITHUB_COMMITTER, MERGE_GATE_CHECK } from "./claude-hooks/merge-gate.mjs";
import { checkPr, eventPrs } from "./merge-gate-check.mjs";

const HEAD = "a".repeat(40);
const OLD = "c".repeat(40);
const APPROVAL = {
  author: { login: "coderabbitai[bot]" },
  state: "APPROVED",
  body: "",
  submittedAt: "2026-12-25T10:00:00Z",
  commit: { oid: HEAD },
};
const CODE = { ok: true, files: ["scripts/x.mjs"], commits: [], blobs: {} };

/** Judges PR 7 as `pr` and `files` describe it; `posts` holds each `[id, fields]` sent. */
async function judge({ pr = {}, files = CODE, runs = [], raw = {}, gate = {} } = {}) {
  const posts = [];
  const read = (at) =>
    at.includes("/check-runs?")
      ? { check_runs: runs }
      : { state: "open", head: { sha: HEAD }, base: { ref: "master" }, ...raw };
  const view = {
    number: 7,
    url: "https://github.com/iracedeck/iracedeck/pull/7",
    author: { is_bot: false, login: "someone" },
    headRefOid: HEAD,
    headRefName: "feature/6-y",
    baseRefOid: "b".repeat(40),
    reviewDecision: "APPROVED",
    reviews: [APPROVAL],
    ...pr,
  };
  const said = await checkPr(7, {
    cwd: "/repo",
    read,
    readPr: async () => (pr ? view : undefined),
    post: (...args) => posts.push(args),
    gate: { prChangedFiles: () => files, ...gate },
  }).catch((e) => e);
  return { posts, said };
}
const outcome = async (over) => {
  const { posts } = await judge(over);
  expect(posts).toHaveLength(1);
  return posts[0][1].conclusion ?? posts[0][1].status;
};
const UNREVIEWED = { reviewDecision: "REVIEW_REQUIRED", reviews: [] };

describe("checkPr", () => {
  it("passes a PR CodeRabbit approved at the head, on that head", async () => {
    const { posts } = await judge();
    expect(posts).toEqual([[undefined, expect.objectContaining({ name: "Merge gate", head_sha: HEAD })]]);
    expect(posts[0][1]).toMatchObject({ status: "completed", conclusion: "success" });
  });

  it("waits, and is not red, while the review is missing or asks for changes", async () => {
    expect(await outcome({ pr: UNREVIEWED })).toBe("in_progress");
    expect(await outcome({ pr: { reviewDecision: "CHANGES_REQUESTED" } })).toBe("in_progress");
  });

  it("waits after a push the approval has not seen, and passes a pure rebase of what it saw", async () => {
    const pr = { reviews: [{ ...APPROVAL, commit: { oid: OLD } }] };
    const replayed = (over) => ({
      baseChangedSince: () => false,
      replayRebase: () => ({ ok: true, followUp: 0, conflicted: [], differing: [], lineMismatch: [], ...over }),
    });
    expect(await outcome({ pr })).toBe("in_progress");
    expect(await outcome({ pr, gate: replayed({ followUp: 1 }) })).toBe("in_progress");
    expect(await outcome({ pr, gate: replayed({}) })).toBe("success");
    // The guard asks the maintainer here; a check has nobody to ask.
    expect(await outcome({ pr, gate: replayed({ conflicted: ["a"] }) })).toBe("in_progress");
  });

  it("passes a PR nobody can approve by its files, never by its label or title", async () => {
    const of = (...files) => ({ ...CODE, files });
    const spec = "docs/superpowers/specs/2026-01-01-issue-1-x.md";
    expect(await outcome({ pr: UNREVIEWED, files: of(spec) })).toBe("success");
    expect(await outcome({ pr: UNREVIEWED, files: of(".claude/rules/x.md") })).toBe("success");
    const labelled = { ...UNREVIEWED, title: "docs(specs): x (#1)", labels: [{ name: "no-coderabbit" }] };
    expect(await outcome({ pr: labelled, files: of(spec, "scripts/x.mjs") })).toBe("in_progress");
    expect(await outcome({ pr: { reviewDecision: "CHANGES_REQUESTED" }, files: of(spec) })).toBe("in_progress");
  });

  it("passes a PR that is Dependabot's whole", async () => {
    const pr = { ...UNREVIEWED, author: { is_bot: true, login: "app/dependabot" } };
    const own = { author: DEPENDABOT_COMMIT_AUTHOR, committer: GITHUB_COMMITTER };
    expect(await outcome({ pr, files: { ...CODE, commits: [own] } })).toBe("success");
    expect(await outcome({ pr, files: { ...CODE, commits: [own, { author: "x", committer: "x" }] } })).toBe(
      "in_progress",
    );
  });

  it("does not pass a PR whose files cannot be read, and is red and throws on one it cannot read", async () => {
    expect(await outcome({ pr: UNREVIEWED, files: { ok: false, reason: "no git" } })).toBe("in_progress");
    const { posts, said } = await judge({ pr: null });
    expect(posts[0][1]).toMatchObject({ head_sha: HEAD, conclusion: "failure" });
    expect(said).toBeInstanceOf(Error);
  });

  it("moves its own earlier check on, and leaves another app's of the same name", async () => {
    const other = { id: 1, app: { id: 99 } };
    expect((await judge({ runs: [other, { id: 2, app: { id: 15368 } }] })).posts[0][0]).toBe(2);
    expect((await judge({ runs: [other] })).posts[0][0]).toBeUndefined();
  });

  it("posts nothing on a closed PR or one into another branch", async () => {
    expect((await judge({ raw: { state: "closed" } })).posts).toEqual([]);
    expect((await judge({ raw: { base: { ref: "release/3.12" } } })).posts).toEqual([]);
  });
});

describe("eventPrs", () => {
  it("takes the event's own PR, or finds the open ones by the head a followed run had", () => {
    expect(eventPrs({ pull_request: { number: 3 } })).toEqual([3]);
    expect(eventPrs({ issue: { number: 4 } })).toEqual([4]);
    const pages = [
      Array.from({ length: 100 }, (_, i) => ({ number: i, head: { sha: OLD } })),
      [{ number: 200, head: { sha: HEAD } }],
    ];
    const read = (at) => pages[Number(/&page=(\d+)$/.exec(at)[1]) - 1];
    expect(eventPrs({ workflow_run: { head_sha: HEAD } }, read)).toEqual([200]);
    pages.pop();
    expect(() => eventPrs({ workflow_run: { head_sha: HEAD } }, read)).toThrow(/page 2/);
    // By hand: the one named, or every open one; a run without inputs sends none.
    expect(eventPrs({ inputs: { pr: "5" } })).toEqual([5]);
    const open = () => [{ number: 1, head: { sha: OLD } }];
    expect(eventPrs({ inputs: { pr: "" } }, open)).toEqual([1]);
    expect(eventPrs({ inputs: null }, open)).toEqual([1]);
    expect(() => eventPrs({})).toThrow(/names no pull request/);
  });
});

describe("its workflows", () => {
  const load = (name) => parse(readFileSync(path.join(import.meta.dirname, "../.github/workflows", name), "utf8"));
  const gate = load("merge-gate.yml");
  const signal = load("merge-gate-review.yml");

  it("run master's copy on every trigger, and check out master alone", () => {
    // `pull_request` and `pull_request_review` would run the PR's own copy.
    expect(Object.keys(gate.on).sort()).toEqual([
      "issue_comment",
      "pull_request_target",
      "workflow_dispatch",
      "workflow_run",
    ]);
    const { steps } = gate.jobs.judge;
    expect(steps.filter((s) => s.uses?.startsWith("actions/checkout@")).map((s) => s.with)).toEqual([
      { ref: "master", "fetch-depth": 0, filter: "blob:none", "persist-credentials": false },
    ]);
    expect(steps.filter((s) => s.run).map((s) => s.run)).toEqual(["node scripts/merge-gate-check.mjs"]);
  });

  it("give the judge one write, the check's, and the PR-run signal nothing", () => {
    expect(gate.permissions).toEqual({});
    expect(Object.entries(gate.jobs.judge.permissions).filter(([, v]) => v === "write")).toEqual([["checks", "write"]]);
    expect(signal.permissions).toEqual({});
    expect(signal.jobs.signal.steps).toEqual([{ run: "true" }]);
  });

  it("are joined by the signal's name, and no job takes the check's", () => {
    expect(gate.on.workflow_run.workflows).toEqual([signal.name]);
    for (const [id, job] of Object.entries({ ...gate.jobs, ...signal.jobs }))
      expect(job.name ?? id).not.toBe(MERGE_GATE_CHECK);
  });
});
