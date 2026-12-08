import { describe, expect, it } from "vitest";

import {
  assignedGhRepo,
  editTargets,
  issueCreateRepos,
  issueNumberOfUrl,
  milestoneRemovedLine,
  setsMilestone,
} from "./rules-post.mjs";
import { powershellAsBash, programStart, trustedMask } from "./shell-lexer.mjs";

// #1574: the milestone trigger's pure half. The rest of rules-post.mjs is
// covered in rules-tools.test.mjs, where it was first tested.
const edit = (fields) => ({
  issues: [],
  milestone: undefined,
  removesMilestone: false,
  repo: undefined,
  readable: true,
  namesMilestone: false,
  ...fields,
});

describe("setsMilestone", () => {
  it("is true for a milestone value, readable or not", () => {
    expect(setsMilestone(edit({ milestone: "3.8.0" }))).toBe(true);
    // An unreadable value may name one: the read-back settles it.
    expect(setsMilestone(edit({ milestone: null }))).toBe(true);
  });

  it("is false without one, for an empty one, and for a removal", () => {
    expect(setsMilestone(edit({}))).toBe(false);
    expect(setsMilestone(edit({ milestone: "" }))).toBe(false);
    expect(setsMilestone(edit({ removesMilestone: true }))).toBe(false);
    expect(setsMilestone(edit({ milestone: "3.8.0", removesMilestone: true }))).toBe(false);
  });

  // Second read: a milestone flag the parse could not reach still counts.
  it("is true for an edit it could not read whole whose text names a milestone flag", () => {
    expect(setsMilestone(edit({ readable: false, namesMilestone: true }))).toBe(true);
    expect(setsMilestone(edit({ readable: false, namesMilestone: false }))).toBe(false);
    expect(setsMilestone(edit({ readable: true, namesMilestone: true }))).toBe(false);
    expect(setsMilestone(edit({ readable: false, namesMilestone: true, removesMilestone: true }))).toBe(false);
    expect(setsMilestone(edit({ readable: false, namesMilestone: true, milestone: "" }))).toBe(false);
  });
});

describe("milestoneRemovedLine", () => {
  const tail =
    ": a card stays in its lane when its milestone goes, and moving it back to Backlog is Niklas's, in the board UI.";
  const removed = (fields) => edit({ removesMilestone: true, ...fields });
  const foreignUrl = "https://github.com/other/repo/issues/6";

  it("names the issues that may be iRaceDeck's", () => {
    expect(milestoneRemovedLine(removed({ issues: ["5", foreignUrl] }))).toBe(
      `gh issue edit removed the milestone of #5${tail}`,
    );
    expect(milestoneRemovedLine(removed({ issues: ["5"], repo: null }))).toBe(
      `gh issue edit removed the milestone of #5${tail}`,
    );
  });

  it("speaks of the issues it edited when it could not read them", () => {
    for (const fields of [{ readable: false }, {}, { issues: [foreignUrl], readable: false }])
      expect(milestoneRemovedLine(removed(fields)), JSON.stringify(fields)).toBe(
        `gh issue edit removed the milestone of the issues it edited${tail}`,
      );
  });

  it("says nothing when every issue is another repository's", () => {
    expect(milestoneRemovedLine(removed({ issues: ["5"], repo: "other/repo" }))).toBeUndefined();
    expect(milestoneRemovedLine(removed({ issues: ["5"] }), "other/repo")).toBeUndefined();
    expect(milestoneRemovedLine(removed({ issues: [foreignUrl] }))).toBeUndefined();
    expect(milestoneRemovedLine(removed({ issues: ["5"], readable: false, repo: "other/repo" }))).toBeUndefined();
  });
});

describe("editTargets", () => {
  const url = "https://github.com/other/repo/issues/7";

  it("takes an issue URL's own repository, then --repo, then GH_REPO", () => {
    expect(editTargets(edit({ issues: ["5", url] }), undefined)).toEqual([
      { ref: "5", repo: undefined },
      { ref: url, repo: "other/repo" },
    ]);
    expect(editTargets(edit({ issues: ["5", url], repo: "iracedeck/iracedeck" }), "x/y")).toEqual([
      { ref: "5", repo: "iracedeck/iracedeck" },
      { ref: url, repo: "other/repo" },
    ]);
    expect(editTargets(edit({ issues: ["5"] }), "git@github.com:Other/Repo.git")).toEqual([
      { ref: "5", repo: "Other/Repo" },
    ]);
  });

  it("is null for a repository named but not readable, wherever it was named", () => {
    expect(editTargets(edit({ issues: ["5"], repo: null }), "a/b")).toEqual([{ ref: "5", repo: null }]);
    expect(editTargets(edit({ issues: ["5"] }), null)).toEqual([{ ref: "5", repo: null }]);
    // An issue URL still says where it is.
    expect(editTargets(edit({ issues: [url], repo: null }), undefined)).toEqual([{ ref: url, repo: "other/repo" }]);
  });
});

describe("issueNumberOfUrl", () => {
  it("reads the number of an issue URL only", () => {
    expect(issueNumberOfUrl("https://github.com/iracedeck/iracedeck/issues/1574")).toBe(1574);
    expect(issueNumberOfUrl("https://github.com/iracedeck/iracedeck/pull/1574")).toBeUndefined();
    expect(issueNumberOfUrl(undefined)).toBeUndefined();
  });
});

// #1606: the post-hook hands these readers the rewritten text, where every
// spelling of gh is `gh`, and slices the raw text where the program word starts.
describe("the post-hook's repository readers read every spelling of gh", () => {
  it.each(["gh", "gh.exe", `"gh"`, "/usr/bin/gh", `"C:/Program Files/GitHub CLI/gh.exe"`])(
    "issueCreateRepos reads %s issue create",
    (gh) => {
      const command = `${gh} issue create --title x -R Other/Repo && GH_REPO=a/b ${gh} issue create --title y`;
      expect(issueCreateRepos(command, trustedMask(command))).toEqual(["Other/Repo", "a/b"]);
    },
  );

  // #1877: the mask writes a quoted plain word as its token right-aligned, so a
  // value is read where the mask finds it, as that token, never cut mid-word.
  it.each([
    `-R "Other/Repo"`,
    `-R 'Other/Repo'`,
    `--repo "Other/Repo"`,
    `-R="Other/Repo"`,
    `--repo='Other/Repo'`,
    `"-R" Other/Repo`,
    `-R Other/"Repo"`,
  ])("issueCreateRepos reads %s as the plain spelling", (flag) => {
    const command = `gh issue create --title x ${flag} && gh "issue" create --title y ${flag}`;
    expect(issueCreateRepos(command, trustedMask(command))).toEqual(["Other/Repo", "Other/Repo"]);
    const fed = `bash -c 'gh issue create ${flag.replace(/'/g, '"')}'`;
    expect(issueCreateRepos(fed, trustedMask(fed))).toEqual(["Other/Repo"]);
  });

  // `-R` / `--repo` is read only where gh reads a flag: another flag's value
  // (`--title "-R"`, `--body "--repo=o/r"`) names no repository, quoted or not
  // (CodeRabbit on PR #1946).
  it.each([
    [`gh issue create --title "-R" --body x`, [undefined]],
    [`gh issue create --title '-R' --body x`, [undefined]],
    [`gh issue create --title -R --body x`, [undefined]],
    [`gh issue create -t "-R" -b x`, [undefined]],
    [`gh issue create --title "-Rfoo" --body x`, [undefined]],
    [`gh issue create --title "--repo" --body x`, [undefined]],
    [`gh issue create --body "--repo=o/r" --title x`, [undefined]],
    [`gh issue create -t-R -b x`, [undefined]],
    [`gh issue create --title "fix -R flag" --body x`, [undefined]],
    [`gh issue create --title x --body x -R iracedeck/iracedeck`, ["iracedeck/iracedeck"]],
    [`gh issue create --title "-R" -R o/r`, ["o/r"]],
    [`gh issue create -R o/r --title x`, ["o/r"]],
    [`gh issue create --repo=o/r --title x`, ["o/r"]],
    [`gh issue create -R=o/r --title x`, ["o/r"]],
    [`gh issue create -Ro/r --title x`, ["o/r"]],
    [`gh issue create -wR o/r`, ["o/r"]],
    [`gh issue create "--repo=o/r" --title x`, ["o/r"]],
    [`gh issue create -R "$REPO" --title x`, [null]],
    [`gh issue create --title x -- -R o/r`, [undefined]],
    // A comment is no flag (CodeRabbit CLI on PR #1946).
    [`gh issue create --title x # -R o/r`, [undefined]],
    [`gh issue create --title "a #b" -R o/r`, ["o/r"]],
    // A value read at the wrong quoting level is no repository (CodeRabbit on PR #1946).
    [String.raw`bash -c "gh issue create --title x -R \"iracedeck/iracedeck\""`, [null]],
    [`bash -c 'gh issue create --title x -R "o/r"'`, ["o/r"]],
  ])("issueCreateRepos reads the repository of %s from a flag position only", (command, repos) =>
    expect(issueCreateRepos(command, trustedMask(command))).toEqual(repos),
  );

  // A quoted argument is never an assignment, wherever its `NAME=` falls, so
  // the rewrite that writes it as its token must not make it one (CodeRabbit
  // CLI on #1877).
  it.each([
    [`echo "note:GH_REPO=o/r"; gh issue create --web`, [undefined]],
    [`timeout "5:GH_REPO=o/r" gh issue create --web`, [undefined]],
    [`timeout '5:GH_REPO=o/r' gh issue create --web`, [undefined]],
    [`export GH_REPO=o/r; gh issue create --web`, ["o/r"]],
    [`GH_REPO=o/r gh issue create --web`, ["o/r"]],
  ])("issueCreateRepos reads the GH_REPO of %s as an assignment only", (command, repos) =>
    expect(issueCreateRepos(command, trustedMask(command))).toEqual(repos),
  );

  it("assignedGhRepo reads the GH_REPO ahead of a merge spelled with a path", () => {
    const command = `GH_REPO=a/b "C:/Program Files/GitHub CLI/gh.exe" pr merge 7 --squash`;
    const text = trustedMask(command);
    const at = programStart(command, text.indexOf("gh pr merge"));
    expect(at).toBe(command.indexOf('"C:'));
    expect(assignedGhRepo(command.slice(0, at), text.slice(0, at))).toBe("a/b");
  });
});

// #1821: bash's `>|` is an output redirection, as `>` is: its `|` ends no
// command, so a create's `-R` past one, or a `GH_REPO` ahead of one, is still
// the create's. Read as a pipe, the default repository stood in, and a card of
// the same number on this board could move.
describe("the post-hook's repository readers read past a >| redirection (#1821)", () => {
  const repos = (command) => issueCreateRepos(command, trustedMask(command));

  it.each([">", ">|", "2>", "2>|"])("reads a create's -R past %s and its target", (op) => {
    expect(repos(`gh issue create --title x ${op} out.log -R other/repo`)).toEqual(["other/repo"]);
    expect(repos(`gh issue create --title x ${op}out.log --repo other/repo`)).toEqual(["other/repo"]);
  });

  it.each([">", ">|", "2>", "2>|"])("reads a GH_REPO ahead of %s as the create's", (op) => {
    expect(repos(`GH_REPO=other/repo ${op} out.log gh issue create --title x`)).toEqual(["other/repo"]);
    const command = `GH_REPO=other/repo ${op}out.log gh pr merge 7 --squash`;
    const text = trustedMask(command);
    const at = programStart(command, text.indexOf("gh pr merge"));
    expect(assignedGhRepo(command.slice(0, at), text.slice(0, at))).toBe("other/repo");
  });

  it("still ends the create, and the assignment's command, at a pipe", () => {
    expect(repos(`gh issue create --title x >| out.log | cat -R other/repo`)).toEqual([undefined]);
    expect(repos(`GH_REPO=other/repo cat >| out.log | gh issue create --title x`)).toEqual([undefined]);
    expect(repos(`GH_REPO=other/repo cat >|| gh issue create --title x`)).toEqual([undefined]);
  });

  // The second read on 93abba645: cmd.exe and PowerShell have no `>|`; the
  // `|` after their escaped `>` is a pipe, so a `-R` past it in a create such
  // a string runs is the next command's, as origin/master read it. Over a
  // string a shell is fed the mask is set aside, so the create is found there.
  it("ends a create a cmd.exe or pwsh string runs at the pipe after its escaped >", () => {
    expect(repos(`cmd /c "gh issue create --title x ^>| y -R other/repo"`)).toEqual([undefined]);
    expect(repos("pwsh -Command 'gh issue create --title x `>| y -R other/repo'")).toEqual([undefined]);
  });

  // CodeRabbit on PR #1898: a create bash runs reads its own `>|` as bash's,
  // whatever else the command names; and what the post-hook hands over for
  // the PowerShell tool (`powershellAsBash`) has `` `>| `` a pipe already.
  it("reads a create bash runs past its >|, whatever shell the command names elsewhere", () => {
    expect(repos(`pwsh -Command 'Write-Output ok'; gh issue create --title x >| out.log -R other/repo`)).toEqual([
      "other/repo",
    ]);
    expect(repos(`cmd /c ver; gh issue create --title x 2>| err.log -R other/repo`)).toEqual(["other/repo"]);
    expect(repos(`gh issue create --title x >| y -R other/repo; bash -c true`)).toEqual(["other/repo"]);
    expect(repos(powershellAsBash("gh issue create --title x `>| y -R other/repo"))).toEqual([undefined]);
  });

  // The CodeRabbit CLI on 4601243c3: a create a shell's string runs ends at
  // that string's close; the words after it are the shell's `$0` and
  // positional parameters, never the create's.
  it("ends a create a shell's string runs at the string's close, a -R inside it read", () => {
    expect(repos(`bash -c 'gh issue create --title x --body y >| out.log' _ -R other/repo`)).toEqual([undefined]);
    expect(repos(`bash -c 'gh issue create --title x' _ -R other/repo`)).toEqual([undefined]);
    expect(repos(`bash -c 'gh issue create -R other/repo'`)).toEqual(["other/repo"]);
    expect(repos(`bash -c 'gh issue create -R other/repo >| out.log' _ -R third/repo`)).toEqual(["other/repo"]);
  });

  // CodeRabbit on PR #1898 (acd2cfea9): a joining shell (pwsh -Command, cmd
  // /c, watch, parallel) joins the words after its string into the command,
  // so a create there reads on past the string's close, as origin/master did.
  it("reads a create a joining shell runs past its string's close", () => {
    expect(repos(`pwsh -Command 'gh issue create --title x' -R other/repo`)).toEqual(["other/repo"]);
    expect(repos(`cmd /c "gh issue create --title x" -R other/repo`)).toEqual(["other/repo"]);
  });

  // CodeRabbit on PR #1898 (acd2cfea9): a redirection's operator and its
  // target are no flags of the create, so `>| -Report` names no `eport`.
  it.each([">|", ">", ">>", "2>|", "<"])("skips %s and its target before reading the create's -R", (op) => {
    expect(repos(`gh issue create -R other/repo --title x ${op} -Report`)).toEqual(["other/repo"]);
    expect(repos(`gh issue create -R other/repo --title x ${op}-Rx`)).toEqual(["other/repo"]);
    expect(repos(`gh issue create --title x ${op} out -R other/repo`)).toEqual(["other/repo"]);
  });

  // The final CLI check on 58538a372: a redirection's own `&` (`2>&1`, `>&2`,
  // `&>log`) ends no command, so neither a GH_REPO ahead of it nor a create's
  // `-R` after it is cut off; a background `&` and a pipe still are.
  const ahead = (command, program) => {
    const text = trustedMask(command);
    const at = programStart(command, text.indexOf(program));
    return assignedGhRepo(command.slice(0, at), text.slice(0, at));
  };
  it.each(["> out.log", ">| out.log", "2>&1", ">&2", "&>log", ">| out.log 2>&1"])(
    "reads the GH_REPO ahead of a merge or a create past %s, and a create's -R after it",
    (r) => {
      expect(ahead(`GH_REPO=other/repo ${r} gh pr merge 7 --squash`, "gh pr merge")).toBe("other/repo");
      expect(repos(`GH_REPO=other/repo ${r} gh issue create --title x`)).toEqual(["other/repo"]);
      expect(repos(`gh issue create --title x ${r} -R other/repo`)).toEqual(["other/repo"]);
    },
  );

  it("still ends the assignment's command at a background & or a pipe", () => {
    expect(ahead(`GH_REPO=other/repo sleep 1 & gh pr merge 7 --squash`, "gh pr merge")).toBeUndefined();
    expect(ahead(`GH_REPO=other/repo x | gh pr merge 7 --squash`, "gh pr merge")).toBeUndefined();
    expect(repos(`gh issue create --title x & echo -R other/repo`)).toEqual([undefined]);
  });
});
