import { describe, expect, it, vi } from "vitest";

import { baseMovedSince, fixEvidence, headReviewed, openReplies, readPr } from "./claude-hooks/merge-gate-rest.mjs";
import { evidenceComment, testRunName } from "./claude-hooks/merge-gate.mjs";
import { mergePr, parseArgs } from "./merge-pr.mjs";

const REPO = "iracedeck/iracedeck";
const HEAD = "a".repeat(40);
const OLD = "c".repeat(40);
const BASE = "b".repeat(40);

const RABBIT = { id: 1, login: "coderabbitai[bot]", type: "Bot" };
const review = (over = {}) => ({
  user: RABBIT,
  author_association: "NONE",
  state: "APPROVED",
  body: "Reviewed.",
  submitted_at: "2026-12-25T10:00:00Z",
  commit_id: HEAD,
  ...over,
});
const green = (name) => ({ name, status: "completed", conclusion: "success" });

/** A GitHub that answers the paths `readPr` and `baseMovedSince` ask; `over` replaces any answer. */
function github(over = {}) {
  const answers = {
    pr: {
      number: 7,
      html_url: `https://github.com/${REPO}/pull/7`,
      title: "feat(x): y (#6)",
      state: "open",
      merged: false,
      draft: false,
      mergeable_state: "clean",
      user: { login: "someone", type: "User" },
      head: { sha: HEAD, ref: "feature/6-y", repo: { full_name: REPO } },
      base: { sha: BASE, ref: "master", repo: { full_name: REPO } },
    },
    reviews: [review()],
    checks: { check_runs: [green("Run tests"), green("Typecheck")] },
    status: { statuses: [{ context: "CodeRabbit", state: "success" }] },
    events: [],
    forcePushes: [],
    ...over,
  };
  return (path) => {
    if (/\/pulls\/7$/.test(path)) return answers.pr;
    if (/\/reviews\?/.test(path)) return answers.reviews;
    if (/\/check-runs\?/.test(path)) return answers.checks;
    if (/\/status\?/.test(path)) return answers.status;
    if (/\/issues\/7\/events\?/.test(path)) return answers.events;
    if (/\/activity\?ref=refs%2Fheads%2Fmaster&activity_type=force_push&/.test(path)) return answers.forcePushes;
    throw new Error(`unexpected read ${path}`);
  };
}
const withPr = (over) => github({ pr: { ...github()("/pulls/7"), ...over } });

/** Runs the script against a fake GitHub; `merges` holds every merge it sent. */
async function run(argv, read = github(), gate = {}) {
  const merges = [];
  const lines = [];
  const code = await mergePr(argv, {
    cwd: "/repo/master",
    log: (line) => lines.push(line),
    readPr: (n) => readPr(read, REPO, n, { wait: async () => {} }),
    merge: (...args) => (merges.push(args), { ok: true, out: "", err: "" }),
    gate: { baseChangedSince: (n, since) => baseMovedSince(read, REPO, n, since), ...gate },
  });
  return { code, merges, said: lines.join("\n") };
}

describe("parseArgs", () => {
  it("takes one PR number and the two flags, in any order", () => {
    expect(parseArgs(["7"])).toEqual({ number: 7, admin: false, check: false });
    expect(parseArgs(["--check", "7", "--admin"])).toEqual({ number: 7, admin: true, check: true });
  });
  it.each([
    [[]],
    [["7", "8"]],
    [["x"]],
    [["7", "--force"]],
    [["07"]],
    [["--check"]],
    [["9007199254740993"]],
    [["9".repeat(400)]],
  ])("refuses %j", (argv) => expect(parseArgs(argv)).toBeUndefined());
});

describe("merge-pr", () => {
  it("merges an approved, green PR, pinned to the head it judged", async () => {
    const r = await run(["7"]);
    expect(r).toMatchObject({ code: 0, merges: [[7, "squash", HEAD]] });
    expect(r.said).toMatch(/move its Roadmap cards to Testing/);
  });

  // #2213: the summary's edit history is GraphQL only, so the check `master` judged answers for it.
  it("goes by the Merge gate check for an approval that says nothing", async () => {
    const read = github({ reviews: [review({ body: "" })] });
    const status = (over) => ({
      context: "Merge gate",
      state: "success",
      creator: { login: "github-actions[bot]" },
      description: "Has the review its merge needs: #6 into master, #7 into master",
      ...over,
    });
    const of = (...statuses) =>
      run(["7"], read, { headReviewed: (repo, pr) => headReviewed(() => statuses, repo, pr) });
    expect(await of({ context: "CodeRabbit", state: "success" }, status())).toMatchObject({ code: 0 });
    expect(await of(status({ state: "pending" }), status())).toMatchObject({ code: 1, merges: [] });
    expect(await of(status({ creator: { login: "someone" } }))).toMatchObject({ code: 1, merges: [] });
    expect(await of()).toMatchObject({ code: 1, merges: [] });
    // Passed for another PR at the head, or for this one into another base.
    for (const description of ["#77 into master", "#7 into release/3.12", ""])
      expect(await of(status({ description: `Has the review its merge needs: ${description}` }))).toMatchObject({
        code: 1,
      });
  });

  describe("the threads where CodeRabbit has the last word (#2237)", () => {
    const FOOTER =
      "<sub><i>You are interacting with an AI system.</i></sub>\n\n<!-- This is an auto-generated reply by CodeRabbit -->";
    const SETTLED = `Thanks.\n\nReview thread resolved.\n\n${FOOTER}`;
    const time = (n) => `2026-12-30T07:00:0${n}Z`;
    const at = (id, login, { on, body = `Half of it is open.\n\n${FOOTER}`, edited = id } = {}) => ({
      id,
      in_reply_to_id: on,
      user: login && { login },
      body,
      html_url: `u${id}`,
      created_at: time(id),
      updated_at: time(edited),
    });
    const bot = "coderabbitai[bot]";
    const of = (comments, permissions = { niklam: "admin", someone: "read" }, asked = []) =>
      openReplies(
        (path) => {
          asked.push(path);
          if (path.includes("/pulls/7/comments?")) return comments;
          const permission = permissions[/\/collaborators\/([^/]+)\/permission$/.exec(path)[1]];
          return permission && { permission };
        },
        REPO,
        7,
      );

    it("are those with no answer after its newest comment, by someone who may push", () => {
      const thread = [at(1, bot), at(2, "niklam", { on: 1 }), at(5, bot, { on: 1 })];
      // Another thread in between, answered.
      const other = [at(3, bot), at(4, "niklam", { on: 3 })];
      expect(of([...thread, ...other])).toEqual([{ id: "5", url: "u5" }]);
      expect(of([...thread, at(6, "someone", { on: 1 }), at(7, null, { on: 1 })])).toEqual([{ id: "5", url: "u5" }]);
      expect(of([...thread, at(6, "niklam", { on: 1 })])).toEqual([]);
      const helper = { ...at(6, null, { on: 1 }), user: { login: "helper[bot]", type: "Bot" } };
      expect(of([...thread, helper])).toEqual([{ id: "5", url: "u5" }]);
      expect(of([at(1, bot)])).toEqual([{ id: "1", url: "u1" }]);
      expect(of([at(1, "niklam"), at(2, "someone", { on: 1 })])).toEqual([]);
      expect(of([])).toEqual([]);
    });

    it("leave out a reply that settles the finding, and only one that ends so", () => {
      const ends = (body) => of([at(1, bot), at(2, "niklam", { on: 1 }), at(3, bot, { on: 1, body })]);
      expect(ends(SETTLED)).toEqual([]);
      expect(ends(`> Review thread resolved.\n\nNot yet.\n\n${FOOTER}`)).toHaveLength(1);
      expect(ends(`${SETTLED}\n\nBut one part is open.`)).toHaveLength(1);
      // An older one settles nothing said since.
      expect(of([at(1, bot, { body: SETTLED }), at(2, bot, { on: 1 })])).toHaveLength(1);
    });

    it("take an edited reply as said when it was edited, but not an edited finding", () => {
      const version = `2-${Date.parse(time(4)) / 1000}`;
      const thread = (edited) => [at(1, bot), at(2, bot, { on: 1, edited }), at(3, "niklam", { on: 1 })];
      expect(of(thread(2))).toEqual([]);
      expect(of(thread(4))).toEqual([{ id: version, url: "u2" }]);
      // Over a newer reply that settled the finding, too.
      expect(of([...thread(4), at(5, bot, { on: 1, body: SETTLED })])).toEqual([]);
      expect(of([...thread(6), at(5, bot, { on: 1, body: SETTLED })])).toHaveLength(1);
      expect(of([...thread(4), at(5, "niklam", { on: 1 })])).toEqual([]);
      expect(of([at(1, bot, { edited: 4 }), at(3, "niklam", { on: 1 })])).toEqual([]);
    });

    it("asks once for each author, over all the threads", () => {
      const asked = [];
      const threads = [1, 3, 5].flatMap((id) => [at(id, bot), at(id + 1, "niklam", { on: id })]);
      expect(of(threads, undefined, asked)).toEqual([]);
      expect(asked).toHaveLength(2);
    });

    it("are unread where the comments or a permission are", () => {
      expect(of(undefined)).toBeUndefined();
      expect(of([at(1, bot), at(2, "gone", { on: 1 })])).toBeUndefined();
    });
  });

  describe("the evidence for a small fix, in the PR's comments (#2220)", () => {
    const at = "2026-12-30T07:00:00Z";
    const cli = (said, { by = "niklam", context = "CodeRabbit CLI", head = HEAD, ...over } = {}) => ({
      user: { login: by },
      body: `${evidenceComment(context, head, said)}\n\n---\n_a footer_`,
      created_at: at,
      updated_at: at,
      ...over,
    });
    /** What the evidence says with these comments, oldest first; `asked` gets each path read. */
    const of = (comments, permissions = {}, asked = []) =>
      fixEvidence(
        (path) => {
          asked.push(path);
          if (path.includes("/issues/7/comments?")) return comments;
          const login = /\/collaborators\/([^/]+)\/permission$/.exec(path)[1];
          return { niklam: { permission: "admin" }, helper: { permission: "write" }, ...permissions }[login];
        },
        REPO,
        7,
        HEAD,
        "CodeRabbit CLI",
      );

    it("is the newest by someone who may push", () => {
      expect(of([cli("3 findings: x"), cli("0 findings: x")])).toBe("0 findings: x");
      expect(of([cli("0 findings: x"), cli("3 findings: x", { by: "helper" })])).toBe("3 findings: x");
      const outsider = cli("0 findings: x", { by: "someone" });
      expect(of([outsider], { someone: { permission: "read" } })).toBeNull();
      expect(of([cli("3 findings: x"), outsider], { someone: { permission: "none" } })).toBe("3 findings: x");
    });

    it("does not count once it is edited, and hides an older one", () => {
      expect(of([cli("0 findings: x"), cli("0 findings: y", { updated_at: "2026-12-30T08:00:00Z" })])).toBeNull();
    });

    it("is of this head and this kind, and nothing else in the comments", () => {
      const asked = [];
      const others = [
        cli("0 findings: x", { head: OLD }),
        cli("simple: x", { context: "Fix judge" }),
        cli("0 findings: x", { context: "Merge gate" }),
        { ...cli(""), body: `Quoted:\n${evidenceComment("CodeRabbit CLI", HEAD, "0 findings: x")}` },
        // Starts with a copied line, with more on it or no more of the comment below it.
        { ...cli(""), body: `\`CodeRabbit CLI\` at ${HEAD}: 0 findings: x, which the second run contradicts` },
        { ...cli(""), body: null },
        cli("0 findings: x", { user: null }),
      ];
      expect(of(others, {}, asked)).toBeNull();
      expect(asked).toHaveLength(1);
      expect(of([])).toBeNull();
    });

    it("asks once for each author", () => {
      const asked = [];
      of(Array(9).fill(cli("0 findings: x", { by: "someone" })), { someone: { permission: "read" } }, asked);
      expect(asked).toHaveLength(2);
    });

    it("is unread where the comments or the author's permission are", () => {
      expect(of(undefined)).toBeUndefined();
      expect(of([cli("0 findings: x")], { niklam: undefined })).toBeUndefined();
    });

    it("misses none that a deletion moves to a page already read", () => {
      /** The evidence as comment 101 of 102, where the comments in `gone` go one by one, each after a read of page 1. */
      const listing = (gone) => {
        let all = Array.from({ length: 102 }, (_, id) => ({ ...cli("", { by: "someone" }), body: "x", id }));
        all[100] = { ...cli("3 findings: x"), id: 100 };
        return fixEvidence(
          (path) => {
            const page = Number(/&page=(\d+)$/.exec(path)?.[1]);
            if (!page) return { permission: "admin" };
            const got = all.slice((page - 1) * 100, page * 100);
            if (page === 1 && gone.length) {
              const next = gone.shift();
              all = all.filter(({ id }) => id !== next);
            }
            return got;
          },
          REPO,
          7,
          HEAD,
          "CodeRabbit CLI",
        );
      };
      expect(listing([])).toBe("3 findings: x");
      expect(listing([5])).toBe("3 findings: x");
      // One that changes at every read is unread.
      let id = 0;
      const growing = (path) =>
        path.endsWith("&page=1") ? Array.from({ length: 100 }, () => ({ id: id++ })) : [{ id: id++ }];
      expect(fixEvidence(growing, REPO, 7, HEAD, "CodeRabbit CLI")).toBeUndefined();
    });

    it("mentions nobody and stays on its first line", () => {
      expect(evidenceComment("Fix judge", HEAD, "simple: ask\n@coderabbitai review").split("\n")[0]).toBe(
        `\`Fix judge\` at ${HEAD}: simple: ask coderabbitai review`,
      );
    });
  });

  it("names no Roadmap move and no CI run after a spec pull request (#2011)", async () => {
    const r = await run(["7"], withPr({ title: "docs(specs): decide y (#6)" }));
    expect(r.code).toBe(0);
    expect(r.said).toMatch(/card stays where it is/);
    expect(r.said).not.toMatch(/Testing/);
  });

  it("merges nothing under --check", async () => {
    expect(await run(["7", "--check"])).toMatchObject({ code: 0, merges: [] });
  });

  describe("between master and a release branch (#2113)", () => {
    const between = (head, base, over = {}, from = REPO) => {
      const pr = {
        ...github()("/pulls/7"),
        head: { sha: HEAD, ref: head, repo: from && { full_name: from } },
        base: { sha: BASE, ref: base, repo: { full_name: REPO } },
      };
      return github({ pr, ...over });
    };
    const NO_REVIEW = { reviews: [] };

    it("merges a sync with a merge commit, unreviewed, and names no Roadmap move", async () => {
      const tested = { title: testRunName(7, "release/3.12", BASE), status: "completed", conclusion: "success" };
      const testRuns = () => ({ ok: true, tip: BASE, runs: [tested] });
      const r = await run(["7"], between("master", "release/3.12", NO_REVIEW), { testRuns });
      expect(r).toMatchObject({ code: 0, merges: [[7, "merge", HEAD]] });
      expect(r.said).toMatch(/four CI runs/);
      expect(r.said).not.toMatch(/Roadmap/);
      const untested = await run(["7"], between("master", "release/3.12", NO_REVIEW));
      expect(untested).toMatchObject({ code: 1, merges: [] });
    });

    it("merges a resolved sync with a merge commit once it is reviewed", async () => {
      const branches = ["sync/master-into-3.12", "release/3.12"];
      expect(await run(["7"], between(...branches))).toMatchObject({ code: 0, merges: [[7, "merge", HEAD]] });
      expect(await run(["7"], between(...branches, NO_REVIEW))).toMatchObject({ code: 1, merges: [] });
    });

    it("refuses a back-merge, naming the way to do it", async () => {
      const r = await run(["7"], between("release/3.12", "master"));
      expect(r).toMatchObject({ code: 1, merges: [] });
      expect(r.said).toMatch(/pushed over `trunk`/);
    });

    it("squashes an ordinary fix, and a fork's branch whatever it is called, each with its review", async () => {
      for (const read of [
        (over) => between("fix/6-y", "release/3.12", over),
        (over) => between("master", "release/3.12", over, "someone/iracedeck"),
        (over) => between("release/3.12", "master", over, "someone/iracedeck"),
        // The fork was deleted.
        (over) => between("master", "release/3.12", over, null),
      ]) {
        expect(await run(["7"], read())).toMatchObject({ code: 0, merges: [[7, "squash", HEAD]] });
        expect(await run(["7"], read(NO_REVIEW))).toMatchObject({ code: 1, merges: [] });
      }
    });
  });

  it.each([
    ["no review", { reviews: [] }, /REVIEW_REQUIRED, not APPROVED/],
    ["a standing request for changes", { reviews: [review({ state: "CHANGES_REQUESTED" })] }, /CHANGES_REQUESTED/],
    [
      "a pending check",
      { checks: { check_runs: [{ name: "Lint", status: "queued", conclusion: null }] } },
      /pending: Lint/,
    ],
    ["a red check", { checks: { check_runs: [{ ...green("Lint"), conclusion: "failure" }] } }, /not green: Lint/],
    ["a red status", { status: { statuses: [{ context: "Build", state: "failure" }] } }, /not green: Build/],
    ["no checks", { checks: { check_runs: [] }, status: { statuses: [] } }, /no checks reported/],
    ["an unreadable check list", { checks: undefined }, /could not be read whole/],
    ["an unreadable review list", { reviews: undefined }, /could not be read whole/],
  ])("refuses %s", async (_, over, why) => {
    const r = await run(["7"], github(over));
    expect(r).toMatchObject({ code: 1, merges: [] });
    expect(r.said).toMatch(why);
  });

  it.each([
    ["a merged PR", { state: "closed", merged: true }, /MERGED, not OPEN/],
    ["a closed PR", { state: "closed" }, /CLOSED, not OPEN/],
    ["a draft", { draft: true, mergeable_state: "clean" }, /it is a draft/],
    ["a blocked PR", { mergeable_state: "blocked" }, /BLOCKED/],
    ["a conflicted PR", { mergeable_state: "dirty" }, /DIRTY/],
    ["a merge state GitHub never works out", { mergeable_state: "unknown" }, /has not worked out/],
  ])("refuses %s", async (_, over, why) => {
    const r = await run(["7"], withPr(over));
    expect(r).toMatchObject({ code: 1, merges: [] });
    expect(r.said).toMatch(why);
  });

  it("refuses a head pushed after the review, and passes it as a pure rebase", async () => {
    const read = github({ reviews: [review({ commit_id: OLD })] });
    const pushed = await run(["7"], read, { replayRebase: () => ({ ok: true, followUp: 1 }) });
    expect(pushed).toMatchObject({ code: 1, merges: [] });
    expect(pushed.said).toMatch(/follow-up push/);
    const pure = { ok: true, differing: [], conflicted: [], lineMismatch: [] };
    expect(await run(["7"], read, { replayRebase: () => pure })).toMatchObject({ code: 0 });
  });

  it("refuses rather than merges what the gate would ask about", async () => {
    const read = github({ reviews: [review({ commit_id: OLD })] });
    const asked = { ok: true, differing: [], conflicted: ["a.txt"], lineMismatch: [] };
    const r = await run(["7"], read, { replayRebase: () => asked });
    expect(r).toMatchObject({ code: 1, merges: [] });
    expect(r.said).toMatch(/the maintainer decides this one/);
  });

  it("refuses --admin off the prose list", async () => {
    const files = { ok: true, files: ["scripts/x.mjs"], commits: [{ author: "a <a>", committer: "a <a>" }], blobs: {} };
    const r = await run(["7", "--admin"], github({ reviews: [] }), { prChangedFiles: () => files });
    expect(r).toMatchObject({ code: 1, merges: [] });
  });

  it("refuses a draft under --admin too, where the gate sets a missing approval aside", async () => {
    const r = await run(["7", "--admin"], withPr({ draft: true, mergeable_state: "blocked" }));
    expect(r).toMatchObject({ code: 1, merges: [] });
    expect(r.said).toMatch(/it is a draft/);
  });

  /** A merge call that fails with an HTTP 409, after which the PR reads as `after` says. */
  async function failed(after) {
    const reads = [github(), after];
    const lines = [];
    const code = await mergePr(["7"], {
      cwd: "/repo/master",
      log: (line) => lines.push(line),
      readPr: (n) => readPr(reads.shift(), REPO, n),
      merge: () => ({ ok: false, out: "", err: "HTTP 409" }),
      gate: {},
    });
    return { code, said: lines.join("\n") };
  }

  it("reports GitHub's own refusal", async () => {
    expect(await failed(github())).toEqual({ code: 1, said: "PR #7 is not merged: HTTP 409" });
  });

  it("reports a merge whose answer was lost as merged", async () => {
    const r = await failed(withPr({ state: "closed", merged: true }));
    expect(r.code).toBe(0);
    expect(r.said).toMatch(/^Merged PR #7/);
  });

  it("does not claim someone else's merge of a head pushed since", async () => {
    const r = await failed(withPr({ state: "closed", merged: true, head: { sha: OLD, ref: "feature/6-y" } }));
    expect(r).toEqual({ code: 1, said: expect.stringMatching(/merged by someone else at c{40}/) });
  });

  it("claims neither when the PR cannot be read afterwards", async () => {
    const r = await failed(() => undefined);
    expect(r).toEqual({ code: 1, said: expect.stringMatching(/may or may not be merged/) });
  });
});

describe("the REST reads", () => {
  it("waits for a merge state GitHub is still working out", async () => {
    const states = ["unknown", "unknown", "clean"];
    const wait = vi.fn(async () => {});
    const read = (path) =>
      /\/pulls\/7$/.test(path) ? withPr({ mergeable_state: states.shift() })(path) : github()(path);
    expect((await readPr(read, REPO, 7, { wait })).mergeStateStatus).toBe("CLEAN");
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it("reads a PR for its review alone without its merge state or checks", async () => {
    const paths = [];
    const read = (at) => (paths.push(at), withPr({ mergeable_state: "unknown" })(at));
    expect(await readPr(read, REPO, 7, { reviewOnly: true })).toMatchObject({ number: 7, state: "OPEN" });
    expect(paths.filter((p) => p.includes("/commits/"))).toEqual([]);
  });

  it("reads every page of a list, and none of one too long to read whole", async () => {
    const page = (n) => Array.from({ length: n }, () => review());
    const paged = (last) => (path) =>
      /\/reviews\?/.test(path) ? page(Number(/&?page=(\d+)$/.exec(path)[1]) < last ? 100 : 1) : github()(path);
    expect((await readPr(paged(3), REPO, 7)).reviews).toHaveLength(201);
    expect(await readPr(paged(99), REPO, 7)).toBeUndefined();
  });

  it("names a bot author as gh does", async () => {
    const pr = await readPr(withPr({ user: { login: "dependabot[bot]", type: "Bot" } }), REPO, 7);
    expect(pr.author).toEqual({ is_bot: true, login: "app/dependabot" });
  });

  it("takes each reviewer's last word, and no outsider's approval", async () => {
    const person = (login, author_association) => ({ user: { login, type: "User" }, author_association });
    const changes = review({ state: "CHANGES_REQUESTED" });
    const decision = async (...reviews) => (await readPr(github({ reviews }), REPO, 7)).reviewDecision;
    expect(await decision(changes, review())).toBe("APPROVED");
    expect(await decision(review(), changes)).toBe("CHANGES_REQUESTED");
    expect(await decision(review(), review({ state: "COMMENTED" }))).toBe("APPROVED");
    expect(await decision(review(), review({ state: "DISMISSED" }))).toBe("REVIEW_REQUIRED");
    expect(await decision(review(person("u", "NONE")))).toBe("REVIEW_REQUIRED");
    expect(await decision(review(person("u", "MEMBER")))).toBe("APPROVED");
    expect(await decision(review(), review({ ...person("u", "NONE"), state: "CHANGES_REQUESTED" }))).toBe(
      "CHANGES_REQUESTED",
    );
  });

  it("sees a base that moved after the review", () => {
    const at = (event, created_at) => github({ events: [{ event, created_at }] });
    const pushed = (timestamp) => github({ forcePushes: [{ timestamp }] });
    const since = "2026-12-25T10:00:00Z";
    expect(baseMovedSince(at("base_ref_changed", "2026-12-25T11:00:00Z"), REPO, 7, since)).toBe(true);
    expect(baseMovedSince(at("automatic_base_change_succeeded", "2026-12-25T11:00:00Z"), REPO, 7, since)).toBe(true);
    expect(baseMovedSince(pushed("2026-12-25T11:00:00Z"), REPO, 7, since)).toBe(true);
    expect(baseMovedSince(pushed("2026-12-25T09:00:00Z"), REPO, 7, since)).toBe(false);
    expect(baseMovedSince(at("base_ref_changed", "2026-12-25T09:00:00Z"), REPO, 7, since)).toBe(false);
    expect(baseMovedSince(at("labeled", "2026-12-25T11:00:00Z"), REPO, 7, since)).toBe(false);
    expect(baseMovedSince(github({ events: undefined }), REPO, 7, since)).toBeUndefined();
    expect(baseMovedSince(github({ forcePushes: undefined }), REPO, 7, since)).toBeUndefined();
    expect(baseMovedSince(github({ pr: undefined }), REPO, 7, since)).toBeUndefined();
  });
});
