/**
 * PostToolUse rules — pure mappings from "what just happened" to "what runs
 * next" or "what the model must be told". The entry points in
 * `post-edit.mjs` / `post-bash.mjs` execute them.
 */
import {
  argumentText,
  argumentWordPairs,
  BAR,
  BOUNDARY_AMP,
  envMask,
  inNonPosixString,
  JOINING_SHELLS,
  maskInert,
  pipeReading,
  stringEnd,
  stringShell,
} from "./shell-lexer.mjs";

/**
 * Generators whose committed output a freshness test guards. Editing the
 * source without regenerating fails the build later; running the generator
 * right after the edit removes the step.
 *
 * `rel` is the edited file's path relative to the repo root, forward slashes.
 * Every command runs at the repo root.
 */
export const GENERATORS = [
  {
    // Not committed since #1386 (a turbo task builds it), so no freshness test
    // guards it. It still runs on every edit of either source: composing is
    // what validates a fragment, so a bad one fails at authoring time rather
    // than at the next build, and the local copy a watcher serves stays current.
    // Its output is gitignored, so `git status` cannot see whether it changed:
    // `outputIgnored` makes the report say only that it ran and passed.
    label: "changelog data (What's New pane)",
    match: (rel) =>
      rel === "packages/website/src/content/docs/changelog.mdx" ||
      (/^changelog\.d\/[^/]+\.md$/.test(rel) && rel !== "changelog.d/README.md"),
    cmd: "node",
    args: ["scripts/generate-changelog-data.mjs"],
    outputIgnored: true,
  },
  {
    label: "getting-started data (first-run page)",
    match: (rel) => rel === "packages/website/src/content/docs/docs/getting-started/first-steps.md",
    cmd: "node",
    args: ["scripts/generate-pane-page-data.mjs", "getting-started"],
  },
  {
    label: "privacy data (Privacy pane)",
    match: (rel) => rel === "packages/website/src/content/docs/privacy.md",
    cmd: "node",
    args: ["scripts/generate-pane-page-data.mjs", "privacy"],
  },
  {
    label: "icon previews",
    match: (rel) => /^packages\/icons\/(?!preview\/).+\.svg$/.test(rel),
    cmd: "node",
    args: ["scripts/generate-icon-previews.mjs"],
  },
  {
    label: "icon defaults (PI colour/border defaults)",
    match: (rel) =>
      /^packages\/icons\/(?!preview\/).+\.svg$/.test(rel) || /^packages\/iracing-actions\/icons\/.+\.svg$/.test(rel),
    cmd: "node",
    args: ["scripts/generate-icon-defaults.mjs"],
  },
  {
    label: "action comms (from what the actions declare)",
    match: (rel) =>
      /^packages\/iracing-actions\/src\/actions\/(?:(?:action|describe)-commands|[^/]+\/[^/]+-(?:commands|modes))\.ts$/.test(
        rel,
      ) ||
      /^packages\/deck-iracing\/src\/(?:intent-routes|car-cycle-bindings)\.ts$/.test(rel) ||
      /^packages\/iracing-actions\/src\/shared\/(?:black-box|setup-modes)\.ts$/.test(rel),
    cmd: "pnpm",
    args: ["generate:action-comms"],
  },
  {
    label: "template variable tables (from the state's field catalog)",
    match: (rel) => /^packages\/sim-contract\/src\/state-(?:fields|text)\.ts$/.test(rel),
    cmd: "pnpm",
    args: ["generate:template-variables"],
  },
  {
    label: "action profiles (from the Elgato manifest)",
    match: (rel) => /^packages\/iracing-plugin-stream-deck\/.*\/manifest\.json$/.test(rel),
    cmd: "pnpm",
    args: ["generate:action-profiles"],
  },
  {
    label: "callout scripts (from the voice configs)",
    match: (rel) => /^packages\/audio-assets\/configs\/.+\.voice\.json$/.test(rel),
    cmd: "pnpm",
    args: ["generate:callout-scripts"],
  },
];

export function generatorsFor(rel) {
  return GENERATORS.filter((g) => g.match(rel));
}

/**
 * The line `post-edit.mjs` reports for one generator run: `result` is
 * `run()`'s `{ ok, out, err }`, `changed` the `git status --porcelain` lines
 * that appeared during it. A generator whose output is gitignored
 * (`outputIgnored`) is reported as run and passed, never as "already fresh":
 * `git status` cannot see its output, so an empty `changed` says nothing.
 */
export function generatorReport(g, result, changed) {
  const command = [g.cmd, ...g.args].join(" ");
  if (!result.ok) return `${g.label} FAILED (${command}):\n${(result.err || result.out).trim().slice(-1500)}`;
  if (g.outputIgnored) return `Ran ${g.label} (${command}); it passed (its output is gitignored, so not listed).`;
  return `Ran ${g.label} (${command})${changed.length ? `; it changed: ${changed.map((l) => l.slice(3)).join(", ")}` : "; output already fresh"}.`;
}

/** Edits that need a human step the tooling cannot take for them. */
export const REMINDERS = [
  {
    match: (rel) => rel === "packages/settings/src/global-settings.ts",
    text: "GlobalSettingsSchema touched: turbo caches settings and the packages built against it, so run `pnpm build:force` (not `pnpm build --force`, which forwards nothing).",
  },
  {
    match: (rel) =>
      /^packages\/audio-scenarios\/src\/catalog\/.+\.ts$/.test(rel) ||
      /^packages\/audio-assets\/voice\/default\/callouts\.json$/.test(rel),
    text: "Catalog or bundled script touched: `pnpm generate:pack-reference` needs the BUILT audio-scenarios dist, so run it after `pnpm build` — the freshness test on pack-reference.json fails otherwise.",
  },
  {
    match: (rel) =>
      /^\.claude\/rules\/.+\.md$/.test(rel) ||
      /(^|\/)CLAUDE\.md$/.test(rel) ||
      /^docs\/race-engineer-callout-examples\/.+\.md$/.test(rel),
    text: "Rules/CLAUDE.md edited: this prose is written for Claude and needs no draft approval, but the always-loaded set has a hard budget — when a file without `paths` frontmatter grew, check the headroom `scripts/claude-rules-frontmatter.test.mjs` logs (`--reporter=verbose`). What a task loads on demand is bounded too: a path-scoped rule, a package `CLAUDE.md` and the Race Engineer example entries and their index are held by `scripts/claude-on-demand-load.test.mjs` (#1745), so run both.",
  },
];

export function remindersFor(rel) {
  return REMINDERS.filter((r) => r.match(rel)).map((r) => r.text);
}

/** The four CI workflows every push to master must run. */
export const CI_WORKFLOWS = ["Format", "Lint", "Tests", "Typecheck"];

/** Which of the four workflows are missing from a `gh run list` result. */
export function missingWorkflows(runs) {
  const names = new Set((runs ?? []).map((r) => r.workflowName ?? r.name));
  return CI_WORKFLOWS.filter((w) => !names.has(w));
}

/**
 * The repository the Roadmap board tracks (#1527). A board card is found by
 * issue number alone, so an issue, PR or worktree of any other repository
 * would move the iRaceDeck card that shares its number: the post-hook acts
 * on this one only.
 */
export const HOME_REPO = "iracedeck/iracedeck";

/** Whether `slug` (`owner/repo`) is {@link HOME_REPO}; GitHub's names are case-insensitive. */
export const isHomeRepo = (slug) => typeof slug === "string" && slug.toLowerCase() === HOME_REPO;

/** The repository's earlier homes (#1799): GitHub redirects each to {@link HOME_REPO}, so gh resolves a command naming one to it. */
export const FORMER_HOME_REPOS = ["niklam/iracedeck"];

/**
 * Whether a command that names `slug` may have acted on {@link HOME_REPO}:
 * home itself, or a former home GitHub redirects there (#1799). Never a
 * verdict of home on its own: the caller then reads the issue back, or takes
 * the URL gh printed, and checks that with {@link isHomeRepo}. It only stops
 * a redirected command from being dismissed as another repository's before
 * that read. The merge gate does not use it: a merge naming a former home is
 * refused, as any other repository's is.
 */
export const mayBeHome = (slug) =>
  isHomeRepo(slug) || (typeof slug === "string" && FORMER_HOME_REPOS.includes(slug.toLowerCase()));

/** `owner/repo` of a github.com issue or pull request URL, or `undefined`. */
export function repoOfUrl(url) {
  const m = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/(?:issues|pull)\/\d+/i.exec(String(url ?? ""));
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/**
 * The issues a command's output may have created: `{ url, repo, number }` for
 * every line that is an issue URL and nothing else, which is how
 * `gh issue create` prints one, in output order, each once. A URL with a
 * fragment (`gh issue comment` prints `…/issues/5#issuecomment-…`) or inside a
 * sentence (`gh issue view`) is not one: the first URL anywhere in a chain's
 * output once moved the card of the issue a comment went to (#1527).
 */
export function createdIssues(stdout) {
  const seen = new Map();
  for (const m of String(stdout ?? "").matchAll(
    /^[ \t]*https:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+)\/issues\/(\d+)\/?[ \t]*\r?$/gm,
  )) {
    const url = `https://github.com/${m[1]}/${m[2]}/issues/${m[3]}`;
    if (!seen.has(url)) seen.set(url, { url, repo: `${m[1]}/${m[2]}`, number: Number(m[3]) });
  }
  return [...seen.values()];
}

/** How recent an issue must be to count as just created. */
export const JUST_CREATED_MS = 10 * 60_000;

/**
 * Which of `found` ({@link createdIssues}) the command created: those `ageOf`
 * (ms since GitHub created it, or `undefined` when it cannot tell) puts within
 * {@link JUST_CREATED_MS}. Every one is checked, however many creates the
 * command ran: another command prints a bare issue URL too (`gh issue edit`,
 * `gh issue view --jq .url`) while a create may print none (`--web`, or one that
 * failed), so a count can pair a create with another issue's URL. `unsure`
 * lists those whose age could not be read, so the caller can name them instead
 * of guessing.
 */
export function pickCreated(found, ageOf) {
  const picked = [];
  const unsure = [];
  for (const issue of found) {
    const age = ageOf(issue);
    if (age === undefined) unsure.push(issue);
    else if (age < JUST_CREATED_MS) picked.push(issue);
  }
  return { picked, unsure };
}

/**
 * What ends the command before a `GH_REPO`'s command ({@link assignedGhRepo}):
 * a `|` that is a pipe or half of `||`, never the `|` of a `>|` redirection
 * ({@link BAR}), and a `&` that is a separator or a background, never a
 * redirection's own in `2>&1`, `>&2` or `&>log` (`BOUNDARY_AMP`), whose
 * command goes on to the merge or create after it (#1821).
 */
const COMMAND_BOUNDARY = new RegExp(String.raw`${BAR}|${BOUNDARY_AMP}`, "g");
/** Where a `gh issue create`'s own arguments end ({@link issueCreateRepos}): a separator, a paren, a `|` that is no `>|`'s, or a `&` that is no redirection's (#1821). */
const CREATE_END = new RegExp(String.raw`[;\n)]|${BAR}|${BOUNDARY_AMP}`);

/**
 * The `GH_REPO` that reaches a command: the caller passes the text ahead of
 * the command, and its masked twin (`envMask`, same length: the mask before
 * its argument rewrite, #1877) so an assignment inside a quoted body is not
 * one, nor a quoted word that only mentions one (`"note:GH_REPO=o/r"`).
 * Counted are a prefix of the command's own simple command (`GH_REPO=o/r gh pr merge 7`, `env GH_REPO=…`)
 * and an environment write earlier in the chain (`export GH_REPO=…`,
 * `declare -x` / `typeset -x`, PowerShell's `$env:GH_REPO = …` in any case);
 * an assignment ahead of a bare `export GH_REPO` is exported by it. A prefix
 * of another command or an assignment never exported does not reach it. The
 * value of the last one that does, read from the raw text: `null` when it is
 * not a plain value, or when an export names a value the hook cannot place;
 * `undefined` when none reaches the command.
 */
export function assignedGhRepo(command, masked = command) {
  const raw = String(command ?? "");
  const text = String(masked ?? "");
  // A pipe or a background `&` ends the command before it; a redirection's `|` or `&` does not (#1821).
  const boundary = [...text.matchAll(COMMAND_BOUNDARY)].at(-1)?.index ?? -1;
  const ownStart = Math.max(boundary, ...[";", "\n", "(", ")"].map((c) => text.lastIndexOf(c))) + 1;
  const bareExports = [...text.matchAll(/\b(?:export|(?:declare|typeset)\s+-x)\s+GH_REPO\b(?!\s*=)/g)];
  const exportedUpTo = bareExports.length ? bareExports.at(-1).index : -1;
  // Keyed by where the value starts, so `$env:GH_REPO=` matched by both forms counts once.
  const assignments = new Map();
  for (const m of text.matchAll(/(\bexport\s+|\b(?:declare|typeset)\s+-x\s+)?\bGH_REPO\s*=\s*/g))
    assignments.set(m.index + m[0].length, { at: m.index, exported: !!m[1] });
  for (const m of text.matchAll(/\$env:gh_repo\s*=\s*/gi))
    assignments.set(m.index + m[0].length, { at: m.index, exported: true });
  const reaching = [...assignments]
    .filter(([, a]) => a.exported || a.at >= ownStart || a.at < exportedUpTo)
    .sort(([x], [y]) => x - y);
  if (!reaching.length) return exportedUpTo >= 0 ? null : undefined;
  return plainValueAt(raw, reaching.at(-1)[0]);
}

/**
 * The plain value starting at `at` in `raw` — a bare word or a quote that
 * expands nothing, ending the word — or `null`. A value that runs on into an
 * expansion or another quote (`iracedeck/iracedeck$SUFFIX`) is not plain: its
 * literal prefix is not what the shell passes.
 */
function plainValueAt(raw, at) {
  const value = /'([^']*)'|"([^"$`\\]*)"|([^\s;&|()'"`$]+)/y;
  value.lastIndex = at;
  const m = value.exec(raw);
  if (!m || !/^(?:[\s;&|()]|$)/.test(raw.slice(value.lastIndex))) return null;
  return m[1] ?? m[2] ?? m[3];
}

/**
 * `owner/repo` for a repository named the way gh takes one:
 * `[HOST/]OWNER/REPO`, a URL or an ssh remote (`git@github.com:o/r.git`). A
 * host other than github.com is kept, so it can never be home.
 */
export function normalizeRepo(named) {
  const parts = named
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/^[^@/]+@/, "")
    .replace(/^([^/:]+):(?!\d)/, "$1/")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "")
    .split("/");
  return parts.length === 3 && parts[0].toLowerCase() === "github.com" ? `${parts[1]}/${parts[2]}` : parts.join("/");
}

/**
 * The repository a `gh pr merge` names, in gh's order: a PR URL, then
 * `--repo` / `-R` (`merge.repo` from `parseMerge`), then a `GH_REPO` the
 * command assigns ({@link normalizeRepo}). `null` when one is named but not
 * readable; `undefined` when none is, and gh resolves the checkout's own. An
 * empty value counts as none, as gh reads it: `-R ''` falls through to
 * `GH_REPO` (#1393).
 */
export function mergeRepo(merge, envRepo) {
  const fromUrl = repoOfUrl(merge.ref);
  if (fromUrl) return fromUrl;
  const named = merge.repo !== undefined && merge.repo !== "" ? merge.repo : envRepo === "" ? undefined : envRepo;
  return named == null ? named : normalizeRepo(named);
}

/**
 * The repository each `gh issue create` in a command targets, in order: its
 * own `--repo` / `-R`, else a `GH_REPO` that reaches it ({@link assignedGhRepo}),
 * normalised ({@link normalizeRepo}). `null` when one is named but not
 * readable; `undefined` when none is, and gh uses the checkout's own. Read in
 * the masked text (`trustedMask`, same length) so a flag inside a quoted body is
 * not the create's; values are read from the raw text. A create that prints no
 * URL (`--web`) is judged by this alone (#1527).
 *
 * A create's own `>|` is read as the shell that runs the create reads it
 * (#1821). The mask blanks quoted text, so a create found at the typed level
 * is the typed shell's: bash's on the Bash tool, whatever other shell the
 * command names (`pwsh -c '…'; gh issue create … >| log -R o/r` names
 * `o/r`); on the PowerShell tool the post-hook hands over `powershellAsBash`
 * of the command, where `` `>| `` is already a pipe and a bare `>|` is a
 * PowerShell parse error that runs nothing. Over a string a shell is fed the
 * mask is set aside, so a create inside `cmd /c "…"` or `pwsh -Command '…'`
 * is found too; that one is read with every `|` a pipe (`inNonPosixString`,
 * `pipeReading`), as cmd.exe and PowerShell read the `|` after their escaped
 * `^>` and `` `> ``.
 *
 * A create a bash-family shell's string runs ends at the string's close
 * (`stringEnd`, as `firstMerge` ends a merge): the words after it are the
 * shell's `$0` and positional parameters (`bash -c 'gh issue create …' _ -R
 * o/r`), and a `-R` inside it is read up to that quote. A joining shell
 * (`JOINING_SHELLS`: `pwsh -Command`, `cmd /c`, `watch`, `parallel`) joins the
 * words after its string into the line it runs, so a create there reads on
 * to its command's end. A redirection and its target (`>| -Report`, `2>|-Rx`)
 * are no flags of the create.
 *
 * The create's own words are read as bash splits them (`argumentWordPairs`)
 * and as gh's flag parser reads them ({@link ghFlags}, PR #1946): `-R` /
 * `--repo` counts only in a flag position, quoted or not (`"--repo=o/r"`),
 * never as another flag's value (`--title "-R"`, `--body "--repo=o/r"`), nor
 * after `--`. The last one wins, as in gh; a value that expands is `null`.
 */
export function issueCreateRepos(command, masked = command) {
  const typedRaw = String(command ?? "");
  const typedText = String(masked ?? "");
  // The mask writes a quoted plain word as its token right-aligned (#1877), so
  // a value the mask finds there is read as that token ({@link argumentText}):
  // the raw text at its index is the word cut (`ther/Repo"` of `"Other/Repo"`).
  const typedValues = typedText === typedRaw ? typedRaw : argumentText(typedRaw);
  // A `GH_REPO` is read before the argument rewrite, so a quoted mention is no assignment ({@link envMask}).
  const typedEnv = typedText === typedRaw ? typedRaw : envMask(typedRaw);
  return [...typedText.matchAll(/\bgh\s+issue\s+create\b/g)].map((m) => {
    const pipes = inNonPosixString(typedRaw, m.index);
    const joins = JOINING_SHELLS.has(stringShell(typedRaw, m.index));
    const close = (!joins && stringEnd(typedRaw, m.index)) || typedRaw.length;
    const raw = (pipes ? pipeReading(typedRaw) : typedRaw).slice(0, close);
    const values = (pipes ? pipeReading(typedValues) : typedValues).slice(0, close);
    const text = (pipes ? pipeReading(typedText) : typedText).slice(0, close);
    const env = (pipes ? pipeReading(typedEnv) : typedEnv).slice(0, close);
    const start = m.index + m[0].length;
    const stop = text.slice(start).search(CREATE_END);
    const end = stop < 0 ? text.length : start + stop;
    // Its words from the text with each plain word as its token, so a quoted
    // flag reads as the flag (`"-R"`), and a fed string's level as its shell reads it.
    let own = values.slice(start, end);
    // A joining shell runs its string and the words after it as one line, so
    // the string's closing quote is no quote of the create's.
    const joined = joins ? stringEnd(typedRaw, m.index) : undefined;
    if (joined !== undefined && joined >= start && joined < end)
      own = `${own.slice(0, joined - start)} ${own.slice(joined - start + 1)}`;
    const words = argumentWordPairs(own, maskInert(own).masked).map(({ raw: r, word }) => ({
      raw: r,
      word,
      known: !EXPANDS.test(r.replace(/'[^']*'/g, "")),
    }));
    let repo;
    for (const f of ghFlags(words, CREATE_FLAGS))
      if ((f.flag === "-R" || f.flag === "--repo") && f.value && f.value.text !== "") repo = f.value;
    // A repository holds no quote or backslash: one left in its value was read
    // at the wrong quoting level (an escaped `\"o/r\"` inside `bash -c "…"`), so
    // it is unreadable, as an expanding one is (PR #1946).
    const named = repo
      ? repo.word.known && !/["'\\]/.test(repo.text)
        ? repo.text
        : null
      : assignedGhRepo(raw.slice(0, m.index), env.slice(0, m.index));
    return named == null ? named : normalizeRepo(named);
  });
}

/** A `$` or backtick: an expansion, where it stands outside single quotes. */
const EXPANDS = /[$\x60]/;

/**
 * `gh issue create`'s flags (`gh issue create --help`, gh 2.92, with the
 * inherited `-R` / `--repo`): those that take a value, short and long, and
 * those that set an owner; its switches are `-e` / `--editor`, `-w` /
 * `--web` and `-h` / `--help`.
 */
export const CREATE_FLAGS = {
  valueShort: "abFlmpRTt",
  ownerShort: "am",
  valueLong: new Set([
    "--assignee",
    "--body",
    "--body-file",
    "--label",
    "--milestone",
    "--project",
    "--recover",
    "--repo",
    "--template",
    "--title",
  ]),
  ownerLong: new Set(["--assignee", "--milestone"]),
};

/**
 * A gh command's words (`{ raw, word, known }`, split as bash splits them)
 * read as gh's flag parser (pflag) reads them with that command's `flags`
 * (#1877, PR #1946), one entry per flag or other word, in order:
 * - `{ word, flag }` for a switch, `flag` its name (`--web`, `-w`; a short
 *   cluster gives one per letter), with `value` too when a `=` follows it in
 *   its cluster (`-w=false`), which ends the cluster;
 * - `{ word, flag, value }` for a flag that takes a value, `value` being
 *   `{ word, text }`: the word that holds it (the flag's own when it is
 *   attached, `--title=x`, `-tx`, `-R=o/r`, else the next word, whatever it
 *   starts with) and its text, or `undefined` when the words end;
 * - `{ word, expands: true }` for a flag whose name or cluster letter
 *   expands (`--$X`, `-n$X`), which may be any flags at all; the rest of its
 *   cluster is not read;
 * - `{ word }` for any other word, an operand.
 * `--` ends the flags, and the walk.
 */
export function* ghFlags(words, flags) {
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const { word } = w;
    const expands = (s) => w.known === false && EXPANDS.test(s);
    const next = () => {
      const v = words[++i];
      return v && { word: v, text: v.word };
    };
    if (word === "--") return;
    if (word.startsWith("--")) {
      const eq = word.indexOf("=");
      const flag = eq < 0 ? word : word.slice(0, eq);
      if (expands(flag)) yield { word: w, expands: true };
      // A switch's attached value (`--web=$V`) is a value too, so its owner
      // check sees it (CodeRabbit on PR #1946).
      else if (!flags.valueLong.has(flag))
        yield eq < 0 ? { word: w, flag } : { word: w, flag, value: { word: w, text: word.slice(eq + 1) } };
      else yield { word: w, flag, value: eq < 0 ? next() : { word: w, text: word.slice(eq + 1) } };
    } else if (/^-[^-]/.test(word)) {
      for (let k = 1; k < word.length; k++) {
        if (expands(word[k])) {
          yield { word: w, expands: true };
          break;
        }
        const flag = `-${word[k]}`;
        if (!flags.valueShort.includes(word[k])) {
          // pflag reads `=` after a switch as its value (`-w=false`), not more
          // flags; the value is yielded, since one that splits (`-w=$V`) may
          // still carry an owner flag (PR #1946).
          if (word[k + 1] === "=") {
            yield { word: w, flag, value: { word: w, text: word.slice(k + 2) } };
            break;
          }
          yield { word: w, flag };
          continue;
        }
        // pflag drops one `=` ahead of a shorthand's attached value (`-R=o/r`).
        const value = k < word.length - 1 ? { word: w, text: word.slice(k + 1).replace(/^=/, "") } : next();
        yield { word: w, flag, value };
        break;
      }
    } else yield { word: w };
  }
}

/**
 * Whether a parsed `gh issue edit` (`issueEdits`) may set a milestone (#1574):
 * a `--milestone` whose value is not empty — or is not readable, which the
 * read-back then settles — and no `--remove-milestone`. An edit the hook could
 * not read whole counts when a milestone flag appears anywhere in its text
 * (`namesMilestone`), so its caller says to move the cards by hand rather than
 * nothing. Removing one never moves a card back.
 */
export function setsMilestone(edit) {
  if (edit.removesMilestone) return false;
  if (edit.milestone !== undefined) return edit.milestone !== "";
  return !edit.readable && !!edit.namesMilestone;
}

/**
 * The line for a `gh issue edit --remove-milestone` (#1574): a card stays in
 * its lane when its milestone goes, and moving it back is Niklas's, since the
 * helpers refuse a backwards move and a raw lane edit is denied. Named are the
 * issues that may be iRaceDeck's ({@link editTargets}), with nothing read
 * back; `undefined` when every issue is known to be another repository's —
 * the ones the hook could not read too, when the edit's own `--repo` or
 * `GH_REPO` names another repository.
 */
export function milestoneRemovedLine(edit, envRepo) {
  const targets = editTargets(edit, envRepo);
  // Home only, not a former home (#1799): nothing is read back here, so a redirect cannot be told from a repository that took the old name.
  const maybeHome = targets.filter(({ repo }) => repo == null || isHomeRepo(repo));
  const named = edit.repo !== undefined ? edit.repo : envRepo;
  const elsewhere = named != null && !isHomeRepo(normalizeRepo(named));
  const unread = !edit.readable || !targets.length;
  if (!maybeHome.length && (!unread || elsewhere)) return undefined;
  const which = maybeHome.length
    ? maybeHome.map(({ ref }) => (repoOfUrl(ref) ? ref : `#${ref}`)).join(", ")
    : "the issues it edited";
  return `gh issue edit removed the milestone of ${which}: a card stays in its lane when its milestone goes, and moving it back to Backlog is Niklas's, in the board UI.`;
}

/**
 * The issues a `gh issue edit` names, each `{ ref, repo }` with the repository
 * gh resolves it in: an issue URL's own, else the edit's `--repo` / `-R`, else
 * a `GH_REPO` that reaches it (`envRepo`, {@link assignedGhRepo}), normalised
 * ({@link normalizeRepo}). `repo` is `null` when one is named but not readable,
 * `undefined` when none is and gh uses the checkout's own.
 */
export function editTargets(edit, envRepo) {
  const named = edit.repo !== undefined ? edit.repo : envRepo;
  const repo = named == null ? named : normalizeRepo(named);
  return edit.issues.map((ref) => ({ ref, repo: repoOfUrl(ref) ?? repo }));
}

/** The number of a github.com issue URL, or `undefined`. */
export function issueNumberOfUrl(url) {
  const m = /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/issues\/(\d+)/i.exec(String(url ?? ""));
  return m ? Number(m[1]) : undefined;
}

/**
 * The cards a merged PR moves: its closing issues in {@link HOME_REPO}, or
 * when it has none the `(#n)` its title ends with (the PR title rule).
 * `foreign` names the closing issues elsewhere (`Fixes other/repo#5`), whose
 * numbers are not cards here.
 */
export function boardIssues(pr) {
  const issues = [];
  const foreign = [];
  for (const i of pr.closingIssuesReferences ?? []) {
    const repo = repoOfUrl(i.url) ?? (i.repository ? `${i.repository.owner?.login}/${i.repository.name}` : undefined);
    if (isHomeRepo(repo)) issues.push(i.number);
    else foreign.push(`${repo ?? "an unknown repository"}#${i.number}`);
  }
  const fromTitle = (pr.title ?? "").match(/\(#(\d+)\)\s*$/);
  if (issues.length === 0 && fromTitle) issues.push(Number(fromTitle[1]));
  return { issues, foreign };
}
