/**
 * The `Merge gate` check (#2011): what it posts for each kind of PR,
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
  MERGE_GATE_SIGNAL,
  testRunName,
} from "./claude-hooks/merge-gate.mjs";
import { checkHead, eventHeads, judgeEvent } from "./merge-gate-check.mjs";

const HEAD = "a".repeat(40);
const OLD = "c".repeat(40);
const APPROVAL = {
  author: { login: "coderabbitai[bot]" },
  state: "APPROVED",
  body: "Reviewed.",
  submittedAt: "2026-12-25T10:00:00Z",
  commit: { oid: HEAD },
};
const CODE = { ok: true, files: ["scripts/x.mjs"], commits: [], blobs: {} };

/** Judges PR 7 as `pr` and `files` describe it; `posts` holds each `[sha, status]` sent. */
async function judge({ pr = {}, files = CODE, gate = {}, sharing = {}, shown = [] } = {}) {
  const posts = [];
  const base = { ref: "master" };
  const listed = Object.keys(sharing).map((n) => ({ number: Number(n), head: { sha: HEAD }, base }));
  const read = (at) =>
    at.includes("/pulls?")
      ? [{ number: 6, head: { sha: OLD }, base }, ...listed]
      : { statuses: typeof shown === "function" ? shown() : shown };
  let waits = 0;
  const view = {
    number: 7,
    url: "https://github.com/iracedeck/iracedeck/pull/7",
    author: { is_bot: false, login: "someone" },
    state: "OPEN",
    headRefOid: HEAD,
    baseRefName: "master",
    headRefName: "feature/6-y",
    isCrossRepository: false,
    baseRefOid: "b".repeat(40),
    reviewDecision: "APPROVED",
    reviews: [APPROVAL],
    ...pr,
  };
  const said = await checkHead(HEAD, 7, {
    cwd: "/repo",
    read,
    readPr: async (n) => (pr ? { ...view, ...sharing[n] } : undefined),
    wait: async () => void waits++,
    post: (...args) => posts.push(args),
    gate: { prChangedFiles: () => files, baseChangedSince: () => false, prComments: () => NO_COMMENTS, ...gate },
  }).catch((e) => e);
  return { posts, said, waits };
}
const NO_COMMENTS = { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] };
const outcome = async (over) => {
  const { posts } = await judge(over);
  expect(posts).toHaveLength(1);
  return posts[0][1].state;
};
const APPROVED_VIEW = { reviewDecision: "APPROVED" };
const UNREVIEWED = { reviewDecision: "REVIEW_REQUIRED", reviews: [] };

describe("checkHead", () => {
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
      replayRebase: () => ({ ok: true, followUp: 0, conflicted: [], differing: [], lineMismatch: [], ...over }),
    });
    expect(await outcome({ pr, gate: replayed({ followUp: 1 }) })).toBe("pending");
    expect(await outcome({ pr, gate: replayed({}) })).toBe("success");
    // The guard asks the maintainer here; a check has nobody to ask.
    expect(await outcome({ pr, gate: replayed({ conflicted: ["a"] }) })).toBe("pending");
  });

  // #2213: `@coderabbitai approve` at a head nobody read.
  it("takes an approval that says nothing only with the evidence for a small fix", async () => {
    const found = { ...APPROVAL, state: "CHANGES_REQUESTED", body: "1 point", commit: { oid: OLD } };
    const pr = { reviews: [found, { ...APPROVAL, body: "", submittedAt: "2026-12-25T11:00:00Z" }] };
    const gate = {
      replayRebase: () => ({ ok: true, followUp: 1 }),
      fixSize: () => ({ ok: true, lines: 3, binary: [], conflicted: [] }),
      fixEvidence: (_repo, _head, context) => (context === "Fix judge" ? "simple: x" : "0 findings since ccccccccc"),
    };
    const files = { ...CODE, files: ["packages/logger/src/index.ts"] };
    expect(await outcome({ pr, files, gate })).toBe("success");
    expect(await outcome({ pr, files, gate: { ...gate, fixEvidence: () => null } })).toBe("pending");
    expect(await outcome({ pr, files, gate: { ...gate, fixEvidence: () => undefined } })).toBe("error");
    expect(await outcome({ pr, files, gate: { ...gate, fixSize: () => ({ ok: false, reason: "x" }) } })).toBe("error");
    expect(await outcome({ pr, gate: { ...gate }, files: { ...CODE, files: ["scripts/merge-pr.mjs"] } })).toBe(
      "pending",
    );
  });

  // #2213: every clean review's approval says nothing, so one lost read must not pass for a missing review.
  it("tries again where the summary comment came without its edit history", async () => {
    const body = "<!-- This is an auto-generated comment: summarize by coderabbit.ai -->";
    const prComments = () => ({ totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [{ body }] });
    const { posts, waits } = await judge({ pr: { reviews: [{ ...APPROVAL, body: "" }] }, gate: { prComments } });
    expect(waits).toBe(2);
    expect(posts[0][1].state).toBe("error");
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

  it("is red and throws, not waiting for a review, where a read the verdict needs keeps failing", async () => {
    const unread = await judge({ pr: UNREVIEWED, files: { ok: false, reason: "no git" } });
    expect(unread.posts[0][1].state).toBe("error");
    expect(unread.said.message).toBe("could not judge PR #7: no git");
    const pushed = { reviews: [{ ...APPROVAL, commit: { oid: OLD } }] };
    expect(await outcome({ pr: pushed, gate: { baseChangedSince: () => undefined } })).toBe("error");
    // An approval at the head needs no file read.
    expect(await outcome({ files: { ok: false, reason: "no git" } })).toBe("success");
    const { posts, said, waits } = await judge({ pr: null });
    expect(waits).toBe(2);
    expect(posts).toEqual([[HEAD, expect.objectContaining({ state: "error" })]]);
    expect(said).toBeInstanceOf(Error);
    const broken = () => {
      throw new Error("no git");
    };
    expect(await outcome({ pr: UNREVIEWED, gate: { prChangedFiles: broken } })).toBe("error");
  });

  it("judges again once a read that failed works", async () => {
    let calls = 0;
    const prChangedFiles = () => (calls++ ? { ...CODE, files: [".claude/rules/x.md"] } : { ok: false, reason: "x" });
    expect(await outcome({ pr: UNREVIEWED, gate: { prChangedFiles } })).toBe("success");
  });

  it("passes a head only when every open PR that has it passes", async () => {
    expect(await outcome({ sharing: { 8: {} } })).toBe("success");
    expect(await outcome({ sharing: { 8: { reviewDecision: "CHANGES_REQUESTED" } } })).toBe("pending");
    expect(await outcome({ pr: { reviewDecision: "CHANGES_REQUESTED" }, sharing: { 8: APPROVED_VIEW } })).toBe(
      "pending",
    );
  });

  it("keeps a reason to one line GitHub takes, whatever a file in the PR is called", async () => {
    const files = { ...CODE, files: ["a\n::error::forged", `${"\u{1f600}".repeat(200)}.mjs`] };
    const { posts, said } = await judge({ pr: UNREVIEWED, files });
    expect(said).toContain(String.raw`a\n::error::forged`);
    expect(said).not.toContain("\n");
    expect(posts[0][1].description.length).toBeLessThanOrEqual(140);
    expect(posts[0][1].description).not.toMatch(/[\ud800-\udfff]/);
  });

  it("posts nothing for a PR that closed, moved on or has another base", async () => {
    for (const pr of [{ state: "CLOSED" }, { headRefOid: OLD }, { baseRefName: "feature/6-z" }])
      expect((await judge({ pr })).posts).toEqual([]);
  });

  it("judges a head for the PRs left when one of them closes, moves on or changes its base", async () => {
    for (const gone of [{ state: "CLOSED" }, { headRefOid: OLD }, { baseRefName: "feature/6-z" }]) {
      const pr = { reviewDecision: "CHANGES_REQUESTED", ...gone };
      const left = { state: "OPEN", headRefOid: HEAD, baseRefName: "master" };
      expect(await outcome({ pr, sharing: { 8: { ...left, ...APPROVED_VIEW } } })).toBe("success");
      expect(await outcome({ pr, sharing: { 8: left } })).toBe("pending");
      expect(await outcome({ sharing: { 8: pr } })).toBe("success");
    }
  });

  it("judges again when evidence against a fix comes in meanwhile, and names the PRs it passes", async () => {
    const found = { context: "Fix judge", state: "success", description: "not-simple: x", updated_at: "2026-12-29" };
    let reads = 0;
    const { posts, said } = await judge({ sharing: { 8: {} }, shown: () => (reads++ ? [found] : []) });
    expect(reads).toBe(3);
    expect(posts).toHaveLength(1);
    expect(posts[0][1].description).toBe("Has the review its merge needs: #7 into master, #8 into master");
    expect(said).toMatch(/has the review/);
    const changing = await judge({ shown: () => [{ ...found, updated_at: String(reads++) }] });
    expect(changing.posts).toEqual([[HEAD, expect.objectContaining({ state: "error" })]]);
  });

  describe("on a PR between master and a release branch (#2113)", () => {
    const toRelease = (headRefName, over = {}) => ({ headRefName, baseRefName: "release/3.12", ...over });

    it("asks of an ordinary fix into one what it asks on master", async () => {
      expect(await outcome({ pr: toRelease("fix/6-y") })).toBe("success");
      expect(await outcome({ pr: toRelease("fix/6-y", UNREVIEWED) })).toBe("pending");
    });

    it("passes a sync unreviewed, but not one with conflicts resolved or a fork's master", async () => {
      expect(await outcome({ pr: toRelease("master", UNREVIEWED) })).toBe("success");
      expect(await outcome({ pr: toRelease("master", { reviewDecision: "CHANGES_REQUESTED" }) })).toBe("pending");
      expect(await outcome({ pr: toRelease("sync/master-into-3.12", UNREVIEWED) })).toBe("pending");
      expect(await outcome({ pr: toRelease("sync/master-into-3.12") })).toBe("success");
      expect(await outcome({ pr: toRelease("master", { ...UNREVIEWED, isCrossRepository: true }) })).toBe("pending");
    });

    it("never passes a back-merge, and says how it is done in what GitHub shows", async () => {
      const { posts } = await judge({ pr: { headRefName: "release/3.12" } });
      expect(posts[0][1]).toMatchObject({ state: "pending", description: expect.stringContaining("over `trunk`") });
    });
  });

  it("does not post a verdict the head already shows", async () => {
    const [[, verdict]] = (await judge()).posts;
    expect((await judge({ shown: [{ ...verdict, target_url: "x" }] })).posts).toEqual([]);
    expect((await judge({ pr: UNREVIEWED, shown: [verdict] })).posts).toHaveLength(1);
    expect((await judge({ shown: [{ ...verdict, context: "other" }] })).posts).toHaveLength(1);
    // Evidence against the fix that came later makes `gateCheckPassed` wait for a newer one.
    const at = (hour, status) => ({ ...status, updated_at: `2026-12-29T${hour}:00:00Z` });
    const cli = (description) => ({ context: "CodeRabbit CLI", state: "success", description });
    expect((await judge({ shown: [at(10, verdict), at(11, cli("3 findings"))] })).posts).toHaveLength(1);
    expect((await judge({ shown: [at(12, verdict), at(11, cli("3 findings"))] })).posts).toEqual([]);
    expect((await judge({ shown: [at(10, verdict), at(11, cli("0 findings"))] })).posts).toEqual([]);
  });
});

describe("eventHeads", () => {
  it("takes the head the signal ran at", () => {
    expect(eventHeads({ workflow_run: { head_sha: HEAD } })).toEqual({ heads: [HEAD] });
    const listed = (number, sha, id) => ({ number, head: { sha }, base: { repo: { id } } });
    const run = (...pull_requests) => ({ repository: { id: 1 }, workflow_run: { head_sha: HEAD, pull_requests } });
    expect(eventHeads(run())).toEqual({ heads: [HEAD] });
    // A fork's PR has a number of its own repository, and one that moved on is not this event's.
    expect(eventHeads(run(listed(9, HEAD, 2), listed(8, OLD, 1), listed(3, HEAD, 1)))).toEqual({
      own: 3,
      heads: [HEAD],
    });
    expect(() => eventHeads({})).toThrow(/names no pull request/);
  });

  it("reads the head of a PR known by its number", () => {
    const read = () => ({ head: { sha: HEAD } });
    expect(eventHeads({ issue: { number: 4 } }, read)).toEqual({ own: 4, heads: [HEAD] });
    expect(eventHeads({ inputs: { pr: "5" } }, read)).toEqual({ own: 5, heads: [HEAD] });
    expect(() => eventHeads({ issue: { number: 4 } }, () => undefined)).toThrow(/could not read PR #4/);
  });

  it("takes the head of every open PR into master or a release branch, once each, on the schedule, on a push and by hand without a number", () => {
    const listed = (sha, ref) => ({ head: { sha }, base: { ref } });
    const pages = [
      Array.from({ length: 100 }, () => listed(OLD, "master")),
      [listed("d".repeat(40), "feature/6-z"), listed(HEAD, "release/3.12")],
    ];
    const read = (at) => pages[Number(/&page=(\d+)$/.exec(at)[1]) - 1];
    // By hand, a run given no inputs sends none.
    for (const event of [{ schedule: "17 * * * *" }, { after: HEAD }, { inputs: { pr: "" } }, { inputs: null }])
      expect(eventHeads(event, read)).toEqual({ heads: [OLD, HEAD] });
    pages.pop();
    expect(() => eventHeads({ inputs: null }, read)).toThrow(/page 2/);
  });
});

describe("judgeEvent", () => {
  /** The hourly run over one PR at `HEAD` and one at `OLD`, where those at the `broken` heads cannot be read. */
  async function sweep(...broken) {
    const posts = [];
    const judged = [];
    const numbers = { 7: HEAD, 8: OLD };
    const deps = {
      read: (at) =>
        at.includes("/pulls?")
          ? Object.entries(numbers).map(([n, sha]) => ({ number: Number(n), head: { sha }, base: { ref: "master" } }))
          : {},
      readPr: async (n) =>
        broken.includes(numbers[n])
          ? undefined
          : {
              number: n,
              state: "OPEN",
              baseRefName: "master",
              headRefOid: numbers[n],
              reviewDecision: "CHANGES_REQUESTED",
            },
      wait: async () => {},
      post: (sha, { state }) => posts.push([sha, state]),
      judged: (sha) => judged.push(sha),
      gate: {},
    };
    return { all: await judgeEvent({ schedule: "17 * * * *" }, deps, () => {}), posts, judged };
  }

  it("judges every head, and says which verdict stands", async () => {
    const posts = [
      [HEAD, "pending"],
      [OLD, "pending"],
    ];
    expect(await sweep()).toEqual({ all: true, posts, judged: [HEAD] });
  });

  it("fails on one head without losing the other's verdict", async () => {
    const left = await sweep(OLD);
    expect(left).toMatchObject({ all: false, judged: [HEAD] });
    expect(left.posts).toEqual([
      [HEAD, "pending"],
      [OLD, "error"],
    ]);
    const own = await sweep(HEAD);
    expect(own).toMatchObject({ all: false, judged: [] });
    expect(own.posts).toEqual([
      [HEAD, "error"],
      [OLD, "pending"],
    ]);
  });
});

describe("its workflows", () => {
  const load = (name) => parse(readFileSync(path.join(import.meta.dirname, "../.github/workflows", name), "utf8"));
  const gate = load("merge-gate.yml");
  const signal = load("merge-gate-review.yml");

  it("run master's copy on every trigger but a push to a release branch, and check out master alone", () => {
    // `pull_request` and `pull_request_review` would run the PR's own copy; `pull_request_target` never starts (#2011).
    expect(Object.keys(gate.on).sort()).toEqual([
      "issue_comment",
      "push",
      "schedule",
      "workflow_dispatch",
      "workflow_run",
    ]);
    expect(gate.on.push).toEqual({ branches: ["master", "release/*"] });
    const { steps } = gate.jobs.judge;
    const master = { ref: "master", "fetch-depth": 0, filter: "blob:none", "persist-credentials": false };
    expect(steps.filter((s) => s.uses?.startsWith("actions/checkout@")).map((s) => s.with)).toEqual([master, master]);
    const [clear, judge, failed, ...more] = steps.filter((s) => s.run);
    expect(clear.run).not.toContain("${{");
    expect(judge.run).toBe("node scripts/merge-gate-check.mjs");
    expect(more).toEqual([]);
    // The head comes through the environment, never into the script's text.
    expect(failed).toMatchObject({ if: "failure() || cancelled()" });
    expect(failed.run).not.toContain("${{");
    expect(failed.run).toContain(`context='${MERGE_GATE_CHECK}'`);
    expect(failed.run).toContain('[ "$HEAD" = "$JUDGED" ]');
  });

  // The merge gate reads the tests alone, so the other CI workflows have to start whenever they do.
  it("name the tests of a pull request after it and its base, and start all of CI on the same events (#2113)", () => {
    const tests = load("ci-test.yml");
    const given =
      /format\('([^']+)', github\.event\.number, github\.base_ref, github\.event\.pull_request\.base\.sha\)/;
    const [, format] = given.exec(tests["run-name"]);
    const values = [7, "release/3.12", HEAD];
    expect(format.replace(/\{(\d)\}/g, (_, i) => values[i])).toBe(testRunName(...values));
    for (const name of ["ci-test", "ci-lint", "ci-format", "ci-typecheck"])
      expect(load(`${name}.yml`).on.pull_request, name).toBeNull();
  });

  it("cut a hung checkout short and try it once more, well inside the job's limit (#2083)", () => {
    const { steps, "timeout-minutes": limit } = gate.jobs.judge;
    const [first, clear, second] = steps;
    const retried = "steps.checkout.outcome != 'success'";
    expect(first).toMatchObject({ id: "checkout", "continue-on-error": true, "timeout-minutes": 2 });
    // The limit stops the action and not the git it started, so that ends before the folder is used again.
    expect(clear.if).toBe(retried);
    expect(clear.run).toMatch(/pkill -KILL git[^]*find "\$GITHUB_WORKSPACE" -mindepth 1 -delete/);
    expect(second).toMatchObject({ if: retried, "timeout-minutes": 4 });
    expect(second.uses).toBe(first.uses);
    // A second failure fails the job, which is what posts the error over the missing verdict.
    expect(second).not.toHaveProperty("continue-on-error");
    // The judge waits and tries its reads again, so both tries together must leave it minutes.
    expect(limit - first["timeout-minutes"] - second["timeout-minutes"]).toBeGreaterThanOrEqual(4);
  });

  it("give the judge one write, the check's, and the PR-run signal nothing", () => {
    expect(gate.permissions).toEqual({});
    expect(Object.entries(gate.jobs.judge.permissions).filter(([, v]) => v === "write")).toEqual([
      ["statuses", "write"],
    ]);
    expect(signal.permissions).toEqual({});
    expect(signal.jobs.signal.steps).toEqual([{ run: "true" }]);
  });

  it("are joined by the signal's name, and the jobs have the names the guard skips, not the check's", () => {
    expect(gate.jobs.judge.name).toBe(MERGE_GATE_JOB);
    expect(signal.jobs.signal.name).toBe(MERGE_GATE_SIGNAL);
    expect(gate.on.workflow_run.workflows).toEqual([signal.name]);
    expect(Object.keys(signal.on).sort()).toEqual(["pull_request", "pull_request_review"]);
    // A skipped job still ends the run, and so still reaches the gate.
    expect(signal.jobs.signal.if).toBe("github.event.action != 'edited' || github.event.changes.base");
    expect(gate.jobs.judge.if).toContain("github.event.workflow_run.conclusion != 'skipped'");
    expect(signal.on.pull_request.types).toEqual(["opened", "reopened", "synchronize", "edited", "closed"]);
    for (const [id, job] of Object.entries({ ...gate.jobs, ...signal.jobs }))
      expect(job.name ?? id).not.toBe(MERGE_GATE_CHECK);
  });
});
