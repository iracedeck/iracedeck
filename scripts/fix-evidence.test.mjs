import { describe, expect, it } from "vitest";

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

/** Runs the script on a tree at the PR's head with `a.ts` in the fix; the options break one thing. */
async function record({
  pr = {},
  git = {},
  result = out(complete()),
  argv = ["7"],
  posted = { ok: true },
  moved = false,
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
    post: (...args) => (posts.push(args), { out: "", err: "refused", ...posted }),
  });
  return { code, posts, ranges };
}
const status = (description, context = "CodeRabbit CLI") => [HEAD, { context, state: "success", description }];

describe("fixEvidence", () => {
  it("records a clean run on the head, read from the last commit CodeRabbit's reviews speak of", async () => {
    // An approval that says nothing may be of a commit nobody read.
    const reviews = [
      review(),
      review({ state: "APPROVED", body: "", commit: { oid: HEAD }, submittedAt: "2026-12-30" }),
    ];
    expect(await record({ pr: { reviews } })).toEqual({
      code: 0,
      posts: [status("0 findings in #7: the fix since bbbbbbbbb")],
      ranges: [["--base-commit", READ]],
    });
  });

  it("records findings too, as a success, and says so with its exit code", async () => {
    const { code, posts } = await record({ result: out(complete({ findings: 3 })) });
    expect(code).toBe(1);
    expect(posts).toEqual([status("3 findings in #7: the fix since bbbbbbbbb")]);
  });

  it.each([
    ["was rebased", { git: { "merge-base": undefined } }],
    ["had the base merged in", { git: { "rev-list": "1" } }],
    ["has no review that says anything", { pr: { reviews: [] } }],
    ["was last reviewed at its head", { pr: { reviews: [review({ commit: { oid: HEAD } })] } }],
  ])("reads the whole branch where it %s", async (_, over) => {
    expect(await record(over)).toEqual({
      code: 0,
      posts: [status("0 findings in #7: the whole branch")],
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

  it("records what the fix judge said without running the CLI, cut to what GitHub takes", async () => {
    expect(await record({ argv: ["judge", "7", "simple", "one text"] })).toEqual({
      code: 0,
      posts: [status("simple in #7: one text", "Fix judge")],
      ranges: [],
    });
    const { code, posts } = await record({ argv: ["judge", "7", "not-simple", `🏁${"x".repeat(200)}`] });
    expect(code).toBe(1);
    expect(posts[0][1].description).toBe(`not-simple in #7: ?${"x".repeat(121)}`);
  });

  it("records nothing for a run that does not count, and fails where GitHub refuses the status", async () => {
    expect(await record({ result: { ok: false, out: "" } })).toMatchObject({ code: 2, posts: [] });
    expect(await record({ moved: true })).toMatchObject({ code: 2, posts: [] });
    expect(await record({ posted: { ok: false } })).toMatchObject({ code: 2 });
  });
});
