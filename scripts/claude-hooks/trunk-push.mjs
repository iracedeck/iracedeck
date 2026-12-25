/**
 * Whether a `git push` goes over the deploy key and needs Niklas's go (#2011).
 *
 * GitHub's rules on `master` and the `v*` tags let one actor past: the deploy
 * key on his PC, which git uses for the SSH remote `trunk`. The key is in the
 * repository's shared config, so every session on that PC can push with it, and
 * GitHub refuses none of it. What a session may push unasked is what the rules
 * let it commit to `master`: specs, and nothing else.
 *
 * Pure: the caller reads the command's words, the remote and the new commits.
 *
 * Spec: `docs/superpowers/specs/2026-12-25-issue-2011-protect-master.md`.
 */
import { MAIN_BRANCH, SPEC_DIR } from "./lib.mjs";
import { FORMER_HOME_REPOS, HOME_REPO } from "./rules-post.mjs";

/** The remote whose pushes use the deploy key, by name where git cannot say its URL. */
export const TRUNK = "trunk";

/**
 * This repository, by its name or one GitHub redirects here, over anything but
 * HTTPS: git hands every SSH connection the key, whatever the remote is called.
 */
const KEYED_URL = new RegExp(
  String.raw`^(?!https?:).*[:/](?:${[HOME_REPO, ...FORMER_HOME_REPOS].join("|")})(?:\.git)?/*$`,
  "i",
);

/** The options of a push that change neither what it pushes nor how GitHub takes it. */
const PLAIN = new Set([
  "-u",
  "--set-upstream",
  "-q",
  "--quiet",
  "-v",
  "--verbose",
  "--progress",
  "--porcelain",
  "--atomic",
]);

/** `git push`'s long options whose value is the next word when not attached with `=`; `-o` is the one short one. */
const VALUED = ["--repo", "--push-option", "--receive-pack", "--exec", "--recurse-submodules"];

/** The reasons that do not say the push uses the key, only that it may. */
const UNKNOWN_REMOTE = "the hook cannot tell which remote this push goes to";
const UNREADABLE = "the hook cannot read this push";
export const mayUseKey = (why) => why === UNKNOWN_REMOTE || why === UNREADABLE;

/** The refspecs that push `master` to `master` from any branch. */
const HEADS = `(?:refs/heads/|heads/)?${MAIN_BRANCH}`;
const MASTER_REF = new RegExp(`^${HEADS}(?::${HEADS})?$`);

/** Whether a push to the remote named or written as `name`, whose push URLs git gives as `urls`, uses the key. */
export const usesKey = (name, urls) => name === TRUNK || [name, ...(urls ?? [])].some((u) => KEYED_URL.test(u ?? ""));

/**
 * Whether the shell may make another word, or several, of `w`: an expansion, a
 * brace list or a glob outside quotes, a PowerShell splat (`@args`).
 */
const mayChange = ({ raw, known }) => {
  const bare = raw.replace(/'[^']*'|"[^"]*"/g, "");
  return !known || /\{[^}]*(?:,|\.\.)|[*?[]/.test(bare) || /^@\w/.test(bare);
};

/**
 * Whether the option written `raw` may be another option, or several words: an
 * expansion in its name or cluster, quoted or not, or an unquoted one in the
 * value attached to it.
 */
const optionMayChange = (raw) => {
  const [, name, value] = /^(--[^=]*|-[^-o]*o?)(.*)$/s.exec(raw) ?? [undefined, raw, ""];
  return /[$\x60{*?[]/.test(name) || /[$\x60]|\{[^}]*(?:,|\.\.)/.test(value.replace(/'[^']*'|"[^"]*"/g, ""));
};

/** The valued long option `name` spells, as git takes any beginning of one; one it could not tell apart, git refuses. */
const valued = (name) => VALUED.find((v) => v.startsWith(name));

/**
 * The push whose words (`{ raw, word, known }`, the verb and redirections left
 * out) are `words`: null when it needs no go, or why it does. It passes only
 * what is seen to stay off the key, or to carry specs alone. `ctx` answers for
 * the tree it runs in: `remote(name)`, the `{ name, urls }` it pushes to,
 * `name` undefined for the one git picks, and `undefined` when that cannot be
 * read; and `news()`, the files changed by the commits of `master` that GitHub
 * lacks, `undefined` when that cannot be read. `words` is undefined for a push
 * the hook cannot read, and `more` says the push may get words it does not show.
 */
export function trunkPushReason(words, ctx, more = false) {
  if (!words) return UNREADABLE;
  const positional = [];
  const options = [];
  let repo;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w.word.startsWith("-") || w.word === "-") {
      positional.push(w);
      continue;
    }
    // Ahead of the remote, an option that is not what it reads as may take the remote's place.
    if (!positional.length && optionMayChange(w.raw)) return UNKNOWN_REMOTE;
    const [name, attached] = w.word.startsWith("--") ? w.word.split(/=(.*)/s) : [w.word];
    const option = name.length > 2 && name.startsWith("--") ? valued(name) : undefined;
    const value = option
      ? attached === undefined
        ? words[++i]
        : { ...w, word: attached }
      : /^-[^-o]*o$/.test(name)
        ? words[++i]
        : undefined;
    if (option === "--repo") repo = value;
    else options.push(w);
  }
  const [named = repo, ...refs] = positional;
  if (named ? mayChange(named) : more) return UNKNOWN_REMOTE;
  const to = ctx.remote(named?.word);
  // A name git does not know: made by the same command, or a mistake. A URL or a path speaks for itself.
  if (!to || (!usesKey(to.name, to.urls) && !to.urls?.length && !/[:/\\]/.test(to.name))) return UNKNOWN_REMOTE;
  if (!usesKey(to.name, to.urls)) return null;
  if (more) return "the hook cannot see all it pushes";
  const has = (re) => options.some((o) => re.test(o.word));
  if (has(/^(?:--dry-run|-n)$/) && !has(/^--no-d/)) return null;

  const odd = options.find((o) => !o.known || !PLAIN.has(o.word));
  if (odd) return `it carries \`${odd.word}\``;
  const other = refs.find((r) => !r.known || !MASTER_REF.test(r.word));
  if (other) return `it pushes \`${other.word}\`, not \`${MAIN_BRANCH}\` alone`;
  // What git pushes then is the current branch or the configuration's to say.
  if (!refs.length) return `it does not name \`${MAIN_BRANCH}\``;
  if (to.tags) return "`push.followTags` is set, which sends tags along";
  const files = ctx.news();
  if (!files) return `the hook cannot read what is new on \`${MAIN_BRANCH}\``;
  const code = files.find((f) => !(f.startsWith(SPEC_DIR) && f.endsWith(".md")));
  return code === undefined ? null : `its new commits change \`${code}\`, which is no spec`;
}
