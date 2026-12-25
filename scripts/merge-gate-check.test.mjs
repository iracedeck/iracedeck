/**
 * The required `Merge gate` check (#2011): what it posts for each kind of PR,
 * and that its workflow never runs a PR's own code. How the review itself is
 * judged is tested with the gate (`claude-hooks/merge-gate.test.mjs`).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import {
  DEPENDABOT_COMMIT_AUTHOR,
  GITHUB_COMMITTER,
  MERGE_GATE_CHECK,
  MERGE_GATE_JOB,
} from "./claude-hooks/merge-gate.mjs";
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

/** Judges PR 7 as `pr` and `files` describe it; `posts` holds each `[sha, status]` sent. */
async function judge({ pr = {}, files = CODE, raw = {}, gate = {} } = {}) {
  const posts = [];
  const read = () => ({ state: "open", head: { sha: HEAD }, base: { ref: "master" }, ...raw });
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
  return posts[0][1].state;
};
const UNREVIEWED = { reviewDecision: "REVIEW_REQUIRED", reviews: [] };

describe("checkPr", () => {
  it("passes a PR CodeRabbit approved at the head, on that head", async () => {
    const { posts } = await judge();
    expect(posts).toEqual([[HEAD, expect.objectContaining({ context: "Merge gate", state: "success" })]]);
  });

  it("waits, and is not red, while the review is missing or asks for changes", async () => {
    expect(await outcome({ pr: UNREVIEWED })).toBe("pending");
    expect(await outcome({ pr: { reviewDecision: "CHANGES_REQUESTED" } })).toBe("pending");
  });

  it("waits after a push the approval has not seen, and passes a pure rebase of what it saw", async () => {
    const pr = { reviews: [{ ...APPROVAL, commit: { oid: OLD } }] };
    const replayed = (over) => ({
      baseChangedSince: () => false,
      replayRebase: () => ({ ok: true, followUp: 0, conflicted: [], differing: [], lineMismatch: [], ...over }),
    });
    expect(await outcome({ pr })).toBe("pending");
    expect(await outcome({ pr, gate: replayed({ followUp: 1 }) })).toBe("pending");
    expect(await outcome({ pr, gate: replayed({}) })).toBe("success");
    // The guard asks the maintainer here; a check has nobody to ask.
    expect(await outcome({ pr, gate: replayed({ conflicted: ["a"] }) })).toBe("pending");
  });

  it("passes a PR nobody can approve by its files, never by its label or title", async () => {
    const of = (...files) => ({ ...CODE, files });
    const spec = "docs/superpowers/specs/2026-01-01-issue-1-x.md";
    expect(await outcome({ pr: UNREVIEWED, files: of(spec) })).toBe("success");
    expect(await outcome({ pr: UNREVIEWED, files: of(".claude/rules/x.md") })).toBe("success");
    const labelled = { ...UNREVIEWED, title: "docs(specs): x (#1)", labels: [{ name: "no-coderabbit" }] };
    expect(await outcome({ pr: labelled, files: of(spec, "scripts/x.mjs") })).toBe("pending");
    expect(await outcome({ pr: { reviewDecision: "CHANGES_REQUESTED" }, files: of(spec) })).toBe("pending");
  });

  it("passes a PR that is Dependabot's whole", async () => {
    const pr = { ...UNREVIEWED, author: { is_bot: true, login: "app/dependabot" } };
    const own = { author: DEPENDABOT_COMMIT_AUTHOR, committer: GITHUB_COMMITTER };
    expect(await outcome({ pr, files: { ...CODE, commits: [own] } })).toBe("success");
    expect(await outcome({ pr, files: { ...CODE, commits: [own, { author: "x", committer: "x" }] } })).toBe("pending");
  });

  it("does not pass a PR whose files cannot be read, and is red and throws on one it cannot read", async () => {
    expect(await outcome({ pr: UNREVIEWED, files: { ok: false, reason: "no git" } })).toBe("pending");
    const { posts, said } = await judge({ pr: null });
    expect(posts).toEqual([[HEAD, expect.objectContaining({ state: "error" })]]);
    expect(said).toBeInstanceOf(Error);
    const broken = () => {
      throw new Error("no git");
    };
    expect(await outcome({ pr: UNREVIEWED, gate: { prChangedFiles: broken } })).toBe("error");
  });

  it("keeps a reason to one line GitHub takes, whatever a file in the PR is called", async () => {
    const files = { ...CODE, files: ["a\n::error::forged", `${"b".repeat(200)}.mjs`] };
    const { posts, said } = await judge({ pr: UNREVIEWED, files });
    expect(said).toContain(String.raw`a\n::error::forged`);
    expect(said).not.toContain("\n");
    expect(posts[0][1].description.length).toBeLessThanOrEqual(140);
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
    const [judge, failed, ...more] = steps.filter((s) => s.run);
    expect(judge.run).toBe("node scripts/merge-gate-check.mjs");
    expect(more).toEqual([]);
    // The head comes through the environment, never into the script's text.
    expect(failed).toMatchObject({ if: "failure() || cancelled()" });
    expect(failed.run).not.toContain("${{");
    expect(failed.run).toContain(`context='${MERGE_GATE_CHECK}'`);
  });

  it("give the judge one write, the check's, and the PR-run signal nothing", () => {
    expect(gate.permissions).toEqual({});
    expect(Object.entries(gate.jobs.judge.permissions).filter(([, v]) => v === "write")).toEqual([
      ["statuses", "write"],
    ]);
    expect(signal.permissions).toEqual({});
    expect(signal.jobs.signal.steps).toEqual([{ run: "true" }]);
  });

  it("are joined by the signal's name, and the job has the name the guard skips, not the check's", () => {
    expect(gate.jobs.judge.name).toBe(MERGE_GATE_JOB);
    expect(gate.on.workflow_run.workflows).toEqual([signal.name]);
    for (const [id, job] of Object.entries({ ...gate.jobs, ...signal.jobs }))
      expect(job.name ?? id).not.toBe(MERGE_GATE_CHECK);
  });
});
