/** Which pull requests are branch merges (#2113). What each caller does with the answer is in its own test. */
import { describe, expect, it } from "vitest";

import { branchMergeKind, isReleaseBranch, isSyncBranch, syncBranchFor } from "./branch-merge.mjs";

const kind = (headRefName, baseRefName, isCrossRepository = false) =>
  branchMergeKind({ headRefName, baseRefName, isCrossRepository });

describe("branchMergeKind", () => {
  it.each([
    ["release/3.12", "master", "back-merge"],
    ["master", "release/3.12", "sync"],
    ["sync/master-into-3.12", "release/3.12", "resolved-sync"],
    ["sync/3.11-into-3.12", "release/3.12", "resolved-sync"],
    ["release/3.11", "release/3.12", "release-merge"],
  ])("%s into %s is a %s, and nothing from a fork", (head, base, expected) => {
    expect(kind(head, base)).toBe(expected);
    expect(kind(head, base, true)).toBeUndefined();
    expect(branchMergeKind({ headRefName: head, baseRefName: base })).toBeUndefined();
  });

  it.each([
    ["fix/1-x", "master"],
    ["fix/1-x", "release/3.12"],
    // Another release's sync branch carries a resolution made for that release.
    ["sync/master-into-3.11", "release/3.12"],
    ["sync/master-into-3.12", "master"],
    ["sync/master-into-13.12", "release/3.12"],
    ["sync/-into-3.12", "release/3.12"],
    // The source is `master` or another release, nothing else.
    ["sync/feature-into-3.12", "release/3.12"],
    ["sync/3.12-into-3.12", "release/3.12"],
    ["sync/3.12", "release/3.12"],
    ["release/3.12", "feature/1-x"],
    ["master", "feature/1-x"],
    ["releases", "master"],
    [undefined, "release/3.12"],
    ["master", undefined],
  ])("%s into %s is an ordinary pull request", (head, base) => expect(kind(head, base)).toBeUndefined());
});

describe("the branch names", () => {
  it("name a release branch's sync branch, and know one", () => {
    expect(syncBranchFor("release/3.12")).toBe("sync/master-into-3.12");
    expect(isSyncBranch(syncBranchFor("release/3.12"))).toBe(true);
    expect(syncBranchFor("release/3.13", "release/3.12")).toBe("sync/3.12-into-3.13");
    // Whatever its shape: a misspelled one is named for what it is.
    expect(isSyncBranch("sync/3.12")).toBe(true);
    for (const name of ["fix/sync/1", "master", undefined]) expect(isSyncBranch(name)).toBe(false);
    expect(isReleaseBranch("release/3.12")).toBe(true);
    for (const name of ["release", "fix/release/1", undefined]) expect(isReleaseBranch(name)).toBe(false);
  });
});
