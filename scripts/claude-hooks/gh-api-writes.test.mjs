import { describe, expect, it } from "vitest";

import { readApiCall } from "./gh-api-writes.mjs";
import { checkBash } from "./rules-bash.mjs";

const R = "repos/iracedeck/iracedeck";
/** The verdict of every rule together, so a call another rule refuses would show here too. */
const verdict = (command) => checkBash(command, { cwd: "/repo/master", linkTargets: () => [] });
const call = (...args) => readApiCall(args.map((word) => ({ raw: word, word, known: true })));

describe("readApiCall", () => {
  it.each([
    [[`${R}/pulls/1`], "GET"],
    [["-XPUT", `${R}/pulls/1/merge`], "PUT"],
    [[`${R}/pulls/1/merge`, "--method=put"], "PUT"],
    [["-X", "GET", `${R}/pulls`, "-f", "state=open"], "GET"],
    [[`${R}/pulls`, "-ftitle=x"], "POST"],
    [[`${R}/pulls`, "--input", "body.json"], "POST"],
    [["-X", "GET", `${R}/pulls`, "-X", "PUT"], "PUT"],
  ])("%j is a %s", (args, method) => expect(call(...args).method).toBe(method));

  it("reads the endpoint past flags, host, slash, query and --", () => {
    expect(call("-H", "X-A: b", `/${R}/pulls?per_page=1`).paths).toEqual([`${R}/pulls`]);
    expect(call(`https://api.github.com/${R}/pulls/7/merge/`).paths).toEqual([`${R}/pulls/7/merge`]);
    expect(call("-X", "PUT", "--", `${R}/pulls/7/merge`)).toMatchObject({
      paths: [`${R}/pulls/7/merge`],
      method: "PUT",
    });
    expect(call(`${R}/issues`, "-f", "title=--").paths).toEqual([`${R}/issues`]);
  });

  it("is uncertain of a call with a second operand, one of which must be flags", () => {
    expect(call(`${R}/pulls`).uncertain).toBe(false);
    expect(call("$FLAGS", `${R}/pulls`).uncertain).toBe(true);
  });

  it("keeps a field's value whole past its first =", () => {
    expect(call(`${R}/pulls`, "-f", "body=a=b").fields).toEqual([["body", "a=b"]]);
  });
});

describe("the gh api guard", () => {
  it.each([
    `gh api -X PUT ${R}/pulls/2003/merge -f merge_method=squash`,
    `gh api --method PUT "${R}/pulls/$PR/merge"`,
    `gh api -X PUT ${R}/pulls/$(cat pr)/merge`,
    `gh api -X PUT /repos/{owner}/{repo}/pulls/7/merge`,
    `gh api -X PUT ${R}/pulls/7/ccr/auto_merge -f merge_method=squash`,
    `gh api ${R}/merges -f base=master -f head=x`,
    `gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'`,
    `gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {}) { clientMutationId } }'`,
    `gh api ${R}/pulls/7 && gh api -X PUT ${R}/pulls/7/merge`,
    `bash -c 'gh api -X PUT ${R}/pulls/7/merge'`,
    `sleep 1; "gh" api -X PUT ${R}/pulls/7/merge`,
    `REPO=iracedeck/iracedeck; gh api -X PUT repos/$REPO/pulls/7/merge -f merge_method=squash`,
    `gh api -X PUT "$PR_URL/merge"`,
    `gh api -X PUT -- ${R}/pulls/7/merge`,
    `gh api $FLAGS -X PUT ${R}/pulls/7/merge`,
    `gh api $FLAGS ${R}/pulls/7/merge`,
    `gh api --$X PUT ${R}/pulls/7/merge`,
    `gh api -X $METHOD ${R}/pulls/7/merge`,
    `gh api -X PUT ${R}/pulls/7/merge?x=$Q`,
    `HEADERS='X-Trace:1 -X PUT'; gh api ${R}/pulls/7/merge -H $HEADERS`,
    `gh api ${R}/pulls/7/merge --jq=$Q`,
    `cmd /c "gh api ${R}/pulls/7/merge -H 'X:x -X PUT -H Y:y'"`,
  ])("refuses the merge %s", (command) => expect(verdict(command)).toMatch(/scripts\/merge-pr\.mjs/));

  it.each([
    `gh api ${R}/pulls/2003/merge`,
    `gh api ${R}/pulls/2003 --jq .head.sha`,
    `gh api ${R}/pulls/7/merge -H "$HEADER" -H 'X: $x -X PUT'`,
    `gh api "${R}/issues?milestone=3" --jq $Q`,
    `gh api ${R}/issues -f title=$T -F body=@$F`,
    `gh api -X DELETE ${R}/pulls/7/ccr/auto_merge`,
    `gh api -X POST ${R}/pulls/7/ccr/ready_for_review`,
    `gh api ${R}/pulls/7/comments/9/replies -f body="title=nothing"`,
    `gh api ${R}/issues/7/comments -f body="gh api -X PUT ${R}/pulls/7/merge is refused"`,
    `gh api -X PATCH ${R}/issues/7 -F milestone=3`,
    `gh api ${R}/issues/7/assignees -f "assignees[]=x"`,
    `gh api ${R}/git/refs -f ref=refs/heads/x -f sha=1`,
    `gh api ${R}/releases`,
    `gh api graphql -f query='query { viewer { login } }'`,
    `gh api graphql -f query='mutation { createRef(input: {repositoryId: "R", name: "refs/heads/x", oid: "1"}) { clientMutationId } }'`,
    `gh api graphql -f query='mutation { createIssue(input: {repositoryId: "R", title: "x"}) { clientMutationId } }'`,
    `gh api graphql -f query='mutation { updateIssue(input: {id: "I", milestoneId: "M"}) { clientMutationId } }'`,
    `git log --grep "gh api -X PUT ${R}/pulls/7/merge"`,
  ])("passes %s", (command) => expect(verdict(command)).toBeNull());

  it.each([
    `X='-X PUT ${R}/pulls/7/merge'; gh api $X`,
    `gh api $(cat call)`,
    "gh api ${CALL} --jq .state",
    `gh api $@`,
    `get() { gh api "$@"; }; get ${R}/pulls/7`,
    'gh api "${CALL[@]}"',
    `N='7/merge -X PUT'; gh api ${R}/pulls/$N`,
  ])("refuses the endpoint that may bring its own flags: %s", (command) =>
    expect(verdict(command)).toMatch(/quote it/),
  );

  it.each([`gh api "$URL"`, `gh api ${R}/pulls/$N`, `gh api $P/pulls/$N/files --jq .[].filename`])(
    "passes the read %s",
    (command) => expect(verdict(command)).toBeNull(),
  );

  it("judges a PR's title on create and on edit", () => {
    expect(verdict(`gh api ${R}/pulls -f title="add a thing" -f head=x`)).toMatch(/PR title "add a thing"/);
    expect(verdict(`gh api ${R}/pulls -f "title=add a thing" -f head=x`)).toMatch(/PR title "add a thing"/);
    expect(verdict(`gh api -X PATCH ${R}/pulls/7 -f title=wip`)).toMatch(/PR title "wip"/);
    expect(verdict(`gh api repos/$REPO/pulls -f title=wip`)).toMatch(/PR title "wip"/);
    for (const title of ["-F title=@/tmp/title", '-f title="$T"'])
      expect(verdict(`gh api ${R}/pulls ${title} -f head=x`)).toMatch(
        /cannot read a PR title from a file or a variable/,
      );
    for (const endpoint of ["$CALL''", "''$CALL"])
      expect(verdict(`gh api ${endpoint}`)).toMatch(/unquoted variable in the endpoint/);
    expect(verdict(`gh api ${R}/pulls -f title="feat(x): add a thing (#7)" -f head=x`)).toBeNull();
    expect(verdict(`gh api -X PATCH ${R}/pulls/7 -f body="title=x"`)).toBeNull();
    expect(verdict(`gh api ${R}/pulls --input body.json`)).toBeNull();
  });

  it.each([
    `gh api ${R}/git/refs -f ref=refs/tags/v1.2.3 -f sha=1`,
    `gh api -X PATCH ${R}/git/refs/tags/v1.2.3 -f sha=1`,
    `gh api ${R}/git/tags -f tag=v1`,
    `gh api repos/$REPO/git/refs -f ref=refs/tags/v1.2.3 -f sha=1`,
    `gh api ${R}/releases -f tag_name=v1.2.3`,
    `gh api ${R}/git/refs -f ref="$REF" -f sha=1`,
    `gh api -X DELETE ${R}/git/refs/tags/v1.2.3`,
    `gh api -X PATCH ${R}/releases/123 -F draft=false`,
    `gh api graphql -f query='mutation { createRef(input: {repositoryId: "R", name: "refs/tags/v1.2.3", oid: "1"}) { clientMutationId } }'`,
    `gh api graphql -f n=refs/tags/v1 -f query='mutation($n: String!) { createRef(input: {name: $n, oid: "1"}) { clientMutationId } }'`,
    `gh api graphql -f query='mutation { a: createRef(input: {name: "refs/heads/x"}) { clientMutationId } b: createRef(input: $i) { clientMutationId } }'`,
    `gh api graphql -f 'i[name]=refs/tags/v1' -f query='mutation($i: CreateRefInput!) { createRef(input: $i) { clientMutationId } }' && echo 'name: "refs/heads/x"'`,
    `gh api graphql -f query='mutation { updateRef(input: {refId: "R", oid: "1"}) { clientMutationId } }'`,
    `gh api graphql -f query='mutation { updateRefs(input: {refUpdates: [{name: "refs/tags/v1", afterOid: "1"}]}) { clientMutationId } }'`,
    `gh api graphql -f query='mutation { deleteRef(input: {refId: "R"}) { clientMutationId } }'`,
  ])("asks on %s", (command) => expect(verdict(command)?.ask).toMatch(/can cut a release/));

  it.each([`gh api -X PUT ${R}/pulls/7/$A`, `gh api -X PUT "${R}/pulls/7/merge$Q"`, `gh api -X $M ${R}/pulls/7/$A`])(
    "refuses the PUT whose end it cannot read: %s",
    (command) => expect(verdict(command)).toMatch(/write it out/),
  );

  it.each([`gh api -X PATCH ${R}/issues/$N -F milestone=3`, `gh api -X PATCH ${R}/pulls/$N -f body=x`])(
    "passes a write whose number is a variable: %s",
    (command) => expect(verdict(command)).toBeNull(),
  );

  it.each([
    `n=$(gh api ${R}/issues -f title=x --jq .number) && gh api ${R}/issues/$n/assignees -f "assignees[]=me"`,
    `n=$(gh api ${R}/issues -f title=x --jq .number) && gh api -X PATCH ${R}/issues/$n -F milestone=3`,
    `gh issue create -t x -b y && gh api -X PATCH ${R}/issues/7 -F milestone=3`,
    `gh api ${R}/issues -f title=x && gh issue edit 7 --milestone 3.12`,
    `T='x -F milestone=3'; gh api ${R}/issues -f title=$T`,
    `H='X:1 -f title=x -Fmilestone=3'; gh api ${R}/issues -H $H`,
    `gh api graphql -f query='mutation { createIssue(input: {repositoryId: "R", title: "x", milestoneId: "M"}) { clientMutationId } }'`,
    `gh api ${R}/issues -f title=x && gh api graphql -f query='mutation { addAssigneesToAssignable(input: {assignableId: "I", assigneeIds: ["U"]}) { clientMutationId } }'`,
  ])("refuses filing and owning in one command: %s", (command) =>
    expect(verdict(command)).toMatch(/implementation STARTS/),
  );

  it.each(["-F milestone=3", `-f "assignees[]=me"`, "-f assignee=me"])("refuses an issue filed with %s", (field) =>
    expect(verdict(`gh api ${R}/issues -f title=x ${field}`)).toMatch(/implementation STARTS/),
  );

  it("passes an issue filed with labels", () => {
    expect(verdict(`gh api ${R}/issues -f title=x -f "labels[]=bug" -f body="milestone=3"`)).toBeNull();
  });
});
