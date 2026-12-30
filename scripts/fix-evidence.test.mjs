import { describe, expect, it } from "vitest";

import { evidenceComments, fixEvidence as readBack } from "./claude-hooks/merge-gate-rest.mjs";
import { evidenceComment } from "./claude-hooks/merge-gate.mjs";
import { fixEvidence, readRun } from "./fix-evidence.mjs";

const HEAD = "a".repeat(40);
const READ = "b".repeat(40);
const BASE = "d".repeat(40);
const FORK = "e".repeat(40);
const complete = (over = {}) => ({
  type: "complete",
  outcome: "completed",
  findings: 0,
  reviewedFiles: ["a.ts"],
  ...over,
});
const out = (last) => ({ ok: true, out: `{"type":"heartbeat"}\n${JSON.stringify(last)}\n` });
const review = (over) => ({
  author: { login: "coderabbitai[bot]" },
  state: "COMMENTED",
  body: "1 point",
  submittedAt: "2026-12-29T10:00:00Z",
  commit: { oid: READ },
  ...over,
});

describe("readRun", () => {
  it("gives the findings of a run that finished and read every file", () => {
    expect(readRun(out(complete({ findings: 2 })), ["a.ts"])).toEqual({ findings: 2 });
  });
  it("does not miss a binary, which it names apart", () => {
    expect(readRun(out(complete({ excludedBinaryFiles: ["x.png"] })), ["a.ts", "x.png"])).toEqual({ findings: 0 });
  });
  it("counts the findings it could not verify", () => {
    expect(readRun(out(complete({ unverifiedFindings: 2 })), ["a.ts"])).toEqual({ findings: 2 });
  });
  it.each([
    ["failed", { ok: false, out: out(complete()).out }],
    ["printed no JSON last", { ok: true, out: "done" }],
    ["printed nothing", { ok: true, out: "" }],
    ["was cut short", out({ type: "heartbeat" })],
    ["did not complete", out(complete({ outcome: "failed" }))],
    ["gave no count", out(complete({ findings: undefined }))],
    ["missed a file", out(complete({ reviewedFiles: ["b.ts"] }))],
    ["named no files", out(complete({ reviewedFiles: undefined }))],
  ])("gives a reason for one that %s", (_, result) => expect(readRun(result, ["a.ts"]).reason).toBeTruthy());
});

/** A comment as GitHub lists it, and GitHub's answers over a list of them. */
const posting = (body, id) => ({ id, body, user: { login: "niklam" }, created_at: "then", updated_at: "then" });
const reader = (comments, permission) => (path) => (path.includes("/comments?") ? comments : { permission });

/** Runs the script on a tree at the PR's head with `a.ts` in the fix; the options break one thing. */
async function record({
  pr = {},
  git = {},
  result = out(complete()),
  argv = ["7"],
  posted = { ok: true },
  moved = false,
  comments = [],
  edited = { ok: true },
  permission = "admin",
  beside = {},
  open = [],
} = {}) {
  const posts = [];
  const ranges = [];
  const answers = {
    "rev-parse": HEAD,
    status: "",
    "merge-base": "",
    "rev-list": "0",
    fetch: "",
    diff: "a.ts\0",
    ...git,
  };
  const code = await fixEvidence(argv, {
    log: () => {},
    readPr: async () => ({
      number: 7,
      state: "OPEN",
      headRefOid: HEAD,
      baseRefName: "master",
      baseRefOid: BASE,
      reviews: [review()],
      ...pr,
    }),
    git: ([name, option]) =>
      name === "rev-parse" && ranges.length && moved
        ? { ok: true, out: READ, err: "" }
        : name === "merge-base" && option === BASE
          ? { ok: true, out: `${FORK}\n`, err: "" }
          : answers[name] === undefined
            ? { ok: false, out: "", err: "no" }
            : { ok: true, out: answers[name], err: "" },
    review: (range) => (ranges.push(range), result),
    post: (number, body) => {
      posts.push([number, body]);
      const id = comments.length + (beside.before ? 1 : 0);
      const others = (body) => (body ? [posting(body, comments.length)] : []);
      if (posted.ok) {
        comments.push(...others(beside.before));
        if (!beside.deleted) comments.push({ ...posting(body, id), ...beside.own });
        comments.push(...others(beside.after));
      }
      return { out: JSON.stringify({ id }), err: "refused", ...posted };
    },
    openReplies: () => open,
    recorded: (...args) => evidenceComments(reader(comments, permission), "o/r", ...args),
    edit: (id, body) => {
      if (edited.ok) Object.assign(comments[id], { body, updated_at: "later" });
      return edited;
    },
  });
  return { code, posts, ranges };
}
const comment = (said, context = "CodeRabbit CLI") => [7, evidenceComment(context, HEAD, said)];

describe("fixEvidence", () => {
  it("records a clean run on the head, read from the last commit CodeRabbit's reviews speak of", async () => {
    // An approval that says nothing may be of a commit nobody read.
    const reviews = [
      review(),
      review({ state: "APPROVED", body: "", commit: { oid: HEAD }, submittedAt: "2026-12-30" }),
    ];
    expect(await record({ pr: { reviews } })).toEqual({
      code: 0,
      posts: [comment("0 findings: the fix since bbbbbbbbb")],
      ranges: [["--base-commit", READ]],
    });
  });

  it("records findings too, as a success, and says so with its exit code", async () => {
    const { code, posts } = await record({ result: out(complete({ findings: 3 })) });
    expect(code).toBe(1);
    expect(posts).toEqual([comment("3 findings: the fix since bbbbbbbbb")]);
  });

  it.each([
    ["was rebased", { git: { "merge-base": undefined } }],
    ["had the base merged in", { git: { "rev-list": "1" } }],
    ["has no review that says anything", { pr: { reviews: [] } }],
    ["was last reviewed at its head", { pr: { reviews: [review({ commit: { oid: HEAD } })] } }],
  ])("reads the whole branch where it %s", async (_, over) => {
    expect(await record(over)).toEqual({
      code: 0,
      posts: [comment("0 findings: the whole branch")],
      ranges: [["--base-commit", FORK]],
    });
  });

  it.each([
    ["another commit", { git: { "rev-parse": READ } }],
    ["a dirty tree", { git: { status: " M a.ts\0" } }],
    ["a closed PR", { pr: { state: "MERGED" } }],
    ["no PR number", { argv: [] }],
    ["an answer the judge cannot give", { argv: ["judge", "7", "maybe", "one text"] }],
    ["no reason", { argv: ["judge", "7", "simple", " "] }],
    ["an unquoted reason", { argv: ["judge", "7", "simple", "one", "text"] }],
    ["an answer about another commit", { argv: ["judge", "7", "simple", "one text"], git: { "rev-parse": READ } }],
    ["an unfetched base", { pr: { reviews: [] }, git: { fetch: undefined } }],
  ])("runs nothing with %s", async (_, over) => {
    expect(await record(over)).toEqual({ code: 2, posts: [], ranges: [] });
  });

  it("records what the fix judge said without running the CLI", async () => {
    expect(await record({ argv: ["judge", "7", "simple", "one text"] })).toEqual({
      code: 0,
      posts: [comment("simple: one text", "Fix judge")],
      ranges: [],
    });
    const { code, posts } = await record({ argv: ["judge", "7", "not-simple", "timing"] });
    expect(code).toBe(1);
    expect(posts).toEqual([comment("not-simple: timing", "Fix judge")]);
  });

  it("records nothing for a run that does not count, and fails where GitHub refuses the comment", async () => {
    expect(await record({ result: { ok: false, out: "" } })).toMatchObject({ code: 2, posts: [] });
    expect(await record({ moved: true })).toMatchObject({ code: 2, posts: [] });
    expect(await record({ posted: { ok: false } })).toMatchObject({ code: 2 });
  });

  it("leaves no older result to count again when the newest is deleted (#2220)", async () => {
    const older = [
      evidenceComment("CodeRabbit CLI", HEAD, "0 findings: x"),
      evidenceComment("Fix judge", HEAD, "simple: x"),
      evidenceComment("CodeRabbit CLI", READ, "0 findings: x"),
    ];
    const comments = older.map(posting);
    const says = (context) => readBack(reader(comments, "admin"), "o/r", 7, HEAD, context);
    await record({ comments, result: out(complete({ findings: 3 })) });
    expect(says("CodeRabbit CLI")).toMatch(/^3 findings:/);
    comments.pop();
    expect(says("CodeRabbit CLI")).toBeNull();
    // The other kind and another commit's are left as they were.
    expect(says("Fix judge")).toBe("simple: x");
    expect(comments.map((c) => c.body).slice(1)).toEqual(older.slice(1));
    // A run that then does not count leaves none either.
    const again = [posting(older[0], 0)];
    expect(await record({ comments: again, result: { ok: false, out: "" } })).toMatchObject({ code: 2, posts: [] });
    expect(again[0].body).toMatch(/^~~/);
  });

  it("strikes out the result of a run beside it, whichever posted first (#2220)", async () => {
    const other = evidenceComment("CodeRabbit CLI", HEAD, "0 findings: x");
    const result = out(complete({ findings: 3 }));
    const first = [];
    expect(await record({ comments: first, result, beside: { before: other } })).toMatchObject({ code: 1 });
    expect(first.map((c) => c.body.startsWith("~~"))).toEqual([true, false]);
    // Its own is gone before it looks again.
    const gone = [];
    expect(await record({ comments: gone, result, beside: { before: other, deleted: true } })).toMatchObject({
      code: 2,
    });
    expect(gone.map((c) => c.body.startsWith("~~"))).toEqual([true]);
    // Its own is the older one here, so it is no result to go by.
    const last = [];
    expect(await record({ comments: last, result, beside: { after: other } })).toMatchObject({ code: 2 });
    expect(last.map((c) => c.body.startsWith("~~"))).toEqual([true, false]);
  });

  it("runs nothing where the earlier results cannot be read or struck out", async () => {
    const comments = () => [posting(evidenceComment("CodeRabbit CLI", HEAD, "0 findings: x"), 0)];
    const nothing = { code: 2, posts: [], ranges: [] };
    expect(await record({ comments: comments(), edited: { ok: false } })).toEqual(nothing);
    expect(await record({ comments: comments(), permission: null })).toEqual(nothing);
  });

  it("does not report a result the gate will pass over", async () => {
    expect(await record({ permission: "read" })).toMatchObject({ code: 2, ranges: [expect.anything()] });
    expect(await record({ beside: { own: { updated_at: "later" } } })).toMatchObject({ code: 2 });
  });

  it("stops at a reply of CodeRabbit's until its number is given, and the judge's record names it (#2237)", async () => {
    const open = [
      { id: "11-5", url: "u11" },
      { id: "12", url: "u12" },
    ];
    const nothing = { code: 2, posts: [], ranges: [] };
    const judge = ["judge", "7", "simple", "one word"];
    expect(await record({ open })).toEqual(nothing);
    expect(await record({ open, argv: ["7", "11-5"] })).toEqual(nothing);
    expect(await record({ open, argv: [...judge, "12"] })).toEqual(nothing);
    expect(await record({ open: null })).toEqual(nothing);
    expect(await record({ open, argv: ["7", "x"] })).toEqual(nothing);
    expect(await record({ open, argv: ["7", "12", "11"] })).toEqual(nothing);
    expect(await record({ open, argv: ["7", "12", "11-5"] })).toMatchObject({ code: 0 });
    // A judge's no is recorded over an older yes whatever is unread.
    const no = ["judge", "7", "not-simple", "timing"];
    expect((await record({ open, argv: [...no, "12"] })).posts).toEqual([
      comment("not-simple: timing (replies read: 12)", "Fix judge"),
    ]);
    expect((await record({ open: null, argv: no })).posts).toEqual([comment("not-simple: timing", "Fix judge")]);
    // One that is settled by now is not named.
    expect((await record({ open, argv: [...judge, "11-5", "12", "13"] })).posts).toEqual([
      comment("simple: one word (replies read: 11-5, 12)", "Fix judge"),
    ]);
    expect((await record({ argv: judge })).posts).toEqual([comment("simple: one word", "Fix judge")]);
  });
});
