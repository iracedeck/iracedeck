/**
 * The shell lexer every Bash and PowerShell rule reads a command through
 * (#1321, #1520, extracted in #1590): where a command is, what its words are,
 * and which directory it runs in.
 *
 * {@link maskInert} lexes a command as bash reads it and blanks its inert text
 * at the same length, and {@link view} sets that mask aside over the whole
 * command when the lexer is not sure of it and over each top-level list
 * element that hands a string or stdin to a shell (#1607, {@link trustedIn}), and rewrites
 * each program word to the plain name it runs (`gh.exe`, `"gh"`, `/usr/bin/gh` → `gh`,
 * #1606), the first word of each string a shell runs among them (#1634,
 * {@link fedStarts}), one level deep. A form that hands text to a shell the
 * lexer does not read — a printer or any command piped into a shell, a
 * here-string, heredoc, process substitution or descriptor a shell reads its
 * script or startup file from (`source` and `.` too), PowerShell's
 * `-EncodedCommand`, `eval`, a `sudo` that
 * runs a shell, a string that is not one plain level, a string inside a string, a program
 * word in a string that is not its plain name, a shell string xargs,
 * parallel or find fills in from its input, parallel running its input — is listed by {@link
 * refusedForms}, and `checkBash` refuses it before any rule (#1659, the
 * stopping rule). On top of it, {@link cmd} anchors a regex to command
 * position, and {@link GIT_GLOBALS} carries a git command past its global
 * options; {@link matchesAt}, {@link has} and {@link chainCommands} find a
 * command in the masked text — at command position, or as the first word a
 * fed shell or a wrapper runs ({@link programKind}) — and read its arguments
 * from the raw text at the same index;
 * {@link gitCwd}, {@link gitPlaceAt} and {@link resolveDir} follow the `cd`s
 * and `-C`s that move the directory it runs in; and {@link words}, {@link shellWords},
 * {@link commandWords} and {@link powershellAsBash} read its words as bash
 * and PowerShell read them. {@link joinContinuations} removes the line
 * continuations bash removes before it reads words (#1849): `checkBash` judges
 * a Bash command so, and each string a bash-family shell is handed is read so
 * in its level. The rules in `rules-bash.mjs` and the
 * package-script interpreter in `script-runs.mjs` both read through it, and
 * it knows neither.
 *
 * Pure: a command string in, strings, indices and directories out. It takes
 * no context and reads no filesystem and no git; the only thing it consults
 * beyond its arguments is the running platform, as `resolveDir`'s
 * overridable default.
 */
import path from "node:path";

/**
 * Lexes a shell command the way bash reads it (#1321), returning three strings
 * of the command's own length — an index means the same character in each —
 * and a verdict on the lexing itself:
 *
 * - `masked`: the command with its INERT text replaced by `_`: single-quoted
 *   text (`$'…'` too), double-quoted text and unquoted heredoc bodies except
 *   the substitutions in them, quoted-delimiter heredoc bodies whole, and `#`
 *   comments. Substitutions — `$( … )`, backticks, `${ … }`, `$(( … ))` — run,
 *   so they stay live and are lexed by the same rules: a quote, a heredoc or a
 *   comment inside one is read as bash reads it. A line continuation becomes
 *   two spaces, since bash joins the lines.
 * - `flat`: `masked` with every construct at the top level blanked as well,
 *   substitutions and escapes included. A word of `flat` that equals its raw
 *   text is a plain literal word — the only kind `parseMerge` takes as a flag
 *   or a PR.
 * - `sure`: false once any construct runs off the end of the string (an open
 *   quote, substitution, `${`, backtick or heredoc whose terminator line never
 *   comes), a `)` closes nothing, or a heredoc has no delimiter. Bash refuses
 *   every one of those, so reaching that state means the lexer misread the
 *   command — and a misread mask can blank a command bash runs. Consumers fall
 *   back to the raw text then ({@link trustedMask}).
 *
 * Three more come with them (#1607). `top`: `masked` with everything that is
 * not command text of the top level blanked as well — inside a substitution,
 * a backtick, a `${ … }`, a `$(( … ))`, a paren group (its own parens kept),
 * a quote, an escape, a heredoc body and its terminator line — and comments
 * and line continuations as blanks, so {@link structure} reads the top-level
 * list elements off it without guessing where any of those are. `words`,
 * where each word bash reads ends, keyed by where it starts, at every depth
 * ({@link normalisePrograms}). And `heredocs`, every heredoc as `{ op, start,
 * end, resume }` — `op` the index of its `<<`, `[start, end)` its body up to
 * the terminator line, or to the end of the text when none comes, and
 * `resume` where the line after the terminator starts — so the body of one
 * fed to a shell can be read raw ({@link fedSpans}). Last, `continuations`
 * (#1849): every line continuation bash removes, as `[index, length]` in
 * order — a backslash before a newline (a CR between the two is Git Bash's
 * reading, {@link crlfAsLf}), outside single quotes, `$'…'`, a quoted heredoc
 * body and a comment, and anywhere in an unquoted heredoc body, whose lines
 * bash joins before it parses them — which {@link joinContinuations}
 * removes. An unquoted heredoc's terminator is matched on its line joined
 * so, as bash matches it, and so is its delimiter word. And `joinSureTo`, the
 * index up to which the lex is sure of the quoting: the text's length when it
 * is, else where a cause of `sure` that can change the quoting was met
 * ({@link keptAfterJoin}).
 *
 * One recursive lexer rather than a scanner per context: the three hand-copied
 * scanners it replaced had already drifted apart, and each gap blanked the rest
 * of a command (#1321 review).
 */
export function maskInert(command) {
  if (command === maskInert.last) return maskInert.lastOut;
  const s = command;
  const n = s.length;
  const out = s.split("");
  const flat = s.split("");
  // The command text of the top level only (#1607, {@link structure}): what is
  // inside a substitution, a paren group, a quote, an escape or a heredoc
  // body is `_`, and a comment or a line continuation is blank.
  const topText = s.split("");
  const pending = [];
  // Every heredoc, `{ op, start, end, resume }`: `op` the index of its `<<`,
  // `[start, end)` its body and `resume` where the line after its terminator
  // starts, at every depth (#1607, {@link fedSpans}).
  const heredocs = [];
  // Where each word bash reads ends, keyed by where it starts: at every depth,
  // a substitution's own words included (#1606, {@link view}).
  const wordEnds = new Map();
  let sure = true;
  // How far the lex is sure of which text is quoted, commented or in a heredoc
  // body, so of which continuations bash removes (#1849 second read, {@link
  // keptAfterJoin}): `sure` but for what changes no quoting — a `case` pattern
  // outside a `$( … )`, a `)` that closes nothing, a heredoc whose terminator
  // never comes (bash reads its body to the end, as the lexer does).
  // `joinSureTo`: where the lex may first have read the quoting wrong, the
  // whole text when it is sure of it.
  let joinSureTo = n;
  const misread = (at) => {
    sure = false;
    joinSureTo = Math.min(joinSureTo, at);
  };
  // Every line continuation bash removes, `[index, length]` (#1849, {@link joinContinuations}).
  const continuations = [];
  // The length of the line continuation at `k`, or 0: a backslash before a
  // newline. One before CRLF is an escaped CR to a POSIX bash, and a
  // continuation only once Git Bash has dropped the CR ({@link crlfAsLf}).
  const continuedAt = (k) => (s[k] === "\\" && s[k + 1] === "\n" ? 2 : 0);
  // Records the continuation at `k` when one is there; returns its length, or 0.
  // Where one was recorded, so a body read twice records each once.
  const recorded = new Set();
  const continued = (k) => {
    const len = continuedAt(k);
    if (len && !recorded.has(k)) {
      recorded.add(k);
      continuations.push([k, len]);
    }
    return len;
  };
  const blank = (arr, a, b) => {
    for (let k = a; k < Math.min(b, n); k++) arr[k] = "_";
  };
  // The substitution opening at `k`, lexed; returns where it ends, or -1 when none opens there.
  const substitution = (k, limit, inDouble) => {
    if (s[k] === "`") return commands(k + 1, limit, "`");
    if (s[k] !== "$") return -1;
    if (s[k + 1] === "(") return s[k + 2] === "(" ? arithmetic(k + 3, limit) : commands(k + 2, limit, ")");
    if (s[k + 1] === "{") return parameter(k + 2, limit, inDouble);
    return -1;
  };

  // Single-quoted text from `i`, or ANSI-C `$'…'` text, where `\'` does not close it.
  const single = (i, limit, ansi) => {
    for (let k = i; k < limit; k++) {
      if (ansi && s[k] === "\\") k++;
      else if (s[k] === "'") {
        blank(out, i, k);
        return k + 1;
      }
    }
    blank(out, i, limit);
    misread(limit);
    return limit;
  };

  // Double-quoted text (`quoted`), or an unquoted heredoc body up to `limit`: data except its substitutions.
  const expanding = (i, limit, quoted) => {
    let k = i;
    while (k < limit) {
      if (quoted && s[k] === '"') return k + 1;
      const sub = substitution(k, limit, true);
      if (sub >= 0) k = sub;
      else if (s[k] === "\\") {
        // A continuation is removed in double quotes and an unquoted heredoc body too.
        const step = continued(k) || 2;
        blank(out, k, Math.min(k + step, limit));
        k += step;
      } else out[k++] = "_";
    }
    if (quoted) misread(limit);
    return limit;
  };

  // `$(( … ))` or `(( … ))` from `i`: live, with no heredoc or comment inside — `1<<4` is a shift, `16#ff` a base.
  const arithmetic = (i, limit) => {
    let depth = 0;
    let k = i;
    while (k < limit) {
      const sub = substitution(k, limit, false);
      if (sub >= 0) k = sub;
      else if (s[k] === "\\") k += continued(k) || 2;
      else if (s[k] === "'") k = single(k + 1, limit, false);
      else if (s[k] === '"') k = expanding(k + 1, limit, true);
      else if (s[k] !== ")") {
        if (s[k] === "(") depth++;
        k++;
      } else if (depth > 0) {
        depth--;
        k++;
      } else if (s[k + 1] === ")") return k + 2;
      else {
        misread(k + 1);
        return k + 1;
      }
    }
    misread(limit);
    return limit;
  };

  // `${ … }` from `i`: live to its `}`, with no comment inside — `${x:- #y}` is one word.
  const parameter = (i, limit, inDouble) => {
    let k = i;
    while (k < limit) {
      if (s[k] === "}") return k + 1;
      const sub = substitution(k, limit, inDouble);
      if (sub >= 0) k = sub;
      else if (s[k] === "\\") k += continued(k) || 2;
      else if (s[k] === "'" && !inDouble) k = single(k + 1, limit, false);
      else if (s[k] === '"') k = expanding(k + 1, limit, true);
      else k++;
    }
    misread(limit);
    return limit;
  };

  // A heredoc operator's delimiter word from `i` (just past `<<`); queues the body, which starts on the next line.
  const heredoc = (i, limit) => {
    let k = i;
    // Bash removes a continuation before it reads the operator's word, so
    // `<<E\⏎OF` is `<<EOF` (#1849).
    for (let len; (len = continued(k));) k += len;
    const strip = s[k] === "-";
    if (strip) k++;
    for (;;) {
      if (s[k] === " " || s[k] === "\t") k++;
      else {
        const len = continued(k);
        if (!len) break;
        k += len;
      }
    }
    let delim = "";
    let quoted = false;
    // A CR is a character of the word to a POSIX bash (`<<EOF\r` names `EOF\r`,
    // which only a line `EOF\r` ends); Git Bash's reading has none ({@link
    // crlfAsLf}, CodeRabbit on PR #1885).
    while (k < limit && !/[ \t\n;|&<>()`]/.test(s[k])) {
      const len = continued(k);
      if (len) k += len;
      else if (s[k] === "'") {
        const end = s.indexOf("'", k + 1);
        if (end < 0 || end >= limit) {
          misread(limit);
          return limit;
        }
        delim += s.slice(k + 1, end);
        quoted = true;
        k = end + 1;
      } else if (s[k] === '"') {
        // Read with bash's double-quote escapes (measured): a continuation is
        // removed (`<<"E\⏎OF"` ends at `EOF`), `\"`, `\\`, `\$` and an escaped
        // backtick are the character, and any other backslash stays.
        let j = k + 1;
        for (; j < limit && s[j] !== '"';) {
          const len = continued(j);
          if (len) j += len;
          else if (s[j] === "\\" && j + 1 < limit && '"\\$`'.includes(s[j + 1])) {
            delim += s[j + 1];
            j += 2;
          } else delim += s[j++];
        }
        if (j >= limit) {
          misread(limit);
          return limit;
        }
        quoted = true;
        k = j + 1;
      } else if (s[k] === "\\") {
        delim += s[k + 1] ?? "";
        quoted = true;
        k += 2;
      } else delim += s[k++];
    }
    if (delim) pending.push({ delim, quoted, strip, op: i - 2 });
    else misread(k);
    return k;
  };

  // How many backslashes run back from `k`, itself one: an odd run ends in a backslash no other escapes.
  const trailingSlashes = (k) => {
    let j = k;
    while (j >= 0 && s[j] === "\\") j--;
    return k - j;
  };

  // The queued heredoc bodies, from `at` (the line after their operators); returns where commands resume.
  const bodies = (at, limit, top) => {
    for (const { delim, quoted, strip, op } of pending.splice(0)) {
      let p = at;
      let found = -1;
      let resume = limit;
      while (p < limit) {
        let eol = s.indexOf("\n", p);
        if (eol < 0 || eol > limit) eol = limit;
        // A CR before the newline is part of the line: Git Bash's reading
        // drops it first (`crlfAsLf`), a POSIX bash keeps it, and `EOF\r` is
        // then no terminator (#1849, CodeRabbit CLI).
        let line = s.slice(p, eol);
        // An unquoted body is read with its continuations removed, so a line
        // ending in one goes on into the next: `EO\⏎F` ends the body, and
        // `x\⏎EOF` is the body line `xEOF` (#1849, measured in Git Bash).
        const joins = [];
        while (!quoted && eol < limit) {
          const k = eol - 1;
          if (k < p || !continuedAt(k) || trailingSlashes(k) % 2 === 0) break;
          joins.push([k, eol + 1 - k]);
          const next = s.indexOf("\n", eol + 1);
          const nextEol = next < 0 || next > limit ? limit : next;
          line = line.slice(0, -1) + s.slice(eol + 1, nextEol);
          eol = nextEol;
        }
        if ((strip ? line.replace(/^\t+/, "") : line) === delim) {
          found = p;
          resume = Math.min(eol + 1, limit);
          for (const [k] of joins) continued(k);
          break;
        }
        p = eol + 1;
      }
      const end = found < 0 ? limit : found;
      heredocs.push({ op, start: at, end, resume });
      if (quoted) blank(out, at, end);
      else {
        // Bash reads an unquoted body line by line, removing each continuation
        // before it parses the line, so one inside single quotes, `$'…'` or a
        // comment in a substitution there goes too (#1849 second read,
        // measured): every backslash before a newline that no backslash
        // escapes.
        for (let k = at; k < end;) k += s[k] === "\\" ? continued(k) || 2 : 1;
        expanding(at, end, false);
      }
      if (top) blank(flat, at, end);
      // The body and its terminator line are no command text of the top level.
      if (top) blank(topText, at, resume);
      if (found < 0) {
        sure = false;
        return limit;
      }
      at = resume;
    }
    return at;
  };

  // Text bash runs as commands: the top level (`close` null), a `$( … )` (")") or a backtick substitution ("`").
  const commands = (i, limit, close) => {
    let depth = 0;
    // Whether `i` starts a word, so a `#` there opens a comment and a `((` an
    // arithmetic command: after a blank or one of `;&|()`. Kept as state, not
    // read off the previous character, because in `a\ #b` that blank is escaped
    // and `#b` goes on with the word.
    let atWord = true;
    // Whether a word starting here is at command position, where `case` is a
    // reserved word (CodeRabbit on PR #1885).
    let cmdPos = true;
    // Where the word being read began, or -1 between words.
    let word = -1;
    const endWord = (at) => {
      if (word >= 0) wordEnds.set(word, at);
      word = -1;
    };
    while (i < limit) {
      const ch = s[i];
      const from = i;
      if (close === "`" && ch === "`") {
        endWord(i);
        return i + 1;
      }
      const len = continued(i);
      if (len) {
        // A line continuation: bash removes it, joining the lines; the word, if any, goes on.
        for (let k = i; k < i + len; k++) {
          out[k] = " ";
          if (!close) flat[k] = topText[k] = " ";
        }
        i += len;
        continue;
      }
      // A blank or an operator character ends a word; anything else starts or
      // continues one, except a `#` where a word could start, which opens a comment.
      if (/[\s;&|()<>]/.test(ch)) endWord(from);
      else if (word < 0 && !(atWord && ch === "#")) word = from;
      let sub;
      // A `case` list's pattern `)` reads here as a closer — of a substitution
      // it ends early, and inside `"$(…)"` the rest is then blanked as data with
      // the lex still "sure" (#1328 review). The lexer does not model case lists,
      // so meeting one at any depth means the mask cannot be trusted.
      if (atWord && /^case(?![\w-])/.test(s.slice(i, i + 5))) {
        sure = false;
        // Only inside a `$( … )` does a pattern's `)` close something early,
        // and put what follows in the wrong quotes (#1849 second read).
        // A `case` argument (`printf '%s' case`) is a plain word (CodeRabbit
        // on PR #1885), so only one at command position marks the misread, and
        // only as a whole token: `case=demo` is an assignment (CodeRabbit CLI).
        if (close === ")" && cmdPos && /^case(?=[\s;&|()<>]|$)/.test(s.slice(i, i + 5))) misread(i);
      }
      // A word at command position keeps it only when it is a reserved word
      // that a command follows, an assignment or a redirection's operand;
      // erring to keep it errs to the refusal above.
      if (atWord && !/[\s;&|()<>#]/.test(ch))
        cmdPos &&= /^(?:if|then|else|elif|do|while|until|time|!|\{)(?![^\s;&|()<>])|^[A-Za-z_]\w*\+?=|^\d*[<>]/.test(
          s.slice(i, i + 8),
        );
      if (atWord && ch === "#") {
        // To the end of the line — or of a backtick substitution, whose text bash cuts out first.
        let end = s.indexOf("\n", i);
        if (end < 0 || end > limit) end = limit;
        const tick = close === "`" ? s.indexOf("`", i) : -1;
        if (tick >= 0 && tick < end) end = tick;
        blank(out, i, end);
        // A comment is no token: a newline after `| # x` still continues the pipeline.
        if (!close) for (let k = i; k < end; k++) topText[k] = " ";
        i = end;
      } else if (atWord && ch === "(" && s[i + 1] === "(") i = arithmetic(i + 2, limit);
      else if ((sub = substitution(i, limit, false)) >= 0) i = sub;
      else if (ch === "\\") i += 2;
      else if (ch === "'") i = single(i + 1, limit, false);
      else if (ch === "$" && s[i + 1] === "'") i = single(i + 2, limit, true);
      else if (ch === '"') i = expanding(i + 1, limit, true);
      else {
        // Live text: a word, a paren, a here-string, a heredoc operator, a newline.
        const d0 = depth;
        let read = false;
        if (ch === "<" && s[i + 1] === "<") i = s[i + 2] === "<" ? i + 3 : heredoc(i + 2, limit);
        else if (ch === "\n" && pending.length) {
          read = true;
          i = bodies(i + 1, limit, !close);
        } else {
          if (ch === "(") depth++;
          else if (ch === ")" && depth > 0) depth--;
          else if (ch === ")" && close === ")") return i + 1;
          else if (ch === ")") sure = false; // closes nothing: bash would refuse the command
          i++;
        }
        // The top-level text keeps a paren group's own parens and blanks what
        // is inside it; `bodies` has blanked the heredoc bodies a newline read.
        if (!close && d0 > 0) {
          if (read) topText[from] = "_";
          else if (!(ch === ")" && depth === 0)) blank(topText, from, i);
        }
        // The `|` of `>|` is read as its `>` is (#1821): the word after it is
        // the target, at no command position.
        const op = ch === "|" && clobberBar(s, from) ? ">" : ch;
        atWord = " \t\n;&|()".includes(op);
        if (";&|(\n".includes(op)) cmdPos = true;
        continue;
      }
      if (!close && !(atWord && ch === "#")) blank(topText, from, i);
      atWord = false;
      if (!close) blank(flat, from, i);
    }
    endWord(limit);
    if (close) misread(limit);
    return limit;
  };

  commands(0, n, null);
  if (pending.length) sure = false;
  maskInert.last = command;
  maskInert.lastOut = {
    masked: out.join(""),
    flat: flat.join(""),
    top: topText.join(""),
    sure,
    words: wordEnds,
    heredocs,
    continuations: continuations.sort((x, y) => x[0] - y[0]),
    joinSureTo,
  };
  return maskInert.lastOut;
}

/**
 * The characters after which a line continuation's removal can join two
 * characters into one token that changes how bash reads what follows
 * ({@link keptAfterJoin}): `<\⏎<` is a heredoc and `<<\⏎<` a here-string,
 * `$\⏎'` an ANSI-C string, `$\⏎(` and `$\⏎{` an expansion with quotes of
 * its own inside double quotes, `(\⏎(` an arithmetic command in which `<<` is
 * a shift, `)\⏎)` its close, and `&&`, `||`, `;;`, `>>`, `&>` and the
 * rest an operator (each measured in Git Bash).
 */
const JOINS_AFTER = new Set(["<", ">", "&", "|", ";", "$", "(", ")"]);

/**
 * The indices of `text` that are left once every line continuation bash
 * removes is gone (#1849), or `null` when it removes none. A continuation is
 * a backslash before a newline that bash removes before it reads words:
 * unquoted, inside double quotes, a substitution, an arithmetic or parameter
 * expansion, and an unquoted heredoc body, where it also joins the
 * terminator line (`EO\⏎F` ends `<<EOF`) and is removed inside single quotes,
 * `$'…'` and comments of a substitution too, since bash joins the body's
 * lines before it parses them; never elsewhere inside single quotes, `$'…'`,
 * a quoted heredoc body or a comment, which ends at its newline. {@link
 * maskInert} finds them.
 *
 * Bash removes them left to right as it reads, so one a lex finds is bash's
 * only while no earlier one changed how the text before it was read. Removing
 * one is transparent to the lexer — a word goes on, a blank stays a blank —
 * except where the characters on its two sides join into one token
 * ({@link JOINS_AFTER}): `cat <\⏎<'EOF'` is a heredoc whose quoted body keeps
 * its own continuations, which a lex reading `<` `<` took for live text (#1849
 * review); or into one word, whose meaning to the lexer the join may change
 * (`ca\⏎se` is `case`, CodeRabbit CLI). So each lex takes the continuations
 * up to and including the first such one, and the text is lexed again from
 * what that leaves, until none is left; a text holds as many such splits as
 * it takes rounds, plus one.
 *
 * Returns `{ kept, unsure }`. A lex decides only the continuations up to
 * where it may have misread the quoting (`joinSureTo` in {@link maskInert}):
 * a `case` pattern's `)` it reads as closing a `$(` puts what follows in the
 * wrong quotes, so it would remove a continuation bash keeps in a
 * single-quoted string, or keep one bash removes (#1849 second read). When a
 * continuation that joins an operator comes before that point, the misread
 * may be its doing, and the next lex reads past it; otherwise, with a
 * backslash-newline left past that point, neither the text as it stands nor
 * any join of it is known to be what bash reads (a comment's continuation
 * beside a split verb can hide a merge from the raw reading and the join
 * alike), so `unsure` is set and `checkBash` refuses the command. The causes
 * of an unsure lex that change no quoting (a `case` outside a `$( … )`, a `)`
 * that closes nothing, a heredoc never terminated) leave the join decided;
 * one that runs off the end (a quote never closed) is a command bash refuses.
 */
function keptAfterJoin(text) {
  if (!/\\\n/.test(text)) return { kept: null, unsure: false };
  let kept = null;
  let current = text;
  for (;;) {
    const { continuations, joinSureTo } = maskInert(current);
    const cut = new Uint8Array(current.length);
    // The character a continuation follows once those taken before it are gone.
    let before = "";
    let lastEnd = -1;
    let taken = 0;
    let joins = false;
    for (const [k, len] of continuations) {
      // Past where the lex may have misread the quoting, it decides nothing.
      if (k > joinSureTo) break;
      if (k !== lastEnd) before = current[k - 1] ?? "";
      cut.fill(1, k, k + len);
      lastEnd = k + len;
      taken++;
      // Joined inside a word, the two sides make a new word the lexer may read
      // differently (`ca\⏎se` is `case`), so the text is lexed again after it,
      // as after an operator character (CodeRabbit CLI).
      const after = current[k + len] ?? "";
      const inWord = before !== "" && after !== "" && !/\s/.test(before) && !/\s/.test(after);
      if ((joins = inWord || JOINS_AFTER.has(before))) break;
    }
    // A misread no joined operator explains, with a backslash-newline left
    // past it: nothing there is decided. The continuations before it are, and
    // are removed first (CodeRabbit on PR #1885).
    const unsure = !joins && joinSureTo < current.length && /\\\n/.test(current.slice(joinSureTo));
    if (!taken) return { kept, unsure };
    const next = [];
    let joined = "";
    for (let k = 0; k < current.length; k++)
      if (!cut[k]) {
        next.push(kept ? kept[k] : k);
        joined += current[k];
      }
    kept = next;
    current = joined;
    if (unsure) return { kept, unsure };
  }
}

/**
 * `text` as bash reads it once it removes its line continuations (#1849,
 * {@link keptAfterJoin}): `gh pr \⏎ merge 1` is `gh pr  merge 1`, and `gh pr
 * me\⏎rge 1` is `gh pr merge 1`. `checkBash` judges a Bash command so, and
 * {@link readLevel} reads each string a bash-family shell is handed so, since
 * a continuation literal to the typed shell (in single quotes) is one to the
 * shell that runs the string. Where the lex that decides is not sure, the
 * text is joined only as far as it was sure ({@link readContinuations}).
 */
export const joinContinuations = (text) => readContinuations(text).text;

/**
 * `text` as bash reads it once it removes its line continuations, as {@link
 * joinContinuations} gives it, and `unsure`: whether a lex that was not sure
 * of the text stopped the join while it still held a backslash-newline
 * ({@link keptAfterJoin}), so the text is not known to be what bash reads.
 */
export function readContinuations(text) {
  const { kept, unsure } = keptAfterJoin(text);
  if (!kept) return { text, unsure };
  let out = "";
  for (const k of kept) out += text[k];
  return { text: out, unsure };
}

/**
 * `text` as Git Bash (MSYS) reads it, every CR before a newline dropped
 * (#1849 review): measured, it drops one anywhere, inside single quotes and a
 * quoted heredoc body too, so `\␍⏎` is a line continuation there. A POSIX
 * bash, as on macOS or Linux, keeps the CR, reading `\␍` as an escaped CR and
 * the newline as the command's end, so `gh pr view 1 \␍⏎gh pr merge 1` runs a
 * merge there. Which bash runs a string is not known from the text (the
 * typed shell on Windows is Git Bash, while a `bash` PowerShell finds may be
 * WSL's), so the lexer reads the text as it stands, the POSIX reading, and
 * `checkBash` judges a command holding a CRLF once more through this one,
 * the stricter verdict standing.
 */
export const crlfAsLf = (text) => text.replace(/\r\n/g, "\n");

/**
 * A word, at a word boundary in live text, that hands a STRING or stdin to a
 * shell — `bash -c '…'`, `eval "…"`, `bash <<'EOF'`, `xargs sh -c`, `trap '…'`,
 * `sudo -s`, `watch '…'`. The text those carry is executed, not inert, so
 * masking it would hide the very commands the rules exist for (#1321 review).
 * Each one sets the mask aside over the top-level list element that holds it
 * ({@link fedSpans}, #1607). `timeout` and `xargs` are not on it since #1607:
 * they run their arguments as a program, never as shell text, and the program
 * word after them is read in the masked text through {@link COMMAND_LEAD} —
 * while one of them anywhere in a chain once set the mask aside for all of it,
 * so a quoted `gh pr merge` in a grep pattern beside it read as a merge.
 */
const SHELL_NAMES = new Set([
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "eval",
  "parallel",
  "watch",
  "su",
  "sudo",
  "source",
  "trap",
  "pwsh",
  "powershell",
  "cmd",
]);
const SHELL_WORDS = String.raw`(?:${[...SHELL_NAMES].join("|")})(?:\.exe)?`;
// A redirection may follow the word with no blank (`bash<<<'…'`, `bash</dev/null -c '…'`, #1659 second read).
const SHELL_FED = new RegExp(String.raw`(?<=^|[\s;&|(\x60/])${SHELL_WORDS}(?=[\s;&|)\x60<>]|$)`, "gm");

/** sudo's short options that take a value in the next word or attached (`-u me`, `-ume`). */
const SUDO_VALUE_SHORT = "ughCDprtUT";
/** sudo's long options that take a value in the next word when none is attached with `=`. */
const SUDO_VALUE_LONG = new Set([
  "--user",
  "--group",
  "--chdir",
  "--chroot",
  "--host",
  "--prompt",
  "--role",
  "--type",
  "--other-user",
  "--close-from",
  "--command-timeout",
]);

/** An ANSI-C `$'…'` run, where `\'` does not close it (CodeRabbit on PR #1628). */
const ANSI_C = String.raw`\$'(?:[^'\\]|\\[\s\S])*'`;
/** A quoted run inside a command substitution, where a `(` or `)` is text, not structure. */
const SUBST_QUOTED = String.raw`${ANSI_C}|'[^']*'|"(?:[^"\\]|\\[\s\S])*"`;
/**
 * One character of a substitution's body, an escape or a quoted run: each
 * starts differently, so it has one parse. The escape comes first, so `\$'`
 * is a literal dollar and not an ANSI-C opener (CodeRabbit on PR #1628).
 */
const SUBST_ATOM = String.raw`\\[\s\S]|[^()'"$\\]|\$(?!')|${SUBST_QUOTED}`;
/**
 * A command substitution, `$( … )` (two levels of nesting) or a backtick one,
 * taken whole: its words are one word of the command that holds it. A quoted
 * `)` inside it is text (CodeRabbit on PR #1628: the raw view of
 * `$(bash -c 'a ) b')` once ended there). A character class never matches its
 * `$(` or backtick, so each has one parse.
 */
const SUBSTITUTION = String.raw`\$\((?:${SUBST_ATOM}|\((?:${SUBST_ATOM}|\((?:${SUBST_ATOM})*\))*\))*\)|\x60[^\x60]*\x60`;
/**
 * A command substitution as a {@link COMMAND_LEAD} token's value holds one,
 * one level of nesting deep: the lead sits in every {@link cmd} rule, so its
 * size is paid on every command each rule reads (#1646). The regex is only
 * the anchors' fast path: a value it cannot read (a deeper substitution, a
 * quote nested in one inside `"…"`) ends its token, and the program after it
 * is still found, since every program position comes from {@link leadStep},
 * which reads values with the one word reader ({@link pieceEnd}), and every
 * rule tests its shape there ({@link matchesAt}).
 */
const LEAD_ATOM = String.raw`[^()'"\\]|\\[\s\S]|'[^']*'|"(?:[^"\\]|\\[\s\S])*"`;
const LEAD_SUBSTITUTION = String.raw`\$\((?:${LEAD_ATOM}|\((?:${LEAD_ATOM})*\))*\)|\x60[^\x60]*\x60`;

/**
 * One piece of a word as the {@link COMMAND_LEAD} regex reads it, for a
 * token's value (#1646; {@link leadStep} reads every value whole, with {@link
 * pieceEnd}): a double-quoted run with its escapes, a single-quoted run, an
 * ANSI-C `$'…'` run, a command substitution, a `${…}` expansion, any other
 * `$`, an escape, or one plain character. A blank never is one, nor an
 * operator that ends the word (`;`, `&`, `|`, a paren, a backtick), so a
 * quoted value keeps its blanks and `;` (`X="a b;c" gh …`) and an expansion
 * its own words (`X=${Y:-a b} gh …`), where `=\S*` once ended the value at the
 * first blank. Each piece starts on a character no other piece starts on, so
 * a run of them has one parse, and the plain run is tried first: almost every
 * character of a value is plain, and every cmd() rule runs this at each
 * command position. With `angles` a `<` or `>` is plain, as in an
 * assignment's value (`X=a>b`); a redirection's target and an option's value
 * stop at one.
 */
const piece = (angles) =>
  String.raw`(?:[^\s"'\\$\x60;&|()${angles ? "" : "<>"}]|"(?:[^"\\]|\\[\s\S])*"|'[^']*'|${ANSI_C}|${LEAD_SUBSTITUTION}|\$\{[^}]*\}|\$(?![('{])|\\[\s\S])`;
const WORD_PIECE = piece(false);
const ANGLED_PIECE = piece(true);

/**
 * What a {@link SHELL_WORDS} word or a wrapper does with the words after it
 * ({@link commandOf}, #1634 review): `value`, its short options that take a
 * value — in the next word, or attached when not last in a cluster (`-u me`,
 * `-Eu me`, `-ume`); `long`, its long options that take one (`--user me`,
 * `--user=me`); `string`, the short option after which the first word that is
 * no option is the string it runs (`-c`, in a cluster too: `-lc`, `-eo
 * pipefail -c`), and `longString` its long forms (`--command`, `--command=…`);
 * `plus`, whether `+o` is an option as well; `startup`, its long options whose
 * value is a startup file the shell runs (`--rcfile`, `--init-file`, #1659);
 * `extra` and `longExtra`, an option whose value is a second string the
 * shell runs, read wherever it sits (fish's `-C`, `--init-command`; the
 * reader's `extras`). `read` replaces all of that for a
 * syntax of its own: PowerShell's parameters and cmd's switches. An option not
 * listed takes no value, and `--` ends the options. A value option always
 * takes its value, so `sudo -u gh pr merge 7` runs `pr` as the user `gh`, and
 * `bash -o pipefail -c '…'` reaches its string.
 */
const SH_OPTIONS = {
  value: "oO",
  long: ["--rcfile", "--init-file"],
  startup: ["--rcfile", "--init-file"],
  string: "c",
  positional: "s",
  plus: true,
};
const NO_OPTIONS = { value: "", long: [] };
/** PowerShell's parameters that take a value, with the shortest prefix pwsh takes for each. */
const PS_VALUE_PARAMS = [
  ["executionpolicy", 2],
  ["ep", 2],
  ["windowstyle", 1],
  ["inputformat", 3],
  ["if", 2],
  ["outputformat", 1],
  ["of", 2],
  ["configurationname", 6],
  ["configurationfile", 6],
  ["custompipename", 2],
  ["settingsfile", 2],
  ["psconsolefile", 2],
  ["version", 1],
  ["encodedarguments", 8],
  ["ea", 2],
  ["workingdirectory", 2],
  ["wd", 2],
];
/** Whether `p` spells PowerShell's parameter `full`: at least its first `min` letters. */
const spells = (p, full, min) => p.length >= min && full.startsWith(p);
/**
 * PowerShell's parameters, as `pwsh` and `powershell.exe` read them: any
 * unambiguous prefix, with `-`, `--` or `/`, a value attached with `:` or in
 * the next word. `-Command` (`-c`, `-CommandWithArgs`) makes the first word
 * after it the string; `-File` runs a file and `-EncodedCommand` a base64
 * string, neither of which the lexer can read, so nothing after them counts.
 * A bare `-` reads the command from stdin (#1659): pwsh's default parameter
 * is `-File` and powershell.exe's `-Command`, and either given `-` reads
 * stdin, so it is no word that starts a command line.
 */
const PS_OPTIONS = {
  read(w) {
    if (wordValue(w) === "-") return { stdinScript: true };
    // A value attached with `:`, or a quoted string glued to `-c` / `-Command`
    // (`pwsh -c"gh …"`): what pwsh makes of the latter is not certain, so it is
    // read as the string, erring to deny (#1634 second read).
    const m = /^(?:--?|\/)([A-Za-z?]+)(?::([\s\S]*)|(['"][\s\S]*))?$/.exec(w);
    if (!m) return null;
    const p = m[1].toLowerCase();
    const attached = m[2] ?? m[3];
    if (p === "c" || p === "cwa" || spells(p, "commandwithargs", 3))
      return attached === undefined ? { string: true } : { string: true, attached: w.length - attached.length };
    const glued = attached === undefined ? {} : { attached: w.length - attached.length };
    if (p === "e" || p === "ec" || spells(p, "encodedcommand", 2)) return { stop: true, encoded: true, ...glued };
    if (spells(p, "file", 1)) return { stop: true, file: true };
    // `-WorkingDirectory` (`-wd`) moves where the string runs: a value option the deck-host ask resolves.
    const dir = p === "wd" || spells(p, "workingdirectory", 2);
    return {
      value: attached === undefined && (dir || PS_VALUE_PARAMS.some(([full, min]) => spells(p, full, min))),
      dir,
      ...glued,
    };
  },
};
/**
 * cmd.exe's switches, `/x` or `/x:value`, and Git Bash's `//c` (which keeps
 * `/c` from becoming a path): `/c` and `/k` run what follows, glued to the
 * switch too (`cmd /c"gh …"`, `cmd /cgh …`), as `wrapperRuns` in
 * `script-runs.mjs` reads them.
 */
const CMD_OPTIONS = {
  read(w) {
    const m = /^\/\/?([A-Za-z?])(?::[\s\S]*|([\s\S]+))?$/.exec(w);
    if (!m) return null;
    if (!/^[ck]$/i.test(m[1])) return {};
    return m[2] === undefined ? { string: true } : { string: true, attached: w.length - m[2].length };
  },
};
const OPTION_SPECS = new Map([
  ...["bash", "sh", "zsh", "dash", "ksh"].map((name) => [name, SH_OPTIONS]),
  [
    "fish",
    {
      value: "dDo",
      long: ["--debug", "--debug-output", "--debug-stack-frames", "--profile", "--profile-startup"],
      string: "c",
      longString: ["--command"],
      attachedString: true,
      // `-C` / `--init-command` runs its string before the rest (#1659 second read).
      extra: "C",
      longExtra: ["--init-command"],
    },
  ],
  // `su [options] [-] [user [argument…]]`: the user is the first word that is no option, the string follows `-c`.
  [
    "su",
    {
      value: "sgG",
      long: ["--shell", "--group", "--supp-group"],
      string: "c",
      longString: ["--command", "--session-command"],
      attachedString: true,
      // util-linux su's `-c` is getopt's required argument: the next word, whatever it starts with.
      stringTakesNext: true,
    },
  ],
  ["sudo", { value: SUDO_VALUE_SHORT, long: [...SUDO_VALUE_LONG] }],
  ["watch", { value: "n", long: ["--interval"] }],
  [
    "parallel",
    {
      value: "adEIjLnNPsS",
      long: [
        "--arg-file",
        "--delimiter",
        "--eof",
        "--jobs",
        "--max-lines",
        "--max-args",
        "--max-procs",
        "--max-chars",
        "--sshlogin",
        "--sshloginfile",
        "--slf",
        "--colsep",
        "--delay",
        "--timeout",
        "--retries",
        "--results",
        "--joblog",
        "--env",
        "--wd",
        "--workdir",
        "--tmpdir",
        "--load",
        "--memfree",
        "--basefile",
        "--bf",
        "--halt",
        "--tagstring",
        "--rpl",
        "--return",
        "--transferfile",
        "--tf",
        "--block",
        "--block-size",
        "--header",
        "--recstart",
        "--recend",
        "--sshdelay",
        "--compress-program",
        "--decompress-program",
        "--termseq",
        "--limit",
        "--filter",
        "--semaphorename",
        "--id",
        "--semaphoretimeout",
        "--st",
        "--seqreplace",
        "--trim",
      ],
    },
  ],
  ["nice", { value: "n", long: ["--adjustment"] }],
  ["stdbuf", { value: "ioe", long: ["--input", "--output", "--error"] }],
  ["pwsh", PS_OPTIONS],
  ["powershell", PS_OPTIONS],
  ["cmd", CMD_OPTIONS],
]);

/** Every prefix of the long option `full` from `min` characters on (`--s` … `--split-string`): the ones its program takes. */
const prefixes = (full, min) => Array.from({ length: full.length - min + 1 }, (_, k) => full.slice(0, min + k));

/**
 * env's options, read by {@link envSplits} (#1819): `-u` / `--unset`, `-C` /
 * `--chdir` and `-a` / `--argv0` take a value, each long one in any prefix
 * env takes; `-S` / `--split-string` (any prefix from `--s`, alone, in a
 * cluster, attached or with `=`) hands env a string it splits into a command,
 * which the stopping rule refuses ({@link REFUSED}`.envSplit`). The program
 * ends the options, as getopt's `+` mode does: `env ls -S` sorts by size.
 */
const ENV_OPTIONS = {
  value: "uCa",
  long: [...prefixes("--unset", 3), ...prefixes("--chdir", 3), ...prefixes("--argv0", 3)],
  string: "S",
  longString: prefixes("--split-string", 3),
  attachedString: true,
  // getopt's required argument: `-S '-i …'` splits `-i …`.
  stringTakesNext: true,
  stopsAtProgram: true,
};

/**
 * The package runners' exec forms (#1819), each a spec {@link readCommand}
 * walks as it walks a shell's or a wrapper's, so the lexer and the deck-host
 * ask's readers in `script-runs.mjs` cannot disagree on which word is the
 * program or where a shell-mode string is (#1634's rule: one reader of
 * options). On top of {@link OPTION_SPECS}' fields a runner spec has
 * `runner`; `verbs`, its subcommands by name, each `{ spec, exec, more,
 * moves, shell }` — an `exec` verb's next word that is no option is the
 * program, a `script` spec's is a script name, a `more` verb (pnpm's
 * `recursive`) reads on under the same spec, and a `shell` verb's string is
 * the word after that many words that are no option (`npm explore <pkg> --
 * <command>`, `bun exec '<script>'`), run in a shell; `program`, set where
 * the first word that is no option is the program (npx, an exec verb's own
 * spec); `fallback`, set where any word that is not one of the runner's `own`
 * commands is run as a program (pnpm runs an unknown word as `pnpm exec`
 * would, when no script has that name: the lexer cannot read the manifest, so
 * a script name is a program word no rule matches); `moves` and `longMoves`,
 * the options that run the program in another directory or in several
 * packages, and `alwaysMoves`, a runner that runs it at the nearest package
 * root whatever its options (pnpm, yarn, bun; npm runs its exec where it was
 * typed): {@link fedStarts} marks what it runs `moves`, and a git command
 * there is `lost`; `stringIsProgram`, pnpm's `-c` / `--shell-mode`, a switch
 * whose string is the words its program word starts, where npm's `-c` /
 * `--call` takes the next word; and `switches` and `longSwitches`, the
 * options it knows take no value.
 *
 * npm and pnpm take an unambiguous abbreviation of a long option (nopt), so a
 * shell-string or moving option is matched by its prefixes from a few
 * characters on, over-approximating (`--ca` counts as `--call`). Which option
 * takes a value the table cannot know for every one: npx takes the next word
 * as the value of any option that is no known switch, npm and pnpm of any
 * non-Boolean key. So an option the table does not classify, followed by a
 * word that is no option, is read both ways ({@link runnerReadings}): as a
 * switch, the main reading every reader shares, and as taking that word.
 */
const PNPM_SWITCHES = new Set(
  (
    "silent stream parallel recursive workspace-root aggregate-output color reverse sort bail report-summary " +
    "include-workspace-root fail-if-no-match prod production dev offline prefer-offline ignore-scripts " +
    "frozen-lockfile use-stderr reporter-hide-prefix help version global if-present shell-emulator"
  ).split(" "),
);
const PNPM_VALUES = {
  value: "CF",
  long: [
    "--dir",
    "--filter",
    "--filter-prod",
    "--reporter",
    "--loglevel",
    "--workspace-concurrency",
    "--resume-from",
    "--test-pattern",
    "--changed-files-ignore-pattern",
  ],
  string: "c",
  longString: prefixes("--shell-mode", 5),
  stringIsProgram: true,
  moves: "CFrw",
  longMoves: [
    ...prefixes("--dir", 4),
    ...prefixes("--filter", 5),
    "--filter-prod",
    ...prefixes("--recursive", 5),
    ...prefixes("--workspace-root", 4),
  ],
  canonical: ["--dir", "--filter", "--filter-prod", "--recursive", "--workspace-root", "--shell-mode"],
  switches: "srwhvPDg",
  longSwitches: PNPM_SWITCHES,
  alwaysMoves: true,
};
const PNPM_EXEC = { ...PNPM_VALUES, runner: true, program: true };
const PNPM_DLX = { ...PNPM_EXEC, value: "CFp", long: [...PNPM_VALUES.long, "--package", "--allow-build"] };
const PNPM_RUN = { ...PNPM_VALUES, runner: true, script: true, string: undefined, longString: undefined };
/**
 * pnpm's own commands (`pnpm install gh` installs a package called gh): a
 * word among them is never the program a fallback runs. A word missing here
 * is read as a program no rule matches, unless it is `gh` or `git`.
 */
const PNPM_OWN = new Set(
  (
    "install i add remove rm uninstall un update up upgrade link ln unlink import rebuild rb prune fetch dedupe " +
    "patch patch-commit patch-remove outdated list ls ll la why audit licenses store root bin config c get set " +
    "setup env init publish pack deploy create self-update server doctor approve-builds ignored-builds test t tst " +
    "start stop restart help completion cat-file cat-index find-hash install-test it"
  ).split(" "),
);
const PNPM = {
  ...PNPM_VALUES,
  runner: true,
  fallback: true,
  own: PNPM_OWN,
  verbs: new Map([
    ["exec", { spec: PNPM_EXEC, exec: true }],
    ["dlx", { spec: PNPM_DLX, exec: true }],
    ["run", { spec: PNPM_RUN }],
    ["run-script", { spec: PNPM_RUN }],
    // `pnpm recursive <command>` is `pnpm -r <command>`: read on, in every package.
    ...["recursive", "multi", "m"].map((w) => [w, { more: true, moves: true }]),
  ]),
};
/**
 * npm's Boolean config keys (`@npmcli/config`'s definitions, npm 11.19.0),
 * the shorthands that expand to no value, and npx's own switches: the options
 * npm and npx take no value for.
 */
const NPM_SWITCHES = new Set(
  (
    "all allow-same-version audit bin-links browser bypass-2fa color commit-hooks dangerously-allow-all-scripts " +
    "description dev diff-ignore-all-space diff-name-only diff-no-prefix diff-text dry-run engine-strict " +
    "expect-results force foreground-scripts format-package-lock fund git-tag-version global global-style " +
    "if-present ignore-scripts include-staged include-workspace-root include-attestations init-private " +
    "install-links json legacy-bundling legacy-peer-deps link long offline omit-lockfile-registry-resolved " +
    "optional package-lock package-lock-only parseable allow-scripts-pending allow-scripts-pin prefer-dedupe " +
    "prefer-offline prefer-online production progress provenance read-only rebuild-bundle save save-bundle " +
    "save-dev save-exact save-optional save-peer save-prod packages-all shrinkwrap sign-git-commit sign-git-tag " +
    "strict-peer-deps strict-allow-scripts strict-ssl timing unicode update-notifier usage version versions " +
    "workspaces workspaces-update yes silent quiet verbose local no porcelain readonly iwr ws help desc " +
    "no-install"
  ).split(" "),
);
const NPM_VALUES = {
  // `-p` is npm's `--parseable`, a switch; npx alone makes it `--package` ({@link NPX}).
  value: "wCLm",
  long: [
    "--package",
    "--workspace",
    "--prefix",
    "--loglevel",
    "--cache",
    "--userconfig",
    "--registry",
    "--reg",
    "--location",
    "--message",
    "--shell",
    "--script-shell",
  ],
  string: "c",
  longString: prefixes("--call", 4),
  attachedString: true,
  // No `stringTakesNext`: npm's parser (nopt) leaves a word that looks like an
  // option, or `--`, unread after `--call`, which is then empty.
  moves: "Cw",
  longMoves: [...prefixes("--prefix", 5), ...prefixes("--workspace", 4), "--workspaces"],
  canonical: ["--prefix", "--workspace", "--workspaces", "--call"],
  switches: "afglSBDEOPHhvyqsdnp",
  // npm's parser takes a bare `true` / `false` after a switch as its value.
  boolValues: true,
  longSwitches: NPM_SWITCHES,
};
const NPM_EXEC = { ...NPM_VALUES, runner: true, program: true, envCall: true };
/**
 * npx: npm's exec, as `npm/bin/npx-cli.js` reads its words first. It makes
 * `-p` `--package`, takes a value for its removed options `-n`, `--npm` and
 * `--node-arg` (its `opts`), and knows its removed switches.
 */
const NPX = {
  ...NPM_EXEC,
  value: "pwCLmn",
  long: [...NPM_VALUES.long, "--npm", "--node-arg"],
  switches: "afglSBDEOPHhvyqsd",
  longSwitches: new Set([...NPM_SWITCHES, "always-spawn", "ignore-existing", "shell-auto-fallback"]),
  // npx's own first pass puts `--` before a bare `true`: it runs `true`.
  boolValues: false,
};
const NPM_RUN = { ...NPM_VALUES, runner: true, script: true, readsOn: true };
/** `npm explore <pkg> [--] <command>`: the words after the package are a script npm's shell runs, in its folder. */
const NPM_EXPLORE = { ...NPM_VALUES, runner: true };
const NPM = {
  ...NPM_VALUES,
  runner: true,
  // npm takes a unique prefix of a command (`deref` in `lib/utils/cmd-list.js`):
  // `exe` is exec, `explo` explore, `run-s` run-script; `expl`, which
  // `explain` shares, is read as explore too, erring to deny.
  verbs: new Map([
    ...["x", ...prefixes("exec", 3)].map((w) => [w, { spec: NPM_EXEC, exec: true }]),
    ...["run", "rum", "urn", ...prefixes("run-script", 4)].map((w) => [w, { spec: NPM_RUN }]),
    ...prefixes("explore", 4).map((w) => [w, { spec: NPM_EXPLORE, shell: 1, moves: true }]),
  ]),
  // npm reads `call` from `npm_config_call` in the environment (#1819 second read).
  envCall: true,
};
const CWD = {
  value: "",
  long: ["--cwd"],
  moves: "",
  longMoves: prefixes("--cwd", 4),
  canonical: ["--cwd"],
  switches: "",
  longSwitches: new Set(["silent", "bun", "quiet", "verbose", "help", "version"]),
  alwaysMoves: true,
};
const YARN_EXEC = { ...CWD, runner: true, program: true };
const YARN_DLX = { ...YARN_EXEC, value: "p", long: ["--cwd", "--package"] };
const YARN = {
  ...CWD,
  runner: true,
  verbs: new Map([
    ["exec", { spec: YARN_EXEC, exec: true }],
    ["dlx", { spec: YARN_DLX, exec: true }],
  ]),
};
const BUNX = { ...CWD, runner: true, program: true, value: "p", long: ["--cwd", "--package"] };
/** `bun exec '<script>'` runs its string in Bun Shell. */
const BUN_EXEC = { ...CWD, runner: true };
const BUN = {
  ...CWD,
  runner: true,
  verbs: new Map([
    ["x", { spec: BUNX, exec: true }],
    ["exec", { spec: BUN_EXEC, shell: 0 }],
  ]),
};
/**
 * corepack: its first word that is no option is the package manager it runs
 * (`corepack pnpm exec …`, `corepack pnpm@9.1.0 …`), read as that runner in
 * turn; its own commands run none (#1819 second read).
 */
const COREPACK = {
  value: "",
  long: [],
  switches: "hv",
  longSwitches: new Set(["help", "version"]),
  runner: true,
  fallback: true,
  own: new Set("enable disable install use up pack prepare hydrate cache help".split(" ")),
};
/** Each runner's spec by its plain name ({@link runnerSpec}): `pnpx` is `pnpm dlx`, `npx` is `npm exec` with npx's `-p`. */
const RUNNER_SPECS = new Map([
  ["pnpm", PNPM],
  ["pnpx", PNPM_DLX],
  ["npm", NPM],
  ["npx", NPX],
  ["yarn", YARN],
  ["bun", BUN],
  ["bunx", BUNX],
  ["corepack", COREPACK],
]);
/**
 * The runner a program word's plain name names, a version or tag after a `@`
 * stripped (`pnpm@9`, `npm@latest`, #1819 second read), or `undefined`.
 */
const runnerName = (name) => {
  const base = String(name).replace(/(?<=.)@[^@/]*$/, "");
  return RUNNER_SPECS.has(base) ? base : undefined;
};
/**
 * The spec of the package runner `name` ({@link RUNNER_SPECS}), by its plain
 * name — a path, a Windows extension (`.exe`, `.cmd`, `.ps1`, `.bat`) and a
 * trailing `@<version>` or `@<tag>` stripped (`runnerName`), any case — or
 * `undefined` for a word that is none. What the
 * deck-host ask's `pnpmRuns`, `npmRuns` and `binRuns` read a runner's words
 * with (#1819).
 */
export const runnerSpec = (name) =>
  RUNNER_SPECS.get(
    runnerName(
      String(name)
        .toLowerCase()
        .replace(/^.*[\\/]/, "")
        .replace(/\.(?:exe|cmd|ps1|bat)$/, ""),
    ),
  );
/**
 * The option spec of the shell word or wrapper `name` ({@link OPTION_SPECS}),
 * by its plain name — a path and a Windows extension stripped, any case — or
 * {@link NO_OPTIONS} for a word that takes none (`eval`, `trap`, `winpty`).
 * What `wrapperRuns` in `script-runs.mjs` reads a shell's words with (#1634).
 */
export const shellSpec = (name) =>
  OPTION_SPECS.get(
    String(name)
      .toLowerCase()
      .replace(/^.*[\\/]/, "")
      .replace(/\.exe$/, ""),
  ) ?? NO_OPTIONS;

/**
 * The wrappers whose own argument is the program they run and that are not
 * {@link SHELL_WORDS} words ({@link fedStarts}'s wrapper pass): `nice`,
 * `stdbuf` and `winpty` (Git Bash's console wrapper, with no valued option).
 * `sudo` is a shell word, read with them, and so are the package runners
 * ({@link RUNNER_SPECS}, #1819), read past their verbs.
 */
const WRAPPER_NAMES = new Set(["nice", "stdbuf", "winpty"]);
/** `find`'s `-exec` / `-execdir`: the word after either is the program it runs ({@link fedStarts}). */
const FIND_EXEC = /^-exec(?:dir)?$/;
/**
 * How many words past its program a shell word is read for a later string
 * option ({@link commandOf}): `bash file -c '…'` runs the file, but a value
 * option this table lacks would otherwise hide the string for good, and the
 * pre-hook errs to deny. Bounded, since every shell word of an element reads
 * from its own place, and unbounded that would be quadratic.
 */
const SCANNED_WORDS = 64;

/**
 * The full name of the runner option `name` abbreviates (#1819): itself where
 * it is one of `spec.canonical`, else the shortest that starts with it
 * (`--prefi` → `--prefix`, `--wor` → `--workspace`), or `undefined`.
 */
function canonicalOf(spec, name) {
  const all = spec.canonical ?? [];
  if (all.includes(name)) return name;
  return all.filter((f) => f.startsWith(name)).sort((x, y) => x.length - y.length)[0];
}

/**
 * What `w` is as an option of a command with `spec` ({@link commandOf}):
 * `null` for a word that is none; `{ end }` for `--`; `{ stop }` for one after
 * which nothing can be read; `{ value }` when it takes the next word; `{
 * string, attached }` when the string it runs follows (attached at that offset
 * of `w`, or as the first later word that is no option); `{}` for a plain
 * switch; `startup` with a startup-file option, its name (#1659), and the
 * offset of its value in `w` when attached (`--rcfile=…`); `moves` with a
 * package runner's option that runs its program elsewhere (`moves`,
 * `longMoves`, #1819). A short cluster is read letter by letter: a value letter not last
 * takes the rest of the word (`-ume`), last it takes the next word (`-Eu me`).
 */
function readOption(spec, w) {
  if (spec.read) return spec.read(w);
  if (w === "--") return { end: true };
  if (/^--[^\s=]/.test(w)) {
    const eq = w.indexOf("=");
    const name = eq < 0 ? w : w.slice(0, eq);
    // A package runner's option that runs the program elsewhere (#1819), and
    // the option an abbreviation names (`canonical`), for the readers that act on it.
    const moves = spec.longMoves?.includes(name) ? { moves: true } : {};
    const full = (spec.longMoves?.includes(name) || spec.longString?.includes(name)) && canonicalOf(spec, name);
    const canonical = full ? { canonical: full } : {};
    if (spec.longString?.includes(name))
      return eq < 0 ? { string: true, ...canonical } : { string: true, attached: eq + 1, ...canonical };
    if (spec.longExtra?.includes(name)) return { extra: true, extraAt: eq < 0 ? undefined : eq + 1 };
    const startup = spec.startup?.includes(name) ? { startup: name, startupAt: eq < 0 ? undefined : eq + 1 } : {};
    // An abbreviation of a valued option takes its value as the option does
    // (`--prefi packages/demo`), marked `abbreviated`: a second reading takes
    // it as a switch, in case the runner reads the prefix as another option.
    const valued = eq < 0 && spec.long.includes(full || name);
    const abbreviated = valued && !spec.long.includes(name) ? { abbreviated: true } : {};
    return { value: valued, ...startup, ...moves, ...canonical, ...abbreviated };
  }
  if (/^-[A-Za-z]/.test(w) || (spec.plus && /^\+[A-Za-z]/.test(w))) {
    let string = false;
    let positional = false;
    let moves = false;
    const marked = (o) => (moves ? { ...o, moves } : o);
    for (let k = 1; k < w.length; k++) {
      if (spec.moves?.includes(w[k])) moves = true;
      // getopt takes the rest of the word as the option's argument (`su -c'…'`,
      // `fish -c'…'`); bash reads `-cx` as the flags `c` and `x`.
      if (spec.string && w[k] === spec.string && spec.attachedString && k < w.length - 1)
        return marked({ string: true, attached: k + 1 });
      if (spec.extra && w[k] === spec.extra)
        return { string, positional, extra: true, extraAt: k < w.length - 1 ? k + 1 : undefined };
      if (spec.string && w[k] === spec.string) string = true;
      else if (spec.positional && w[k] === spec.positional) positional = true;
      else if (spec.value.includes(w[k])) return marked({ string, positional, value: k === w.length - 1 });
    }
    return marked({ string, positional });
  }
  return w.startsWith("-") ? {} : null;
}

/**
 * The `>` that makes the `|` after it part of bash's `>|`, the noclobber
 * override output redirection (`N>|` too), as a lookbehind's body (#1821): a
 * `>` no backslash escapes, an even run of backslashes before it (`\\>|` is
 * a backslash and `>|`), and that ends none of `>>`, `<>` and `&>`, which
 * bash reads before a `|` as an operator and a pipe (a syntax error,
 * measured), as it reads `>&|`. An escaped `<`, `>` or `&` before it ends no
 * such operator (`\>>|` is an argument `>` and `>|`, CodeRabbit on PR #1898),
 * unless an even run of backslashes leaves it live (`\\>>|`). Bash tokenizes
 * `>||` as `>|` and a pipe. A run of unescaped `&` before the `>` ends in
 * `&>` only when its length is odd: an even run is `&&` separators, so the
 * `>` starts a `>|` (`true &&>| f cmd` is `true && >| f cmd`, measured;
 * CodeRabbit on PR #1898), while `&&&>|` is `&&`, `&>` and a pipe, and bash's
 * `|&` before `&>|` reads as `&>` and a pipe, erring strict. Exact on raw and
 * masked text, which keeps each escape, and on the top-level and flat text,
 * which blank an escape whole, so a blanked `\>` before a `>` is no `>` there
 * either.
 */
const CLOBBER_GT = String.raw`(?:(?:^|[^\\<>&])|(?:^|[^\\])(?:\\\\)+|(?:^|[^\\])(?:\\\\)*\\[<>&]|(?:^|[^\\&]|(?:^|[^\\])(?:\\\\)+|(?:^|[^\\])(?:\\\\)*\\&)(?:&&)+)>`;
/** The `|` of a `>|` ({@link CLOBBER_GT}): a redirection's, never a pipe. */
export const CLOBBER_BAR = String.raw`(?<=${CLOBBER_GT})\|`;
/** A `|` that is no `>|`'s ({@link CLOBBER_BAR}): a pipe, or half of `||`. */
export const BAR = String.raw`(?<!${CLOBBER_GT})\|`;
const CLOBBER_BAR_AT = new RegExp(CLOBBER_BAR, "y");
/** Whether the character at `i` of `t` is the `|` of a `>|` ({@link CLOBBER_BAR}, #1821). */
/**
 * Whether the `&` at `i` of `t` closes an even run of unescaped `&`, so is
 * the second of `&&` (#1821): bash tokenizes `&&` first, so a `>` after it
 * starts an operator of its own (`true &&>| f cmd` is `true && >| f cmd`),
 * never `&>` ({@link CLOBBER_GT}, `programPositions`).
 */
function closesAndAnd(t, i) {
  let n = 0;
  while (i - n >= 0 && t[i - n] === "&") n++;
  if (n > 0 && escapedAt(t, i - n + 1)) n--;
  return n > 0 && n % 2 === 0;
}

export function clobberBar(t, i) {
  if (t[i] !== "|") return false;
  CLOBBER_BAR_AT.lastIndex = i;
  return CLOBBER_BAR_AT.test(t);
}

/**
 * `text` with the `>` of every `>|` ({@link clobberBar}) blanked, at the same
 * length, so each of their `|` reads as a pipe, as it did before #1821: the
 * reading of a shell that has no `>|`. cmd.exe and PowerShell escape a `>`
 * with `^` and a backtick, which this lexer does not read as escapes, and
 * the `|` after the escaped `>` is a pipe there (measured in pwsh); in fish
 * `N>|` pipes that descriptor. Since every reader here, the rules' shapes
 * included, reads `>|` as one operator, a command such a shell may read is
 * judged once more in this reading and the stricter verdict stands
 * ({@link readByNonPosixShell}, `checkBash`): blanking a `|` as one shell
 * reads it can hide a command another shell runs, either way round.
 */
export function pipeReading(text) {
  let out;
  for (let i = text.indexOf("|"); i >= 0; i = text.indexOf("|", i + 1))
    if (clobberBar(text, i)) (out ??= text.split(""))[i - 1] = " ";
  return out ? out.join("") : text;
}

/**
 * A program word some shell other than a POSIX one may read text for
 * (#1821): cmd.exe and PowerShell (no `>|`), fish (`N>|` is a pipe there),
 * and `su` and `parallel`, which run whatever shell the target user's or the
 * environment's `$SHELL` names. bash, sh, zsh, dash and ksh read `>|` as one
 * operator, and so do `watch` (`sh -c`), `trap` (the typing shell),
 * `xargs sh -c` and `find -exec sh -c`.
 */
const NON_POSIX_WORD = /(?<![\w.-])(?:cmd|pwsh|powershell|fish|su|parallel)(?:\.exe)?(?![\w-])/i;

/**
 * Whether `command`, read as bash, holds a `>|` that a shell other than a
 * POSIX one may read ({@link pipeReading}): it holds a `>|`, and names such a
 * shell ({@link NON_POSIX_WORD}) in its raw text or, spelled any way
 * (`p"w"sh`, `C:/…/pwsh.exe`), as a program word the view rewrites to its
 * plain name. A mention counts too: erring to the second reading costs a
 * false deny on a mixed command at worst. Text typed to PowerShell is read
 * so whatever it names (`checkBash`).
 */
export function readByNonPosixShell(command) {
  if (pipeReading(command) === command) return false;
  return NON_POSIX_WORD.test(command) || NON_POSIX_WORD.test(view(command).text);
}

/** The program names of {@link NON_POSIX_WORD}, as a string's kind names its shell (`via`). */
const NON_POSIX_SHELLS = new Set(["cmd", "pwsh", "powershell", "fish", "su", "parallel"]);

/**
 * Whether the text at `index` of `command` sits in a string the typed command
 * hands to a shell with no `>|` ({@link NON_POSIX_WORD}), as `cmd /c "…"` or
 * `pwsh -Command '…'` (#1821): a reader that finds a command there, where the
 * mask is set aside over the string, reads its arguments in the
 * {@link pipeReading}. Anywhere else the text is the typed shell's.
 */
export const inNonPosixString = (command, index) => NON_POSIX_SHELLS.has(stringShell(command, index));

/**
 * The shell the typed command hands the string holding `index` of `command`
 * to, by its plain name (`bash`, `cmd`, `pwsh` …: the string's kind, `via`),
 * or `undefined` outside such a string (#1821).
 */
export function stringShell(command, index) {
  const bounds = stringBounds(command, index);
  return bounds === undefined ? undefined : view(command).quoteKinds.get(bounds[0])?.via;
}

/**
 * One word of a command from where it is tried, sticky, past blanks: quotes and
 * escapes kept whole, ending at an operator character ({@link commandOf}) — a
 * redirect's own `&` (`<&3`, `2>&1`, `&>log`) and the `|` of `>|` (#1821) are
 * part of its word, not a background job's or a pipe's. {@link
 * commandWordEnd} carries a word on through a substitution, which this stops
 * at.
 */
const WORD_PIECES = String.raw`(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]|[<>]&|&>|${CLOBBER_BAR}|[^\s"'\\;&|()\x60])+`;
const COMMAND_WORD = new RegExp(String.raw`[ \t]*(${WORD_PIECES})`, "y");
/** The rest of a word from where it is tried, sticky, no blanks first ({@link commandWordEnd}). */
const WORD_REST = new RegExp(WORD_PIECES, "y");
/** A redirection word ({@link commandOf}); {@link BARE_REDIRECTION} is one whose target is the next word. */
const REDIRECTION = /^\d*(?:[<>]|&>)/;
const BARE_REDIRECTION = /^\d*(?:[<>]{1,3}-?|[<>]&|&>>?|>\|)$/;
/** A redirection word's operator, its descriptor included, ahead of its glued target ({@link readCommand}; `issueCreateRepos` in `rules-post.mjs`). */
export const REDIRECT_OPERATOR = /^\d*(?:<<<|<<-?|[<>]&|&>>?|>>|>\||<>|<|>)/;
/** A process substitution, `<(…)` or `>(…)`: a word naming a stream, never a redirection (#1659). */
const PROCESS_SUBSTITUTION = /^[<>]\(/;

/**
 * Where the command word that starts at `i` of `text` ends, past blanks
 * before it, as `{ start, end }`, or `undefined` where none starts (#1659):
 * the {@link COMMAND_WORD} pieces, and a command substitution (`$( … )`, a
 * backtick one) or a process substitution (`<( … )`, `>( … )`) taken whole
 * wherever it sits in the word, so a word such as `$(x)` or `<(x)` no longer
 * ends the reading of a command at its paren: `bash --rcfile $(x) -c '…'`
 * reaches its string. A `#` that starts a word comments out the rest of its
 * line, so no word starts there (a judge on PR #1798): read as one, it made
 * `echo hi | bash #c` a shell running a file named `#c`. A `#` inside a word
 * (`a#b`) or escaped (`\#`) is text.
 */
function commandWordEnd(text, i) {
  while (text[i] === " " || text[i] === "\t") i++;
  const start = i;
  if (text[i] === "#" && (i === 0 || /[\s;&|()]/.test(text[i - 1]))) return undefined;
  for (;;) {
    WORD_REST.lastIndex = i;
    if (WORD_REST.exec(text)) i = WORD_REST.lastIndex;
    if (text[i] === "\x60") i = tickEnd(text, i);
    else if (text[i] === "(" && i > start && /[$<>]/.test(text[i - 1]) && !escapedAt(text, i - 1))
      i = closeAt(text, i + 1, "(");
    else break;
  }
  return i > start ? { start, end: i } : undefined;
}

/**
 * Where the words of the command from `from` of `text` end, no further than
 * `limit` ({@link commandWordEnd}, the reader `commandOf` walks): at its end,
 * or at a `#` that starts a word, the comment it does not run (#1821, the
 * bare `exec` reset). A `#` inside a word (`/dev/null#x`) is text.
 */
function wordsEnd(text, from, limit) {
  let i = from;
  for (let w; (w = commandWordEnd(text, i)) && w.end <= limit;) i = w.end;
  return i;
}

/** Whether the character at `i` of `t` is escaped: an odd run of backslashes before it. */
function escapedAt(t, i) {
  let n = 0;
  for (let k = i - 1; k >= 0 && t[k] === "\\"; k--) n++;
  return n % 2 === 1;
}

/** Whether a word expands or globs where bash reads it, so its text is not known ({@link decodeWord}, #1659). */
const expands = (w) => decodeWord(w).some((x) => x.live);

/** A word's text as bash reads it, quotes removed and escapes applied, an expansion one `$` ({@link decodeWord}). */
const wordValue = (w) =>
  decodeWord(w)
    .map((x) => x.c)
    .join("");

/**
 * The stream a word names that a shell could read its script from (#1659),
 * or `undefined` for any other word — a file, which the hook does not read:
 * `"substitution"` for a process substitution (`<(…)`, `>(…)`), `"stdin"` for
 * stdin by its path (`/dev/stdin`, `/dev/fd/0`, `/proc/<pid>/fd/0`, the path
 * read with its `.`, `..` and doubled separators resolved), `"descriptor"`
 * for any other descriptor by its path (`/dev/fd/3`, `/proc/self/fd/$FD`).
 */
function streamOf(word) {
  if (PROCESS_SUBSTITUTION.test(word)) return "substitution";
  return pathStream(wordValue(word));
}

/** The stream the path `p`, already decoded, names ({@link streamOf}), or `undefined`. */
function pathStream(p) {
  if (!p.startsWith("/")) return undefined;
  const parts = [];
  for (const s of p.split("/"))
    if (s === "..") parts.pop();
    else if (s && s !== ".") parts.push(s);
  const resolved = `/${parts.join("/")}`;
  if (resolved === "/dev/stdin") return "stdin";
  const fd = /^\/(?:dev|proc\/[^/]+)\/fd\/(.+)$/.exec(resolved);
  if (!fd) return undefined;
  return fd[1] === "0" ? "stdin" : "descriptor";
}

/**
 * Whether a redirection target is `/dev/null` written literally, quoted or
 * not but never through an expansion: the one file an `exec <` is sure to
 * open, so the one that surely resets stdin (`stdinAround` in {@link
 * fedStarts}, CodeRabbit CLI on #1659).
 */
const isDevNull = (target) => {
  if (target === undefined) return false;
  const chars = decodeWord(target);
  return !chars.some((x) => x.live) && chars.map((x) => x.c).join("") === "/dev/null";
};

/**
 * Where a redirection's `target` word ends when another redirection is glued
 * to it (`':'</dev/null`, `/dev/null<<<'…'`; {@link readCommand}, PR #1798
 * review): at its first `<` or `>` outside quotes, an escape, a command
 * substitution and a process substitution, which stay whole; `-1` for one
 * that runs to its end.
 */
function targetEnd(target) {
  for (let i = 0; i < target.length;) {
    const c = target[i];
    if ((c === "<" || c === ">") && target[i + 1] === "(") i = closeAt(target, i + 2, "(");
    else if (c === "<" || c === ">") {
      if (i > 0) return i;
      i++;
    } else {
      const e = pieceEnd(target, i);
      i = e < 0 ? target.length : Math.max(e, i + 1);
    }
  }
  return -1;
}

/**
 * A shell's stdin once the input redirection `op` with its `target` word is
 * read, where it was `previous` ({@link readCommand}, #1659): a here-string or
 * a heredoc by its operator; for `<&`, `previous` for descriptor 0, `"other"`
 * for a closed one (`<&-`) and `"descriptor"` for any other; for `<` and `<>`
 * the stream the target names ({@link streamOf}) — `previous` for stdin itself
 * (`< /dev/stdin` re-opens what stdin already is) — or `"other"` for a file.
 * A target that cannot be read leaves `previous`.
 */
function stdinFrom(op, target, previous) {
  if (op === "<<<") return "hereString";
  if (op.startsWith("<<")) return "heredoc";
  if (target === undefined) return previous;
  if (op === "<&") {
    const fd = wordValue(target);
    return fd === "0" ? previous : fd === "-" ? "other" : "descriptor";
  }
  const stream = streamOf(target);
  return stream === "stdin" ? previous : (stream ?? "other");
}

/**
 * What the command whose program word ends at `from` in `text` runs, read
 * forward over its own words up to `limit` as `spec` says ({@link
 * OPTION_SPECS}): `program`, where its first word that is no option starts —
 * the program a wrapper runs, a shell's script file, su's user — and
 * `string`, where the string its string option names starts (`bash -c '…'`,
 * `pwsh -Command "…"`, `cmd //c "…"`, `su - me -c '…'`). A value option takes
 * its value, a redirection its target, `--` ends the options; past the
 * program the words are still read for a string option, {@link
 * SCANNED_WORDS} at most, so an option the spec does not know costs at worst
 * a false program, never a missed string. Reading stops at a `;`, `&`, `|`,
 * paren, backtick or newline, as the command does.
 */
/**
 * The words a shell word or a wrapper runs, read as it reads them ({@link
 * readCommand}): `next` hands over one word at a time, quotes and escapes
 * kept, and nothing more is read than the walk needs. `program`, `string`,
 * `switch` and `dirs` are indices into the words handed over, `offset` the
 * character of the string word where an attached string starts (`cmd /c"…"`,
 * `su -c'…'`), `attached` whether it is one, `stop` the word after which
 * nothing can be read (pwsh's `-File`, `-EncodedCommand`), and `stdin` where
 * a shell with no string and no file would read its script: `"pipe"`,
 * `"hereString"`, `"heredoc"`, `"descriptor"` (`<&3`, `< /dev/fd/3`),
 * `"substitution"` (`< <(…)`), or `"other"` for a file — the last input
 * redirection wins (`< /dev/stdin` changes nothing, {@link stdinFrom}), an
 * output redirection changes nothing. `script` is the stream the script file
 * names ({@link streamOf}: `bash /dev/stdin`, `bash <(…)`), or `"stdin"` for
 * PowerShell's bare `-` or `-File -`, at the word `dash`, and `startup` the
 * first startup file that names a stream, as `{ option, stream }` (`bash
 * --rcfile <(…)`), each read past the script for the redirections that set
 * its stdin (#1659); `dangling` is set for a string switch with no string
 * after it, which what runs the shell supplies (`xargs bash -c`). A value
 * option takes its value, a redirection its target, `--` ends
 * the options, a positional switch (bash's `-s`) makes the later plain words
 * arguments rather than a script file, and past the program the words are
 * still read for a string option, {@link SCANNED_WORDS} at most, so an option
 * the spec does not know costs at worst a false program, never a missed string.
 *
 * A spec with `stopsAtProgram` (env's, {@link ENV_OPTIONS}) ends the reading
 * at its program: what follows is the program's.
 *
 * A package runner's spec (`runner`, {@link RUNNER_SPECS}, #1819) is read
 * through its verbs: its options, then a verb that switches to the verb's
 * own spec, then the program, where the reading ends. Each word is read as
 * bash hands it over (decoded), its redirections only as written, so a quoted
 * `"-c"` is the option and a quoted `">x"` no redirect. A spec with
 * `boolValues` (npm's; not npx's first pass) takes a bare `true` or `false`
 * after a switch as that switch's value, as npm's parser does. It adds `options`,
 * each option read as `{ index, value, name }` (the word index of its value,
 * if it takes one in the next word; the full name an abbreviated long option
 * stands for, `--prefi` → `--prefix`); `verb` and `verbs`, the last verb and all of
 * them (`recursive exec`); `execs`, set once it runs a program or a
 * shell-mode string at all (an exec verb, npx, pnpm's fallback); `moves`,
 * set by an option or verb that runs the program elsewhere, or by a runner
 * that runs it at a package root (`alwaysMoves`); `program`;
 * `scriptName`, a script verb's script; `own`, a word the runner runs as
 * its own command (`pnpm install`, `npm test`); `string` with `switch`
 * and `offset`, its shell-mode string — npm's `-c` / `--call` value
 * wherever it stands, pnpm's `-c` / `--shell-mode` at the program word, a
 * `shell` verb's (`npm explore`, `bun exec`) after its words, `switch`
 * then the verb; and `unclassified`, the index of each option the spec
 * does not classify, read as a switch; `abbreviated`, each abbreviation of a
 * valued option, read as taking its value. `forced`, a map from such an index
 * to whether it takes the next word as its value, reads it the other way
 * ({@link runnerReadings}).
 *
 * The one reader of a shell's, a wrapper's and a package runner's options
 * (#1634, CodeRabbit CLI round 4, #1819): the lexer's {@link commandOf} and
 * the deck-host ask's `wrapperRuns`, `pnpmRuns`, `npmRuns` and `binRuns`
 * in `script-runs.mjs` all walk through it, so they cannot disagree on which
 * word is the string or the program.
 */
export function readCommand(spec, next, forced = undefined) {
  const out = {
    program: undefined,
    string: undefined,
    offset: 0,
    attached: false,
    switch: undefined,
    stdin: "pipe",
    script: undefined,
    dash: undefined,
    dirs: [],
    extras: [],
    stop: undefined,
  };
  // A package runner's own reading (#1819): its options (`options`, each `{
  // index, value }`), whether one moves where it runs, its verb and what the
  // runner runs (`execs`).
  if (spec.runner)
    Object.assign(out, {
      options: [],
      moves: Boolean(spec.alwaysMoves),
      execs: Boolean(spec.program),
      verb: undefined,
      verbs: [],
      unclassified: [],
      abbreviated: [],
    });
  // A `shell` verb's words before its string (`npm explore <pkg> -- …`), once one is read.
  let shellAfter;
  const scansOn = Boolean(spec.string || spec.longString || spec.read);
  let options = true;
  let stringNext = false;
  let stringSwitch;
  let positional = false;
  // Past the script, only the redirections are read: where its stdin comes from (#1659).
  let tail = false;
  let scanned = 0;
  let k = -1;
  // What is left of a word once a redirection target glued to another
  // redirection is cut off it (`<<<':'</dev/null`), read before the next word
  // and counted as part of the word it came from (PR #1798 review).
  const rest = [];
  const take = () => {
    if (rest.length) return rest.shift();
    const w = next();
    if (w !== undefined) k++;
    return w;
  };
  // An option's operand or a required string, past every redirection between:
  // bash removes those first, so `-p >log x` hands over `x` (PR #1853). Each
  // redirection keeps its effect on stdin.
  const takeOperand = () => {
    for (let w = take(); w !== undefined; w = take()) {
      w = unglued(w, rest);
      const redirect = readRedirection(w, take, rest);
      if (!redirect) return w;
      const { input, target } = redirect;
      if (input) Object.assign(out, { stdin: stdinFrom(input[1], target, out.stdin), stdinTarget: target });
      if (target === undefined) return undefined;
    }
    return undefined;
  };
  for (let w = take(); w !== undefined; w = take()) {
    w = unglued(w, rest);
    const redirect = readRedirection(w, take, rest);
    if (redirect) {
      const { input, target } = redirect;
      if (input) Object.assign(out, { stdin: stdinFrom(input[1], target, out.stdin), stdinTarget: target });
      if (target === undefined) break;
      continue;
    }
    // A second string the shell runs (fish's `-C`), read wherever it sits,
    // past the first string too (#1659 second read).
    if (options && (spec.extra || spec.longExtra)) {
      const x = readOption(spec, w);
      if (x?.extra) {
        if (x.extraAt !== undefined) out.extras.push({ index: k, offset: x.extraAt });
        else if (takeOperand() !== undefined) out.extras.push({ index: k, offset: 0 });
        else break;
        continue;
      }
    }
    if (tail) {
      if (++scanned > SCANNED_WORDS) break;
      continue;
    }
    // A runner's word as bash hands it over, so a quoted `"-c"` is its option
    // (#1819): its redirections are read off the raw word above, so a quoted
    // `">report"` is the script it names.
    const ow = spec.runner ? wordValue(w) : w;
    const o = options ? readOption(spec, ow) : null;
    // PowerShell's bare `-`, alone or as `-Command`'s string: the command is read from stdin.
    if (o?.stdinScript) {
      Object.assign(out, { script: "stdin", dash: k });
      tail = true;
      continue;
    }
    if (o?.stop) {
      out.stop = { index: k, ...o };
      // `-File -` reads the command from stdin too.
      if (!o.file) break;
      const file = takeOperand();
      if (file === undefined || wordValue(file) !== "-") break;
      Object.assign(out, { script: "stdin", dash: k });
      tail = true;
      continue;
    }
    if (o?.end) {
      options = false;
      continue;
    }
    if (o) {
      if (o.positional) positional = true;
      if (o.moves) out.moves = true;
      const at = k;
      if (o.dir)
        out.dirs.push(o.attached === undefined ? { index: k + 1, offset: 0 } : { index: k, offset: o.attached });
      if (o.string && o.attached !== undefined) {
        Object.assign(out, { string: k, offset: o.attached, attached: true, switch: k });
        // A runner reads on to its verb: whether it runs the string at all.
        if (spec.runner) out.options.push({ index: k, ...(o.canonical ? { name: o.canonical } : {}) });
        else tail = true;
        continue;
      }
      // A string option with a required argument (`stringTakesNext`: env's
      // `-S`, npm's `--call`, su's `-c`) takes the next word whatever it
      // starts with (`env -S '-i …'`, CodeRabbit CLI on e1eca7fed); a shell's
      // `-c` string is its first word that is no option.
      if (o.string && spec.stringTakesNext) {
        const string = takeOperand();
        if (string === undefined) {
          out.dangling = true;
          break;
        }
        Object.assign(out, { string: k, switch: at, offset: 0, attached: false });
        if (spec.runner) out.options.push({ index: at, ...(o.canonical ? { name: o.canonical } : {}) });
        else tail = true;
        continue;
      }
      if (o.string) {
        stringNext = true;
        stringSwitch = k;
      }
      // A runner's option the table does not classify: a switch here, and
      // valued in the reading that forces it (#1819 review).
      const valued = forced?.has(at) ? forced.get(at) : Boolean(o.value);
      if (spec.runner && o.abbreviated) out.abbreviated.push(at);
      // npm's parser (nopt) takes a bare `true` or `false` after a switch, a
      // `--no-` one or one it does not know as its value (`boolValues`):
      // `npm --yes false exec gh …` runs gh (CodeRabbit CLI round 3 on #1819).
      let boolValue;
      if (spec.boolValues && !valued && !o.string && o.attached === undefined && !ow.includes("=")) {
        const after = takeOperand();
        if (after !== undefined && /^(?:true|false)$/.test(wordValue(after))) boolValue = k;
        else if (after !== undefined) rest.unshift(after);
      }
      if (spec.runner && !valued && boolValue === undefined && unclassified(spec, ow, o)) out.unclassified.push(at);
      // A startup file's value, in the next word or attached: the first stream one names.
      const value = valued ? takeOperand() : o.startupAt === undefined ? undefined : w.slice(o.startupAt);
      if (valued && value === undefined) break;
      if (spec.runner)
        out.options.push({
          index: at,
          ...(valued ? { value: k } : {}),
          ...(boolValue !== undefined ? { value: boolValue } : {}),
          ...(o.canonical ? { name: o.canonical } : {}),
        });
      // Before the script word only: one after it is the script's argument
      // (`bash x.sh --rcfile /dev/stdin`, CLI check of be3d79a4b).
      if (o.startup && value !== undefined && !out.startup && out.program === undefined) {
        const stream = streamOf(value);
        if (stream) out.startup = { option: o.startup, stream };
        else if (expands(value)) out.startupExpands = true;
      }
      continue;
    }
    if (stringNext && !spec.stringIsProgram) {
      Object.assign(out, { string: k, switch: stringSwitch, offset: 0, attached: false });
      // A runner's string is its option's value: it reads on to its verb.
      if (spec.runner) {
        stringNext = false;
        continue;
      }
      // Past the string, its stdin still matters to a script word in it (#1659 second read).
      tail = true;
      continue;
    }
    if (spec.runner) {
      const verb = spec.verbs?.get(wordValue(w));
      if (verb && out.scriptName === undefined && shellAfter === undefined) {
        out.verb = k;
        out.verbs.push(k);
        if (verb.moves || verb.spec?.alwaysMoves) out.moves = true;
        if (verb.more) continue;
        spec = verb.spec;
        if (verb.exec) out.execs = true;
        if (verb.shell !== undefined) shellAfter = verb.shell;
        continue;
      }
      // A `shell` verb's string, past the words ahead of it, run in a shell.
      if (shellAfter !== undefined) {
        if (shellAfter-- > 0) continue;
        Object.assign(out, { string: k, switch: out.verb, execs: true });
        break;
      }
      // A script verb's script, or one of the runner's own commands: no program.
      // npm reads its options past the script's name too, up to `--`.
      if (spec.script) {
        if (out.scriptName === undefined) out.scriptName = k;
        if (spec.readsOn && options) continue;
        break;
      }
      if (!spec.program && (!spec.fallback || spec.own?.has(wordValue(w)))) {
        out.own = k;
        break;
      }
      Object.assign(out, { program: k, execs: true });
      // pnpm's shell mode runs the words its program word starts.
      if (stringNext) Object.assign(out, { string: k, switch: stringSwitch, offset: 0, attached: false });
      break;
    }
    if (!positional && out.program === undefined)
      Object.assign(out, { program: k, script: streamOf(w), scriptExpands: expands(w) });
    if (spec.stopsAtProgram && out.program !== undefined) break;
    if (!scansOn) tail = true;
    else if (++scanned > SCANNED_WORDS) break;
  }
  // A string switch with no string after it: what runs it supplies one (`xargs bash -c`, #1659).
  if (stringNext && out.string === undefined) out.dangling = true;
  return out;
}

/**
 * Whether the option word `w`, read by `spec` (a package runner's) as `o`, is
 * one the spec does not classify (#1819 review): no value, string or attached
 * value, and not among its known switches (`switches`, `longSwitches`, a long
 * one also as `--no-<name>`). npx takes the next word as the value of every
 * option that is no known switch, npm and pnpm of every non-Boolean key, so
 * such an option is read both ways ({@link runnerReadings}).
 */
function unclassified(spec, w, o) {
  if (o.value || o.string || o.attached !== undefined) return false;
  if (w.startsWith("--")) {
    if (w.includes("=")) return false;
    const name = w.slice(2);
    return !spec.long.includes(w) && !spec.longSwitches?.has(name) && !spec.longSwitches?.has(name.replace(/^no-/, ""));
  }
  if (!/^-[A-Za-z]/.test(w)) return false;
  for (const c of w.slice(1)) {
    if (spec.value.includes(c) || c === spec.string) return false;
    if (!spec.switches?.includes(c)) return true;
  }
  return false;
}

/** How many readings past the main one {@link runnerReadings} makes, each forcing one more option's value. */
const RUNNER_READINGS = 4;

/**
 * Every reading of a package runner's `words` that `spec` gives (#1819
 * review): the main one, where each option the table does not classify is a
 * switch ({@link unclassified}) — the one the deck-host readers and the verbs
 * follow, where an abbreviation of a valued option takes its value — then one
 * reading those abbreviations as switches, if any, and up to {@link
 * RUNNER_READINGS} more, each forcing the next
 * such option that a word which is no option follows to take that word as its
 * value, on top of those forced before. Placing the program wrongly either way
 * would hide the real one (`npx --tag x gh …` runs `gh` where `--tag` takes
 * `x`, and `x` where it is a switch), so the lexer reads them all. Where one
 * more such option is left once the readings run out, its word index is the
 * array's `unread`, and the command is refused ({@link REFUSED}`.runnerOptions`).
 */
export function runnerReadings(spec, words) {
  const read = (forced) => {
    let i = 0;
    return readCommand(spec, () => words[i++], forced);
  };
  const main = read();
  const readings = [main];
  // An abbreviation the main reading gave a value, read as a switch once.
  if (main.abbreviated.length) readings.push(read(new Map(main.abbreviated.map((k) => [k, false]))));
  const forced = new Map();
  let last = main;
  const next = () =>
    last.unclassified.find(
      (k) => !forced.has(k) && words[k + 1] !== undefined && !wordValue(words[k + 1]).startsWith("-"),
    );
  for (let n = 0; n < RUNNER_READINGS; n++) {
    const takes = next();
    if (takes === undefined) return readings;
    forced.set(takes, true);
    last = read(new Map(forced));
    readings.push(last);
  }
  // One more option may take a value: the readings ran out (#1819 second read).
  readings.unread = next();
  return readings;
}

/**
 * {@link runnerReadings} over the text of a command whose runner word ends at
 * `from`, its words read up to `limit` as {@link commandOf} reads them, each
 * reading with text positions: `program`, `string`, `switchAt`, `execs` and
 * `moves`; `unread`, the option word left when the readings ran out, or the
 * first word past {@link SCANNED_WORDS} when a reading reached it with no
 * program found, which the caller refuses as it refuses the former: a scan
 * cap never lets a program through unread.
 */
function runnerOf(spec, text, from, limit) {
  const ats = [];
  const words = [];
  let i = from;
  for (let w; words.length < SCANNED_WORDS && (w = commandWordEnd(text, i)) && w.end <= limit; i = w.end) {
    ats.push(w.start);
    words.push(text.slice(w.start, w.end));
  }
  // A word past the cap, which no reading reads (CodeRabbit CLI round 4 on #1819).
  const past = commandWordEnd(text, i);
  const beyond =
    words.length === SCANNED_WORDS && past && past.end <= limit ? text.slice(past.start, past.end) : undefined;
  const at = (k, offset = 0) => (k === undefined ? undefined : ats[k] + offset);
  const readings = runnerReadings(spec, words);
  const out = readings.map((r) => ({
    program: at(r.program),
    string: at(r.string, r.offset),
    switchAt: at(r.switch),
    execs: Boolean(r.execs),
    moves: Boolean(r.moves),
  }));
  out.unread = readings.unread === undefined ? undefined : words[readings.unread];
  // Words left past the cap where a reading found no program, script, own
  // command or string it runs: the program may be among them, so it is unread.
  // A string recorded before the verb that would run it (`npm --call '…' …`)
  // finishes nothing (PR #1853).
  const open = (r) =>
    r.program === undefined &&
    r.own === undefined &&
    r.scriptName === undefined &&
    (r.string === undefined || !r.execs);
  if (beyond !== undefined && readings.some(open)) out.unread ??= beyond;
  return out;
}

/**
 * The word `w` less a redirection glued after its start, which goes back on
 * `rest` to be read as a redirection of its own (`exec>log` is `exec` and
 * `>log`, as bash reads it; CodeRabbit CLI on e1eca7fed): cut at its first
 * unquoted operator, `&>` included, the boundary {@link targetEnd} keeps. A
 * word that is itself a redirection, and a quoted operator, are left whole.
 */
function unglued(w, rest) {
  if (INPUT_REDIRECT.test(w) || REDIRECTION.test(w)) return w;
  let end = targetEnd(w);
  if (end <= 0) return w;
  if (w[end - 1] === "&" && !escapedAt(w, end - 1)) end--;
  if (end <= 0) return w;
  rest.unshift(w.slice(end));
  return w.slice(0, end);
}

/**
 * The redirection the word `w` is, read with its target (#1659, PR #1853),
 * or `undefined` for a word that is none: `{ input, target }`, `input` the
 * match of an input redirection's operator and `target` its word — the next
 * one `take()` hands over for a bare operator, else the rest of `w`, cut at
 * the next unquoted operator, which goes back on `rest` to be read as a
 * redirection of its own (`>a>b`, `':'</dev/null`). The one reader of
 * redirections: {@link readCommand} and {@link handedWords} both walk through it.
 */
function readRedirection(w, take, rest) {
  const input = INPUT_REDIRECT.exec(w);
  if (!input && !(REDIRECTION.test(w) && !PROCESS_SUBSTITUTION.test(w))) return undefined;
  const bare = input ? input[0].length === w.length : BARE_REDIRECTION.test(w);
  let target = bare ? take() : w.slice((input ?? REDIRECT_OPERATOR.exec(w))?.[0].length ?? 0);
  // The target ends at the next unquoted operator: the last redirection wins.
  const end = target === undefined ? -1 : targetEnd(target);
  if (end >= 0) {
    rest.unshift(target.slice(end));
    target = target.slice(0, end);
  }
  return { input, target };
}

/**
 * {@link readCommand} over the text of a command whose program word ends at
 * `from`, its words read up to `limit` ({@link commandWordEnd}, so a
 * substitution is part of its word): the same result with text positions in
 * place of word indices (`scriptAt` where the script word or PowerShell's
 * `-` starts), and `stop` as a boolean. Reading stops at a `;`, `&`, `|`, a
 * paren no substitution opens, or a newline, as the command does.
 */
function commandOf(spec, text, from, limit) {
  let i = from;
  const ats = [];
  const next = () => {
    const w = commandWordEnd(text, i);
    if (!w || w.end > limit) return undefined;
    ats.push(w.start);
    i = w.end;
    return text.slice(w.start, w.end);
  };
  const r = readCommand(spec, next);
  const at = (k, offset = 0) => (k === undefined ? undefined : ats[k] + offset);
  return {
    program: at(r.program),
    string: at(r.string, r.offset),
    attached: r.attached,
    stdin: r.stdin,
    stdinTarget: r.stdinTarget,
    script: r.script,
    scriptAt: at(r.dash ?? r.program),
    startup: r.startup,
    // A script word or startup file that expands may name a stream (#1659 second read).
    expands: Boolean((r.program !== undefined && r.scriptExpands) || r.startupExpands),
    startupExpands: Boolean(r.startupExpands),
    encoded: Boolean(r.stop?.encoded),
    dangling: Boolean(r.dangling),
    stop: r.stop !== undefined,
    file: Boolean(r.stop?.file),
    extras: r.extras.map((x) => ats[x.index] + x.offset),
    // A package runner's (#1819): where its string switch starts, whether it
    // runs a program or a string at all, and whether it runs it elsewhere.
    switchAt: at(r.switch),
    execs: Boolean(r.execs),
    moves: Boolean(r.moves),
  };
}

/**
 * Whether the sudo whose word ends at `from` in `text` runs a shell (#1607):
 * among its options, before its command, a `-s` or `-i` (in a cluster too,
 * `-Es`), `--shell` or `--login`. That shell runs its argument as shell text
 * (`sudo -s "$X"`, as `$SHELL -c`), so it is an interpreter for {@link
 * feedsAcross}; any other sudo runs its arguments as a program.
 */
function sudoRunsShell(text, from) {
  const word = /\s+([^\s;&|()<>]+)/y;
  word.lastIndex = from;
  for (let m; (m = word.exec(text));) {
    const w = m[1];
    if (w === "--shell" || w === "--login") return true;
    if (w === "--" || !w.startsWith("-")) return false;
    if (w.startsWith("--")) {
      if (SUDO_VALUE_LONG.has(w)) word.exec(text);
      continue;
    }
    for (let k = 1; k < w.length; k++) {
      if (w[k] === "s" || w[k] === "i") return true;
      if (SUDO_VALUE_SHORT.includes(w[k])) {
        // The value is the rest of the word, or the next word when none is attached.
        if (k === w.length - 1) word.exec(text);
        break;
      }
    }
  }
  return false;
}

/**
 * The shells that read their script from stdin when handed no string and no
 * script file ({@link fedStarts}): bash and its kin, fish, PowerShell (also
 * with `-Command -`) and cmd.exe. Such a shell fed a pipe, a here-string or a
 * heredoc is refused, never read (#1659).
 */
const STDIN_SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "pwsh", "powershell", "cmd"]);

/**
 * Whether the `'` at `i` of `s` opens an ANSI-C `$'…'` string: a `$` before
 * it that no backslash escapes, as an even run of them before it leaves it
 * plain (#1646).
 */
export function ansiOpen(s, i) {
  if (s[i] !== "'" || s[i - 1] !== "$") return false;
  let slashes = 0;
  for (let k = i - 2; k >= 0 && s[k] === "\\"; k--) slashes++;
  return slashes % 2 === 0;
}

/**
 * The raw text of a fed span `[a, b)` read crudely, quotes kept whole
 * ({@link fedStarts}): `quotes`, each quoted string as `[open, close]`
 * (the indices of its quotes; an ANSI-C `$'…'` string's open is its `'`,
 * and a `\'` in it closes nothing), `pipelines`, each a list of its stages as
 * `[start, end)`, split at an unquoted `|` (never the `|` of `>|`, #1821)
 * or `|&` and ended by `;`, `&&`, `||`, a lone `&` or a newline, and
 * `pipes`, the index of each such `|`.
 */
function pipelinesOf(command, a, b) {
  const quotes = [];
  const pipelines = [];
  const pipes = [];
  let stages = [];
  let start = a;
  const cut = (at, next, ends) => {
    stages.push([start, at]);
    if (ends) {
      pipelines.push(stages);
      stages = [];
    }
    start = next;
  };
  for (let i = a; i < b; i++) {
    const c = command[i];
    if (c === "\\") i++;
    else if (c === "'" || c === '"') {
      // `\` escapes in a double-quoted string and in an ANSI-C `$'…'` one, whose
      // `$` is no escaped one (`\$'x\'` is a `$` and a plain `'x\'`, #1646).
      const escapes = c === '"' || ansiOpen(command, i);
      let k = i + 1;
      while (k < b && command[k] !== c) k += escapes && command[k] === "\\" ? 2 : 1;
      quotes.push([i, k]);
      i = k;
    } else if (clobberBar(command, i)) {
      // The `|` of `>|` is a redirection's, no pipe (#1821).
    } else if ((c === "|" || c === "&") && command[i + 1] === c) {
      cut(i, i + 2, true);
      i++;
    } else if (c === "|") {
      pipes.push(i);
      cut(i, command[i + 1] === "&" ? i + 2 : i + 1, false);
    } else if (c === ";" || c === "\n" || (c === "&" && !/[<>|]/.test(command[i - 1] ?? "") && command[i + 1] !== ">"))
      cut(i, i + 1, true);
  }
  cut(b, b, true);
  return { quotes, pipelines, pipes };
}

/**
 * Whether the word starting at `s` of `command` sits in text bash reads as
 * no command: a quoted string's, a comment's or a heredoc body's, which
 * {@link maskInert} blanks while it keeps every substitution live, however
 * deep and inside double quotes too (`echo "$(eval …)"` runs, #1659). Only
 * a sure lex says so: an unsure one falls back to the raw text, where a quote
 * pairs with one in a comment or a heredoc body, and the commands between
 * read as a string while bash runs each line before the stray quote (a judge
 * on 15ce351a1), so there no word is a mention. `lex` is the command's
 * {@link maskInert}.
 */
function mentionAt(command, { masked, sure }, s) {
  return sure && masked[s] === "_" && command[s] !== "_";
}

/** A redirection that gives a command its stdin: `<`, `<<`, `<<<`, `<&`, `<>`, with an optional fd 0. Group 1 is the operator. */
const INPUT_REDIRECT = /^0?(<<<|<<-?|<&|<>|<)(?!\()/;

/**
 * Where the piece of a bash word that starts at `i` in `t` ends ({@link
 * readLevel}): past a quoted run (`"…"` with its escapes and its `$( … )`,
 * `${ … }` and backtick substitutions, quotes inside them included, `'…'`,
 * `$'…'`), an escape, a `$( … )`, `${ … }` or backtick substitution, or one
 * plain character; `-1` when a quote it opens never closes. The one reader
 * of where a word's piece ends: {@link wordEnd}, {@link leadStep} and {@link
 * level} all walk with it (#1646).
 */
function pieceEnd(t, i) {
  const c = t[i];
  if (c === "\\") return Math.min(i + 2, t.length);
  if (c === "'") {
    const e = t.indexOf("'", i + 1);
    return e < 0 ? -1 : e + 1;
  }
  if (c === "$" && t[i + 1] === "'") {
    for (let k = i + 2; k < t.length; k++)
      if (t[k] === "\\") k++;
      else if (t[k] === "'") return k + 1;
    return -1;
  }
  if (c === '"') {
    for (let k = i + 1; k < t.length; k++)
      if (t[k] === "\\") k++;
      else if (t[k] === '"') return k + 1;
      else if (t[k] === "$" && (t[k + 1] === "(" || t[k + 1] === "{")) k = closeAt(t, k + 2, t[k + 1]) - 1;
      else if (t[k] === "\x60") k = tickEnd(t, k) - 1;
    return -1;
  }
  if (c === "$" && (t[i + 1] === "(" || t[i + 1] === "{")) return closeAt(t, i + 2, t[i + 1]);
  if (c === "\x60") return tickEnd(t, i);
  return i + 1;
}

/**
 * Whether the character at `i` of `t` ends a command: a newline, `;`, a `|`
 * that is no `>|`'s (#1821), a paren, or a `&` that is no redirect's (`2>&1`,
 * `&>`).
 */
function endsCommand(t, i) {
  const c = t[i];
  return (
    "\n;()".includes(c) ||
    (c === "|" && !clobberBar(t, i)) ||
    (c === "&" && !/[<>]/.test(t[i - 1] ?? "") && t[i + 1] !== ">")
  );
}

/**
 * Where the word at `d` of `t` ends ({@link fedStarts}): at a blank, a
 * command's end or — unless `angles` is set, as in an assignment's value — a
 * redirection's `<` or `>`, outside its quotes and substitutions; `-1` when
 * it opens a quote it never closes, which the shell reading it cannot run and
 * the hook cannot read past.
 */
function wordEnd(t, d, angles = false) {
  let i = d;
  while (i < t.length && !/\s/.test(t[i]) && (angles || !/[<>]/.test(t[i])) && !endsCommand(t, i)) {
    const e = pieceEnd(t, i);
    if (e < 0) return -1;
    i = e;
  }
  return i;
}

/**
 * Where an argument word at `d` of `t` ends ({@link argumentWords}): as {@link
 * wordEnd} reads it, with a process substitution (`<( … )`, `>( … )`) or an
 * extglob group (`@( … )`, `!( … )`, `+( … )`, `*( … )`, `?( … )`) read as a
 * piece of the word rather than its end (CodeRabbit CLI on #1877). Bash reads
 * `core.pager=<(true)` as one word, `core.pager=/dev/fd/63`, so a reader that
 * stopped at its `(` never reached the verb after it (`git -c
 * core.pager=<(true) "push" --tags`). An extglob group is part of its word
 * where `extglob` is on and a syntax error where it is off, so reading on
 * reads no command that runs as less.
 */
function argumentWordEnd(t, d) {
  let i = d;
  while (i < t.length && !/\s/.test(t[i])) {
    if (/[<>@!+*?]/.test(t[i]) && t[i + 1] === "(") {
      i = closeAt(t, i + 2, "(");
      continue;
    }
    // A redirection ends the word it is glued to, `&>` and `&>>` too (`--dry-run&>log`).
    if (/[<>]/.test(t[i]) || (t[i] === "&" && t[i + 1] === ">") || endsCommand(t, i)) break;
    const e = pieceEnd(t, i);
    if (e < 0) return -1;
    i = e;
  }
  return i;
}

/** Past the blanks (newlines too, as `\s` reads them) from `i` of `t`. */
function blanksFrom(t, i) {
  while (i < t.length && /\s/.test(t[i])) i++;
  return i;
}

/**
 * Where a wrapper option's value that starts at `i` of `t` ends ({@link
 * leadStep}): its quoted runs and escapes whole, any other character but a
 * blank, `;`, `&`, `|`, `<` or `>` plain; `-1` for none, or one whose quote
 * never closes.
 */
function optionValueEnd(t, i) {
  let k = i;
  while (k < t.length && !/[\s;&|<>]/.test(t[k])) {
    if (t[k] === "\\") k += 2;
    else if (t[k] === '"' || t[k] === "'") {
      const e = pieceEnd(t, k);
      if (e < 0) return -1;
      k = e;
    } else k++;
  }
  return k > i ? Math.min(k, t.length) : -1;
}

/** The lead's keywords, the wrappers whose options the lead steps over, and the options of each that take a value ({@link leadStep}). */
const LEAD_KEYWORDS = new Set(["if", "then", "do", "else", "elif", "while", "until", "!", "{"]);

/**
 * Where what a `coproc` runs starts, from `k` of `t` past its blanks: past a
 * name when a `{` group or a `(` subshell follows it (`coproc NAME { … }`),
 * else at `k` (#1659).
 */
function coprocProgram(t, k) {
  const name = /^[A-Za-z_]\w*/.exec(t.slice(k, k + 256))?.[0];
  if (!name) return k;
  const next = blanksFrom(t, k + name.length);
  return next > k + name.length && (t[next] === "(" || (t[next] === "{" && /\s/.test(t[next + 1] ?? ""))) ? next : k;
}
// A Map, as it is keyed by a command word: an object would answer `constructor` (#1646).
// env's `-S` / `--split-string` is no value option here: its string is a
// command env splits, refused by the stopping rule (`envSplits`, #1819).
const WRAPPER_VALUES = ["-u", "-C", "-a", "--unset", "--chdir"];
const LEAD_VALUE_OPTIONS = new Map([
  ...["time", "command", "exec", "env", "nohup"].map((w) => [w, WRAPPER_VALUES]),
  ["timeout", ["-k", "-s", "--kill-after", "--signal"]],
  ["xargs", ["-I", "-d", "-E", "-e", "-L", "-n", "-P", "-s"]],
]);
/** A redirection operator ahead of the program, with its fd ({@link leadStep}). */
const LEAD_REDIRECT = /^\d*(?:<<<|[<>]&|&>>?|>>|>\||<>|<|>)/;

/**
 * One token of a command's lead at `i` of `t`, read as {@link COMMAND_LEAD}
 * describes it but with the one word reader ({@link pieceEnd}), so a value
 * ends where bash ends it whatever it nests (#1646): a keyword (`if`, `then`,
 * `!` …); a wrapper (`time`, `command`, `exec`, `env`, `nohup`, `timeout`
 * with its duration, `xargs`) with its own options, a value option taking
 * the next word unless it starts with `-`; an assignment (`X="$(echo "a
 * b")"`, `X=${Y:-"a b"}`, `X=a$(a $(b $(c)))b`); or a redirection with its
 * target. Each must be followed by a blank. `{ end, wrapper }`: past the
 * blanks after it, and the wrapper it is, if one (`"keyword"` for a
 * keyword); `undefined` where no token starts.
 */
function leadStep(t, i) {
  const redirect = LEAD_REDIRECT.exec(t.slice(i, i + 8));
  if (redirect) {
    const from = blanksFrom(t, i + redirect[0].length);
    const e = wordEnd(t, from);
    return e > from && /\s/.test(t[e] ?? "") ? { end: blanksFrom(t, e) } : undefined;
  }
  const assignment = /^[A-Za-z_]\w*(?:\[[^\]\s]*\])?\+?=/.exec(t.slice(i, i + 256));
  if (assignment) {
    const e = wordEnd(t, i + assignment[0].length, true);
    return e >= 0 && /\s/.test(t[e] ?? "") ? { end: blanksFrom(t, e) } : undefined;
  }
  const e = wordEnd(t, i);
  if (e <= i || !/\s/.test(t[e] ?? "")) return undefined;
  const word = t.slice(i, e);
  if (LEAD_KEYWORDS.has(word)) return { end: blanksFrom(t, e), wrapper: "keyword" };
  // `coproc` runs the command after it, past the name `coproc NAME { … }`
  // or `coproc NAME ( … )` gives (#1659).
  if (word === "coproc") return { end: coprocProgram(t, blanksFrom(t, e)), wrapper: "keyword" };
  const values = LEAD_VALUE_OPTIONS.get(word);
  if (!values) return undefined;
  let k = blanksFrom(t, e);
  while (t[k] === "-") {
    const o = k;
    while (k < t.length && !/\s/.test(t[k])) k++;
    if (!/\s/.test(t[k] ?? "")) return undefined;
    const next = blanksFrom(t, k);
    if (values.includes(t.slice(o, k)) && t[next] !== "-") {
      const v = optionValueEnd(t, next);
      if (v >= 0 && /\s/.test(t[v] ?? "")) {
        k = blanksFrom(t, v);
        continue;
      }
    }
    k = next;
  }
  if (word === "timeout") {
    const duration = /^\d[\d.]*[smhd]?(?=\s)/.exec(t.slice(k, k + 32));
    if (!duration) return undefined;
    k = blanksFrom(t, k + duration[0].length);
  }
  return { end: k, wrapper: word };
}

/**
 * Past the lead of the command at `i` of `t`, token by token ({@link
 * leadStep}): `{ end, env }`, `end` where its program word starts and `env`
 * whether env is the last wrapper the lead steps over, a keyword ending one
 * (#1606 second read: so an option's value spelled as a wrapper, `env -u
 * time …`, is the value it is).
 */
function leadEnd(t, i) {
  let k = blanksFrom(t, i);
  let wrapper;
  for (let s; (s = leadStep(t, k)); k = s.end) if (s.wrapper) wrapper = s.wrapper === "keyword" ? undefined : s.wrapper;
  return { end: k, env: wrapper === "env" };
}

/** The `echo` or `printf` the pipeline stage starting at `s` of `t` runs, past its lead: `{ name, start, end }`, or `undefined`. */
function echoAt(t, s) {
  const { end } = leadEnd(t, s);
  const m = /^(echo|printf)(?=\s)/.exec(t.slice(end, end + 7));
  return m && { name: m[1], start: end, end: end + m[1].length };
}

/**
 * A text some shell reads, as {@link fedStarts} walks it (#1646): `text`;
 * `at` and `end`, for each of its characters where in the view's text what it
 * is read from starts and ends (an escape's backslash, past its last
 * character), both `null` for the view's text itself, whose shell is the one
 * the command is typed to; `live`, set on a character that stands for an
 * expansion an outer shell makes (its result is not known); `ends`, for each
 * index where the command holding it ends — at a newline, `;`, `|` (not
 * `>|`'s), a paren or a `&` that is no redirect's, outside its words' quotes
 * and substitutions, so
 * `X="a;b"` ends nothing; and `commands`, where each command starts. A `#`
 * that starts a word comments out the rest of its line, and a heredoc's body
 * (`<<E` or `<<-E`, its delimiter quoted or not, an arithmetic `((…<<…))`
 * aside) runs from the line after its operator to its delimiter's line, or to
 * the end: neither holds a command, so a quote in them closes nothing.
 * `unread` is set for a heredoc operator with no delimiter, which the shell
 * refuses. A quote that never closes runs to the end.
 */
function level(text, at = null, end = null, live = null) {
  const ends = new Int32Array(text.length + 1);
  const commands = [0];
  let start = 0;
  let heredocs = [];
  let unread = false;
  // Whether `i` starts a word: at the start, or after an unescaped blank or
  // operator. An escaped one is part of its word, so `a\ #b` holds no
  // comment (CodeRabbit on PR #1788).
  let wordStart = true;
  for (let i = 0; i < text.length;) {
    const c = text[i];
    const atWord = wordStart;
    wordStart = false;
    if (c === "#" && atWord) {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl;
    } else if (c === "<" && text[i + 1] === "<" && text[i + 2] !== "<" && text[i - 1] !== "<") {
      if (text.slice(Math.max(0, start - 2), start) === "((") {
        i += 2;
        continue;
      }
      let k = i + 2;
      const strip = text[k] === "-";
      if (strip) k++;
      while (text[k] === " " || text[k] === "\t") k++;
      const e = wordEnd(text, k);
      if (e <= k) {
        unread = true;
        i = e < 0 ? text.length : k;
        continue;
      }
      heredocs.push({
        delimiter: decodeWord(text.slice(k, e))
          .map((x) => x.c)
          .join(""),
        strip,
      });
      i = e;
    } else if (endsCommand(text, i)) {
      ends.fill(i, start, i + 1);
      i++;
      // The bodies of the heredocs this line opened, in order, each to its delimiter's line.
      if (c === "\n")
        for (const { delimiter, strip } of heredocs)
          while (i < text.length) {
            const nl = text.indexOf("\n", i);
            const line = text.slice(i, nl < 0 ? text.length : nl);
            i = nl < 0 ? text.length : nl + 1;
            if ((strip ? line.replace(/^\t+/, "") : line) === delimiter) break;
          }
      if (c === "\n") heredocs = [];
      commands.push((start = i));
      wordStart = true;
    } else {
      const e = pieceEnd(text, i);
      // A plain blank or redirection character, read alone, ends a word.
      wordStart = e === i + 1 && /[\s<>&]/.test(c);
      i = e < 0 ? text.length : e;
    }
  }
  ends.fill(text.length, start);
  return { text, at, end, live, ends, commands, unread };
}

/** Where in the view's text the character at `i` of the {@link level} `L` is read from: its start, and its end. */
const viewAt = (L, i) => (L.at ? L.at[i] : i);
const viewEnd = (L, i) => (L.end ? L.end[i] : i + 1);

/**
 * A {@link level} built from characters, each `{ c, at, end, live }` with
 * `at` and `end` view indices ({@link readLevel}).
 */
function levelOf(chars, extra = {}) {
  const at = new Int32Array(chars.length);
  const end = new Int32Array(chars.length);
  const live = new Uint8Array(chars.length);
  chars.forEach((x, k) => {
    at[k] = x.at;
    end[k] = x.end;
    live[k] = x.live ? 1 : 0;
  });
  return { ...level(chars.map((x) => x.c).join(""), at, end, live), ...extra };
}

/**
 * The text the shell a word of `parent` (a {@link level}: the view's own
 * text, since a string inside a string is refused, #1659) is handed reads
 * (#1646): the word at `d` decoded as the parent's shell reads it ({@link
 * decodeWord}) — or, where `join` is set, every word from `d` to the end of
 * its command, each decoded and joined by one blank, as `pwsh -Command`,
 * `cmd /c`, `watch` and `parallel` join theirs — each character placed where
 * in the view's text it is read from. With `join` `"escaped"` each word is
 * joined as `watch -x` keeps it, a backslash before every character but a
 * letter, a digit, `_`, `-`, `$` and `=`, so it stays one word. So the raw
 * text's quoting is undone once: `bash -c "X=\"a b\" gh …"` reads `X="a b"
 * gh …`, and a splice `'a '"$V"' b'` reads as bash joins it. A string whose
 * form is not one plain level (an ANSI-C or locale string) is refused before
 * it gets here ({@link stringForm}).
 * `from` and `to` are the view indices its words
 * span; `parts`, where a joined level has more than one, each word joined as
 * `{ first, last, from, to }`: its span in the level and in the view.
 * With `bash` set, the shell is one that reads its string as bash does, so
 * the line continuations it removes are gone from the level (#1849, {@link
 * joinContinuations}): one literal to the typed shell, in single quotes, is
 * one to the shell that runs the string.
 */
function readLevel(parent, d, join, bash = false) {
  const stop = join ? parent.ends[d] : parent.text.length;
  // The view's own text is read from the command itself, each word a fed
  // reading rewrote laid over it whole (`rewrites`): a word a raw-text anchor
  // misread and rewrote (`\ngh` inside `$'…'`, read raw as one word) never
  // takes an escape away from the string's shell (#1646).
  const source = parent.source ?? parent.text;
  const chars = [];
  const parts = [];
  let i = d;
  let last = d;
  while (i < stop) {
    const from = i;
    const e = wordEnd(source, i);
    i = e < 0 ? stop : Math.min(e, stop);
    if (i === from) break;
    if (chars.length) chars.push({ c: " ", at: viewAt(parent, last), end: viewAt(parent, last), live: false });
    const first = chars.length;
    let laid = -1;
    for (const x of decodeWord(source.slice(from, i))) {
      const live = x.live || parent.live?.[from + x.at] === 1;
      const rewrite = parent.rewrites?.get(from + x.at);
      if (rewrite) {
        // The first character of a rewritten word brings its view text whole.
        if (laid < rewrite[0]) {
          for (let k = rewrite[0]; k < rewrite[1]; k++)
            chars.push({ c: parent.text[k], at: k, end: k + 1, live: false });
          laid = rewrite[0];
        }
        continue;
      }
      for (let k = 0; k < x.c.length; k++) {
        const c = join === "escaped" && !/[\w$=-]/.test(x.c[k]) ? `\\${x.c[k]}` : x.c[k];
        for (let q = 0; q < c.length; q++)
          chars.push({
            c: c[q],
            at: viewAt(parent, from + x.from),
            end: viewEnd(parent, from + x.end - 1),
            live,
          });
      }
    }
    parts.push({ first, last: chars.length, from: viewAt(parent, from), to: viewEnd(parent, i - 1) });
    last = i;
    if (!join) break;
    while (i < stop && (parent.text[i] === " " || parent.text[i] === "\t")) i++;
  }
  const to = last > d ? viewEnd(parent, last - 1) : viewAt(parent, d);
  const { kept, unsure } = bash ? keptAfterJoin(chars.map((x) => x.c).join("")) : { kept: null, unsure: false };
  // A level whose join a lex could not be sure of is refused ({@link keptAfterJoin}).
  const extra = unsure ? { unsureJoin: true } : {};
  if (!kept) return levelOf(chars, { from: viewAt(parent, d), to, parts: parts.length > 1 ? parts : null, ...extra });
  // Each index of the level before the join to its index after it, so a joined
  // word's span is read in the joined level. The character a removed
  // continuation follows is read up to the end of it, so a word the
  // continuation splits is one run of the view's text (`g\⏎h`, contiguous in
  // {@link levelWord}): a name stands in for it whole, never a splice's deny.
  const moved = new Int32Array(chars.length + 1);
  const joined = [];
  for (let k = 0, j = 0; k <= chars.length; k++) {
    moved[k] = j;
    if (k === chars.length) break;
    if (kept[j] === k) {
      joined.push(chars[k]);
      j++;
    } else if (joined.length) {
      const prev = joined[joined.length - 1];
      joined[joined.length - 1] = { ...prev, end: Math.max(prev.end, chars[k].end) };
    }
  }
  const joinedParts = parts.map((x) => ({ ...x, first: moved[x.first], last: moved[x.last] }));
  return levelOf(joined, {
    from: viewAt(parent, d),
    to,
    parts: joinedParts.length > 1 ? joinedParts : null,
    ...extra,
  });
}

/**
 * The first index in `[0, n)` where `before` is false, for a `before` that
 * holds on a prefix of the range and nowhere after it: a binary search, so a
 * lookup in a sorted array costs a log rather than a scan (#1891).
 */
function partitionPoint(n, before) {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (before(mid)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The index in `L` (a {@link level}) of its first character written at view index `p` or later. */
function levelIndex(L, p) {
  if (!L.at) return p;
  let lo = 0;
  let hi = L.at.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (L.at[mid] < p) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The shells that join every word after their string switch or options into
 * the line they run ({@link readLevel}). `eval` and `sudo -s`, which joined
 * theirs too, are refused rather than read (#1659). `issueCreateRepos` in
 * `rules-post.mjs` reads a create one of them runs past its string's close.
 */
export const JOINING_SHELLS = new Set(["watch", "parallel", "pwsh", "powershell", "cmd"]);

/**
 * The word at `d` of the {@link level} `L` as {@link normalisePrograms} reads
 * it in the view (#1646): `end`, where its raw text ends; `chars`, it decoded
 * as `L`'s shell reads it ({@link decodeWord}), an expansion an outer shell
 * makes still live; `contiguous`, whether its raw text is its own and nothing
 * else — no quote of another piece between its characters, as in the splice
 * `'g'"h"`; and `text`, its text in the level. A word that is a whole word of
 * a joined level (`pwsh -Command "gh" pr merge 7`) spans that word's raw text, quotes
 * and all, so the rewrite reads it whole as at command position.
 */
function levelWord(L, d, e) {
  // The joined word starting at `d`, from an index built once per level, so a
  // level of n joined words costs n lookups, not n² (#1646).
  const starting = L.parts && (L.partAt ??= new Map(L.parts.map((x) => [x.first, x]))).get(d);
  const part = starting?.last === e ? starting : undefined;
  const text = L.text.slice(d, e);
  const chars = decodeWord(text).map((x) => ({ ...x, live: x.live || L.live?.[d + x.at] === 1 }));
  let contiguous = true;
  for (let k = d + 1; k < e; k++) if (L.at[k] !== L.at[k - 1] && L.at[k] !== L.end[k - 1]) contiguous = false;
  const start = part ? part.from : L.at[d];
  const end = part ? part.to : L.end[e - 1];
  return { start, end, chars, contiguous, text };
}

/**
 * The forms that hand text to a shell which the hook refuses rather than reads
 * (#1659, the stopping rule in `docs/superpowers/specs/2026-11-24-issue-1659-*.md`):
 * agents here type none of them, so modelling a second shell, a printer or a
 * decoder for each would be readers nobody needs. {@link fedStarts} finds
 * them, {@link refusedForms} lists them, and `checkBash` refuses the command
 * before any rule judges it.
 */
const REFUSED = Object.freeze({
  printer: "a printer piped into a shell",
  stdin: "a shell reading its script from stdin",
  hereString: "a shell reading its script from a here-string",
  heredoc: "a shell reading its script from a heredoc",
  processSubstitution: "a shell reading its script from a process substitution",
  descriptor: "a shell reading its script from a descriptor",
  startup: "a shell startup file read from stdin, a descriptor or a process substitution",
  encoded: "an encoded command",
  filled: "a shell string xargs, parallel or find fills in from its input",
  parallel: "parallel running its input as commands",
  eval: "eval",
  sudo: "a sudo that runs a shell",
  ansi: "an ANSI-C string",
  locale: "a locale string",
  nested: "a string inside a string",
  substitution: "a substitution at command position in a string",
  program: "a program word that is not its plain name",
  // #1819: which shell runs it is npm's `script-shell` setting or pnpm's own
  // choice, which the hook cannot see, so no quote rules are known to read it by.
  runner: "a package runner's shell string",
  // #1819 second read: past the bound of readings an option may still take the
  // word the program would be, so where the program is is not known.
  runnerOptions: "a package runner whose options the hook cannot read",
  envSplit: "env splitting a string into a command",
  // #1878: wsl hands the rest of its command line, re-quoted into a Windows
  // command line, to the distro user's login shell, which the hook cannot see.
  wsl: "a command run in WSL",
});
/** Every form the stopping rule refuses, by its name ({@link REFUSED}): the replay labels a deny only with one of these. */
export const REFUSED_FORMS = Object.freeze(new Set(Object.values(REFUSED)));
/**
 * The form of a package runner's shell string (#1819): refused typed, while
 * the deck-host ask reads one in a package script's body through the runners'
 * table, so a body holding one it reads — a refusal marked `read`: pnpm's,
 * pnpx's, npm's and npx's — is no unread text there.
 */
export const RUNNER_STRING_FORM = REFUSED.runner;

/**
 * What to type instead of a shell string xargs or `find -exec` fills in ({@link
 * REFUSED}`.filled`): the name handed over as an argument the string reads,
 * which no input can turn into a command. `checkBash` says it in the deny.
 */
const FILLED_ADVICE =
  "Pass the name as an argument the string reads instead: `xargs -I{} sh -c 'cat \"$1\"' _ {}`, or `find … -exec sh -c '…' _ {} \\;`.";

/** xargs' and parallel's short options that take a value, attached or in the next word ({@link replaceString}). */
const FILLER_VALUES = "adEjLnNPRsS";
/** Their long options that take a value in the next word when none is attached with `=`. */
const FILLER_LONG_VALUES = new Set([
  "--arg-file",
  "--delimiter",
  "--eof",
  "--max-lines",
  "--max-args",
  "--max-procs",
  "--max-chars",
  "--process-slot-var",
  "--jobs",
  "--colsep",
]);

/**
 * The replace string the xargs or parallel options `words` set (#1659): `-I
 * <s>` or `-I<s>` (and BSD xargs' `-J`), `-i` or `--replace` (`{}`, or the
 * string attached to it), the last one winning; `undefined` for none. A
 * short cluster is read as getopt reads it (`-0I{}`), a value option taking
 * the rest of its word or the next one; reading ends at the first word that
 * is no option.
 */
function replaceString(words) {
  let replace;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === "--" || !w.startsWith("-") || w === "-") break;
    if (w.startsWith("--")) {
      const m = /^--replace(?:=([\s\S]*))?$/.exec(w);
      if (m) replace = m[1] === undefined ? "{}" : wordValue(m[1]);
      else if (FILLER_LONG_VALUES.has(w)) i++;
      continue;
    }
    for (let k = 1; k < w.length; k++) {
      const c = w[k];
      if (c === "I" || c === "J") {
        const v = k + 1 < w.length ? w.slice(k + 1) : words[++i];
        replace = v === undefined ? "" : wordValue(v);
        break;
      }
      if (c === "i") {
        replace = k + 1 < w.length ? wordValue(w.slice(k + 1)) : "{}";
        break;
      }
      if (FILLER_VALUES.includes(c)) {
        if (k + 1 === w.length) i++;
        break;
      }
      // `-e` and `-l` take an optional value, attached only.
      if (c === "e" || c === "l") break;
    }
  }
  return replace;
}

/**
 * Whether the parallel whose words, read from `d` of `t`, give `r` ({@link
 * commandOf}) runs its input as commands (#1659): no command at all, so it
 * reads them from stdin or its `-a` file; a command that starts at `:::` or
 * `::::`, whose arguments are the commands; or a program word that is a
 * replacement string (`{}`, `{.}`, the `-I` one), which the input fills in.
 */
function parallelRunsInput(t, d, r) {
  if (r.program === undefined) return true;
  const options = [];
  for (let w = commandWordEnd(t, d); w && w.start < r.program; w = commandWordEnd(t, w.end))
    options.push(t.slice(w.start, w.end));
  const program = wordValue(t.slice(r.program, commandWordEnd(t, r.program)?.end ?? r.program));
  return /^:{3,4}\+?$/.test(program) || /^\{.*\}$/.test(program) || program === (replaceString(options) ?? "{}");
}

/** The shells that read a program word with `\` as plain text, a path separator ({@link wordForm}). */
const LITERAL_BACKSLASH = new Set(["pwsh", "powershell", "cmd"]);
/** PowerShell's names, and its `eval` ({@link fedStarts}, {@link refusedForms}). */
const POWERSHELLS = new Set(["pwsh", "powershell"]);
const PS_EVAL = new Set(["iex", "invoke-expression"]);
/** The shell words whose first word that is no option is a file to run or a user, never a string ({@link fedStarts}). */
const FILE_RUNNERS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "su", "source"]);
/**
 * The words that read a script from a file or from stdin ({@link
 * scriptStream}): the {@link STDIN_SHELLS}, and `source` and `.`, which run a
 * file in the shell itself and read stdin only when the file names it.
 */
const SCRIPT_READERS = new Set([...STDIN_SHELLS, "source", "."]);
/**
 * An assignment of a variable that names a startup file a shell runs before
 * its script, at a word's start ({@link fedStarts}, #1659): bash's `BASH_ENV`
 * (any non-interactive bash) and POSIX `ENV` (an interactive `sh`).
 */
const STARTUP_NAME = /ENV/g;
/** The builtins whose arguments are assignments ({@link assignmentStarts}); `env`'s are read through its lead. */
const DECLARERS = new Set(["export", "declare", "typeset", "local", "readonly"]);
/** An assignment's word, as bash takes one ahead of a command: a name, an optional subscript, `=` or `+=`. */
const ASSIGNMENT_WORD = /[A-Za-z_]\w*(?:\[[^\]\s]*\])?\+?=/y;

/**
 * The words bash makes assignments of in the command `[from, end)` of `t`,
 * by where each starts, in one walk (#1659, a judge on 15ce351a1): every
 * assignment ahead of the program, past each lead a command takes — a
 * keyword, `time -p`, `coproc` and its name, a redirection, a wrapper with
 * its options (`command`, `exec`, `env`, `nohup`, `timeout`, `xargs`,
 * `nice`, `stdbuf`, `winpty`, `sudo`) and `builtin` — and every argument
 * of a declaring builtin (`export`, `command export`), in any quoting. A
 * plain program's arguments are none (`env grep -F BASH_ENV=… f`). It fails
 * closed: past a word it cannot classify (one that expands, is quoted or
 * escaped, or never ends), every word counts.
 */
function assignmentStarts(t, from, end) {
  const out = [];
  let all = false;
  for (let i = blanksFrom(t, from); i < end; i = blanksFrom(t, i)) {
    ASSIGNMENT_WORD.lastIndex = i;
    if (all || ASSIGNMENT_WORD.test(t)) {
      out.push(i);
      const e = wordEnd(t, i, true);
      if (e <= i) return out;
      i = e;
      continue;
    }
    const step = leadStep(t, i);
    if (step && step.end > i) {
      i = step.end;
      continue;
    }
    const e = wordEnd(t, i);
    if (e <= i) return out;
    const raw = t.slice(i, e);
    const name = wordValue(raw);
    if (name !== raw || expands(raw)) all = true;
    else if (DECLARERS.has(name)) all = true;
    else if (name === "builtin") {
      i = e;
      continue;
    } else if (WRAPPER_NAMES.has(name) || name === "sudo") {
      // Its options read as its spec reads them; an assignment-shaped word
      // among them, which `sudo` makes and the reader may take for a
      // redirection's word (`BASH_ENV=<(…)`), counts, erring to deny.
      const { program } = commandOf(shellSpec(name), t, e, end);
      for (let k = blanksFrom(t, e); k < (program ?? end); k = blanksFrom(t, k)) {
        ASSIGNMENT_WORD.lastIndex = k;
        if (ASSIGNMENT_WORD.test(t)) out.push(k);
        const w = wordEnd(t, k, true);
        if (w <= k) return out;
        k = w;
      }
      if (program === undefined) return out;
      i = program;
      continue;
    } else return out;
    i = e;
  }
  return out;
}
/**
 * Text between two `exec`s across which the later one may not run, or not in
 * the same shell (`fedStarts`' `stdinAround`): a pipe, `&&`, `||` or `&` (any
 * `&`, a redirect's too, erring to deny), a group, a subshell or a compound
 * command's word. Only `;`, newlines and plain commands count as surely
 * running (PR #1798 review). The `|` of a `>|` is a redirection's ({@link
 * BAR}, #1821); a shell with no `>|` is judged in `checkBash`'s pipe reading.
 */
const UNSURE_CHAIN = new RegExp(
  String.raw`[&(){}\x60]|${BAR}|\$\(|(?:^|[\s;&])(?:if|then|else|elif|fi|while|until|for|select|do|done|case|esac|function)(?=[\s;&]|$)`,
);
/**
 * The one command that resets an earlier `exec`'s stdin stream (`fedStarts`'
 * `stdinAround`, #1821): plain assignments (no quote, escape or expansion),
 * `exec` and exactly one redirection, `<` or `0<`, its target the group,
 * which must then read as `/dev/null` (`isDevNull`). Strict by design.
 */
const BARE_RESET = /^\s*(?:[A-Za-z_]\w*=[^\s"'\\$\x60;&|<>()]*\s+)*exec\s*0?<\s*([^\s<>;&|()]+)\s*$/;
/** The refused form of each stdin kind ({@link readCommand}) a stdin shell may not read its script from. */
const STREAM_FORMS = Object.freeze({
  hereString: REFUSED.hereString,
  heredoc: REFUSED.heredoc,
  substitution: REFUSED.processSubstitution,
  descriptor: REFUSED.descriptor,
});

/**
 * Where the {@link SCRIPT_READERS} word `name`, its words read in `t` as
 * {@link commandOf} gives `r`, takes its script from, when that is a stream
 * the hook does not read (#1659): `{ form, shape }` for a process
 * substitution or a descriptor its script file names (`bash <(…)`, `bash
 * /dev/fd/3`), and for a here-string, a heredoc, a process substitution or a
 * descriptor its stdin is (`bash < <(…)`, `bash <&3`) where it reads its
 * script from stdin; `{ piped, named, shape }` where it reads its script from
 * stdin as the command leaves it, a pipe if any, `named` when the command
 * names stdin itself (`bash /dev/stdin`, PowerShell's `-`); `undefined` where
 * it runs a string, a file, or nothing the hook could tell. A shell with no
 * string and no file reads stdin; `source` and `.` read it only through its
 * name. A startup file that names a stream (`bash --rcfile <(…)`) is
 * refused whatever the shell runs, since it runs first; so is PowerShell's
 * `-EncodedCommand`, a script the hook would have to decode.
 */
function scriptStream(name, r, t) {
  if (r.encoded) return { form: REFUSED.encoded, shape: `${name} -EncodedCommand …` };
  if (r.startup) return { form: REFUSED.startup, shape: `${name} ${r.startup.option} …` };
  // An interactive shell runs its startup file before a `-c` string: one
  // that expands is judged against the stdin it is given (CodeRabbit CLI on #1659).
  if (r.string !== undefined && !r.startupExpands) return undefined;
  const word = () => {
    const w = r.scriptAt === undefined ? undefined : commandWordEnd(t, r.scriptAt);
    return w ? clip(t.slice(w.start, w.end)) : "…";
  };
  if (r.script === "substitution") return { form: REFUSED.processSubstitution, shape: `${name} <(…)` };
  if (r.script === "descriptor") return { form: REFUSED.descriptor, shape: `${name} ${word()}` };
  const named = r.script === "stdin";
  // A script word or startup file that expands may be stdin: with stdin
  // given anything, the shell may read its script from it (#1659 second read).
  const unknown = !named && r.expands;
  if (!named && !unknown && (r.program !== undefined || r.stop || !STDIN_SHELLS.has(name))) return undefined;
  if (r.stdin === "hereString") return { form: REFUSED.hereString, shape: `${name} <<< …` };
  if (r.stdin === "heredoc") return { form: REFUSED.heredoc, shape: `${name} <<…` };
  if (r.stdin === "substitution") return { form: REFUSED.processSubstitution, shape: `${name} < <(…)` };
  if (r.stdin === "descriptor") return { form: REFUSED.descriptor, shape: `${name} <&…` };
  if (r.stdin === "pipe")
    return { piped: true, named, expands: unknown, shape: named || unknown ? `${name} ${word()}` : name };
  if (unknown) return { form: REFUSED.stdin, shape: `${name} ${word()} < …` };
  return undefined;
}

/** A word of a command cut for a refusal's shape. */
const clip = (w) => (w.length > 40 ? `${w.slice(0, 40)}…` : w);

/**
 * Why the string a shell is handed at `d` of the raw `t` is not one plain
 * level (#1659), or `undefined` when it is: an ANSI-C `$'…'` or a locale
 * `$"…"` piece in it. Read word by word up to `stop` where the shell joins
 * its words (`join`), else the one word. A word spliced from quoted pieces and
 * outer expansions (`'…'"$VAR"'…'`) is one plain level, read with bash's quote
 * removal ({@link readLevel}): agents type it, so the stopping rule's
 * re-opening clause reads it (#1659). A splice inside a program word of the
 * string is refused by the spliced-program deny ({@link respelledIn}).
 */
function stringForm(t, d, stop, join) {
  for (let i = d; i < stop;) {
    const end = wordEnd(t, i);
    const e = end < 0 ? stop : Math.min(end, stop);
    if (e <= i) break;
    for (let k = i; k < e;) {
      if (t[k] === "$" && t[k + 1] === "'") return REFUSED.ansi;
      if (t[k] === "$" && t[k + 1] === '"') return REFUSED.locale;
      const n = pieceEnd(t, k);
      k = n < 0 ? e : n;
    }
    if (!join) break;
    i = e;
    while (i < stop && (t[i] === " " || t[i] === "\t")) i++;
  }
  return undefined;
}

/**
 * A program word `raw` of a string the shell `via` was handed, decoded as
 * that shell reads it ({@link decodeWord}): a `\` PowerShell or cmd.exe reads
 * is plain text there, a path separator, so it is escaped before bash's
 * reading; `outer(k)` says the character at `k` of `raw` stands for an
 * expansion the typed command's shell made, whose text is not known.
 */
function levelChars(raw, via, outer) {
  const text = LITERAL_BACKSLASH.has(via) ? raw.replace(/\\/g, "\\\\") : raw;
  // Each offset of `text` back to the one of `raw` it is written from.
  const back = [];
  for (let i = 0, k = 0; i < raw.length; i++) {
    back[k++] = i;
    if (text.length > raw.length && raw[i] === "\\") back[k++] = i;
  }
  back.push(raw.length);
  return decodeWord(text).map((x) => ({
    ...x,
    at: back[x.at],
    from: back[x.from],
    end: back[x.end] ?? raw.length,
    live: x.live || outer(back[x.at]),
  }));
}

/**
 * Why the program word `raw`, as the shell `via` reads it in a string it was
 * handed, is not its plain name after quote removal (#1659), or `undefined`
 * when it is: a command substitution anywhere in it (`subst(x)` says whether
 * the expansion `x` is one), or, in its name — its last path segment, as a
 * program word at the typed level is read — another expansion, a quote that
 * splices it from pieces, or an escape. Quotes around the whole word, or
 * around its path, are plain; an expansion in its directory part is not in
 * its name. A glob or a brace expansion is no such form: it is judged by the
 * stand-ins every program word that globs gets (`unreadablePrograms`), as at
 * the typed level. A word that ends in a path separator names no program its
 * shell could run, so its text is not its name either: PowerShell splicing
 * `"& \"` and `C:\…\gh.exe\"` hands bash such a word, whose program the
 * PowerShell tool then runs unread (#1787 item 3).
 */
function wordForm(chars, raw, subst) {
  if (chars.some((x) => x.live && x.c === "$" && subst(x))) return REFUSED.substitution;
  let sep = -1;
  chars.forEach((x, k) => {
    if (!x.live && (x.c === "/" || x.c === "\\")) sep = k;
  });
  const name = chars.slice(sep + 1);
  if (!name.length) return chars.length ? REFUSED.program : undefined;
  if (name.some((x) => x.live && x.c === "$")) return REFUSED.program;
  return /['"\\]/.test(raw.slice(name[0].from, name.at(-1).end)) ? REFUSED.program : undefined;
}

/**
 * Whether the `watch` whose word ends at `from` of `text` is given `-x`
 * (`--exec`, or a cluster holding `x`) before its program word at `program`:
 * it then runs its words as they are, with no shell (#1646).
 */
function watchExecs(text, from, program) {
  return program !== undefined && /(?:^|\s)(?:--exec|-[A-Za-z]*x[A-Za-z]*)(?=\s)/.test(text.slice(from, program));
}

/**
 * Whether the shell word `name`, its words read as {@link commandOf} gives
 * `r`, runs text it is handed rather than a file (#1659): a string switch's
 * string; the words `watch`, `parallel` and `trap` run, and the command
 * PowerShell runs without `-Command`; a script read from a stream it names
 * (`bash /dev/stdin`, `bash <(…)`, PowerShell's `-`, {@link scriptStream});
 * or, for a shell that reads its script from stdin ({@link STDIN_SHELLS}), no
 * string and no file, so its stdin.
 */
function feedsText(name, r) {
  if (name === "eval" || r.string !== undefined || r.script !== undefined || r.extras?.length) return true;
  if (["watch", "parallel", "trap", "pwsh", "powershell"].includes(name) && r.program !== undefined) return true;
  if (POWERSHELLS.has(name) && r.stop) return !r.file;
  return STDIN_SHELLS.has(name) && r.program === undefined && !r.stop && r.stdin !== "other";
}

/**
 * Whether the `sudo` whose word ends at `from` of `t` runs a shell (#1659):
 * `-s`, `-i`, `--shell` or `--login` ({@link sudoRunsShell}), or a program
 * word that is a {@link SHELL_NAMES} word (`sudo bash …`).
 */
function sudoShell(t, from, limit) {
  if (sudoRunsShell(t, from)) return true;
  const { program } = commandOf(OPTION_SPECS.get("sudo"), t, from, limit);
  if (program === undefined) return false;
  const e = wordEnd(t, program);
  return SHELL_NAMES.has(programName(decodeWord(t.slice(program, e < 0 ? limit : e)))?.name);
}

/** The compound commands' closing words, each with the opening words it closes ({@link pipedCommands}). */
const CLOSES = Object.freeze({ "}": ["{"], done: ["while", "until", "for", "select"], fi: ["if"], esac: ["case"] });
const OPENS = new Set(["{", "while", "until", "if", "for", "select", "case"]);

/**
 * Each command of `command` ({@link level}: a heredoc body or a quoted `|`
 * is no boundary) as `{ start, end, piped }`, in order, `piped` saying
 * whether its program reads a pipe (CodeRabbit CLI on #1659): one that ends
 * the command before it (`echo x | bash`, over a newline or a comment after
 * the `|`; `|&` too), or one into a group, subshell, loop, `if` or `case`
 * holding it (`echo x | { cd y && bash; }`), whose commands read its stdin. A
 * pipe into another command beside it (`{ printf x | wc -c; bash; }`) is
 * none. The keywords that lead a command (`then`, `do`, `{` …) are read past
 * to its program word. A compound command whose closing word carries an
 * input redirection gives the commands inside it that stdin, not the pipe
 * into it (`printf x | { bash; } </dev/null`, PR #1798 review): from the
 * innermost compound command out, the first that has its own redirection or
 * is piped decides. The array also carries `closers`: every compound
 * command's closing word, in order, as `{ at, from, open }`, where it starts,
 * where the words after it start, whose redirections set the stdin of every
 * command inside it, and where the compound command opens ({@link
 * fedStarts}' `stdinAround`, CLI check of 8086892f8). Each command's `shell`
 * names the shell it runs in, as the opening positions of the subshells
 * holding it joined by `/`, outermost first: a `( … )` or a process
 * substitution, a command substitution (`$` and its position), a compound
 * command or a command run as a pipeline stage, in the background or by
 * `coproc` (`s` and its position); `""` for the shell the text is typed
 * to. One shell runs in another when the other's name is a prefix of its
 * own ({@link runsIn}), so an `exec` reaches only its own shell and those it
 * starts later (a judge on 15ce351a1).
 */
function pipedCommands(command) {
  const { commands, ends } = level(command);
  const out = [];
  const frames = [];
  const closers = [];
  // Closes the innermost compound command of `kinds` at its closing word `at`,
  // marking it when the words from `from` to `to` after that word redirect
  // its stdin.
  const pop = (kinds, at, from, to) => {
    if (!frames.length || !kinds.includes(frames.at(-1).kind)) return;
    const frame = frames.pop();
    // A compound command piped on or sent to the background runs in a subshell.
    if (stageAfter(command, from)) frame.shell = true;
    // A process substitution's `)` ends a word of the command holding it, so
    // what follows redirects that command, not the substitution (#1659).
    if (frame.substitution) return void (frame.close = at);
    closers.push({ at, from, open: frame.open });
    Object.assign(frame, { close: at, redirected: commandOf(NO_OPTIONS, command, from, to).stdin !== "pipe" });
  };
  let pending = false;
  for (const c of commands) {
    const end = Math.min(ends[c], command.length);
    let cur = pending;
    // Piped into, piped on or sent to the background: a pipeline stage.
    let stage = pending || stageAfter(command, end);
    // A `coproc` runs the command or compound command after it in a subshell.
    let coproc = false;
    for (let i = c; ;) {
      while (i < end && /\s/.test(command[i])) i++;
      if (i >= end || command[i] === "#") break;
      const e = wordEnd(command, i);
      if (e <= i) break;
      const w = command.slice(i, e);
      if (OPENS.has(w)) {
        // A piped-into compound command is a subshell; its commands are not stages.
        frames.push({ kind: w, piped: cur, open: i, shell: coproc || cur });
        coproc = false;
        cur = false;
        stage = false;
      } else if (["then", "do", "else", "elif"].includes(w)) cur = false;
      else if (Object.hasOwn(CLOSES, w)) pop(CLOSES[w], i, e, end);
      else if (w === "coproc") {
        // What a coproc runs reads the coproc's pipe (#1659).
        cur = true;
        coproc = true;
        i = coprocProgram(command, blanksFrom(command, e));
        continue;
      } else if (w !== "!" && w !== "time") break;
      i = e;
    }
    out.push({ start: c, end, own: cur, chain: frames.slice(), stage: stage || coproc });
    const text = command.slice(c, end).trim();
    const blank = !text || text.startsWith("#");
    const b = command[end];
    if (b === "(") {
      // An output process substitution's commands read its pipe (`tee >(bash)`, #1659).
      const substitution = command[end - 1] === ">" || command[end - 1] === "<";
      frames.push({ kind: "(", piped: cur || command[end - 1] === ">", substitution, open: end, shell: true });
      pending = false;
    } else if (b === ")") {
      pop(["("], end, end + 1, command.length);
      pending = false;
    } else if (b === "|")
      // `>||` is `>|` and a pipe (#1821).
      pending = command[end + 1] !== "|" && (command[end - 1] !== "|" || clobberBar(command, end - 1));
    // A `|` goes on over a newline or a comment after it, and `|&` is one.
    else if (!(blank && (b === "\n" || (b === "&" && command[end - 1] === "|")))) pending = false;
  }
  // Each frame is marked once its closing word is read, so the chain is
  // resolved last: innermost first, its own redirection before its pipe.
  const fed = (chain) => {
    for (let k = chain.length - 1; k >= 0; k--) {
      if (chain[k].redirected) return false;
      if (chain[k].piped) return true;
    }
    return false;
  };
  // `closes`, where the closing word of each compound command holding it stands.
  // The shell each command runs in, read once every frame is closed.
  const shellOf = (chain, start, stage) =>
    [...chain.filter((f) => f.shell).map((f) => String(f.open)), ...(stage ? [`s${start}`] : [])].join("/");
  const read = out.map(({ start, end, own, chain, stage }) => ({
    start,
    end,
    piped: own || fed(chain),
    closes: chain.map((f) => f.close).filter((x) => x !== undefined),
    shell: shellOf(chain, start, stage),
    top: true,
  }));
  // Each command substitution's body is a command list of its own, however
  // deep and inside double quotes too (#1659): its commands, each piped as it
  // is there or when the command holding the substitution is (a pipe into
  // that command is the stdin its substitutions inherit), and its closing
  // words (`x=$( { bash; } <<< y )`, CLI check of 8086892f8).
  const inner = [];
  for (const [s, e] of liveSubs(command)) {
    const from = bodyStart(command, s);
    const host = read.find((c) => c.start <= s && s <= c.end);
    // Up to the closing `)` or backtick, which `e` is just past.
    const body = pipedCommands(command.slice(from, Math.max(from, e - 1)));
    // A `$( … )` or backtick body runs in a subshell of the one running the
    // command holding it; bash 5.3's `${ …; }` and `${| …; }` run in that
    // shell itself, so an `exec` in one sets what runs after it (CodeRabbit
    // on 8863760d7).
    const at = (k) => k.replace(/\d+/g, (n) => String(Number(n) + from));
    const sub = funsubAt(command, s) ? (host?.shell ?? "") : [host?.shell, `$${s}`].filter(Boolean).join("/");
    for (const x of body)
      inner.push({
        start: x.start + from,
        end: x.end + from,
        piped: x.piped || Boolean(host?.piped),
        closes: x.closes.map((c) => c + from),
        shell: x.shell ? `${sub}/${at(x.shell)}` : sub,
        top: false,
      });
    for (const x of body.closers) closers.push({ at: x.at + from, from: x.from + from, open: x.open + from });
  }
  closers.sort((x, y) => x.at - y.at);
  const all = inner.length ? [...read, ...inner].sort((x, y) => x.start - y.start) : read;
  return Object.assign(all, { closers });
}

/**
 * Whether the separator that ends the command whose words resume at `from`
 * of `t` makes it a pipeline stage or a background job, run in a subshell
 * ({@link pipedCommands}): a `|` (not `||`) or a `&` that is neither
 * `&&` nor a redirection's, past the words and redirections before it.
 */
function stageAfter(t, from) {
  let k = from;
  while (k < t.length) {
    if (t[k] === " " || t[k] === "\t") k++;
    else if (t[k] === "<" || t[k] === ">") k++;
    else if (endsCommand(t, k)) break;
    else {
      const e = wordEnd(t, k);
      if (e <= k) break;
      k = e;
    }
  }
  const c = t[k];
  if (c === "|") return t[k + 1] !== "|";
  return c === "&" && t[k + 1] !== "&";
}

/** Whether a command in the shell named `inner` runs in the shell named `outer`, or one it starts ({@link pipedCommands}). */
const runsIn = (inner, outer) => outer === "" || inner === outer || inner.startsWith(`${outer}/`);

/**
 * Where the words a shell word or a wrapper runs start (#1607, #1634): a map
 * from each such index to how that word is the program (`{ how, via }`), plus
 * `words`, each such word read in a string as {@link levelWord} gives it,
 * `quotes`, every quoted string of the fed spans as `[open, close]` ({@link
 * pipelinesOf}), `quoteKinds`, the kind of each string a shell runs by its
 * opening quote, `unclosed`, set when the lead of a command a shell other
 * than cmd.exe is handed stops at a word that opens a quote it never closes
 * (#1646): the hook cannot read past it, so {@link view} reports it and
 * `checkBash` refuses the command; cmd.exe has no `'` quoting, so `cmd /c
 * "it's.bat"` is none — and `refused`, each form found that the hook refuses
 * rather than reads, as `{ form, shape }` ({@link REFUSED}, #1659). Each
 * position is at command position as a {@link cmd} anchor is after a
 * boundary: {@link view} hands them to {@link normalisePrograms}, so the word
 * is a program word — rewritten to the name it runs (`bash -c 'gh.exe …'`,
 * `nice gh.exe …`), listed in {@link view}'s `programs` with its kind, and
 * read by every rule as a word typed directly is. Two things put a word
 * there, each read forward from a word that is already a program (`byName`),
 * so a shell word or wrapper that is an argument (`rg -t sh "gh …"`, `ls
 * /bin/sh "…"`, CodeRabbit on PR #1632) feeds nothing:
 *
 * - A {@link SHELL_WORDS} word at the typed level, past its options with
 *   their values ({@link commandOf}, {@link OPTION_SPECS}): the word after
 *   them — whole, quoted or not, for a `sudo` that runs a program (`sudo gh
 *   …`, `sudo -u me gh …`, `sudo "gh" …`; `how` is `"wrapper"`); for a shell,
 *   the first word of each command of the string it runs (`trap 'gh …' EXIT`,
 *   `bash -c 'gh …'`, `bash -o pipefail -c '…'`, `pwsh -ExecutionPolicy
 *   Bypass -Command "…"`, `cmd //c "…"`, `su - me -c '…'`; `how` is
 *   `"shell"` for the first, `"command"` for one after a separator). `via`
 *   is the shell word.
 * - The word a `nice`, `stdbuf` or `winpty` that is a program runs, past its
 *   options with their values, the program a package runner runs, past its
 *   options and verbs ({@link RUNNER_SPECS}, #1819: `pnpm exec`, `pnpm dlx`,
 *   pnpm's fallback word, `pnpx`, `npm exec` / `x`, `npx`, `yarn exec` /
 *   `dlx`, `bun x`, `bunx`, and the package manager `corepack` runs), and the
 *   word after each `-exec` / `-execdir` of a `find` that is a program
 *   ({@link WRAPPER_NAMES}, {@link FIND_EXEC}; `how` is `"wrapper"`, `via`
 *   the wrapper, the runner's base name with any `@<version>` stripped, or
 *   `"find -exec"`),
 *   at the typed level or in a string. A runner's shell-mode string (`npm
 *   explore` and `bun exec` included) is refused ({@link REFUSED}`.runner`),
 *   never read; a runner whose options run its program in another directory
 *   or in several packages, or that runs it at the nearest package root
 *   (pnpm, yarn, bun), marks it `moves`, and so is everything that program
 *   runs in turn (`wrapperKind`, {@link MOVED_COMMAND}). Each program a
 *   second reading of a runner's options finds ({@link runnerReadings}) is
 *   recorded too, marked `alt`.
 *
 * Each string a shell runs is read one level deep, in the text that shell
 * reads ({@link readLevel}, #1646): its quoting undone, past a {@link
 * COMMAND_LEAD} token by token (`bash -c 'GH_REPO=x gh …'`, `bash -c 'X="a
 * b" gh …'`, `bash -c "X=\"a b\" gh …"`) to where its command ends there, so
 * a quoted `;` ends nothing (`nice env X="a;b" gh …`); a wrapper inside a
 * string is read in the string's level. A position is the view index where
 * the raw text of a word's first character starts — its escape's backslash
 * for `\"gh\"` inside `"…"` — and, once that word is rewritten, where the
 * rewritten word starts, so every round records the same one. The same
 * string piped to anything else, or written to a file, is a mention.
 *
 * What the hook does not read is refused, never modelled (#1659): a printer
 * or any other command piped into a shell, a shell fed a here-string or a
 * heredoc (by its own redirection, a compound command's around it or an
 * earlier `exec`), one reading its script from stdin by name, a process substitution
 * or a descriptor, `source` and `.` included, a startup file read from
 * one (`--rcfile`, `BASH_ENV`, `ENV`) and PowerShell's `-EncodedCommand`
 * ({@link scriptStream}), `eval`, a `sudo`
 * that runs a shell, a string that is not one plain
 * level ({@link stringForm}), a shell inside a string that runs text it is
 * handed ({@link feedsText}), a program word in a string that is not its
 * plain name ({@link wordForm}), a shell's string xargs or `find -exec` fills
 * in from its input — one holding the replace string (find's `{}`), one its string switch leaves
 * empty, or a joining shell's words xargs appends to ({@link replaceString})
 * — and parallel running its input as commands ({@link parallelRunsInput}).
 * Positions are recorded, never searched for,
 * so the pass is linear in the text (one option step per word, one lead step
 * per token, one decoding per string), whatever a rule later asks about.
 */
function fedStarts(command, text, fed, programs) {
  const byName = programsByName(text, programs);
  const starts = new Map();
  const words = new Map();
  // Each position read in a string's level, as `[view index, level, index there, kind]` ({@link found}).
  const decoded = [];
  const quotes = [];
  const quoteKinds = new Map();
  let unclosed = false;
  // A string's level whose continuations no sure lex decided (#1849, {@link keptAfterJoin}).
  let unsureJoin = false;
  const refused = [];
  // `advice`, where the deny names a safe spelling of its own.
  // `extra`, facts a reader needs (`read`: a runner string the deck-host ask reads).
  // `read` is part of a record's identity: a runner string the readers read
  // never stands in for an unread one of the same shape (CodeRabbit CLI round 4 on #1819).
  const refuse = (form, shape, advice, extra) => {
    if (!refused.some((r) => r.form === form && r.shape === shape && Boolean(r.read) === Boolean(extra?.read)))
      refused.push({ form, shape, ...(advice ? { advice } : {}), ...extra });
  };
  // A startup file `BASH_ENV` or `ENV` names a stream with, wherever either is
  // assigned — a command's prefix, through `env` or `export` (#1659): found in
  // `found`, read from `read` at the same index. At the typed level that is
  // the view's text, so a quoted mention is no assignment, and the command;
  // in a string, its level's text both. The word is read in any quoting, the
  // name's or the whole word's (`export "BASH_ENV=…"`), and a value that
  // expands, whose text is not known, is refused as a stream (#1659 second
  // read).
  const startupFiles = (found, read) => {
    const seen = new Set();
    let starts;
    let ends;
    let made;
    let cursor = 0;
    // Where the last candidate's word starts, and where it was found: a
    // candidate in the same word reads back only to there, so a long word
    // holding many is walked once (CodeRabbit on 164de4f80).
    let wordAt = -1;
    let lastAt = -1;
    for (const m of found.matchAll(STARTUP_NAME)) {
      let s = m.index;
      while (s > 0 && s > lastAt && !/[\s;&|(\x60]/.test(found[s - 1])) s--;
      if (lastAt >= 0 && s === lastAt) s = wordAt;
      wordAt = s;
      lastAt = m.index;
      if (seen.has(s)) continue;
      seen.add(s);
      // Only where an assignment is made: a command's prefix, or an argument
      // of a declaring builtin or `env` — never a search pattern or a printed
      // word (`grep -F BASH_ENV=/dev/stdin x`; CodeRabbit CLI on #1659).
      // The candidates come in order, so a forward cursor finds each one's
      // command start in time linear overall (PR #1798 review).
      if (!starts) {
        const read0 = level(found);
        starts = read0.commands;
        ends = read0.ends;
      }
      while (cursor + 1 < starts.length && starts[cursor + 1] <= s) cursor++;
      // Each command's assignments are read once, as its first candidate asks.
      if (made?.cursor !== cursor) {
        const from = starts[cursor] ?? 0;
        made = { cursor, at: new Set(assignmentStarts(read, from, Math.max(ends[from], s + 1))) };
      }
      if (!made.at.has(s)) continue;
      const e = wordEnd(read, s, true);
      const raw = read.slice(s, e < 0 ? undefined : e);
      const chars = decodeWord(raw);
      const assignment = /^(BASH_ENV|ENV)=/.exec(chars.map((x) => x.c).join(""));
      if (!assignment || chars.slice(0, assignment[0].length).some((x) => x.live)) continue;
      const value = chars.slice(assignment[0].length);
      // An unquoted process substitution ends the word at its paren.
      const eq = s + chars[assignment[0].length - 1].at;
      const substitution = PROCESS_SUBSTITUTION.test(read.slice(eq + 1, eq + 3));
      const stream = pathStream(value.map((x) => x.c).join(""));
      if (substitution || stream || value.some((x) => x.live)) refuse(REFUSED.startup, `${assignment[1]}=…`);
    }
  };
  startupFiles(text, command);
  // Nothing fed, no wrapper and no `.`: nothing to read, and no text to walk (#1646).
  const named = (p) => {
    PROGRAM_WORD.lastIndex = p;
    const name = PROGRAM_WORD.exec(text)?.[0];
    return WRAPPER_NAMES.has(name) || runnerName(name) !== undefined || name === "find" || name === ".";
  };
  if (!fed.length && ![...byName.keys()].some(named))
    return { starts, words, decoded, quotes, quoteKinds, unclosed, unsureJoin, refused, args: [], strings: [] };
  const wordStarts = wordStartsOf(programs, text.length);
  // Each view index inside a word a fed reading rewrote, to that word's span:
  // a string the view hands over is read from the command, with these laid
  // over it ({@link readLevel}).
  const rewrites = new Map();
  for (const [s, e, , , kind] of programs)
    if (kind && text.slice(s, e) !== command.slice(s, e)) for (let k = s; k < e; k++) rewrites.set(k, [s, e]);
  // The view's text as the typed command's shell reads it, and each string a
  // shell is handed as that shell reads it, with the one holding each view
  // index (`owner`).
  const base = { ...level(text), source: command, rewrites };
  const levels = [];
  const owner = new Int32Array(text.length).fill(-1);
  const levelAt = (p) => (owner[p] >= 0 ? levels[owner[p]] : base);
  // Whether a pipe feeds the stdin of the command whose word is at `p` of the
  // typed text ({@link pipedCommands}, CodeRabbit CLI on #1659). Read over the
  // raw command, once, so each shell word is a lookup: the view's text may
  // hold a heredoc delimiter its program-word rewrite lowercased, which ends
  // no body.
  let fedCommands;
  // The simple command of {@link pipedCommands} holding `p`, if any.
  const fedCommandAt = (p) => {
    fedCommands ??= pipedCommands(command);
    let lo = 0;
    let hi = fedCommands.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (fedCommands[mid].start <= p) lo = mid;
      else hi = mid - 1;
    }
    // A substitution's commands lie inside the one holding it, so the
    // innermost holding `p` is the nearest before it that reaches it.
    // A top-level command that does not reach it ends the search: those are
    // disjoint, and each holds its substitutions' commands.
    for (let k = lo; k >= 0; k--) {
      const at = fedCommands[k];
      if (at.start <= p && p <= at.end) return at;
      if (at.top) break;
    }
    return undefined;
  };
  const pipeFeeds = (p) => Boolean(fedCommandAt(p)?.piped);
  // The xargs that runs the program word at `p` of the typed text, as `{
  // replace, by }` ({@link replaceString}; `undefined` for none), or
  // `undefined` where none does (#1659). Read as the lead is parsed, from the
  // start of `p`'s command: each lead token ({@link leadStep}), an xargs among
  // them with its own options, and past it a `nice`, `stdbuf`, `winpty`, a
  // sudo that runs a program or a package runner (#1819) to the word each
  // runs, until `p`. So an `xargs` that is an option's operand (`env -u xargs
  // …`) runs nothing, and a wrapper after a real one hides nothing (CodeRabbit
  // CLI round 2).
  // A runner's program is read in every reading of its options (#1819 second
  // read), so the walk follows each: a stack of `[k, found]`, bounded overall.
  // `base.commands` is ascending (the lexer pushes each command start past the
  // last), so the start of `p`'s command is a binary search: a scan back per
  // shell word made a chain of n shell strings n² (#1891).
  const commandStartBefore = (p) => {
    const { commands } = base;
    const k = partitionPoint(commands.length, (i) => commands[i] <= p) - 1;
    return k >= 0 ? commands[k] : 0;
  };
  const xargsBefore = (p) => {
    const start = commandStartBefore(p);
    const todo = [[start, undefined]];
    for (let steps = 0; todo.length && steps < SCANNED_WORDS; steps++) {
      let [k, found] = todo.pop();
      k = blanksFrom(text, k);
      if (k === p) return found;
      if (k > p) continue;
      const step = leadStep(text, k);
      if (step) {
        if (step.wrapper === "xargs") {
          const options = [];
          for (let w = commandWordEnd(text, wordEnd(text, k)); w && w.end <= step.end; w = commandWordEnd(text, w.end))
            options.push(text.slice(w.start, w.end));
          found = { replace: replaceString(options), by: "xargs" };
        }
        todo.push([step.end, found]);
        continue;
      }
      const e = wordEnd(text, k);
      if (e <= k) continue;
      const name = programName(decodeWord(text.slice(k, e)))?.name;
      const runner = runnerSpec(name ?? "");
      if (runner) {
        for (const r of runnerOf(runner, text, e, text.length))
          if (r.program !== undefined) todo.push([r.program, found]);
        continue;
      }
      if (!WRAPPER_NAMES.has(name) && (name !== "sudo" || sudoRunsShell(text, e))) continue;
      const { program } = commandOf(OPTION_SPECS.get(name) ?? NO_OPTIONS, text, e, text.length);
      if (program !== undefined) todo.push([program, found]);
    }
    // Past the cap with a path still open, an xargs met on it or ahead of `p`
    // may fill the shell: its string is not known (CodeRabbit CLI round 4).
    if (todo.length && (todo.some(([, f]) => f) || /(?:^|[\s;&|(])xargs(?=\s)/.test(text.slice(start, p))))
      return { by: "xargs", unknown: true };
    return undefined;
  };
  // Where a stdin shell at `p` of the typed text, in the fed span ending at
  // `b`, takes its stdin from around it (#1659 second read): the input
  // redirection on the closing word of a group, subshell, loop, `if` or
  // `case` after it in its element (`{ bash; } <<< …`, `while …; do bash;
  // done < <(…)`), or one an `exec` with no program sets before it, anywhere
  // in the command (`exec 0<<<…; bash`): `{ form, shape }` for a stream the
  // hook does not read ({@link STREAM_FORMS}), `undefined` for none or a file.
  // A closer after the shell that does not enclose it (`bash | { cat; } <<<
  // x`) counts too: the gate errs to deny. The closing words are the compound
  // commands {@link pipedCommands} recorded, never a quoted `)` a scan of the
  // raw span would read as one (`bash -s -- 'a ) <<< b'`, CLI check of
  // 8086892f8).
  const stdinAround = (p, b) => {
    const formOf = (kind, shape) => STREAM_FORMS[kind] && { form: STREAM_FORMS[kind], shape };
    // The nearest enclosing closing word that redirects stdin at all decides:
    // a file there ends the search, since what is inside reads that and no
    // outer redirection (PR #1798 review at 0dced8c2f). A stream on any
    // closer before that is refused, enclosing or not.
    const encloses = new Set(fedCommandAt(p)?.closes);
    const { closers } = fedCommands;
    let lo = 0;
    for (let hi = closers.length; lo < hi;) {
      const mid = (lo + hi) >> 1;
      if (closers[mid].at <= p) lo = mid + 1;
      else hi = mid;
    }
    // Where the compound command whose file redirection gives `p` its stdin
    // opens: an `exec` inside it, after that, still sets it (a judge on 15ce351a1).
    let since = -1;
    for (let k = lo; k < closers.length && closers[k].at < b; k++) {
      const { at, from, open } = closers[k];
      const r = commandOf(NO_OPTIONS, text, from, b);
      if (r.stdin === "pipe") continue;
      const stream = formOf(r.stdin, `${text.slice(at, from)} <…`);
      if (stream) return stream;
      if (encloses.has(at)) {
        since = open;
        break;
      }
    }
    // The last `exec` that sets stdin wins, but one that resets it to a file
    // only when it surely runs in the same shell after the one it overrides:
    // nothing but `;`, newlines and plain commands between them, no `&&`,
    // `|`, `||`, group, subshell or compound command, and the reset itself
    // not piped or sent to the background (CodeRabbit CLI on #1659, PR #1798).
    // Only an `exec` at a command's start counts: one that is an argument
    // (`echo exec <<< x`) sets nothing and resets nothing (a judge on PR #1798).
    // And only a bare `</dev/null` resets (#1821, strict by design): a command
    // of nothing but plain assignments, `exec` and one `</dev/null` or
    // `0</dev/null`, the target written literally ({@link BARE_RESET}). In
    // bash's default mode an `exec <file` that fails to open keeps the earlier
    // stdin (CodeRabbit CLI on f62995d39), bash undoes all of an exec's
    // redirections when one fails, wherever it stands (measured), a dup can
    // point fd 0 back at the stream, and the descriptor limit is unknown.
    let found;
    let after = 0;
    // Only an `exec` in the shell `p` runs in, or one that started it, sets its stdin.
    const shell = fedCommandAt(p)?.shell ?? "";
    for (const { at, lead, shell: owner, end: stop } of commandExecs()) {
      if (at >= p) break;
      if (at <= since || !runsIn(shell, owner)) continue;
      const end = at + "exec".length;
      const r = commandOf(NO_OPTIONS, text, end, p);
      if (r.program !== undefined || r.stdin === "pipe") continue;
      const stream = formOf(r.stdin, "exec <…;");
      // The chain a reset must cross runs from the exec that set the stream,
      // whatever execs come between (PR #1798 review at 0dced8c2f), to where
      // the reset's command starts.
      if (stream) {
        found = stream;
        after = end;
      } else if (
        found &&
        isDevNull(BARE_RESET.exec(text.slice(lead, wordsEnd(text, lead, stop)))?.[1]) &&
        !UNSURE_CHAIN.test(text.slice(after, lead)) &&
        !/[|&]/.test(text[stop] ?? "")
      )
        found = undefined;
    }
    return found;
  };
  // Each `exec` that leads a command, in order, as `{ at, lead, shell, end }`:
  // where it starts, where its command starts (#1821), the shell it runs in
  // and where its command ends, read once past the keywords and wrappers ahead
  // of it ({@link leadStep}), in a command substitution's body too (a judge on
  // 15ce351a1).
  let execs;
  const commandExecs = () => {
    if (execs) return execs;
    execs = [];
    fedCommands ??= pipedCommands(command);
    for (const c of fedCommands) {
      let k = blanksFrom(text, c.start);
      const lead = k;
      const at = (x) => execs.push({ at: x, lead, shell: c.shell, end: c.end });
      for (let step; (step = leadStep(text, k)) && k < c.end; k = step.end) if (step.wrapper === "exec") at(k);
      // An `exec` glued to its redirection (`exec<<<x`), which the lead,
      // wanting a blank after it, does not step over (PR #1798 review).
      if (k < c.end && /^exec[<>]/.test(text.slice(k, k + 5))) at(k);
    }
    execs.sort((x, y) => x.at - y.at);
    return execs;
  };
  // The program word `[d, e)` of a string's level `L`: refused when it is not
  // its plain name, when it is `eval` (PowerShell's too, in its string) or a
  // sudo that runs a shell, and when it is a shell that runs text it is
  // handed — a string inside a string (#1659). A file a shell runs (`bash
  // x.sh`) is no string, so nothing in its level is judged so.
  const inLevel = (L, d, e) => {
    if (L.file) return;
    // A `case` pattern (`MERGED*)`, `"a b"*)`) ends at its `)`: no program.
    // One a substitution's `)` ends is no pattern (`x=$(echo y | bash)`).
    if (L.text[e] === ")" && !L.subCloses?.has(e) && !/\(\s*$/.test(L.text.slice(0, d))) return;
    const ps = POWERSHELLS.has(L.via);
    // PowerShell ends a command's name at a brace or a paren (`?{…}`).
    const raw = ps ? L.text.slice(d, e).replace(/[{(][\s\S]*$/, "") : L.text.slice(d, e);
    if (!raw || ASSIGNMENT.test(raw)) return;
    const outer = (k) => L.live?.[d + k] === 1;
    // PowerShell starts a statement with an expression as readily as with a
    // command (`$p = …`, `'text'`, `[Math]::Min(…)`, `(…).Id`): such a word
    // runs no program, unless the call operator `&` runs it. One the typed
    // command's shell expands is not known, so it is judged as a name.
    if (ps && !outer(0) && /^[$'"[(@{\d-]/.test(raw) && !/(?:^|[^&])&\s*$/.test(L.text.slice(0, d))) return;
    const shape = () => `${L.via} … ${clip(command.slice(L.at[d], L.end[d + raw.length - 1]))} …`;
    // A word whose characters come from several quoted pieces of the raw text
    // (`bash -c 'g'"h"' pr merge 7'`) is refused by the spliced-program deny,
    // as before #1659 (`respelledIn`, `checkBash`): no raw text spells its name.
    const chars = levelChars(raw, L.via, outer);
    const subst = (x) => /^(?:\$\(|\x60)/.test(outer(x.at) ? command.slice(L.at[d + x.at]) : raw.slice(x.at));
    const form = wordForm(chars, raw, subst);
    if (form) return refuse(form, shape());
    const name = programName(chars)?.name;
    if (name === "eval" || (ps && PS_EVAL.has(name))) return refuse(REFUSED.eval, `${name} …`);
    if (name === "sudo") {
      if (sudoShell(L.text, e, L.text.length)) refuse(REFUSED.sudo, `${L.via} … sudo …`);
      return;
    }
    if (!SHELL_NAMES.has(name) && !SCRIPT_READERS.has(name)) return;
    const r = commandOf(shellSpec(name), L.text, e, L.text.length);
    // A script read from a stream other than the string's own stdin is named
    // by its form; one that reads the string's stdin is a string inside it.
    const stream = SCRIPT_READERS.has(name) ? scriptStream(name, r, L.text) : undefined;
    if (stream && !stream.piped) return refuse(stream.form, `${L.via} … ${stream.shape}`);
    // A script word that expands may name the stdin the string's own shell was
    // given (`bash -c 'source "$0"' /dev/stdin <<< …`, #1659 second read).
    if (stream?.expands && (L.outerStdin !== "pipe" || L.outerPiped))
      return refuse(STREAM_FORMS[L.outerStdin] ?? REFUSED.stdin, `${L.via} … ${stream.shape}`);
    if (name === "parallel" && parallelRunsInput(L.text, e, r))
      return refuse(REFUSED.parallel, `${L.via} … parallel …`);
    // `watch -x` runs its words as they are, with no shell: no string inside
    // the string, but a command whose program words are read as a wrapper's,
    // a shell among them that runs a string (CLI check of be3d79a4b).
    if (name === "watch" && watchExecs(L.text, e, r.program))
      return leads(L, r.program, { how: "wrapper", via: "watch" });
    if (feedsText(name, r)) refuse(REFUSED.nested, `${L.via} … ${name} …`);
  };
  // The argument words of a string's commands that its shell reads as a plain
  // token other than their text (#1877, {@link argumentsIn}).
  const levelArgs = [];
  // The words after the program word ending at `from` of the level `L`, to
  // the end of its command there (#1877): each its shell decodes to a plain
  // token other than its text (`"merge"`, `'pr'`, `me"rge"`) is listed, read
  // as the program word of a string is ({@link levelChars}), with the span its
  // raw text has in the view and whether that raw text is the level's own
  // (`same`), so the view may show the token where the level does. A word
  // read once is not read again: a wrapper's program reads on where the
  // wrapper's words did, so a level of n words is read once.
  const argumentsIn = (L, from, end) => {
    const read = (L.argsRead ??= new Uint8Array(L.text.length + 1));
    for (const [k, e] of argumentWords(L.text, from, end)) {
      if (read[k]) return;
      read[k] = 1;
      const raw = L.text.slice(k, e);
      const token = plainToken(levelChars(raw, L.via, (x) => L.live?.[k + x] === 1));
      if (token === undefined || token === raw) continue;
      const word = levelWord(L, k, e);
      const same = word.contiguous && command.slice(word.start, word.end) === raw;
      levelArgs.push({ L, k, e, token, start: word.start, end: word.end, same });
    }
  };
  // `d` of the level `L`, and the position after each lead token from it, up
  // to the end of its command there. Each is recorded at its raw word's
  // start, which a rewritten word's pad hides from the position (`nice
  // nice.exe gh`: the second nice is read at its name, four characters into
  // its word), so the position is the same in every round and {@link
  // normalisePrograms} finds the word there (#1634 second read). A word read
  // in a string's level is read as that level's shell reads it (`words`,
  // {@link levelWord}), not as the raw text would; the program word there is
  // judged by {@link inLevel}.
  const leads = (L, d, kind) => {
    const end = L.ends[d];
    for (;;) {
      // A comment is no command, nor a quote in it unclosed.
      if (d >= end || (L.text[d] === "#" && (d === 0 || /[\s;&|()]/.test(L.text[d - 1])))) return;
      const e = wordEnd(L.text, d);
      const word = L.at && e > d ? levelWord(L, d, e) : undefined;
      const p = word ? word.start : viewAt(L, d);
      // A word read inside a rewritten program word stands for that word only
      // when what lies before it there is the rewrite's pad.
      const ws = wordStarts[p];
      const at = ws >= 0 && /^ *$/.test(text.slice(ws, p)) ? ws : p;
      if (!starts.has(at)) starts.set(at, kind);
      if (word && at === p && !words.has(p)) words.set(p, word);
      if (L.at && d < L.text.length) decoded.push([L.at[d], L, d, kind]);
      const step = leadStep(L.text, d);
      if (!step || step.end > end) {
        if (L.at && L.via !== "cmd" && e < 0) unclosed = true;
        if (L.at && e > d) {
          inLevel(L, d, e);
          argumentsIn(L, e, end);
        }
        return;
      }
      d = step.end;
    }
  };
  // The leads a string's commands take, run once every string's level is
  // built: a wrapper's own are recorded first, as they always were.
  const jobs = [];
  const closes = new Map();
  // The level `N` a shell reads, handed over from the level `L` with `kind`
  // by the word at `d` there (`up`, `upAt`: {@link levelLead}).
  const readAs = (N, kind, L, d) => {
    if (!N.text) return;
    N.via = kind.via;
    N.up = L;
    N.upAt = d;
    if (N.unread && N.via !== "cmd") unclosed = true;
    if (N.unsureJoin) unsureJoin = true;
    if (L === base) for (let k = N.from; k < N.to; k++) if (closes.has(k)) quoteKinds.set(k, kind);
    N.id = levels.length;
    levels.push(N);
    owner.fill(levels.length - 1, N.from, N.to);
    // Each later command of the string runs where its first does (#1819).
    const later = kind.moves ? MOVED_COMMAND : COMMAND;
    N.commands.forEach((s, k) => {
      let e = s;
      while (N.text[e] === " " || N.text[e] === "\t") e++;
      jobs.push([N, e, k ? later : kind]);
    });
    // The commands of each command substitution a POSIX shell's string holds,
    // however deep and inside its double quotes too, are its commands as well
    // (`bash -c 'echo "$(eval ls)"'`, #1659); PowerShell's `$(…)` is read by
    // its own scan ({@link powershellStatementEvals}), cmd.exe has none.
    if (POWERSHELLS.has(N.via) || N.via === "cmd") return;
    // Where each one closes, so a word its `)` ends is no `case` pattern.
    N.subCloses = new Set();
    const subs = (t, at) => {
      for (const [s, e] of liveSubs(t)) {
        const from = bodyStart(t, s);
        N.subCloses.add(at + e - 1);
        const body = t.slice(from, Math.max(from, e - 1));
        const B = level(body);
        // Its commands end where they end in it, not where the command holding
        // it does, nor nowhere, as a heredoc body's characters did.
        for (let k = 0; k < body.length; k++) N.ends[at + from + k] = at + from + B.ends[k];
        for (const c of B.commands) {
          const k = blanksFrom(body, c);
          if (k < body.length) jobs.push([N, at + from + k, later]);
        }
        subs(body, at + from);
      }
    };
    subs(N.text, 0);
  };
  // The string the word at `d` of the typed text starts (`join`: with the
  // words after it), read as the shell it is handed to reads it, and each of
  // its commands' leads, the first with `kind`; refused instead when it is
  // not one plain level. A file a shell runs (`file`) is read as before, as
  // the one word it is, and judged no string. The form is read in the view's
  // text, whose positions `d` is in: over a fed span that is the raw text
  // with its program words rewritten, each to a plain name.
  const stringAt = (d, kind, join, file) => {
    if (!file) {
      const form = stringForm(text, d, join ? base.ends[d] : text.length, join);
      if (form) return refuse(form, `${kind.via} … ${clip(text.slice(d, Math.max(d, wordEnd(text, d))))}`);
    }
    // PowerShell and cmd.exe read a backslash as a plain character, and `watch
    // -x` runs its words with no shell; every other shell here reads its string
    // as bash does, joining its continuations (#1849).
    const N = readLevel(base, d, join, !file && join !== "escaped" && !LITERAL_BACKSLASH.has(kind.via));
    if (file) N.file = true;
    readAs(N, kind, base, d);
    return N;
  };
  // Every string a shell is handed, in the order of the word that hands it
  // over, so the level holding a word is built before the word is read.
  const sources = [];
  // The command's lex, once: what it masks is no command ({@link mentionAt}).
  const lex = maskInert(command);
  // The program words' positions, ascending, for each fed span to find its own (#1891).
  const programPositions = [...byName.keys()].sort((x, y) => x - y);
  for (const [a, b] of fed) {
    const own = pipelinesOf(command, a, b);
    quotes.push(...own.quotes);
    for (const [open, close] of own.quotes) closes.set(open, close);
    // What feeds the shell word at `p` its stdin through a pipe in the span: a
    // printer in the stage before it (`echo '…' | bash`), or any other command.
    // Whether it refused one.
    const pipedInto = (p, via) => {
      if (!pipeFeeds(p)) return false;
      for (const stages of own.pipelines) {
        const k = stages.findIndex(([s, e]) => s <= p && p < e);
        if (k < 1) continue;
        const [s, e] = stages[k - 1];
        const echo = echoAt(text, s);
        if (echo && echo.end <= e && byName.has(echo.start)) {
          refuse(REFUSED.printer, `${echo.name} … | ${via}`);
          return true;
        }
      }
      refuse(REFUSED.stdin, `… | ${via}`);
      return true;
    };
    // The shell words among the program words of the span ({@link SHELL_NAMES}:
    // a rewritten program word spells its plain name), inside a string too.
    // Only the span's own words are walked, from a binary search in the sorted
    // positions: a walk of every word per span made a chain of n fed strings
    // n² (#1891). The order they are met in is free, since `sources` is run
    // sorted by position.
    const first = partitionPoint(programPositions.length, (i) => programPositions[i] < a);
    for (let k = first; k < programPositions.length && programPositions[k] < b; k++) {
      const p = programPositions[k];
      PROGRAM_WORD.lastIndex = p;
      const via = PROGRAM_WORD.exec(text)?.[0];
      if (!SHELL_NAMES.has(via)) continue;
      sources.push([
        p,
        () => {
          const L = levelAt(p);
          // At the typed level, a word that starts inside a quoted string no
          // shell is handed is a mention, which a raw view widened by another
          // element shows as a program word (`printf '…; eval x' > f; bash -c
          // true`, PR #1798 review); a quoted program word (`"bash"`) is its
          // own quote, and one in a substitution a double-quoted string holds
          // runs (`echo "$(eval …)"`, {@link mentionAt}).
          const s = wordStarts[p] >= 0 ? wordStarts[p] : p;
          if (L === base && mentionAt(command, lex, s)) return;
          const d = levelIndex(L, p + via.length);
          const limit = L === base ? b : L.text.length;
          if (via === "sudo") {
            // A sudo that runs a shell is refused; one that runs a program is a
            // wrapper, its word the program whole, quoted or not.
            if (sudoShell(L.text, d, limit)) return refuse(REFUSED.sudo, "sudo …");
            const { program } = commandOf(OPTION_SPECS.get(via), L.text, d, limit);
            if (program !== undefined) jobs.push([L, program, wrapperKind(via, byName.get(p)?.moves)]);
            return;
          }
          // A shell word inside a string is judged with that string's program
          // words ({@link inLevel}), never read: a string is read one level deep.
          if (L !== base) return;
          if (via === "eval") return refuse(REFUSED.eval, "eval …");
          const r = commandOf(OPTION_SPECS.get(via) ?? NO_OPTIONS, text, d, b);
          // A string switch with nothing after it, under xargs: the input is the string.
          // find replaces `{}` anywhere in an `-exec` argument, a shell's string included.
          const fill =
            xargsBefore(p) ?? (byName.get(p)?.via === "find -exec" ? { replace: "{}", by: "find -exec" } : undefined);
          if (fill && r.dangling) return refuse(REFUSED.filled, `${fill.by} … ${via} …`, FILLED_ADVICE);
          // A shell that reads its script from a stream: a here-string, a
          // heredoc, a process substitution, a descriptor or a pipe, all
          // refused; stdin named by a path or PowerShell's `-` is refused with
          // no pipe too, since the command says where the script comes from.
          const stream = SCRIPT_READERS.has(via) ? scriptStream(via, r, text) : undefined;
          if (stream) {
            if (!stream.piped) return refuse(stream.form, stream.shape);
            // A shell with no script reads stdin, and is refused after any pipe
            // in its element, erring to deny; one whose script word expands
            // only when a pipe feeds its own command (`… | bash "$F"`), since
            // agents run a script so after an unrelated pipe (#1659 second read).
            if (stream.expands && !stream.named ? pipeFeeds(p) && pipedInto(p, via) : pipedInto(p, via)) return;
            // Its stdin may be set around it: by the closing word of a group,
            // subshell or loop it sits in, or by an earlier `exec`.
            const around = stdinAround(p, b);
            if (around) return refuse(around.form, `${around.shape} ${via}`);
            if (stream.named) return refuse(REFUSED.stdin, stream.shape);
            // Unrefused, it may still run a string of its own (fish's `-C`).
          }
          // A shell a runner runs elsewhere runs its string there too (#1819).
          const kind = byName.get(p)?.moves ? { how: "shell", via, moves: true } : { how: "shell", via };
          // `watch -x` (`--exec`) runs its words as they are, no shell joining
          // them: each is kept one word (#1646).
          const exec = via === "watch" && watchExecs(text, d, r.program);
          const join = exec ? "escaped" : JOINING_SHELLS.has(via) ? "plain" : undefined;
          if (via === "parallel" && parallelRunsInput(text, d, r)) {
            const w = r.program === undefined ? undefined : commandWordEnd(text, r.program);
            return refuse(REFUSED.parallel, w ? `parallel ${clip(text.slice(w.start, w.end))} …` : "parallel");
          }
          // Under xargs or find, a string that holds the replace string is filled
          // in from the input before its shell parses it; with none, a shell that
          // joins its words (`pwsh -Command`, `cmd /c`) joins the input's
          // words xargs appends into what it runs.
          const runs = r.string ?? (join ? r.program : undefined);
          if (fill && runs !== undefined) {
            const filled =
              fill.unknown ||
              (fill.replace === undefined
                ? join !== undefined
                : readLevel(base, runs, join).text.includes(fill.replace));
            if (filled) return refuse(REFUSED.filled, `${fill.by} … ${via} …`, FILLED_ADVICE);
          }
          // Each level the shell runs hears what the shell was given on stdin,
          // for a script word in it that expands: its `-c` string, fish's `-C`
          // / `--init-command` one (#1659 second read; CodeRabbit CLI round 2).
          const handed = (N) => N && Object.assign(N, { outerStdin: r.stdin, outerPiped: pipeFeeds(p) });
          if (r.program !== undefined) handed(stringAt(r.program, kind, join, FILE_RUNNERS.has(via)));
          if (r.string !== undefined) handed(stringAt(r.string, r.attached ? { ...kind, attached: true } : kind, join));
          for (const x of r.extras) handed(stringAt(x, kind, join));
        },
      ]);
    }
  }
  for (const [, run] of sources.sort((x, y) => x[0] - y[0])) run();
  for (const L of levels) if (!L.file) startupFiles(L.text, L.text);
  // bash's `.`, which is `source` but no word that feeds a span: what it runs
  // at the typed level, read from the command; one in a string is judged with
  // that string's program words ({@link inLevel}).
  for (const p of byName.keys()) {
    PROGRAM_WORD.lastIndex = p;
    if (PROGRAM_WORD.exec(text)?.[0] !== "." || levelAt(p) !== base) continue;
    const stream = scriptStream(".", commandOf(NO_OPTIONS, command, p + 1, command.length), command);
    // `.` reads stdin only through its name, or a script word that expands: a
    // pipe into it then reads the script from stdin.
    if (stream && (!stream.piped || stream.named || pipeFeeds(p)))
      refuse(stream.piped ? REFUSED.stdin : stream.form, stream.shape);
  }
  // The wrappers, the package runners and the `find`s among the program words:
  // what each runs, read in the level that holds it. A runner's program is a
  // wrapper's (#1819), marked `moves` when an option runs it in another
  // directory or in several packages, as is all it runs in turn; its shell
  // string is refused, never read.
  for (const p of byName.keys()) {
    PROGRAM_WORD.lastIndex = p;
    const name = PROGRAM_WORD.exec(text)?.[0];
    // A runner by its name less a version (`pnpm@9`), which its kind's `via` names.
    const via = runnerName(name);
    const runner = via && RUNNER_SPECS.get(via);
    if (!WRAPPER_NAMES.has(name) && !runner && name !== "find") continue;
    const L = levelAt(p);
    const d = levelIndex(L, p + name.length);
    const moved = byName.get(p)?.moves;
    if (runner) {
      // Every reading of its options (#1819 review): a shell string any of
      // them finds is refused, and each program past the main one is a
      // second reading's (`alt`), which the deck-host readers do not follow.
      // At the typed level its words are read from the command itself, at the
      // same indices, so a quoted word (`npm "exec" …`) is read as bash hands it
      // over rather than as the mask blanks it (CodeRabbit CLI on #1819).
      const words = L === base ? command : L.text;
      const readings = runnerOf(runner, words, d, L.text.length);
      const [main, ...others] = readings;
      const string = readings.find((r) => r.string !== undefined && r.execs);
      // The deck-host ask reads the shell string of pnpm, pnpx, npm and npx itself (`read`).
      // Only the main reading's string: the readers follow no other (CodeRabbit CLI round 2).
      const read = { read: ["pnpm", "pnpx", "npm", "npx"].includes(via) && string === main };
      if (string) {
        const w = commandWordEnd(words, string.switchAt);
        const flag = w ? words.slice(w.start, w.end) : "-c";
        refuse(REFUSED.runner, `${name} … ${clip(flag)} …`, undefined, read);
        continue;
      }
      // npm's `call` set in the environment by a write the command makes, in
      // any case (#1819 second read, {@link writesNpmCall}).
      if (runner.envCall && readings.some((r) => r.execs) && writesNpmCall(command, text)) {
        refuse(REFUSED.runner, `npm_config_call=… ${name} …`);
        continue;
      }
      if (readings.unread !== undefined) {
        refuse(REFUSED.runnerOptions, `${name} … ${clip(readings.unread)} …`);
        continue;
      }
      if (main.program !== undefined) leads(L, main.program, wrapperKind(via, moved || main.moves));
      for (const r of others)
        if (r.program !== undefined && r.program !== main.program)
          leads(L, r.program, wrapperKind(via, moved || r.moves, true));
    } else if (WRAPPER_NAMES.has(name)) {
      const { program } = commandOf(OPTION_SPECS.get(name) ?? NO_OPTIONS, L.text, d, L.text.length);
      if (program !== undefined) leads(L, program, wrapperKind(name, moved));
    } else {
      COMMAND_WORD.lastIndex = d;
      for (let exec = false, m; (m = COMMAND_WORD.exec(L.text)); exec = FIND_EXEC.test(m[1]))
        if (exec) leads(L, COMMAND_WORD.lastIndex - m[1].length, wrapperKind("find -exec", moved));
    }
  }
  for (const [L, d, kind] of jobs) leads(L, d, kind);
  // A listed argument word that is a lead token or a program word of its
  // level (`nice "gh" …`, which nice's words listed before its program was
  // read) is the program word's to read, never an argument's (#1877).
  const leadAt = new Set(decoded.map(([, L, d]) => `${L.id}:${d}`));
  const args = levelArgs.filter((a) => !starts.has(a.start) && !leadAt.has(`${a.L.id}:${a.k}`));
  // Each string's text with those words written as the token its shell reads,
  // right-aligned at the same length ({@link found}, {@link levelCommand}).
  const byLevel = new Map();
  for (const a of args) {
    if (!byLevel.has(a.L)) byLevel.set(a.L, []);
    byLevel.get(a.L).push(a);
  }
  for (const [L, list] of byLevel) {
    let plain = "";
    let at = 0;
    for (const a of list.sort((x, y) => x.k - y.k)) {
      plain += L.text.slice(at, a.k) + a.token.padStart(a.e - a.k);
      at = a.e;
    }
    L.plain = plain + L.text.slice(at);
  }
  return {
    starts,
    words,
    decoded,
    quotes,
    quoteKinds,
    unclosed,
    unsureJoin,
    refused,
    args: args.map(({ start, end, token, same }) => ({ start, end, token, same })),
    strings: levels.map((N) => [N.from, N.to]),
  };
}

/** An assignment to `npm_config_call` where the text is live ({@link writesNpmCall}). */
const NPM_CALL_ASSIGNED = /(?<![\w-])npm_config_call\}?\s*\+?=/i;
/** The same written as a quoted word (`export "npm_config_call=…"`, `env 'npm_config_call=…'`). */
const NPM_CALL_QUOTED = /["']npm_config_call\s*\+?=/i;
/** A PowerShell write to an environment variable whose name it may take quoted ({@link envMoves}' kin). */
const PS_ENV_WRITER = /(?<![\w-])(?:set-item|si|new-item|ni|setenvironmentvariable)(?![\w-])/i;

/**
 * Whether `command`, whose view text is `text` (masked where the lexer is
 * sure), writes `npm_config_call`, which npm reads as its `call` (#1819): an
 * assignment in live text, in any case — a prefix, `export`, `declare -x`,
 * `typeset -x`, `env NAME=…`, `set -a` then an assignment, PowerShell's
 * `$env:` and `${env:…}` — or as a quoted word, or a PowerShell `Set-Item`,
 * `New-Item` or `SetEnvironmentVariable` in a command naming it. A mere
 * mention (`prettier --check npm_config_call`) is none; a quoted one shaped as
 * an assignment counts, erring to deny.
 */
function writesNpmCall(command, text) {
  if (!/npm_config_call/i.test(command)) return false;
  return NPM_CALL_ASSIGNED.test(text) || NPM_CALL_QUOTED.test(command) || PS_ENV_WRITER.test(text);
}

/** A program word's name from where it starts ({@link fedStarts}): the rewritten text has it plain, right-aligned in its word. */
// A redirection glued to the name ends it, as bash reads it (`bash<<<'…'`, #1659 second read).
const PROGRAM_WORD = /[^\s;&|()\x60'"<>]+/y;

/** How a word at command position is the program: after a boundary and a {@link COMMAND_LEAD}. */
const COMMAND = Object.freeze({ how: "command" });
/** A command of a string a shell runs in a directory a package runner moved it to (#1819). */
const MOVED_COMMAND = Object.freeze({ how: "command", moves: true });
/**
 * How the word the wrapper `via` runs is the program (#1819): `moves` when a
 * runner ahead of it runs it elsewhere, `alt` when a runner runs it only in a
 * second reading of its options ({@link runnerReadings}).
 */
const wrapperKind = (via, moves, alt) => ({
  how: "wrapper",
  via,
  ...(moves ? { moves: true } : {}),
  ...(alt ? { alt: true } : {}),
});

/**
 * {@link view}'s program words keyed by where each one's rewritten name
 * starts, to how it is the program: the kind {@link fedStarts} gave it, or
 * {@link COMMAND}. A rule that finds a program by an unanchored regex lands on
 * the name, which is right-aligned in its word's span ({@link normalisePrograms}).
 */
function programsByName(text, programs) {
  const byName = new Map();
  for (const [, b, cut, , kind] of programs) byName.set(b - text.slice(cut, b).trim().length, kind ?? COMMAND);
  return byName;
}

/**
 * How the word whose name starts at `at` in {@link view}'s text is the program
 * its command runs, or `undefined` for a word that is none (CodeRabbit on PR
 * #1632, #1634): `{ how: "command" }` for a program word the rewrite read at
 * command position ({@link normalisePrograms}, so past a {@link COMMAND_LEAD}
 * — `env A=1 bash`, `timeout 5 sh`, `xargs gh`, assignments, keywords); `{
 * how: "shell", via }` for the first word of a string a shell runs; `{
 * how: "wrapper", via }` for the word a `sudo`, `nice`, `stdbuf` or `winpty`
 * runs, the program a package runner runs (`pnpm exec`, `npx`, #1819) or the
 * word after `find -exec` ({@link fedStarts}). Any of them carries `moves:
 * true` when a runner ahead of it runs it in another directory or in several
 * packages (`pnpm -C x exec …`), as does every command a string it runs
 * holds; a git command there is `lost` ({@link gitPlace}). A word anywhere else
 * is an argument (`rg -t sh`, `ls /bin/sh`, `echo gh pr merge 5`, `sudo
 * ./build-jq`, the user of `sudo -u gh`). A position {@link fedStarts}
 * recorded counts even where its word is no program word — an assignment, as
 * `bash -c 'IRACEDECK_MOCK=0 pnpm test'` starts with — as a {@link cmd} anchor
 * takes a zero lead. A lookup, never a search: every position was read forward
 * from a program word when the view was built.
 */
export function programKind(command, at) {
  const { byName, starts } = view(command);
  return byName.get(at) ?? starts.get(at);
}

/** Whether the word whose name starts at `at` in {@link view}'s text is the program its command runs ({@link programKind}). */
export const programAt = (command, at) => programKind(command, at) !== undefined;

/**
 * The quoted string of a fed span that holds `index` from outside the program
 * word `index` is in, as `[open, close]` ({@link view}'s `quotes`), or
 * `undefined`. A program word's own quotes (`"gh" pr merge`, `"bash" -c`) are
 * its spelling, not a string around it: the quote must open before the word
 * starts ({@link wordStartOf}).
 *
 * `quotes` is sorted by its opening quote and its strings never overlap (each
 * fed span is read left to right past every close, and the spans are sorted
 * and disjoint), so the one string that can hold the word is the last one
 * opening before it, found by a binary search: a lookup per match costs a log,
 * not a scan, and `matchesAt` over a chain of n quoted shell strings stays
 * linear (CodeRabbit on PR #1637).
 */
function stringAround(v, index) {
  const start = wordStartOf(v, index);
  const { quotes } = v;
  let lo = 0;
  let hi = quotes.length;
  // The first quote opening at or after `start`; the candidate is the one before it.
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (quotes[mid][0] < start) lo = mid + 1;
    else hi = mid;
  }
  const quote = quotes[lo - 1];
  return quote && index <= quote[1] ? quote : undefined;
}

/**
 * The index of the quote that closes the string holding `index`, when that
 * string is one a fed span's raw text shows ({@link stringAround});
 * `undefined` outside one. A command found inside a string a shell is handed
 * ends at that string's close: its match, its groups and its arguments read no
 * further ({@link matchesAt}, {@link chainCommands}).
 */
export const stringEnd = (command, index) => stringAround(view(command), index)?.[1];

/** The `[open, close]` quotes of the string holding `index` ({@link stringAround}), or `undefined` outside one. */
export const stringBounds = (command, index) => stringAround(view(command), index);

/** The reserved words that open a compound command, and those that close one ({@link structure}). */
const GROUP_OPEN = new Set(["if", "while", "until", "for", "select", "case", "{", "[["]);
const GROUP_CLOSE = new Set(["fi", "done", "esac", "}"]);
/** The reserved words after which the next word is at command position again. */
const COMMAND_PREFIX = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "{", "time"]);

/**
 * The boundaries of the top-level list elements of a command, as `{ at, end }`
 * ranges in order (#1607), read off `top`, the lexer's top-level text
 * ({@link maskInert}), where everything inside a substitution, a backtick, a
 * `${ … }`, a `$(( … ))`, a paren group, a quote, an escape or a heredoc body
 * is already `_` — the lexer knows exactly where those are, so a separator
 * inside one is never a boundary, and an escaped `\;` is none either.
 *
 * A boundary is a newline, `;`, `&&`, `||` or a lone `&` (not a redirect's
 * `>&`, `<&` or `&>`, nor the `&` of `|&`), outside every compound command:
 * `if` … `fi`, `while` / `until` / `for` / `select` … `done`, `case` …
 * `esac`, `{` … `}` and `[[` … `]]`, each counted where it stands at command
 * position, at the top level only. A pipe is none. A newline is none either
 * where the list goes on over it: after `|`, `|&`, `&&` or `||`, past blanks,
 * blank lines and a comment, and past the heredoc bodies that line read. A
 * newline that ends an element reaches over the heredoc bodies and
 * terminator lines that follow it, so the next element starts after them. An
 * opener without its closer holds every boundary after it, which only widens
 * an element; a closer with no opener counts for nothing, and `]]` closes only
 * a `[[` that is open. Reserved words are read at the top level only, where
 * bash finds them in valid input; a group opened some other way (`coproc
 * NAME { … }`) is not modelled.
 */
function structure(top, heredocs) {
  // Each heredoc is looked up through a table built once, never a scan of
  // every heredoc per newline or word, so a chain of n heredocs stays linear
  // (#1891). `lastToken[q]`: the last index at or before `q` that is neither
  // blank nor in a heredoc's body or terminator line (`[start, resume)`), or
  // -1, built on the first newline; `bodiesAt`: the first heredoc, in order,
  // whose body starts at an index and runs past it; `resumes`: where each
  // heredoc's commands resume.
  let lastToken;
  const lastTokens = () => {
    const covered = new Int32Array(top.length + 1);
    for (const { start, resume } of heredocs)
      if (start < resume) {
        covered[start]++;
        covered[Math.min(resume, top.length)]--;
      }
    const last = new Int32Array(top.length);
    for (let q = 0, depth = 0, at = -1; q < top.length; q++) {
      depth += covered[q];
      if (depth === 0 && !/\s/.test(top[q])) at = q;
      last[q] = at;
    }
    return last;
  };
  const bodiesAt = new Map();
  for (const h of heredocs) if (h.resume > h.start && !bodiesAt.has(h.start)) bodiesAt.set(h.start, h);
  const resumes = new Set(heredocs.map((h) => h.resume));
  const seps = [];
  for (let i = 0; i < top.length; i++) {
    const c = top[i];
    if (c === "\n") {
      // The last token before it, past blanks, comments and heredoc bodies.
      lastToken ??= lastTokens();
      const q = i > 0 ? lastToken[i - 1] : -1;
      if (top[q] === "|" || (top[q] === "&" && /[&|]/.test(top[q - 1] ?? ""))) continue;
      let end = i + 1;
      for (let h; (h = bodiesAt.get(end));) end = h.resume;
      seps.push({ at: i, end, kind: "sep" });
      i = end - 1;
    } else if (c === ";") seps.push({ at: i, end: i + 1, kind: "sep" });
    else if ((c === "&" || c === "|") && top[i + 1] === c) {
      seps.push({ at: i, end: i + 2, kind: "sep" });
      i++;
    } else if (c === "&" && !/[<>|]/.test(top[i - 1] ?? "") && top[i + 1] !== ">")
      seps.push({ at: i, end: i + 1, kind: "sep" });
  }
  const words = [...top.matchAll(/[^\s;&|()<>]+/g)];
  const memo = new Map();
  // Whether only blanks stand between the `a`th word and the next one.
  const adjacent = (a) => /^[ \t]*$/.test(top.slice(words[a].index + words[a][0].length, words[a + 1].index));
  // Whether the `k`th word stands at command position: at the start of a line
  // (a newline is a boundary, #1607 second read), after the start, a
  // separator, a pipe, a paren or a heredoc's terminator line, or after a
  // reserved word that does — `time` past its own options (`time -p {`).
  const commandPosition = (k) => {
    if (memo.has(k)) return memo.get(k);
    let q = words[k].index - 1;
    while (q >= 0 && (top[q] === " " || top[q] === "\t")) q--;
    let yes = false;
    if (q < 0 || "\n;|()".includes(top[q]) || resumes.has(q + 1)) yes = true;
    else if (top[q] === "&") yes = !/[<>]/.test(top[q - 1] ?? "");
    else if (k > 0 && adjacent(k - 1)) {
      let p = k - 1;
      while (p > 0 && words[p][0].startsWith("-") && adjacent(p - 1)) p--;
      const prev = words[p][0];
      if (COMMAND_PREFIX.has(prev) && (p === k - 1 || prev === "time")) yes = commandPosition(p);
      // `function name {`: the brace opens the body.
      else if (words[k][0] === "{" && k > 1 && words[k - 2][0] === "function") yes = commandPosition(k - 2);
    }
    memo.set(k, yes);
    return yes;
  };
  const events = [...seps];
  words.forEach((m, k) => {
    // `]]` closes a `[[` wherever it stands; the others count at command position.
    if (m[0] === "]]") events.push({ at: m.index, end: m.index + 2, kind: "close]]" });
    else if (GROUP_OPEN.has(m[0]) && commandPosition(k))
      events.push({ at: m.index, end: m.index + m[0].length, kind: m[0] === "[[" ? "open[[" : "open" });
    else if (GROUP_CLOSE.has(m[0]) && commandPosition(k))
      events.push({ at: m.index, end: m.index + m[0].length, kind: "close" });
  });
  events.sort((x, y) => x.at - y.at);
  const boundaries = [];
  let depth = 0;
  let tests = 0;
  for (const e of events) {
    if (e.kind === "sep") {
      if (depth === 0) boundaries.push(e);
    } else if (e.kind === "open[[") {
      tests++;
      depth++;
    } else if (e.kind === "close]]") {
      if (tests > 0) {
        tests--;
        depth--;
      }
    } else if (e.kind === "open") depth++;
    else if (depth > 0) depth--;
  }
  return boundaries;
}

/**
 * For each index of a text `length` long, the index in `heredocs` of the
 * first heredoc whose body (`[start, end)`) holds it, or -1 for none: what
 * `heredocs.find` answers for that index, for every index at once (#1891).
 * The heredocs paint their bodies in order, each only where none before it
 * has painted, and `next` skips what is painted already, so every index is
 * painted once and the table costs time linear in the text, nested bodies
 * included, rather than a scan of every heredoc per lookup.
 */
function firstHolders(heredocs, length) {
  const holders = new Int32Array(length + 1).fill(-1);
  // An index at or after `k` that no body has painted, read with path halving.
  const next = new Int32Array(length + 2).map((_, k) => k);
  const free = (k) => {
    while (next[k] !== k) {
      next[k] = next[next[k]];
      k = next[k];
    }
    return k;
  };
  heredocs.forEach(({ start, end }, i) => {
    // A body ends inside the text; the bound only keeps the walk in the table.
    for (let k = free(start), stop = Math.min(end, length + 1); k < stop; k = free(k + 1)) {
      holders[k] = i;
      next[k] = k + 1;
    }
  });
  return holders;
}

/**
 * The `[start, end)` spans of a command where a shell is fed (#1607): for
 * each {@link SHELL_FED} word in `text` (the masked, program-normalised
 * command), the top-level list element that holds it ({@link structure}) —
 * so a pipeline, a subshell, a group or a compound command a shell is part of
 * (`echo '…' | bash`, `… | { cd x && bash; }`, `while …; done | sh`) is one
 * element, and a word inside a substitution (`x=$(a; … | sh)`) sets aside the
 * whole top-level element that holds the substitution, and no more — plus the
 * body of every heredoc whose `<<` is in that element (`bash <<'EOF'`). A
 * word inside a heredoc body is read where its heredoc's `<<` is. Overlapping
 * and touching spans are merged.
 */
function fedSpans(command, text, top, heredocs) {
  const boundaries = structure(top, heredocs);
  const spans = [];
  // The elements whose word interprets shell text, not just runs a program.
  const interpreted = [];
  // Each match's lookups cost a log, so a chain of n fed strings stays linear
  // (#1891): the body holding an index is read off a table built once, the
  // element off a binary search in the boundaries, and an element several
  // words feed is built and listed once, since a span or an interpreted
  // element listed again changes neither the merge below nor {@link
  // feedsAcross}.
  let holders;
  // The heredocs by where their operator stands, for an element to find its own.
  const byOp = heredocs.map((_, i) => i).sort((x, y) => heredocs[x].op - heredocs[y].op);
  const elements = new Map();
  const interpretedKeys = new Set();
  for (const m of text.matchAll(SHELL_FED)) {
    let anchor = m.index;
    if (heredocs.length) {
      holders ??= firstHolders(heredocs, text.length);
      for (let h; (h = holders[anchor]) >= 0;) anchor = heredocs[h].op;
    }
    // {@link structure}'s boundaries are in order and disjoint, so both their
    // starts and their ends ascend: the element runs from the end of the last
    // boundary ending at or before the anchor to the start of the first one
    // starting at or after it. A boundary the anchor stands inside (a heredoc
    // terminator line a newline reaches over) bounds neither side.
    const before = partitionPoint(boundaries.length, (i) => boundaries[i].end <= anchor);
    const start = before > 0 ? boundaries[before - 1].end : 0;
    const after = partitionPoint(boundaries.length, (i) => boundaries[i].at < anchor);
    const end = after < boundaries.length ? boundaries[after].at : text.length;
    const key = `${start},${end}`;
    let element = elements.get(key);
    if (!element) {
      // The heredocs whose `<<` is in the element, in the order of `heredocs`.
      const from = partitionPoint(byOp.length, (i) => heredocs[byOp[i]].op < start);
      const to = partitionPoint(byOp.length, (i) => heredocs[byOp[i]].op < end);
      const own = byOp.slice(from, to).sort((x, y) => x - y);
      element = [[start, end], ...own.map((i) => [heredocs[i].start, heredocs[i].end])];
      elements.set(key, element);
      spans.push(...element);
    }
    if (interpretedKeys.has(key)) continue;
    if (!SUDO.test(m[0]) || sudoRunsShell(text, m.index + m[0].length)) {
      interpretedKeys.add(key);
      interpreted.push(...element);
    }
  }
  spans.sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const [a, b] of spans) {
    const last = merged.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return feedsAcross(command, text, merged, interpreted) ? [[0, text.length]] : merged;
}

/** The {@link SHELL_FED} word that runs its arguments as a program, unless it runs a shell ({@link sudoRunsShell}). */
const SUDO = /^sudo(?:\.exe)?$/;

/**
 * What makes a shell's own element read text from a later one (#1607 second
 * read), in the masked text of that element: a function definition (`f() {
 * bash; }`, `function f { sh; }`, fed by a later `… | f`), an `exec` with a
 * redirection (`exec > >(bash)`, `exec 3> >(bash)`, fed by every later
 * output) and a `coproc` (fed through its descriptors).
 */
const HOLDS = new RegExp(
  [
    String.raw`(?:^|[\s;&|(\x60])(?:function|coproc)(?=[\s;&|)\x60]|$)`,
    String.raw`[\w.-]\s*\(\s*\)`,
    String.raw`(?:^|[\s;&|(\x60])exec\s[^;&|\n]*[<>]`,
  ].join("|"),
  "m",
);

/** A parameter expansion: `$name`, `${…}`, `$1`, `$@` and the other special parameters. */
const PARAMETER = /\$[A-Za-z_{0-9@*#?!$-]/;

/**
 * What stores text for a shell in another element to read, in the masked
 * text of the elements the mask stands over ({@link feedsAcross}): a builtin
 * that exports a variable or sets an alias (`export`, `declare`, `typeset`,
 * `alias`, `set -a`), a function definition, `exec` (a descriptor a later
 * command reads, `exec 3< <(…)`), `tee`, and a redirection that writes a file
 * other than `/dev/null` (not a descriptor's copy, `2>&1`). A plain
 * assignment is none: a shell in another element sees an unexported variable
 * only through an expansion, which {@link PARAMETER} catches in that element.
 */
const STORES = new RegExp(
  [
    String.raw`(?:^|[\s;&|(\x60])(?:export|declare|typeset|alias|function|exec|tee)(?=[\s;&|)\x60]|$)`,
    String.raw`(?:^|[\s;&|(\x60])set\s+(?:-[A-Za-z]*a|-o\s+allexport)\b`,
    String.raw`[\w.-]\s*\(\s*\)`,
    String.raw`(?:&>>?|>>?|>\|)(?!&)\s*(?!/dev/null(?![^\s;&|()<>]))[^\s;&|()<>]`,
  ].join("|"),
  "m",
);

/**
 * Whether a shell interpreter fed in `command` may be handed text from an
 * element the mask stands over (#1607): its own element expands a variable
 * ({@link PARAMETER}, raw, since `bash -c '$X'` expands in the inner shell),
 * or another element stores text ({@link STORES}) — `x='…'; eval "$x"`,
 * `echo '…' > f; bash f`, `f() { echo '…'; }; f | bash` — or its own element
 * holds the shell for a later one to feed ({@link HOLDS}): `f() { bash; };
 * echo '…' | f`, `exec > >(bash); echo '…'`, `coproc bash; echo '…' >&…`. The
 * whole command is then set aside, as before #1607, rather than mask a string
 * a shell will run. Only an interpreter counts: a `sudo` without `-s` or `-i`
 * runs its arguments as a program, whose word the rules read where it stands
 * ({@link sudoRunsShell}). A writer that names no redirection (`cp`, `sed -i`,
 * `curl -o`) is not followed; the hooks catch mistakes, not deliberate
 * obfuscation.
 */
function feedsAcross(command, text, fed, interpreted) {
  if (!interpreted.length) return false;
  if (interpreted.some(([a, b]) => PARAMETER.test(command.slice(a, b)))) return true;
  if (interpreted.some(([a, b]) => HOLDS.test(text.slice(a, b)))) return true;
  let outside = "";
  let at = 0;
  for (const [a, b] of fed) {
    outside += text.slice(at, a) + " ".repeat(b - a);
    at = b;
  }
  return STORES.test(outside + text.slice(at));
}

/**
 * The text the rules read: `{ text, flat, trusted, sure, fed, programs,
 * unreadable, refused, … }`. The mask is set aside — `text` and `flat` are the raw
 * command there, the pre-#1321 behaviour, which over-matches — over the whole
 * command when the lexer is not sure of it, and otherwise over each span
 * where live text feeds a string or stdin to a shell (`fed`, {@link
 * fedSpans}, #1607): the top-level list element holding the word that feeds
 * it, with its pipes, groups, substitutions and heredoc bodies — or the whole
 * command, when that shell may run text another element stores ({@link
 * feedsAcross}). Everywhere else the mask stands, so a quoted `gh pr merge` in
 * a `sed` or `grep` pattern is not read as a merge because a shell runs
 * elsewhere in the chain. `trusted` says the
 * whole command is masked, {@link trustedIn} says it of a range. The pre-hook
 * is a safety gate, so a doubt costs a false deny on a mention, never a
 * missed command.
 *
 * Either way each PROGRAM WORD — the word at command position, {@link
 * normalisePrograms} — is rewritten to its plain name at the same length
 * (#1606), so `gh.exe`, `/usr/bin/gh`, `"gh"`, `g"h"` and `GH.EXE` all read as
 * the `gh` every rule names, and the index of every other character is
 * unchanged. That runs before the shell-feed test, so a quoted `"bash" -c`
 * feeds a shell as a bare `bash -c` does. `programs` lists the
 * `[start, end)` spans it rewrote or found plain ({@link programStart}), and
 * `unreadable` the program words it could not read ({@link unreadablePrograms}).
 * `unsettled` says the rounds below did not settle, and `unclosedLead` that
 * the lead of a command a shell is handed opens a quote it never closes
 * ({@link fedStarts}, #1646): `checkBash` refuses either whole. `refused`
 * lists every form any round found that the hook refuses rather than reads
 * ({@link refusedForms}, #1659).
 */
export function view(command) {
  if (command !== view.last) {
    const { masked, flat, top, sure, words: wordEnds, heredocs } = maskInert(command);
    // The view for a set of fed-start positions ({@link fedStarts}): the masked
    // text with its program words rewritten, the spans where a shell is fed read
    // off THAT text — so a shell word that only a wrapper makes a program, and is
    // written quoted (`nice "bash" -c "…"`), feeds its string once the round
    // that read `nice` has rewritten it (#1634 second read) — and the text with
    // those spans raw, rewritten again; a word the lexer did not see start is
    // read raw only inside a span.
    const build = (starts, fedWords) => {
      const lexed = normalisePrograms(command, masked, flat, wordEnds, () => false, starts, fedWords);
      const fed = sure ? fedSpans(command, lexed.text, top, heredocs) : [[0, command.length]];
      if (!fed.length) return { fed, out: lexed };
      const restore = (s) => {
        let at = 0;
        let r = "";
        for (const [a, b] of fed) {
          r += s.slice(at, a) + command.slice(a, b);
          at = b;
        }
        return r + s.slice(at);
      };
      // `fed` is sorted and disjoint ({@link fedSpans} merges the spans that
      // touch), so the one span that can hold `p` is the last to start at or
      // before it: a binary search, where a scan per position made a chain of
      // n fed strings n² (#1891).
      const raw = (p) => {
        const k = partitionPoint(fed.length, (i) => fed[i][0] <= p) - 1;
        return k >= 0 && p < fed[k][1];
      };
      return { fed, out: normalisePrograms(command, restore(masked), restore(flat), wordEnds, raw, starts, fedWords) };
    };
    // The first word of each string a shell runs, and the word a wrapper runs,
    // are program words too (#1634, {@link fedStarts}). Each round can reveal
    // one more level of nesting (`sudo nice sh -c "…"`: the shell is a program
    // only once `nice` is), so it repeats until the positions stop changing —
    // each time from the masked text, since a rewritten word's pad hides its
    // start from the next pass — to a depth no command typed by hand reaches.
    // A command still unsettled past that depth is reported as `unsettled`,
    // and `checkBash` refuses it whole: a re-judge would hit the same depth
    // and read nothing, so `nice` nested nine times once let a merge through
    // (an independent judge on PR #1637).
    let starts = new Map();
    let built = build(starts, new Map());
    let found = fedStarts(command, built.out.text, built.fed, built.out.programs);
    let settled = false;
    const same = (a, b) => a.size === b.size && [...a.keys()].every((k) => b.has(k));
    // Each fed word as the round that first read it read it: a later round reads
    // a rewritten word from inside its pad, so the first reading stands (#1646).
    let fedWords = new Map();
    // Every form any round refuses (#1659): a later round reads a string's
    // program word as the rewrite left it, plain, and a nested shell may be
    // read only once a wrapper's round has made it a program, so no one round
    // sees them all.
    const refused = new Map();
    const keep = (f) => f.refused.forEach((r) => refused.set(`${r.form}: ${r.shape}${r.read ? " (read)" : ""}`, r));
    keep(found);
    for (let round = 0; round < 8 && !(settled = same(found.starts, starts)); round++) {
      starts = found.starts;
      fedWords = new Map([...found.words, ...fedWords]);
      built = build(starts, fedWords);
      found = fedStarts(command, built.out.text, built.fed, built.out.programs);
      keep(found);
    }
    const { fed, out } = built;
    const byName = programsByName(out.text, out.programs);
    // The words after each program word that the shell reads as a plain token
    // other than their text, written as that token (#1877, {@link plainArguments}).
    const { edits: args, argOnly } = plainArguments(command, masked, out, fed, found);
    const allArgs = [...args, ...argOnly].sort((x, y) => x[0] - y[0]);
    view.last = command;
    view.out = {
      text: rewriteAll(out.text, args),
      flat: rewriteAll(out.flat, args),
      args: args.map(([s, e]) => [s, e]),
      argSpans: spansOf(allArgs, command.length),
      argumentText: rewriteAll(command, allArgs),
      // The text before the argument rewrite, which the environment readers read ({@link envMask}).
      envText: out.text,
      trusted: fed.length === 0,
      sure,
      fed,
      programs: out.programs,
      unreadable: out.unreadable,
      respelled: out.respelled,
      spliced: out.spliced,
      unsettled: !settled,
      unclosedLead: found.unclosed,
      unsureJoin: found.unsureJoin,
      refused: [...refused.values()],
      byName,
      wordStarts: wordStartsOf(out.programs, command.length),
      starts,
      // The recorded positions whose word is no program word, once per view: every
      // rule reads them per chain segment ({@link knownPrograms}).
      loneStarts: [...starts].filter(([p]) => !byName.has(p)),
      // The positions read in a string's level, by view index ({@link found}).
      decoded: found.decoded.sort((x, y) => x[0] - y[0]),
      quotes: found.quotes,
      quoteKinds: found.quoteKinds,
    };
  }
  return view.out;
}

/**
 * The argument words of `command` the view writes as the plain token its
 * shell reads (#1877): `[start, end, token]` each, sorted, disjoint. The
 * program word is read in any spelling (#1606); so is every word after it in
 * its command, where it decodes to a {@link PLAIN_TOKEN} other than its own
 * text, so a guard keyed on a verb, a subcommand or a flag reads `gh pr
 * "merge"`, `git 'push'`, `gh pr me"rge"` and `gh issue create "--milestone"`
 * as it reads the plain word. A word that is not one plain token (`--body "a
 * b"`, `"$X"`, `"*.md"`) stays as the mask or the raw text has it.
 *
 * At the typed level the words after each program word `out` read (not one in
 * a string a shell runs) are read from the command with the one word reader
 * ({@link argumentWords}), up to the next program word or position the view
 * recorded: a wrapper's words are read up to the program it runs, which reads
 * its own. A word a string a shell runs is handed in (`found.strings`), a word
 * the program rewrite wrote already (an option or env's assignment), an
 * assignment and a word that is not {@link selfContained} are left alone. In
 * a string a shell runs, the words its own shell reads so ({@link fedStarts}'
 * `args`) are written where the raw text spells exactly what that shell reads
 * (`same`); where it does not (`bash -c "gh pr \"merge\" 1"`) the view keeps
 * the raw text, and the string's level, which holds the token (`plain`),
 * differs from it there: a rule matching that command matches it as its
 * shell reads it, and no rule passes on it unread ({@link found}'s decoded
 * hits, {@link takeDecodedHits}).
 */
function plainArguments(command, masked, out, fed, found) {
  const n = command.length;
  const inString = new Uint8Array(n + 1);
  for (const [a, b] of found.strings) inString.fill(1, a, b);
  const stop = new Uint8Array(n + 1);
  for (const [s] of out.programs) stop[s] = 1;
  for (const s of found.starts.keys()) stop[s] = 1;
  const inFed = new Uint8Array(n + 1);
  for (const [a, b] of fed) inFed.fill(1, a, b);
  const edits = [];
  const argOnly = [];
  const taken = new Set();
  // Each word read once: a walk that meets one read already stops there.
  const read = new Uint8Array(n + 1);
  for (const [s, e, cut] of out.programs) {
    // A shell's words are its options and the strings it runs, read in their
    // own levels or refused (`eval "x"`), never an argument a guard keys on.
    if (inString[s] || SHELL_NAMES.has(out.text.slice(cut, e).trim())) continue;
    let prev = e;
    for (const [k, w] of argumentWords(command, e, n)) {
      if (read[k]) break;
      // A program position the view reads after a `)` or a backtick that
      // closed a substitution inside the word before (`core.pager=<(true)
      // "push"`, `-c x=$(echo y) "push"`) is no boundary bash sees: the walk
      // reads on, and the word keeps the program rewrite in the view while
      // `argumentText` holds its token (CodeRabbit CLI on #1877). Any other
      // program word is where this command's words end.
      const overRead = stop[k] && /[)\x60]/.test(command[prev - 1] ?? "");
      if (stop[k] && !overRead) break;
      read[k] = 1;
      prev = w;
      if (inString[k] || inString[w - 1]) continue;
      const word = command.slice(k, w);
      // A word the program rewrite wrote already stays as it wrote it.
      if (!overRead && out.text.slice(k, w) !== (inFed[k] ? command : masked).slice(k, w)) continue;
      if (!selfContained(word) || ASSIGNMENT.test(word)) continue;
      const token = plainToken(decodeWord(word));
      if (token === undefined || token === word) continue;
      if (overRead) {
        argOnly.push([k, w, token]);
        continue;
      }
      taken.add(k);
      edits.push([k, w, token]);
    }
  }
  for (const { start, end, token, same } of found.args)
    if (same && !taken.has(start) && selfContained(command.slice(start, end))) {
      taken.add(start);
      edits.push([start, end, token]);
    }
  const order = (x, y) => x[0] - y[0];
  return { edits: edits.sort(order), argOnly: argOnly.sort(order) };
}

/** `text` with each `[start, end, token]` of `edits` (sorted, disjoint) written right-aligned in its span (#1877). */
function rewriteAll(text, edits) {
  if (!edits.length) return text;
  let out = "";
  let at = 0;
  for (const [s, e, token] of edits) {
    out += text.slice(at, s) + token.padStart(e - s);
    at = e;
  }
  return out + text.slice(at);
}

/**
 * The raw `command` with each argument word the view rewrote written as its
 * token, right-aligned at the same length (#1877): what a rule reads where it
 * reads the raw text at the view's indices, so `git "push" --tags` is a tag
 * push, `gh issue create "--milestone" x` names a milestone, and a group or a
 * value read inside such a word is the token the shell hands the program
 * ({@link matchesAt}, {@link gitGlobals}, which decodes a value as bash
 * does), never the word cut at the token's index (`ad"` of `"bad"`) or whole
 * with its quotes; a reader of a path takes the typed word instead ({@link
 * widen}). Every other character, a quote kept, is the raw text's.
 */
export const argumentText = (command) => view(command).argumentText;

/**
 * For each index of a text of length `n` inside one of the spans `edits`,
 * where that span starts and ends (`start`, `end`, `-1` elsewhere); `null`
 * for no span ({@link widen}).
 */
function spansOf(edits, n) {
  if (!edits.length) return null;
  const start = new Int32Array(n + 1).fill(-1);
  const end = new Int32Array(n + 1).fill(-1);
  for (const [s, e] of edits) {
    start.fill(s, s, e);
    end.fill(e, s, e);
  }
  return { start, end };
}

/**
 * `[a, b)` of the view `v`, widened to the typed text of each argument word
 * the view rewrote that it cuts into (#1877): the token is right-aligned in
 * its word's span, so a group read at its index would cut the typed word
 * (`./ir-5"` of `"../ir-5"`). For a reader of a path, which keeps an
 * unquoted backslash as the Windows separator the agent typed rather than
 * the escape bash reads (`C:\repo\ir-1`), and strips simple quotes itself
 * ({@link words}, `argIn`): the typed groups of {@link matchesAt}.
 */
function widen(v, a, b) {
  const spans = v.argSpans;
  if (!spans || a >= b) return [a, b];
  if (spans.start[a] >= 0 && spans.start[a] < a) a = spans.start[a];
  if (b > 0 && spans.end[b - 1] > b) b = spans.end[b - 1];
  return [a, b];
}

/**
 * Whether the mask stands over `[a, b)` of `command` ({@link view}): the lexer
 * is sure of it and no fed span overlaps the range (#1607). A consumer that
 * reads one command's words reads them through the mask only then, and raw
 * otherwise, as the whole command was read before #1607.
 */
export function trustedIn(command, a, b) {
  const { sure, fed } = view(command);
  return sure && !fed.some(([s, e]) => s < b && a < e);
}

/**
 * Where a program word may start in `text`: after each place the anchor of
 * {@link cmd} allows (the start, a newline, `|`, `;`, `&`, `(`, `)` or a
 * backtick), past any blanks and the command's lead, read token by token
 * with the one word reader ({@link leadEnd}, #1646), so the word it stops at
 * is the program even where {@link COMMAND_LEAD}'s regex, which every {@link
 * cmd} anchor holds, stops short (`X=a$(a $(b $(c)))b gh …`): every rule
 * tests its shape there too ({@link matchesAt}). Each place is read on its
 * own: an assignment lead such as `x=$(` runs past the `(` a substitution's
 * own command follows. Each is `{ start, env }`, `env` whether env is the
 * last wrapper of the lead, so the word after is one of env's arguments or
 * its program.
 */
function* programPositions(text) {
  // Every newline of a run of blank lines starts a command, and each one's
  // lead is read past the same blanks to the same word: the run `[from, to]`
  // and the lead read past it are kept, so a run of n blank lines is walked
  // once rather than n times (#1891). {@link leadEnd} steps over the blanks
  // before it reads anything, so every start in the run reads the same lead.
  let from = -1;
  let to = -1;
  let lead;
  for (let p = 0; p <= text.length; p++) {
    if (!commandStartsAt(text, p)) continue;
    if (p < from || p > to) {
      from = p;
      to = blanksFrom(text, p);
      lead = leadEnd(text, to);
    }
    yield { start: lead.end, env: lead.env };
  }
}

/**
 * Whether a command, its lead first, may start at `p` of `text` ({@link
 * programPositions}, {@link looksUp}): at the start, or after a newline,
 * `|`, `;`, `&`, `(`, `)` or a backtick that ends or opens a command list.
 */
function commandStartsAt(text, p) {
  // Bash 5.3's `${ …; }` opens a command list as a `(` does (#1659).
  if (p > 0 && !"\n|;&()\x60".includes(text[p - 1]) && !funsubAt(text, p - 2)) return false;
  // The `|` of `>|` is a redirection's, and its target no program (#1821).
  if (clobberBar(text, p - 1)) return false;
  // A redirect's own `&` (`2>&1`, `&>log`) ends no command; the second `&`
  // of `&&` does, a `>` after it included (`true &&>| f gh …`, #1821).
  if (text[p - 1] === "&" && (text[p] === ">" || /[<>]/.test(text[p - 2] ?? "")) && !closesAndAnd(text, p - 1))
    return false;
  // Nor does an escaped one (`\(`, `\;`, a line continuation): in the raw
  // text a shell is handed, a jq `\(.name)` once read as a program word, its
  // case folded, which a command read in a substitution then differed by
  // (#1659).
  return !(p > 0 && escapedAt(text, p - 1));
}

/** An option word that can be written back where it stands without changing how the text splits ({@link normalisePrograms}). */
const OPTION_WORD = /^-[^\s;&|()<>"'`$\\]*$/;

/**
 * The bash builtins and reserved words. Bash finds them by their exact
 * spelling, so `CD` is not `cd` there, while Windows finds an external program
 * in any case: a name on this list keeps its case in bash, every other one is
 * folded to lower case (#1606). PowerShell folds all of them
 * ({@link powershellAsBash}).
 */
const BASH_CASED = new Set(
  (
    "alias bg bind break builtin caller cd command compgen complete compopt continue declare dirs disown echo " +
    "enable eval exec exit export false fc fg getopts hash help history jobs kill let local logout mapfile popd " +
    "printf pushd pwd read readarray readonly return set shift shopt source suspend test times trap true type " +
    "typeset ulimit umask unalias unset wait if then else elif fi case esac for select while until do done in " +
    "function time coproc . : [ [[ ]] { } !"
  ).split(" "),
);

/** What a program name is made of: anything else (a space, a quote, an operator) would change how the rewritten text splits. */
const PROGRAM_NAME = /^[\w.+@%:,~^!{}[\]-]+$/;

/**
 * Where the expansion opening at `k` in `w` ends — `$( … )`, `$(( … ))`,
 * `${ … }`, `$name`, a backtick — roughly as bash finds it. Only used on a
 * word the caller has already marked as expanding, so a misjudged end costs
 * where the rest of that word is read from, never whether it expands.
 */
function expansionEnd(w, k) {
  if (w[k] === "\x60") return tickEnd(w, k);
  const open = w[k + 1];
  if (open === "(" || open === "{") return closeAt(w, k + 2, open);
  const name = /^(?:[A-Za-z_]\w*|[0-9@*#?$!-])/.exec(w.slice(k + 1));
  return k + 1 + (name ? name[0].length : 0);
}

/** Just past the backtick that closes the one opening at `k` in `w`, an escaped one skipped. */
function tickEnd(w, k) {
  for (let j = k + 1; j < w.length; j++)
    if (w[j] === "\\") j++;
    else if (w[j] === "\x60") return j + 1;
  return w.length;
}

/**
 * Just past the `)` or `}` that closes the `open` whose body starts at `i` in
 * `w`, nested ones counted and quoted text, escapes and backticks skipped:
 * roughly the lexer's reading, for a word read on its own.
 */
function closeAt(w, i, open) {
  const close = open === "(" ? ")" : "}";
  let depth = 0;
  for (let j = i; j < w.length; j++) {
    const c = w[j];
    if (c === "\\") j++;
    else if (c === "'") {
      const e = w.indexOf("'", j + 1);
      j = e < 0 ? w.length : e;
    } else if (c === '"') {
      for (j++; j < w.length && w[j] !== '"'; j++) if (w[j] === "\\") j++;
    } else if (c === "\x60") j = tickEnd(w, j) - 1;
    else if (c === open) depth++;
    else if (c === close && depth-- === 0) return j + 1;
  }
  return w.length;
}

/**
 * {@link commandSubs} of a command's text where they run: never in a quoted
 * heredoc's body, a comment or a single-quoted string, which {@link
 * maskInert} masks (a script fed to `node - <<'EOF'` holds `$(` and
 * backticks of its own, #1659); in the raw text when the mask is unsure.
 */
function liveSubs(t) {
  const { masked, sure } = maskInert(t);
  return commandSubs(sure ? masked : t);
}

/**
 * Where the body of the substitution {@link commandSubs} found at `s` of `t`
 * starts: past `$(`, a backtick, `${` or the `${|` whose `|` is no pipe.
 */
function bodyStart(t, s) {
  if (t[s] !== "$") return s + 1;
  return t[s + 1] === "{" && t[s + 2] === "|" ? s + 3 : s + 2;
}

/** Whether the `$` at `i` of `t` opens bash 5.3's `${ …; }` or `${| …; }`, which runs its text ({@link commandSubs}). */
function funsubAt(t, i) {
  return t[i] === "$" && t[i + 1] === "{" && /^[\s|]/.test(t[i + 2] ?? "");
}

/**
 * The outermost command substitutions in a word, `$( … )` and backticks, as
 * `[from, to)` offsets: wherever they sit, inside double quotes, a `${ … }` or
 * a `$(( … ))` included, but not inside single quotes (#1606 review). Their
 * text runs, so the rewrite of a program word keeps it ({@link
 * normalisePrograms}). Bash 5.3's `${ …; }` and `${| …; }` (a `${` and a
 * blank or `|`) run their text too, so they are among them; each body starts
 * where {@link bodyStart} says (#1659).
 */
function commandSubs(w) {
  const subs = [];
  let quoted = false;
  for (let i = 0; i < w.length; i++) {
    const c = w[i];
    if (c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c === "'") {
      const e = w.indexOf("'", i + 1);
      i = e < 0 ? w.length : e;
    } else if (c === "$" && ((w[i + 1] === "(" && w[i + 2] !== "(") || funsubAt(w, i))) {
      const end = closeAt(w, i + 2, w[i + 1]);
      subs.push([i, end]);
      i = end - 1;
    } else if (c === "\x60") {
      const end = tickEnd(w, i);
      subs.push([i, end]);
      i = end - 1;
    }
  }
  return subs;
}

/** A `$` that opens an expansion, as bash reads one: a substitution, a `${`, a name or a special parameter. */
const EXPANDS = /[({A-Za-z_0-9@*#?$!-]/;
/** The ANSI-C escapes of a `$'…'` word that stand for one plain character; any other escape is read as unknown. */
const ANSI_PLAIN = { "\\": "\\", "'": "'", '"': '"', "?": "?" };
/** The one-letter ANSI-C escapes of a `$'…'` word, as bash decodes them ({@link ansiEscape}). */
const ANSI_LETTERS = {
  ...ANSI_PLAIN,
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
};

/**
 * The ANSI-C escape of a `$'…'` word whose letter is at `j` of `w`, as bash
 * decodes it: `[text, next]`, `next` the index after it. A letter, an octal
 * `\NNN`, a hex `\xHH`, a `\uHHHH` or `\UHHHHHHHH` and a control `\cX`; any
 * other is kept as written, backslash and all.
 */
function ansiEscape(w, j) {
  const c = w[j];
  if (c === undefined) return ["\\", j];
  if (Object.hasOwn(ANSI_LETTERS, c ?? "")) return [ANSI_LETTERS[c], j + 1];
  const digits = (re, from) => re.exec(w.slice(from, from + 8))?.[0];
  const octal = digits(/^[0-7]{1,3}/, j);
  if (octal) return [String.fromCharCode(parseInt(octal, 8) & 0xff), j + octal.length];
  const hex = { x: /^[0-9A-Fa-f]{1,2}/, u: /^[0-9A-Fa-f]{1,4}/, U: /^[0-9A-Fa-f]{1,8}/ }[c];
  const h = hex && digits(hex, j + 1);
  if (h) return [String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)), j + 1 + h.length];
  if (c === "c" && w[j + 1] !== undefined)
    return [String.fromCharCode(w[j + 1].toUpperCase().charCodeAt(0) ^ 0x40), j + 2];
  return [`\\${c}`, j + 1];
}

/**
 * A word decoded as bash reads it, one `{ c, live }` per character it yields:
 * quotes removed and `\` escapes applied, with `live` set on a character that
 * stands for an expansion (`$…`, a backtick, one `$` per expansion), a glob
 * (`*`, `?`, a `[` that a later `]` closes) or a brace expansion (a `{` and
 * `}` around an unquoted `,` or `..`). An ANSI-C escape other than a quote or
 * a backslash is read as live too: the word it spells is not plain (a string
 * a shell is handed in that form is refused, #1659). `at` is the offset in `w`
 * of the character each one comes from, `from` where what it is decoded from
 * starts (an escape's backslash) and `end` the offset just past it: the
 * escape or the expansion whole.
 */
export function decodeWord(w) {
  const out = [];
  const lit = (c, at, end = at + 1, from = at) => {
    if (c) out.push({ c, live: false, at, end, from });
  };
  const live = (c, at, end = at + 1, from = at) => out.push({ c, live: true, at, end, from });
  // Unquoted `[`, `]`, `{`, `,`, `.` and `}`, as indices into `out`, for globs and braces.
  const bare = [];
  let i = 0;
  while (i < w.length) {
    const ch = w[i];
    if (ch === "\\") {
      if (w[i + 1] !== "\n") lit(w[i + 1], i + 1, i + 2, i);
      i += 2;
    } else if (ch === "'") {
      const e = w.indexOf("'", i + 1);
      const end = e < 0 ? w.length : e;
      for (let k = i + 1; k < end; k++) lit(w[k], k);
      i = end + 1;
    } else if (ch === "$" && w[i + 1] === "'") {
      let k = i + 2;
      for (; k < w.length && w[k] !== "'"; k++)
        if (w[k] !== "\\") lit(w[k], k);
        else if (Object.hasOwn(ANSI_PLAIN, w[++k] ?? "")) lit(ANSI_PLAIN[w[k]], k, k + 1, k - 1);
        else live("\\", k, k + 1, k - 1);
      i = k + 1;
    } else if (ch === "$" && w[i + 1] === '"') {
      // A locale string, `$"…"`: double-quoted text bash may translate (#1606 review).
      i++;
    } else if (ch === '"') {
      let k = i + 1;
      while (k < w.length && w[k] !== '"') {
        if (w[k] === "\\" && '"\\$`\n'.includes(w[k + 1] ?? "x")) {
          if (w[k + 1] !== "\n") lit(w[k + 1], k + 1, k + 2, k);
          k += 2;
        } else if ((w[k] === "$" && EXPANDS.test(w[k + 1] ?? "")) || w[k] === "\x60") {
          const e = expansionEnd(w, k);
          live("$", k, e);
          k = e;
        } else lit(w[k], k++);
      }
      i = k + 1;
    } else if ((ch === "$" && EXPANDS.test(w[i + 1] ?? "")) || ch === "\x60") {
      const e = expansionEnd(w, i);
      live("$", i, e);
      i = e;
    } else if (ch === "*" || ch === "?") {
      live(ch, i++);
    } else {
      if ("[]{},.".includes(ch)) bare.push(out.length);
      lit(ch, i++);
    }
  }
  const at = (c) => bare.filter((k) => out[k].c === c);
  // A `[` is a glob only when a `]` closes it.
  for (const k of at("[")) if (at("]").some((j) => j > k)) out[k].live = true;
  // A brace expansion: `{…,…}` or `{a..b}`, its braces unquoted.
  for (const k of at("{")) {
    const close = at("}").find((j) => j > k);
    if (close === undefined) continue;
    const dots = at(".").filter((j) => j > k && j < close);
    if (at(",").some((j) => j > k && j < close) || dots.some((j) => dots.includes(j + 1)))
      out[k].live = out[close].live = true;
  }
  return out;
}

/**
 * The program a word at command position runs, read off its last path
 * segment: `{ name, cut }`, folded as {@link BASH_CASED} says and without a
 * Windows executable extension, `cut` the offset in the word where that
 * segment's raw text starts; `{ unreadable: true }` when that segment holds
 * an expansion or a glob, so the program is decided at run time; or `null`
 * for a word that names no program the text could carry.
 */
function programName(chars) {
  let sep = -1;
  chars.forEach((x, k) => {
    if (!x.live && (x.c === "/" || x.c === "\\")) sep = k;
  });
  const last = chars.slice(sep + 1);
  if (last.some((x) => x.live)) return { unreadable: true };
  const name = last
    .map((x) => x.c)
    .join("")
    .replace(/\.(?:exe|cmd|bat|com|ps1)$/i, "");
  if (!PROGRAM_NAME.test(name)) return null;
  const lower = name.toLowerCase();
  return { name: BASH_CASED.has(lower) ? name : lower, cut: sep < 0 ? 0 : chars[sep].at + 1 };
}

/**
 * A word bash takes for an assignment, not a command: an unquoted valid name
 * (an array index allowed) before `=` or `+=` (#1606 review). `./x=y/gh` and a
 * quoted `"/c/a=b/gh.exe"` are programs.
 */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/;

/**
 * Whether a word read in the raw text of a view — where the mask is set aside,
 * over the whole command or a fed span ({@link view}) — may be rewritten
 * (#1606 second read): it holds no character a raw-text rule reads as a
 * command boundary (a newline, `;`, `&`, `|`, a paren or a backtick) and every
 * quote it opens it closes itself. A word found from a position inside a
 * quoted string fails one or the other — it opens a quote at the string's end,
 * or runs on over the commands to the next one — and is left as it stands, as
 * an untrusted view was before #1606; so a rewrite there only ever turns a
 * self-contained word into the name it runs, and every boundary and every
 * command the raw text shows stays where it was.
 */
function selfContained(word) {
  if (/[\n;&|()\x60]/.test(word)) return false;
  let quote = null;
  for (let i = 0; i < word.length; i++) {
    const c = word[i];
    if (quote === "'") {
      if (c === "'") quote = null;
    } else if (c === "\\") i++;
    else if (c === quote) quote = null;
    else if (!quote && (c === "'" || c === '"')) quote = c;
  }
  return quote === null;
}

/**
 * Whether the raw text `word` of a word a fed string holds can be rewritten
 * in place (#1646): it is whole on its own ({@link selfContained}) and reads
 * as its shell reads it (`chars`, {@link levelWord}), character for
 * character and expansion for expansion — `"gh"` inside `'…'` can, `\"gh\"`
 * inside `"…"` (`"gh"` read raw, `gh` by its shell) cannot.
 */
function rewritable(word, chars) {
  if (!selfContained(word)) return false;
  const own = decodeWord(word);
  return own.length === chars.length && own.every((x, k) => x.c === chars[k].c && x.live === chars[k].live);
}

/**
 * A fed word the rewrite cannot stand in for ({@link rewritable}), read as
 * its shell reads it and listed in `out` (#1646), none of them rewritten: an
 * assignment or an option is none. One whose program expands or globs is
 * `unreadable`, judged as gh and as git as at command position (`bash -c
 * "$(echo gh) pr merge 7"`, `eval "\$GH pr merge 7"`). One whose raw text is
 * its own and nothing else is `respelled` with the name its shell runs
 * (`"\"gh\" pr merge 7"`, pwsh's `& \"C:\…\gh.exe\"`), so `checkBash` judges
 * the command with that name in its place. One spliced from quoted pieces
 * (`'g'"h"`) has no raw text of its own a name could stand in, so it is
 * `spliced`, and `checkBash` refuses it.
 */
function respelledIn(fedWord, word, start, end, out) {
  const decoded = fedWord.chars.map((x) => x.c).join("");
  if (ASSIGNMENT.test(fedWord.text) || (decoded.startsWith("-") && !fedWord.chars[0].live)) return;
  const read = programName(fedWord.chars);
  if (!read) return;
  if (!fedWord.contiguous) out.spliced.push({ start, end, word });
  else if (read.unreadable) out.unreadable.push({ start, end, word });
  else {
    // The name the raw text spells too, where it spells one: the two readings
    // differ only on an escape, and the hook errs to the one a guard reads
    // (`"C:\\tools\\gh.exe"` is `gh` read raw, `C:toolsgh.exe` to its shell).
    const own = selfContained(word) ? programName(decodeWord(word)) : null;
    out.respelled.push({ start, end, word, name: read.name, rawName: own?.name ?? read.name });
  }
}

/**
 * What an argument word may decode to and still be written back in its place
 * (#1877): one plain token, no blank, quote, escape, expansion, glob, brace,
 * `~`, `#` or operator in it, so the rewritten text splits, expands and
 * comments exactly as the raw text does.
 */
const PLAIN_TOKEN = /^[\w@%+=:,./-]+$/;

/**
 * The plain token the decoded characters `chars` ({@link decodeWord}) spell,
 * or `undefined` when one of them is live or the token is not {@link
 * PLAIN_TOKEN}'s (#1877).
 */
function plainToken(chars) {
  if (!chars.length || chars.some((x) => x.live)) return undefined;
  const token = chars.map((x) => x.c).join("");
  return PLAIN_TOKEN.test(token) && !ASSIGNMENT_SHAPE.test(token) ? token : undefined;
}

/**
 * A token spelled as an assignment (`GIT_DIR=x`), which stays as the mask has
 * it (#1877): the readers of the environment a command reaches take one
 * anywhere in its live text, and a quoted one is how a mention says it is
 * none (`echo "GIT_DIR=x"`, `git commit -m "GIT_DIR=x"`). env's own are read
 * by the program rewrite.
 */
const ASSIGNMENT_SHAPE = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/;

/**
 * The words of a command's arguments in `t`, from `k` up to `end`, as
 * `[start, end]` pairs (#1877): read with the one word reader ({@link
 * argumentWordEnd}), so a quoted run, a substitution, a process substitution
 * or an extglob group is part of its word, and stopping where the command
 * ends, at a word that starts a comment, and at a word whose quote never
 * closes. A redirection's operator and its target are no arguments, and are
 * stepped over; a process substitution is a word, not a redirection.
 */
function* argumentWords(t, k, end) {
  const blanks = () => {
    while (k < end && (t[k] === " " || t[k] === "\t")) k++;
  };
  for (;;) {
    blanks();
    if (k >= end || t[k] === "#" || endsCommand(t, k)) return;
    const redirect = !PROCESS_SUBSTITUTION.test(t.slice(k, k + 2)) && REDIRECT_OPERATOR.exec(t.slice(k, k + 8));
    if (redirect) {
      k += redirect[0].length;
      blanks();
    }
    const e = argumentWordEnd(t, k);
    if (e <= k) return;
    if (!redirect) yield [k, Math.min(e, end)];
    k = e;
  }
}

/**
 * The argument words of one command's own text, `{ raw, word }` each (#1877):
 * found by {@link argumentWords} in `spans` (`text` with its inert text
 * masked, same length), so a redirection and its target are no word, glued
 * to the word before it or not (`--dry-run>push.log`, `-w>"$LOG"`), as bash
 * splits them; `raw` is the word's text in `text` and `word` it decoded
 * ({@link shellWordPairs}). The walk stops where {@link argumentWords} does: at
 * the command's end, a comment, and a quote that never closes. A mask blanks
 * a comment's `#` with its text, so the `#` that starts a word outside the
 * masked text is put back first (`--body x # $NOTE` ends at the `#`, PR
 * #1946); one inside a quote or a heredoc body follows a blanked character.
 */
export function argumentWordPairs(text, spans = text) {
  if (spans !== text)
    spans = spans.replace(/_/g, (u, i) => (text[i] === "#" && (i === 0 || /\s/.test(spans[i - 1])) ? "#" : u));
  return [...argumentWords(spans, 0, Math.min(text.length, spans.length))].map(([k, e]) => {
    const raw = text.slice(k, e);
    return {
      raw,
      word: shellWordPairs(raw)
        .map((p) => p.word)
        .join(" "),
    };
  });
}

/**
 * Whether the typed word `raw` may become several words or none when bash
 * expands it (PR #1946): an expansion or a glob outside its quotes (`$OPT`,
 * `${X}`, `$( … )`, a backtick, `*`, `?`, `[`), or an array or positional
 * expansion inside double quotes (`"${OPTS[@]}"`, `"$@"`, `"${@:2}"`,
 * `"${!OPT@}"`), which is one word per element quoted or not; `"$OPT"` and
 * `"$*"` stay one word. The word is walked piece by piece as bash reads it
 * ({@link pieceEnd}) over its {@link maskInert} mask, which blanks a quoted
 * heredoc's body, so a quote inside a substitution inside double quotes
 * (`"$(cat <<'EOF' … It's "run `x`" … )"`) is the substitution's own, where a
 * flat regex paired it with the outer quotes and read the text between as
 * unquoted. A word the lexer is unsure of, or a quote that never closes,
 * counts as splitting.
 */
export function splitsUnquoted(raw) {
  const { masked: m, sure } = maskInert(raw);
  if (!sure) return true;
  for (let i = 0; i < raw.length;) {
    const c = raw[i];
    const e = pieceEnd(m, i);
    if (e < 0) return true;
    if (c === '"') {
      if (quotedSplits(raw, m, i + 1, e - 1)) return true;
    } else if (c !== "'" && c !== "\\" && !(c === "$" && raw[i + 1] === "'") && /[$\x60*?[]/.test(c)) return true;
    i = e;
  }
  return false;
}

/** A plain expansion's name after its `$`: `$NAME`, `$1` (one digit: `$1user` is `${1}user`), `$@`, `$*`. */
const PLAIN_EXPANSION = /\$(?:[A-Za-z_]\w*|[\d@*])/y;

/**
 * What adds no text to a word: an escaped line break anywhere, and outside
 * double quotes empty single quotes, plain or `$'…'`, and the `$` of `$"…"`.
 */
const NO_TEXT = /\$?''|\$(?=")|\\\r?\n/y;
const NO_TEXT_QUOTED = /\\\r?\n/y;

/**
 * Whether the typed word `raw` is expansions and nothing else, quoted or not,
 * empty quotes beside them included, which leave the shell's split as it is
 * (`$CALL`, `$CALL''`, `${A}$(cat call)`, `"$@"`), so that its text says nothing of what
 * it holds (#2004). Walked piece by piece, as {@link splitsUnquoted} does.
 */
export function onlyExpansions(raw) {
  const { masked: m } = maskInert(raw);
  let expansions = 0;
  let quoted = false;
  for (let i = 0; i < raw.length;) {
    const noText = quoted ? NO_TEXT_QUOTED : NO_TEXT;
    PLAIN_EXPANSION.lastIndex = noText.lastIndex = i;
    if (raw[i] === '"') {
      quoted = !quoted;
      i++;
    } else if (noText.test(raw)) i = noText.lastIndex;
    else if (PLAIN_EXPANSION.test(raw)) {
      i = PLAIN_EXPANSION.lastIndex;
      expansions++;
    } else if (raw[i] === "\x60" || /^\$[({]/.test(raw.slice(i, i + 2))) {
      i = pieceEnd(m, i);
      expansions++;
    } else return false;
  }
  return expansions > 0;
}

/** An array or positional expansion at the start of the text: `$@`, `${@…}`, `${name[@]…}`, `${!prefix@}`. */
const ARRAY_EXPANSION = /^\$(?:@|\{(?:@|[^}]*\[@\]|!\w*@\}))/;

/**
 * Whether the double-quoted text `[from, to)` of `t` holds an {@link
 * ARRAY_EXPANSION} of its own, the substitutions in it skipped whole, their
 * ends read on `m`, its mask: what runs inside a `$( … )` or a backtick is
 * that command's.
 */
function quotedSplits(t, m, from, to) {
  for (let k = from; k < to; k++) {
    if (t[k] === "\\") k++;
    else if (t[k] === "$" && ARRAY_EXPANSION.test(t.slice(k, to))) return true;
    else if (t[k] === "$" && t[k + 1] === "(") k = closeAt(m, k + 2, "(") - 1;
    else if (t[k] === "\x60") k = tickEnd(m, k) - 1;
  }
  return false;
}

/** A word starting at `at` in raw text, found without the lexer: quotes, escapes and simple substitutions kept whole. */
const CRUDE_WORD =
  /(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]|\$\((?:[^()]|\([^()]*\))*\)|\$\{[^}]*\}|\x60[^\x60]*\x60|[^\s;&|()<>"'\\\x60])+/y;

/**
 * The program words of `command`, found in `text` (its masked or raw form,
 * same length) and rewritten there and in `flat` (#1606). A program word is
 * the word at command position ({@link programPositions}); it is decoded as bash
 * reads it, cut to its last `/` or `\` segment, stripped of `.exe`, `.cmd`,
 * `.bat`, `.com` and `.ps1`, folded to lower case ({@link BASH_CASED}), and
 * written back RIGHT-aligned in its last segment, padded with spaces on the
 * left: the anchor's `\s*` and {@link COMMAND_LEAD}'s `\s+` take the pad, so a
 * {@link cmd} match starts where it did, its head covers the whole raw word,
 * and the arguments keep their indices. Left-aligned, a regex that ends at the
 * name — `pnpm${BIN}` — would read its arguments from `.cmd run …`. The
 * directory part before that segment is blanked too, except its command
 * substitutions ({@link commandSubs}), which run and stay as they are:
 * `$(git push …)/scripts/run.sh` keeps its push in sight, and a substitution
 * that feeds a string to a shell still sets the mask aside (#1606 review).
 *
 * It repeats until nothing changes, so a wrapper spelled with a path
 * (`/usr/bin/env /usr/bin/gh …`) puts the next word at command position too.
 * A word bash takes for an assignment ({@link ASSIGNMENT}), and a `$word`
 * followed by `=` (a PowerShell one), is never a program; nor is a word
 * starting with `-`, an option the lead could not step over because it is
 * quoted, which is written back as the option it is, its case kept. After
 * env, any `NAME=VALUE`, quoted or not, is an assignment env makes, written
 * back as `NAME=___`, and an argument that expands is listed in `unreadable`
 * with `env` set, since it may be either (#1606 review). `words` are the
 * lexer's word spans, the only words taken where `raw(position)` is false; in
 * the raw text of a span the mask is set aside over ({@link view}: the whole
 * command, or a fed span, #1607), a position the lexer did not see start a
 * word is read by {@link CRUDE_WORD}, and only a {@link selfContained} word is
 * rewritten. A program word whose last segment expands or globs is
 * left as it is and listed in `unreadable` as `{ start, end, word }`.
 */
function normalisePrograms(command, text, flat, words, raw, extra = new Map(), fedWords = new Map()) {
  let t = text;
  let f = flat;
  // `[start, end, cut, keep, kind]` each: the word, where its last segment
  // starts, the command substitutions of its directory part, kept live, and
  // how it is the program when `extra` put it there (#1634, {@link fedStarts}).
  const programs = [];
  const unreadable = [];
  // Program words a fed string spells so the rewrite cannot stand in for them
  // (#1646, {@link respelledIn}).
  const respelled = [];
  const spliced = [];
  const seen = new Set();
  // Inside a program word read already, and not inside a substitution it kept:
  // the rewritten text is blank or the name there, so the lead may stop in it.
  // Kept as a span array, so a chain of n commands asks n times, not n² (#1634 review).
  const inside = new Uint8Array(command.length);
  const covered = (p) => inside[p] === 1;
  // Where a fed string's own shell starts a word (#1646): a word the raw text
  // reads across one of them is a misreading of that string (`))\ngh` inside
  // `$'…'` read raw as the one word `\ngh`), and the shell's words stand.
  const fedStart = new Uint8Array(command.length + 1);
  for (const s of fedWords.keys()) fedStart[s] = 1;
  const spansFedStart = (a, b) => {
    for (let k = a + 1; k < b; k++) if (fedStart[k]) return true;
    return false;
  };
  for (let changed = true, passes = 0; changed && passes < 32; passes++) {
    // Every rewrite of the pass, `[start, end, text, flat]`, applied in one
    // splice at its end: a string rebuilt per word made a chain of n words n²
    // (#1634 review). Words never overlap (`seen`, `covered`), so the order of
    // application is free, and a comparison reads the text as it stood.
    const edits = [];
    // The first word of each fed string after the anchored positions, so a
    // whole quoted word (`sudo "gh" …`) is read before the word inside its quotes.
    // An anchored position keeps the kind `extra` gives it only where that says a
    // package runner moved it (`pnpm -C x exec bash -c 'a; git …'`, #1819).
    const positions = [
      ...programPositions(t).map((p) => (extra.get(p.start)?.moves ? { ...p, kind: extra.get(p.start) } : p)),
      ...[...extra].map(([start, kind]) => ({ start, env: false, kind })),
    ];
    for (const { start, env, kind } of positions) {
      if (seen.has(start) || covered(start)) continue;
      // Where the mask is set aside, a word a fed string holds is read as its
      // own shell reads it (#1646, {@link fedStarts}, {@link levelWord}): it
      // ends where that shell ends it, not where the raw text would.
      const fedWord = raw(start) ? fedWords.get(start) : undefined;
      let end = fedWord?.end ?? words.get(start);
      if (end === undefined && raw(start) && (kind || start === 0 || /[\s|;&()\x60]/.test(command[start - 1]))) {
        CRUDE_WORD.lastIndex = start;
        const w = CRUDE_WORD.exec(command);
        if (w) end = start + w[0].length;
      }
      if (end === undefined || end <= start) continue;
      if (!fedWord && raw(start) && spansFedStart(start, end)) continue;
      seen.add(start);
      const word = command.slice(start, end);
      // A fed word whose raw text the rewrite cannot stand in for — not whole on
      // its own, or not spelling what its shell reads (`$(echo gh)`, `\"gh\"`
      // in `"…"`, the splice `'g'"h"`) — is never rewritten, and is judged by
      // what its shell reads ({@link respelledIn}).
      if (fedWord && !rewritable(word, fedWord.chars)) {
        respelledIn(fedWord, word, start, end, { unreadable, respelled, spliced });
        continue;
      }
      // Where the mask is set aside the rules read the raw text as it stands,
      // separators inside strings included: a word there is rewritten only when
      // it is whole on its own, so no rewrite hides a command (#1606 second read).
      if (raw(start) && !selfContained(word)) continue;
      const chars = decodeWord(word);
      const live = chars.some((x) => x.live);
      const decoded = chars.map((x) => x.c).join("");
      const write = (by, inFlat = by) => edits.push([start, end, by, inFlat]);
      // An option the lead could not step over because it is quoted
      // (`env "-C" dir`): never the program, and written back as the option it
      // is, its case kept, so the next pass steps over it (#1606 review).
      if (!live && decoded.startsWith("-")) {
        if (OPTION_WORD.test(decoded)) {
          if (t.slice(start, end) !== decoded.padStart(end - start)) write(decoded.padStart(end - start));
        } else if (env) unreadable.push({ start, end, word, env });
        continue;
      }
      if (env) {
        // env takes every NAME=VALUE ahead of its program, quoted or not: the
        // name written back plain, so the lead steps over it, every rule that
        // reads a GH_* or GIT_* sees it, and a reader of its value finds none
        // it can read.
        const eq = chars.findIndex((x) => !x.live && x.c === "=");
        if (eq > 0 && !chars.slice(0, eq).some((x) => x.live)) {
          const name = chars.slice(0, eq).map((x) => (/\w/.test(x.c) ? x.c : "_"));
          const by = `${name.join("")}=`.padEnd(end - start, "_");
          if (t.slice(start, end) !== by) write(by);
          continue;
        }
        // One that expands may be an assignment or the program: judged as
        // both by `checkBash`.
        if (live) unreadable.push({ start, end, word, env });
      }
      if (ASSIGNMENT.test(word) || (word.startsWith("$") && /^\s*[-+*/]?=(?!=)/.test(command.slice(end)))) continue;
      const read = programName(chars);
      if (read?.unreadable && !env) unreadable.push({ start, end, word });
      if (!read?.name) continue;
      const cut = start + read.cut;
      if (read.name.length > end - cut) continue;
      const keep = commandSubs(word)
        .filter(([, r1]) => r1 <= read.cut)
        .map(([r0, r1]) => [start + r0, start + r1]);
      programs.push([start, end, cut, keep, kind]);
      for (let p = start + 1; p < end; p++) if (!keep.some(([k0, k1]) => k0 < p && p < k1)) inside[p] = 1;
      // The directory part blank but for its command substitutions, which run
      // and are read where they stand (#1606 review); the name right-aligned
      // in the last segment, so `$( … )/gh` reads `$( … )  gh`, at command
      // position after the `)` as after any other.
      const rewrite = (s) => {
        let out = "";
        for (let i = start; i < cut; i++) out += keep.some(([k0, k1]) => k0 <= i && i < k1) ? s[i] : " ";
        return out + read.name.padStart(end - cut);
      };
      const by = rewrite(t);
      if (by !== t.slice(start, end)) write(by, rewrite(f));
    }
    changed = edits.length > 0;
    if (changed) {
      // A word inside a command substitution that is another word's directory
      // part (`$(GIT.EXE push x)/gh.exe`) nests in that word's edit, whose
      // replacement keeps the substitution's characters where they stand: the
      // inner edit is written into the outer's replacement at its offset.
      // The merged edits are sorted and disjoint, so the only one that can
      // hold the next is the last: a check of that one, not a scan of them
      // all, which made a chain of n `gh.exe` commands n² (CodeRabbit CLI on #1634).
      const merged = [];
      for (const e of edits.sort((x, y) => x[0] - y[0])) {
        const last = merged.at(-1);
        const outer = last && last[0] <= e[0] && e[1] <= last[1] ? last : undefined;
        if (!outer) merged.push(e);
        else
          for (const k of [2, 3])
            outer[k] = outer[k].slice(0, e[0] - outer[0]) + e[k] + outer[k].slice(e[1] - outer[0]);
      }
      const splice = (s, k) => {
        let out = "";
        let at = 0;
        for (const e of merged) {
          out += s.slice(at, e[0]) + e[k];
          at = e[1];
        }
        return out + s.slice(at);
      };
      t = splice(t, 2);
      f = splice(f, 3);
    }
  }
  return { text: t, flat: f, programs, unreadable, respelled, spliced };
}

/**
 * Where the program word holding `index` starts, when `index` falls inside
 * one ({@link view}); `index` itself otherwise. A rule that finds `gh` with an
 * unanchored regex lands on the rewritten name, which is right-aligned in its
 * span, so the raw text ahead of it would end inside the raw word. The
 * innermost such word counts, and a command substitution a word's directory
 * part keeps is not part of that word: a command inside it is its own.
 */
export function programStart(command, index) {
  return wordStartOf(view(command), index);
}

/** {@link programStart} over a view: a lookup in its `wordStarts`, so a chain of n commands costs n reads, not n². */
function wordStartOf(v, index) {
  const start = v.wordStarts[index];
  return start === undefined || start < 0 ? index : start;
}

/**
 * For each index of a command, where the innermost program word holding it
 * starts, or -1 ({@link wordStartOf}): the words in order of their start, each
 * written over its span, so a nested one (a substitution's own command) wins,
 * and a command substitution a word's directory part keeps left out, since a
 * command inside it is its own.
 */
function wordStartsOf(programs, length) {
  const starts = new Int32Array(length).fill(-1);
  for (const [a, b, , keep] of [...programs].sort((x, y) => x[0] - y[0]))
    for (let i = a; i < b; i++) if (!keep.some(([k0, k1]) => k0 <= i && i < k1)) starts[i] = a;
  return starts;
}

/** The program words at command position that expand or glob, `{ start, end, word }` each ({@link view}). */
export const unreadablePrograms = (command) => view(command).unreadable;

/**
 * The program words a fed string spells so no rewrite can stand in for them
 * in the text (#1646, {@link respelledIn}): `respelled`, each `{ start, end,
 * word, name }` with the name its shell runs, and `spliced`, each `{ start,
 * end, word }`, joined from quoted pieces.
 */
export const respelledPrograms = (command) => {
  const { respelled, spliced } = view(command);
  return { respelled, spliced };
};

/**
 * Whether {@link view} stopped reading `command` at its depth cap with nested
 * shells or wrappers still unread (#1634): such a command is refused whole by
 * `checkBash`, since no rule can see the program at the bottom of it.
 */
export const unsettled = (command) => view(command).unsettled;

/**
 * Whether a command a shell is handed in `command` has a lead that opens a
 * quote it never closes, or a heredoc operator with no delimiter (#1646,
 * {@link fedStarts}, {@link level}): the hook cannot read which word runs
 * after it, so `checkBash` refuses the command whole, as it refuses an
 * {@link unsettled} one.
 */
export const unclosedLead = (command) => view(command).unclosedLead;

/**
 * Whether a string a bash-family shell is handed in `command` holds a line
 * continuation that no sure lex of it decided (#1849, {@link keptAfterJoin}):
 * which lines that shell joins is not known, so `checkBash` refuses the
 * command whole.
 */
export const unsureContinuation = (command) => view(command).unsureJoin;

/** An `env` at a program position: the typed level, a wrapper's or runner's program, a string's command ({@link envSplitAt}). */
// Built on first use: `cmd` reads `COMMAND_LEAD`, which is declared further down.
let ENV_AT;

/**
 * The shape of the first `env` in `command` that splits a string into a
 * command (#1819, {@link REFUSED}`.envSplit`), or `undefined`: an `env` at
 * any program position — typed, run by a wrapper or a package runner, or a
 * command of a string a shell runs, read in that shell's text where it reads
 * it differently ({@link matchesAt}) — given `-S` or `--split-string` in any
 * spelling env takes ({@link ENV_OPTIONS}), itself or an `env` it runs. env
 * splits the string with its own rules (quotes, `\_`, `\c`, `${VAR}`), a
 * second reader the stopping rule grants no form nobody types. The match is
 * judged here whole, so its decoded hit is excused.
 */
function envSplitAt(command) {
  if (!/env/i.test(command)) return undefined;
  // env glued to a redirection is env too (`env>out.log -S …`, PR #1853).
  ENV_AT ??= cmd(/env(?=\s|[<>]|&>)/);
  for (const m of matchesAt(command, ENV_AT)) {
    excuseDecodedHit(command, ENV_AT, m.occurrence);
    const text = m.decoded ?? command;
    const shape = envSplits(text, m.decoded === undefined ? programStart(command, m.program) : 0);
    if (shape) return shape;
  }
  return undefined;
}

/**
 * Whether the `env` whose word starts at `from` of `text`, or an `env` it
 * runs past its assignments (`env -i env -S …`), is given a split string
 * ({@link envSplitAt}): its options read by {@link readCommand} over {@link
 * ENV_OPTIONS}, so an option's value spelled `-S` (`env -u -S`, `env -uS`)
 * is the value it is, each word decoded as bash hands it to env, so a quoted
 * or escaped `-S` (`env '-S' …`, `env \-S …`) is one (#1819 review). The
 * shape refused (`env -S …`, or the expanding word, {@link envExpands}), or
 * `undefined`.
 */
function envSplits(text, from) {
  let i = from;
  for (let hops = 0; hops < SCANNED_WORDS; hops++) {
    const own = commandWordEnd(text, i);
    if (!own) return false;
    const words = handedWords(text, own);
    // Each word as bash hands it to env, so a quoted or escaped `-S` is one (#1819 review).
    let k = 0;
    const r = readCommand(ENV_OPTIONS, () => (k < words.length ? wordValue(words[k++].raw) : undefined));
    if (r.string !== undefined) return "env -S …";
    const expanding = envExpands(words);
    if (expanding) return `env ${clip(expanding)} …`;
    if (r.program === undefined) return undefined;
    // Past env's assignments, the program it runs: another env is read the same way.
    let w = words[r.program];
    while (w && ASSIGNMENT.test(wordValue(text.slice(w.start, w.end)))) w = commandWordEnd(text, w.end);
    if (!w || programName(decodeWord(text.slice(w.start, w.end)))?.name !== "env") return undefined;
    i = w.start;
  }
  return undefined;
}

/**
 * The first of an `env`'s `words` ({@link handedWords}) that may expand to
 * `-S` or `--split-string` (#1819 review), or `undefined`: an
 * option word whose option part expands or substitutes (`env "$O" …`, `env
 * -"$X" …`, `env -i"$X" …`), never the value a valued option takes, in the
 * next word or attached (`env -u "$X"`, `env -u"$X"`, `env --unset="$X"`);
 * or the program word itself when it expands and a word follows (`env $O
 * '…'`), unless an assignment comes first (`env FOO="$X" …`), after which
 * env reads no option. It reads every option word, one step each, with no
 * cap: a cap would pass an option past it unread (CodeRabbit CLI round 4 on
 * #1819), and the walk is linear.
 */
function envExpands(words) {
  for (let n = 0; n < words.length; n++) {
    const { raw } = words[n];
    const chars = decodeWord(raw);
    const v = chars.map((x) => x.c).join("");
    const o = v.startsWith("-") && v !== "-" ? readOption(ENV_OPTIONS, v) : null;
    // Past `--` env reads no option: an expanding word there is its program,
    // judged as one that cannot be read (CodeRabbit CLI on #1819).
    if (o?.end) return undefined;
    if (!o) {
      if (ASSIGNMENT.test(v)) return undefined;
      return chars.some((x) => x.live) && n + 1 < words.length ? raw : undefined;
    }
    // The option's own part: up to its `=`, or through a value letter of a cluster.
    let cut = v.length;
    if (v.startsWith("--")) cut = v.includes("=") ? v.indexOf("=") : v.length;
    else
      for (let k = 1; k < v.length; k++)
        if (ENV_OPTIONS.value.includes(v[k])) {
          cut = k + 1;
          break;
        }
    if (chars.slice(0, cut).some((x) => x.live)) return raw;
    if (o.value) n++;
  }
  return undefined;
}

/**
 * The words the program whose word is `own` (a {@link commandWordEnd} span of
 * `text`) is handed, as `{ raw, start, end }`, to the end of its command: its
 * redirections and their targets taken out, glued to the program's word,
 * standalone or chained (`env>a> -u -S …` hands env `-S …`, PR #1853),
 * through the one reader of redirections, {@link readRedirection}. A word is
 * handed over whole, so its span is the word's own. Read for `env`
 * ({@link envSplits}) and `wsl` ({@link wslLaunches}).
 */
function handedWords(text, own) {
  const word = text.slice(own.start, own.end);
  // A redirection glued to env's name starts at its first operator character.
  const glued = word.search(/&>|[<>]/);
  const rest = glued > 0 ? [word.slice(glued)] : [];
  let i = own.end;
  let last;
  const take = () => {
    if (rest.length) {
      last = undefined;
      return rest.shift();
    }
    const w = commandWordEnd(text, i);
    if (!w) return undefined;
    i = w.end;
    last = w;
    return text.slice(w.start, w.end);
  };
  const words = [];
  for (let w = take(); w !== undefined; w = take()) {
    const whole = last;
    w = unglued(w, rest);
    if (readRedirection(w, take, rest)) continue;
    if (whole) words.push({ raw: w, start: whole.start, end: whole.start + w.length });
  }
  return words;
}

/** A `wsl` or `wslg` at a program position, its word ending there ({@link wslAt}). */
// Built on first use: `cmd` reads `COMMAND_LEAD`, which is declared further down.
let WSL_AT;

/**
 * wsl's first words that run nothing in a distro (#1878): its management
 * verbs, which list, report, stop, configure, move or remove distributions.
 * `--install` is not one, since it may launch the distribution it installs,
 * nor `--debug-shell`, a shell.
 */
const WSL_VERBS = new Set([
  "--list",
  "-l",
  "--status",
  "--version",
  "-v",
  "--help",
  "--shutdown",
  "--terminate",
  "-t",
  "--update",
  "--set-default",
  "-s",
  "--set-version",
  "--set-default-version",
  "--export",
  "--import",
  "--import-in-place",
  "--unregister",
  "--mount",
  "--unmount",
  "--manage",
  "--uninstall",
]);

/**
 * The shape of the first `wsl` or `wslg` in `command` that runs a command in
 * a distribution (#1878, {@link REFUSED}`.wsl`), or `undefined`: one at any
 * program position — typed in any spelling of its name (`wsl.exe`, a path,
 * PowerShell's `& "…\wsl.exe"`), run by a wrapper or a package runner, or a
 * command of a string a shell runs, read in that shell's text where it reads
 * it differently ({@link matchesAt}) — unless its first word is one of the
 * {@link WSL_VERBS} ({@link wslLaunches}). Plain `wsl … <cmdline>` hands its
 * Windows command line, re-quoted from the typed shell's argv, to the
 * distribution user's login shell, bash, zsh or fish, which the hook cannot
 * know; `-e` runs no shell, but one refusal for every launch keeps one rule,
 * and nobody here types either. The match is judged here whole, so its
 * decoded hit is excused. A `wsl` that `command -v` or `-V` only looks up
 * runs nothing ({@link looksUp}). A program word that expands or globs and
 * names wsl in its own text (`$(which wsl) …`) is refused too, as the
 * launch it most likely is; a bare `$W` is not, since it cannot be told
 * from `$EDITOR`.
 */
function wslAt(command) {
  const v = view(command);
  // The texts `matchesAt` reads, each with its program words as their shell
  // reads them (`w"sl"`, `w$'s'l`, `WSL.EXE`): a raw quick check misses those.
  const named = WSL_NAMED.test(v.text) || levelsOf(v).some((L) => WSL_NAMED.test(L.plain ?? L.text));
  // Its word ends at a blank, a redirection, a separator, a string's close or the end.
  WSL_AT ??= cmd(/wslg?(?![^\s<>;|&()\x60'"])/);
  let lex;
  for (const m of named ? matchesAt(command, WSL_AT) : []) {
    excuseDecodedHit(command, WSL_AT, m.occurrence);
    // At the typed level, a word inside a quoted string no shell is handed is
    // a mention, which a raw view widened by another element shows as a
    // program word (`printf '…; wsl ls' > f; bash -c true`), as {@link
    // fedStarts} reads it ({@link mentionAt}).
    if (typedAt(v, m.program) && mentionAt(command, (lex ??= maskInert(command)), wordStartOf(v, m.program))) continue;
    if (lookedUp(v, m.program)) continue;
    const text = m.decoded ?? command;
    const shape = wslLaunches(text, m.decoded === undefined ? programStart(command, m.program) : 0);
    if (shape) return shape;
  }
  // A brace expansion is read in the words it yields (`{w,}sl`, `w{sl,x}`);
  // one too large to read whole may hide wsl, and is refused.
  const unread = v.unreadable.find(({ start, word }) => {
    const words = braceWords(word);
    return (
      (words === null || words.some(namesWsl)) &&
      !(typedAt(v, start) && mentionAt(command, (lex ??= maskInert(command)), start))
    );
  });
  return unread ? `${clip(unread.word)} …` : undefined;
}

/** A text that may name wsl anywhere, the quick check of {@link wslAt}. */
const WSL_NAMED = /wsl/i;
/** wsl or wslg named as a word of its own inside an unreadable program word (`$(which wsl.exe)`), never `$WSL_DISTRO_NAME` or `wslconfig` ({@link wslAt}). */
const WSL_WORD = /\bwslg?\b/i;
/**
 * Whether a word an unreadable program word yields ({@link braceWords}) names
 * wsl in its last path segment, never a directory (`./wsl/*.sh`): as typed
 * (`$(which wsl)`, whose decoding keeps no text of the substitution) or as
 * bash hands it over, quotes and escapes removed (`w{s,x}"l"` → `wsl`)
 * ({@link wslAt}).
 */
function namesWsl(w) {
  const decoded = decodeWord(w)
    .map((x) => x.c)
    .join("");
  return (
    WSL_WORD.test(w.slice(Math.max(w.lastIndexOf("/"), w.lastIndexOf("\\")) + 1)) ||
    WSL_WORD.test(decoded.slice(decoded.lastIndexOf("/") + 1))
  );
}

/** A verb as every shell hands it to wsl alike: bare, or in one pair of quotes ({@link wslLaunches}). */
const PLAIN_VERB = /^(["']?)-[A-Za-z-]+\1$/;

/** The most words {@link braceWords} yields before it stops expanding. */
const BRACE_CAP = 64;

/**
 * The words a brace expansion in `word` yields, innermost group first: a
 * comma list (`{w,}sl` → `wsl`, `sl`) or a range of letters or numbers, with
 * or without an increment (`{v..w}sl`, `w{a..z..18}l`); `word` alone when it
 * has no such group; `null` when it yields more than {@link BRACE_CAP} words,
 * which are never read in part, since a prefix of them can miss the one that
 * is wsl ({@link wslAt}). Quoting is not read: the words only feed a test for
 * wsl's name.
 */
function braceWords(word) {
  let words = [word];
  for (;;) {
    let grew = false;
    const next = [];
    for (const w of words) {
      const group = expandableGroup(w);
      if (!group) next.push(w);
      else {
        grew = true;
        for (const a of group.alts) next.push(w.slice(0, group.index) + a + w.slice(group.index + group.length));
      }
      if (next.length > BRACE_CAP) return null;
    }
    // Each round expands a group of every word that has one, so the rounds
    // end: a word's groups only shrink, and the cap bounds the words.
    if (!grew) return words;
    words = next;
  }
}

/** The first innermost brace group of `w` that expands ({@link braceAlternatives}), `{ index, length, alts }`, or `undefined`. */
function expandableGroup(w) {
  for (const m of w.matchAll(/\{([^{}]*)\}/g)) {
    const alts = braceAlternatives(m[1]);
    if (alts) return { index: m.index, length: m[0].length, alts };
  }
  return undefined;
}

/** The alternatives of one brace group's inside, or `null` when it is no expansion ({@link braceWords}). */
function braceAlternatives(inner) {
  if (inner.includes(",")) return inner.split(",");
  const r = /^(?:(-?\d+)\.\.(-?\d+)|([A-Za-z])\.\.([A-Za-z]))(?:\.\.(-?\d+))?$/.exec(inner);
  if (!r) return null;
  // A numeric range yields digits and a sign, never a letter of a program's
  // name: one digit stands for them all, however many or large (a range past
  // 2^53 once never ended).
  if (r[1] !== undefined) return ["0"];
  const a = r[3].charCodeAt(0);
  const b = r[4].charCodeAt(0);
  // Bash steps by the increment's size, its sign ignored, zero read as one.
  const by = Math.abs(Number(r[5] ?? 1)) || 1;
  const step = a <= b ? by : -by;
  const out = [];
  // Counted, never compared against `b`; a letter range holds at most 58.
  for (let i = 0; i <= Math.floor(Math.abs(b - a) / by); i++) out.push(String.fromCharCode(a + i * step));
  return out;
}

/** Whether the program word at the view index `p` is read in the typed text, no string a shell is handed holding it ({@link wslAt}, as {@link lookedUp} tells them apart). */
function typedAt(v, p) {
  return !levelCommand(v, p) && !levelCommand(v, wordStartOf(v, p));
}

/** Each level of the view `v` once ({@link level}), however many positions it holds. */
function levelsOf(v) {
  return [...new Set(v.decoded.map(([, L]) => L))];
}

/**
 * Whether the program word whose name starts at the view index `p` is one a
 * `command -v` or `-V` ahead of it only looks up ({@link looksUp}), read in
 * the text its shell reads: the level of a string a shell runs, or the
 * view's own text.
 */
function lookedUp(v, p) {
  const read = levelCommand(v, p) ?? levelCommand(v, wordStartOf(v, p));
  if (!read) return looksUp(v.text, p, (q) => v.byName.has(q) || v.starts.has(q));
  return looksUp(read.L.plain ?? read.L.text, read.d, (q) => positionsIn(v, read.L).has(q));
}

/** The positions read in the level `L` of the view `v`, by their index there, built once per level ({@link lookedUp}). */
const POSITIONS_IN = new WeakMap();
function positionsIn(v, L) {
  if (!POSITIONS_IN.has(L)) {
    const byLevel = new Map();
    for (const [, X, d] of v.decoded) {
      if (!byLevel.has(X)) byLevel.set(X, new Set());
      byLevel.get(X).add(d);
    }
    for (const [X, ds] of byLevel) POSITIONS_IN.set(X, ds);
  }
  return POSITIONS_IN.get(L) ?? new Set();
}

/**
 * Whether the program word at `p` of `text` is one a `command` with `-v` or
 * `-V` in its lead only looks up (#1878 review): bash's `command -v wsl`
 * prints where wsl is and runs nothing. The lead is read forward with
 * {@link leadStep}, from where its command starts ({@link commandStartsAt})
 * or from a program word `known` says is one (`nice command -v wsl`), and
 * must end at `p`, so a `command` that is an option's value (`env -u
 * command -v wsl`) is no lead of it. No start is looked for past the
 * command's own.
 */
function looksUp(text, p, known) {
  // A wsl that starts a command of its own (`command -v⏎wsl …`) is no lead's.
  if (commandStartsAt(text, p)) return false;
  for (let q = p - 1; q >= 0; q--) {
    const start = commandStartsAt(text, q);
    if ((start || known(q)) && leadLooksUp(text, q, p)) return true;
    if (start) return false;
  }
  return false;
}

/** Whether the lead read from `q` of `text` ends at `p` and holds a `command` given `-v` or `-V` ({@link looksUp}). */
function leadLooksUp(text, q, p) {
  let lookup = false;
  let k = blanksFrom(text, q);
  for (let s; k < p && (s = leadStep(text, k)); k = s.end)
    if (s.wrapper === "command" && commandLookup(text, k, s.end)) lookup = true;
  return lookup && k === p;
}

/**
 * Whether the `command` token `[from, to)` of `text` ({@link leadStep}) is
 * given `-v` or `-V`, alone or in a cluster (`-pv`), each word decoded as
 * bash hands it over (`"-v"`, `\-v`), before any `--`. An option bash's
 * `command` does not take makes it fail, which runs nothing either.
 */
function commandLookup(text, from, to) {
  let w = commandWordEnd(text, from);
  for (w = w && commandWordEnd(text, w.end); w && w.end <= to; w = commandWordEnd(text, w.end)) {
    const value = wordValue(text.slice(w.start, w.end));
    if (value === "--") return false;
    if (/^-[^-]*[vV]/.test(value)) return true;
  }
  return false;
}

/**
 * Whether the `wsl` whose word starts at `from` of `text` launches anything
 * ({@link wslAt}): its words past its redirections ({@link handedWords}), the
 * first decoded as bash hands it over, so a quoted or escaped `-e` is `-e`.
 * Only a first word that is plainly one of the {@link WSL_VERBS} runs
 * nothing; with no word wsl starts an interactive shell reading stdin. The
 * shape refused (`wsl`, `wsl -e …`, the expanding word as typed), or
 * `undefined`.
 */
function wslLaunches(text, from) {
  const own = commandWordEnd(text, from);
  if (!own) return "wsl";
  const name = programName(decodeWord(text.slice(own.start, own.end).replace(/(?:&>|[<>]).*$/s, "")))?.name;
  const program = name === "wslg" ? "wslg" : "wsl";
  const [first] = handedWords(text, own);
  if (!first) return program;
  if (expands(first.raw)) return `${program} ${clip(first.raw)} …`;
  const value = wordValue(first.raw);
  if (!WSL_VERBS.has(value)) return `${program} ${clip(value)} …`;
  // cmd and PowerShell hand a backslash over as it stands (`\--list` is no
  // verb to wsl), so a verb passes only spelled plainly or in one pair of quotes.
  return PLAIN_VERB.test(first.raw) ? undefined : `${program} ${clip(first.raw)} …`;
}

/**
 * The forms in `command` that hand text to a shell in a way the hook refuses
 * rather than reads (#1659, {@link REFUSED}), each `{ form, shape }`, in the
 * order {@link fedStarts} found them: `checkBash` refuses a command with any,
 * before any rule judges it. PowerShell's `eval`, `Invoke-Expression` or
 * `iex`, is refused where PowerShell runs it (CLI check of be3d79a4b): a
 * program position of the typed text when PowerShell reads that (`shell`),
 * never one in a string a shell is handed (`bash -c 'iex -S mix'` runs
 * Elixir's), whose level its own shell judges ({@link view}); and a statement
 * of a script block or subexpression, which bash's reading holds no position
 * for (`ls | % { iex $_ }`), in that typed text and in each PowerShell string
 * ({@link powershellStatementEvals}). An `env` splitting a string into a
 * command (`env -S`, {@link envSplitAt}, #1819), then a command run in WSL
 * ({@link wslAt}, #1878), are listed last.
 */
export function refusedForms(command, shell = BASH) {
  const v = view(command);
  const out = [...v.refused];
  const split = envSplitAt(command);
  if (split) out.push({ form: REFUSED.envSplit, shape: split });
  const launch = wslAt(command);
  if (launch) out.push({ form: REFUSED.wsl, shape: launch });
  const evals = [];
  if (shell === POWERSHELL) {
    const inString = new Set(v.decoded.map(([p]) => p));
    // A position bash's reading finds in text PowerShell reads as a string or
    // a comment (a here-string's line, CLI check of 8086892f8) runs nothing.
    const statements = powershellStatementEvals(command);
    for (const p of v.byName.keys()) {
      if (inString.has(p) || statements.inert[p]) continue;
      PROGRAM_WORD.lastIndex = p;
      const name = PROGRAM_WORD.exec(v.text)?.[0];
      if (PS_EVAL.has(name)) evals.push(name);
    }
    evals.push(...statements);
  }
  const strings = new Set(v.decoded.map(([, L]) => L).filter((L) => POWERSHELLS.has(L.via)));
  for (const L of strings) evals.push(...powershellStatementEvals(L.text));
  if (evals.length) out.unshift({ form: REFUSED.eval, shape: `${evals[0]} …` });
  return out;
}

/**
 * `text` with PowerShell's curly quotes as the plain ones it reads them as:
 * U+2018, U+2019, U+201A and U+201B as `'`, U+201C, U+201D and U+201E as
 * `"` (a judge on 15ce351a1). Each is one UTF-16 unit, so every index holds.
 * PowerShell takes one as a plain character in a braced variable name, a
 * block comment, a here-string and after `--%`, so this is one reading of
 * two: `checkBash` judges a command holding one both ways, the stricter
 * verdict standing ({@link CURLY_QUOTE}).
 */
export const CURLY_QUOTE = /[\u2018\u2019\u201A\u201B\u201C\u201D\u201E]/;

/**
 * The second reading of `command` with its curly quotes as plain ones
 * ({@link straightQuotes}), or `undefined` when it gets none: typed to
 * PowerShell (`powershell`), the whole text; read as bash, only the strings
 * it hands pwsh or powershell, the bounds of their levels ({@link view}), so
 * a curly quote elsewhere in the command, in an argument of its own, stays a
 * plain character (CodeRabbit on 164de4f80 and 8863760d7). A Bash command
 * that hands no PowerShell string a curly quote is read one way.
 */
export function curlyReading(command, powershell) {
  if (!CURLY_QUOTE.test(command)) return undefined;
  if (powershell) return straightQuotes(command);
  let out = command;
  const seen = new Set();
  for (const [, L] of view(command).decoded) {
    if (!POWERSHELLS.has(L.via) || L.file || seen.has(L)) continue;
    seen.add(L);
    out = out.slice(0, L.from) + straightQuotes(out.slice(L.from, L.to)) + out.slice(L.to);
  }
  return out === command ? undefined : out;
}

/**
 * The second reading of the PowerShell `command` with the line continuations
 * removed from each string it hands a bash-family shell (#1849), or
 * `undefined` when it gets none ({@link bashStringsContinued}). PowerShell
 * reads a backslash as a plain character and ends a statement at a newline,
 * so its own text is never joined, and {@link powershellAsBash} writes each
 * backslash as `/` for the bash lexer: a `bash -c 'gh pr \⏎merge 1'` it runs
 * would read as two commands there, while the bash it hands the string
 * removes the continuation and runs `gh pr merge 1`. `checkBash` judges both
 * readings, the stricter verdict standing, as it does a curly quote's
 * ({@link curlyReading}).
 */
export const powershellContinued = (command) => bashStringsContinued(command, powershellAsBash(command));

/**
 * `command`, a text whose own shell reads a backslash as a plain character
 * (PowerShell, cmd.exe), with the line continuations removed from each
 * string it hands a bash-family shell (#1849), as `{ text, unsure }`, or
 * `undefined` when it holds none. `bashed` is `command` as the bash lexer
 * reads it, at the same length, each backslash written `/` ({@link
 * powershellAsBash}, or a cmd.exe line's plain replacement in
 * `script-runs.mjs`): each such string's level is read from it with its
 * backslashes back, its continuations are found as bash finds them ({@link
 * keptAfterJoin}), and those characters are removed from `command`. `unsure`
 * is set when a lex that was not sure of such a string stopped its join, so
 * what that shell runs is not known.
 */
export function bashStringsContinued(command, bashed) {
  if (!/\\\n/.test(command)) return undefined;
  const cut = new Uint8Array(command.length);
  let any = false;
  let unsure = false;
  const seen = new Set();
  for (const [, L] of view(bashed).decoded) {
    if (seen.has(L) || L.file || !L.at || LITERAL_BACKSLASH.has(L.via)) continue;
    seen.add(L);
    let text = "";
    for (let k = 0; k < L.text.length; k++) text += L.text[k] === "/" && command[L.at[k]] === "\\" ? "\\" : L.text[k];
    const { kept, unsure: lost } = keptAfterJoin(text);
    if (lost) unsure = true;
    if (!kept) continue;
    for (let k = 0, j = 0; k < text.length; k++) {
      if (kept[j] === k) j++;
      else {
        cut.fill(1, L.at[k], L.end[k]);
        any = true;
      }
    }
  }
  if (!any && !unsure) return undefined;
  let out = "";
  for (let q = 0; q < command.length; q++) if (!cut[q]) out += command[q];
  return { text: out, unsure };
}

export function straightQuotes(text) {
  return text.replace(/[\u2018\u2019\u201A\u201B]/g, "'").replace(/[\u201C\u201D\u201E]/g, '"');
}

/**
 * The names of PowerShell's eval (`iex`, `Invoke-Expression`) that start a
 * statement of the PowerShell `text`, lowercased: at its start or after a
 * newline, `;`, `|`, `&`, `=`, `{` or `(`, so a script block's and a
 * subexpression's statements count, a double-quoted string's `$(…)` among
 * them, while an argument (`Get-Help iex`), a single-quoted string and a
 * comment do not ({@link refusedForms}, CLI check of be3d79a4b). A here-string
 * is one string to its closing line whatever quotes it holds: a literal one
 * (`@'…'@`) is skipped whole, an expandable one (`@"…"@`) is read for its
 * `$(…)` only (CLI check of 8086892f8).
 */
export function powershellStatementEvals(text) {
  // A word up to the next blank, operator, bracket, quote, backtick or `#`.
  const PS_WORD = /[^\s;|&={}()'"\x60#]+/y;
  // The quote of a here-string's opening `@"` or `@'`, which ends its line.
  const HERE_STRING_OPEN = /^(["'])[ \t]*\r?\n/;
  const out = [];
  // 1 at each character PowerShell reads as a string's or a comment's text.
  const inert = new Uint8Array(text.length);
  // A quoted name the call operator `&` or a dot-source runs, its quotes at
  // `from` and `to`: its literal text names the program (`& "iex" x`). The
  // PowerShell tool's text is read after `powershellAsBash`, which blanks the
  // operator, so a quoted word starting a statement counts too, erring to
  // deny; an assignment's value (`$a = "iex"`) does not.
  const callsAt = (lead) => /[\n;|&{(]/.test(lead);
  const called = (from, to) => {
    if (from === undefined) return;
    const name = text
      .slice(from + 1, to)
      .replace(/''/g, "'")
      .toLowerCase();
    if (PS_EVAL.has(name)) out.push(name);
  };
  // Frames: a double-quoted string, an expandable here-string up to the index
  // of its closing quote, or a `$(…)` in either, with its paren depth.
  const stack = [];
  let lead = "\n";
  // Whether the words since the statement's start are an assignment's target.
  let target = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const top = stack.at(-1);
    if (top?.kind === "here" && i >= top.end) {
      inert.fill(1, i, i + 2);
      stack.pop();
      i++;
      lead = "x";
      continue;
    }
    if (top?.kind === "dq" || top?.kind === "here") {
      inert.fill(1, i, i + 2);
      if (c === "\x60") i++;
      else if (top.kind === "dq" && c === '"' && text[i + 1] === '"') i++;
      else if (top.kind === "dq" && c === '"') {
        stack.pop();
        called(top.start, i);
      } else if (c === "$" && text[i + 1] === "(") {
        stack.push({ kind: "sub", depth: 0 });
        i++;
        lead = "(";
      }
      continue;
    }
    // A here-string opens with `@"` or `@'` ending its line, and closes with
    // that quote and `@` starting a line: a literal one is skipped whole.
    const here = c === "@" ? HERE_STRING_OPEN.exec(text.slice(i + 1, i + 260))?.[1] : undefined;
    if (here) {
      const close = text.indexOf(`\n${here}@`, i + 2);
      const end = close < 0 ? text.length : close + 1;
      inert.fill(1, i, i + 2);
      if (here === '"') stack.push({ kind: "here", end });
      else {
        inert.fill(1, i, end + 2);
        i = end + 1;
      }
      lead = "x";
    } else if (c === "\x60") {
      i++;
      lead = "x";
    } else if (c === "'") {
      // A single-quoted string, `''` its quote.
      const start = i;
      for (i++; i < text.length && !(text[i] === "'" && text[i + 1] !== "'"); i++) if (text[i] === "'") i++;
      inert.fill(1, start, i + 1);
      if (callsAt(lead)) called(start, i);
      lead = "x";
    } else if (c === '"') {
      inert[i] = 1;
      stack.push({ kind: "dq", start: callsAt(lead) ? i : undefined });
      lead = "x";
    } else if (c === "<" && text[i + 1] === "#") {
      const end = text.indexOf("#>", i + 2);
      inert.fill(1, i, end < 0 ? text.length : end + 2);
      i = end < 0 ? text.length : end + 1;
    } else if (c === "#" && /^[\s;|&({]?$/.test(text[i - 1] ?? "")) {
      const end = text.indexOf("\n", i);
      inert.fill(1, i, end < 0 ? text.length : end);
      i = end < 0 ? text.length : end - 1;
    } else if (c === ")" && top?.kind === "sub" && top.depth === 0) {
      stack.pop();
    } else if (c === "(" || c === ")") {
      if (top?.kind === "sub") top.depth += c === "(" ? 1 : -1;
      lead = c;
    } else if (/\s/.test(c)) {
      if (c === "\n") lead = "\n";
    } else if (c === "=") {
      // Only an assignment's `=` starts a statement, its value: one inside an
      // argument (`Write-Output key=iex`) is text (CodeRabbit on 164de4f80).
      lead = target ? "=" : "x";
      target = false;
    } else if (/[;|&{}]/.test(c)) {
      lead = c;
      target = false;
    } else {
      PS_WORD.lastIndex = i;
      const word = PS_WORD.exec(text)?.[0] ?? c;
      const name = word.toLowerCase();
      const start = /[\n;|&={(]/.test(lead);
      if (PS_EVAL.has(name) && start) out.push(name);
      i += word.length - 1;
      // The word starting a statement may be what an `=` after it assigns
      // to: a variable (`$x`, `[string]$x`, `$h.k`), past a compound
      // operator's own character (`$x += …`), or a hashtable's key
      // (`@{ a = iex x }`), erring to deny; any later word is an argument.
      if (start) target = true;
      else if (!(target && /^[-+*/%?]+$/.test(word))) target = false;
      // Dot-sourcing calls the word after it, as `&` does.
      lead = word === "." && start ? "&" : "x";
    }
  }
  return Object.assign(out, { inert });
}

/** The command with its inert text masked where the mask stands, and raw where it is set aside ({@link view}). */
export const trustedMask = (command) => view(command).text;

/**
 * {@link trustedMask} before its argument rewrite (#1877): the program words
 * rewritten, every argument word as the mask has it. What a reader of the
 * environment a command reaches reads — an assignment, an `export`, a
 * prefix: a quoted argument is never an assignment, wherever its `NAME=`
 * falls, and the rewrite that writes `"note:GIT_DIR=x"` as its token would
 * make the mention one. Same length as the command.
 */
export const envMask = (command) => view(command).envText;

/** `[start, end)` ranges of `text` between the separators `sep` finds in it. */
export function ranges(text, sep) {
  const global = new RegExp(sep.source, sep.flags.includes("g") ? sep.flags : sep.flags + "g");
  const out = [];
  let start = 0;
  for (const m of text.matchAll(global)) {
    out.push([start, m.index]);
    start = m.index + m[0].length;
  }
  out.push([start, text.length]);
  return out;
}

/**
 * The separators a chain is split at for `cd`/`-C` tracking; the merge and tag
 * rules also split at a lone `&`, never at a redirect's own (`>&2`, `&>log`),
 * which a redirection ahead of the program may carry (#1606 review). A `|`
 * splits only where it is no `>|`'s ({@link BAR}, #1821).
 */
const CHAIN = new RegExp(String.raw`\n|&&|${BAR}\||;|${BAR}`);
export const CHAIN_AND_BACKGROUND = new RegExp(String.raw`&&|${BAR}\||[;\n]|${BAR}|(?<![<>])&(?!>)`);
/** What ends one command's arguments inside a chain segment ({@link chainCommands}): a paren, a backtick, or a `&` that is no redirect's. */
const COMMAND_END = /[()\x60]|(?<![<>])&(?!>)/;

/**
 * Every match of `re` in the trusted-masked text, with its capture groups read
 * from the RAW command at the same indices: the mask decides WHERE a command
 * is, the raw text says what its arguments are (a quoted path stays readable).
 * An argument word the view wrote as its plain token (#1877) is read as that
 * token, right-aligned as the view has it ({@link argumentText}): the shell
 * hands `"@iracedeck/logger"` to pnpm as `@iracedeck/logger`, so a group is
 * what the plain spelling's would be. A rule that reads a path takes `typed`
 * instead, the same groups with each such word whole as typed ({@link widen}):
 * a path keeps an unquoted backslash as the Windows separator the agent
 * typed, where bash's escape would make `C:\repo\ir-1` `C:repoir-1`. Each
 * result is the array of raw groups, with `index` set, in the order the
 * command runs them.
 *
 * For a {@link cmd} regex the matches are the anchored ones — a command after
 * a boundary and a {@link COMMAND_LEAD}, `index` at the boundary — and, since
 * #1634, the rule's own shape (`re.inner`) wherever a program word is one some
 * other way ({@link programKind}): the first word a fed shell or a `sudo`
 * runs, the word a wrapper runs, `index` at the word. Each carries `program`
 * (where the program word's name starts, never a separator), `how` and, for a
 * carried one, `via` (`"bash"`, `"sudo"`, …), so a rule can say which shape
 * it refused. A match that is both is one match. A match whose program sits
 * inside a string a shell is handed reads no further than the string's close
 * ({@link found}): `bash -c 'git worktree add ../ir-5'` names `../ir-5`, not
 * `../ir-5'`, and `bash -c 'pnpm test' | tail` holds no piped `pnpm test`
 * inside the string. A match whose command its shell reads differently from
 * the text here (a quote removed, cmd.exe's or PowerShell's join, #1646)
 * carries `decoded`, that command as
 * its shell reads it, and `sep`, the separator that ends it there (`|`
 * for a pipe): its raw groups are mis-sliced, and `checkBash` lets no such
 * command pass ({@link takeDecodedHits}). A match read in a string's level
 * carries `before`, what that string's shells run ahead of it ({@link
 * levelLead}), and `shell`, the word of the shell that reads that string.
 */
export function* matchesAt(command, re) {
  const all = [...found(command, re, 0, trustedMask(command).length)].sort((x, y) => x.program - y.program);
  for (const f of all) yield rawMatch(command, f);
}

/** The flags of `re` with `extra` added, each once. */
const withFlags = (re, extra) => [...new Set([...re.flags, ...extra])].join("");

/** Each regex {@link compiled} built from a source regex, by its flags. */
const COMPILED = new WeakMap();

/**
 * A regex with the source of `source` and the flags of `re` plus `extra`,
 * built once per pair: a {@link cmd} rule's source holds the whole {@link
 * COMMAND_LEAD}, and {@link found} asked for a fresh one on every call (#1646).
 * Shared safely: a sticky one is always read at a `lastIndex` set just before,
 * and `matchAll` clones the global one.
 */
function compiled(source, re, extra) {
  let byFlags = COMPILED.get(source);
  if (!byFlags) COMPILED.set(source, (byFlags = new Map()));
  const flags = withFlags(re, extra);
  let out = byFlags.get(flags);
  if (!out) byFlags.set(flags, (out = new RegExp(source.source, flags)));
  return out;
}

/**
 * Every command `re` finds in `text[a, b)` of {@link view}'s text, unsorted,
 * as `{ at, end, indices, kind, program }` with indices into the whole text
 * (#1634 review). First the anchored matches, as the anchored regex finds
 * them over the slice (so `^` and `$` hold at its ends, as the per-segment
 * callers have always had it), each confined to the string its program sits
 * in ({@link matchWithin}); then, for a {@link cmd} regex, the rule's own
 * shape tested sticky at every known program position in the slice ({@link
 * knownPrograms}) the anchored matches did not take, confined the same way.
 * Tested where a program is, never scanned for: a scan's leftmost match at a
 * mention consumed the real occurrence after it (`sudo env X=gh gh pr comment
 * 5 --body @-`). Last, the shape tested sticky in the decoded text of each
 * string a shell runs, at each position read there ({@link fedStarts}), where
 * that text differs from the view's over the match (`cmd /c "gh pr" merge 7`,
 * `bash -c "gh \"pr\" merge 7"`): the match mapped back to the view through the level's `at` and `end`, and
 * recorded as a decoded hit ({@link takeDecodedHits}), since a rule reading
 * its arguments from the raw text at those indices reads them mis-sliced
 * (#1646; level-aware argument reading is #1783). Lazy, so {@link has} stops
 * at the first.
 */
function* found(command, re, a, b) {
  const text = trustedMask(command);
  const slice = text.slice(a, b);
  const v = view(command);
  const closeIn = (p) => {
    const close = stringAround(v, a + p)?.[1];
    return close === undefined ? undefined : close - a;
  };
  // Every occurrence a match was yielded for ({@link occurrenceOf}), so the decoded pass adds none twice.
  const yielded = new Set();
  // Each view index the passes reading the view's text matched at, to the
  // command they took it for there ({@link levelCommand}'s text).
  const readAt = new Map();
  const record = (m, kind, program) => {
    const f = {
      at: a + m.index,
      end: a + m.index + m[0].length,
      indices: m.indices.map((r) => r && [a + r[0], a + r[1]]),
      kind,
      program: a + program,
    };
    // A command its shell reads differently from the view: what it reads, and a decoded hit.
    const read = levelCommand(v, f.program) ?? levelCommand(v, wordStartOf(v, f.program));
    f.occurrence = read ? occurrenceOf(f.program, read.L, read.d) : String(f.program);
    yielded.add(f.occurrence);
    readAt.set(read ? read.L.at[read.d] : f.program, read?.text);
    if (read?.divergent) {
      f.decoded = read.text;
      f.sep = read.sep;
      decodedHit(command, re, f.occurrence);
    }
    if (read) {
      f.before = levelLead(read.L, read.d);
      f.shell = read.L.via;
    }
    return f;
  };
  const taken = new Set();
  const anchored = compiled(re, re, "yd");
  for (let m of slice.matchAll(compiled(re, re, "gd"))) {
    const program = innerStart(slice, m, re, (p) => v.byName.has(a + p) || v.starts.has(a + p));
    const close = closeIn(program);
    if (close !== undefined && m.index + m[0].length > close && !(m = matchWithin(anchored, slice, m.index, close)))
      continue;
    taken.add(program);
    // A program a moving runner's shell runs keeps `moves` (PR #1853).
    const known = v.byName.get(a + program);
    yield record(m, known?.moves ? known : COMMAND, program);
  }
  if (!re.inner) return;
  const inner = compiled(re.inner, re, "yd");
  for (const [p, kind] of knownPrograms(v)) {
    if (p < a || p >= b || taken.has(p - a)) continue;
    const m = matchWithin(inner, slice, p - a, closeIn(p - a));
    if (m) yield record(m, kind, p - a);
  }
  // The positions read in a level, from the first at `a` or later.
  const { decoded } = v;
  let lo = 0;
  let hi = decoded.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (decoded[mid][0] < a) lo = mid + 1;
    else hi = mid;
  }
  for (let k = lo; k < decoded.length && decoded[k][0] < b; k++) {
    const [p, L, d, kind] = decoded[k];
    // Each occurrence apart, keyed by its level and its index there (#1646).
    const occurrence = occurrenceOf(p, L, d);
    if (yielded.has(occurrence)) continue;
    inner.lastIndex = d;
    const m = inner.exec(L.plain ?? L.text);
    if (!m || m.index !== d || !m[0]) continue;
    const viewOf = (s, e) => [L.at[s] ?? L.to, e > s ? L.end[e - 1] : (L.at[s] ?? L.to)];
    const [at, end] = viewOf(d, d + m[0].length);
    // Where the view reads the same text, the passes above read it as it is;
    // where they matched at this index already, they read one occurrence, and
    // another is judged here unless it is the same command.
    const own = (L.plain ?? L.text).slice(d, L.ends[d]);
    if (end > b) continue;
    if (readAt.has(p) ? readAt.get(p) === own : text.slice(at, end) === asWritten(text, L, d, d + m[0].length))
      continue;
    yielded.add(occurrence);
    decodedHit(command, re, occurrence);
    const indices = m.indices.map((r) => r && viewOf(r[0], r[1]));
    yield {
      at,
      end,
      indices,
      kind,
      program: p,
      occurrence,
      decoded: (L.plain ?? L.text).slice(d, L.ends[d]),
      sep: L.text.slice(L.ends[d], L.ends[d] + 2),
      before: levelLead(L, d),
      shell: L.via,
    };
  }
}

/**
 * The command at the view index `p` as the shell of the level it was read in
 * reads it (#1646, {@link found}): `{ text, divergent, sep, L, d }`, its text
 * from its program word to its end there, whether the view's text over the
 * same span differs, the separator that ends it, and the level and index it
 * starts at; `undefined` where no level position starts at `p`. Read once per
 * position and view.
 */
function levelCommand(v, p) {
  if (v.levelCommands?.has(p)) return v.levelCommands.get(p);
  const { decoded } = v;
  let lo = 0;
  let hi = decoded.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (decoded[mid][0] < p) lo = mid + 1;
    else hi = mid;
  }
  let out;
  if (decoded[lo]?.[0] === p) {
    const [, L, d] = decoded[lo];
    const e = Math.max(L.ends[d], d + 1);
    const text = (L.plain ?? L.text).slice(d, e);
    out = {
      text,
      divergent: v.text.slice(L.at[d], L.end[e - 1]) !== asWritten(v.text, L, d, e),
      sep: L.text.slice(L.ends[d], L.ends[d] + 2),
      L,
      d,
    };
  }
  (v.levelCommands ??= new Map()).set(p, out);
  return out;
}

/**
 * What the shells reading the {@link level} `L` run ahead of its index `d`
 * (#1646, CodeRabbit CLI): its own text before `d`, after that of each level
 * holding it before the word that handed it over, outermost first, each as
 * `{ text, shell }` with the shell that reads it. The typed command's own
 * text is not among them: `root`, a property of the list, is the view index
 * of the word there that hands the outermost string over, for {@link
 * chainCommands} to start from where the typed command's own `cd`s leave it.
 * {@link dirAfter} reads the `cd`s here, so a command a string runs is judged
 * where that string moved to.
 */
function levelLead(L, d) {
  const lines = [];
  let k = d;
  for (let X = L; X.up; k = X.upAt, X = X.up)
    lines.unshift({ text: X.text.slice(0, k), shell: /^(?:pwsh|powershell)$/i.test(X.via ?? "") ? POWERSHELL : BASH });
  lines.root = k;
  return lines;
}

/**
 * The text `[d, e)` of the {@link level} `L`, each expansion an outer shell
 * makes written as the view has it (`$ARGS`, not the `$` standing for it):
 * the raw text holds an expansion as a rule always reads it, so only an
 * escape, a quote or a join that the shell undoes makes the two differ.
 */
function asWritten(viewText, L, d, e) {
  let out = "";
  for (let k = d; k < e; k++)
    if (L.live?.[k] === 1) {
      out += viewText.slice(L.at[k], L.end[k]);
      while (k + 1 < e && L.live[k + 1] === 1 && L.at[k + 1] === L.at[k]) k++;
    } else out += (L.plain ?? L.text)[k];
  return out;
}

/** The decoded hits of each command read lately, by its text ({@link found}); kept small, as a hook process reads a few. */
const DECODED_HITS = new Map();

function decodedHit(command, re, occurrence) {
  if (DECODED_HITS.size > 64) DECODED_HITS.clear();
  if (!DECODED_HITS.has(command)) DECODED_HITS.set(command, new Set());
  DECODED_HITS.get(command).add(`${re.source}@${occurrence}`);
}

/**
 * Which occurrence of a command a match is ({@link found}): the view index
 * `p` of its program word, and for one read in a string's {@link level} that
 * level and the index there (#1646). A match's `occurrence`; the key of its
 * decoded hit.
 */
function occurrenceOf(p, L, d) {
  return L.id === undefined ? String(p) : `${p}@${L.id}:${d}`;
}

/**
 * Drops the decoded hit of `re` at the match `occurrence` in `command` ({@link found}):
 * for a consumer that judged that command as its shell reads it — from the
 * match's `decoded`, or through a reader of the whole string, as the deck-host
 * ask's `wrapperRuns` reads a wrapper's string (#1646).
 */
export function excuseDecodedHit(command, re, occurrence) {
  DECODED_HITS.get(command)?.delete(`${re.source}@${occurrence}`);
}

/**
 * The matches {@link found} has made, since the last call, which clears
 * them, of a command its shell reads differently from the text of
 * `command`, each as `<shape>@<program>` (#1646): a rule reading its
 * arguments from that raw text reads them mis-sliced, so `checkBash` never
 * lets a rule pass on one it did not excuse ({@link excuseDecodedHit}).
 */
export function takeDecodedHits(command) {
  const hits = DECODED_HITS.get(command) ?? new Set();
  DECODED_HITS.delete(command);
  return hits;
}

/**
 * The program positions of a view ({@link programKind}): every program word
 * by where its name starts, with how it is the program, then every position
 * {@link fedStarts} recorded whose word is no program word.
 */
function* knownPrograms({ byName, loneStarts }) {
  yield* byName;
  yield* loneStarts;
}

/**
 * The match of the sticky `re` at `p` in `text`, confined to the string
 * holding `p` when `close` names its closing quote (#1634 review): a command
 * inside a string a shell runs reads no further than that close, so the pipe
 * after `echo 'pnpm test' | bash` is not the string's, and the `(.*)$` of a
 * worktree add inside `bash -c '…' && echo` ends at the quote. `null` when
 * nothing matches at `p`.
 */
function matchWithin(re, text, p, close) {
  re.lastIndex = p;
  const m = re.exec(text);
  if (!m || close === undefined || m.index + m[0].length <= close) return m;
  re.lastIndex = p;
  return re.exec(text.slice(0, close));
}

/**
 * Where the rule's own shape starts inside an anchored {@link cmd} match: past
 * the boundary and the lead it took, found with the flags the match was made
 * with — the `m` of {@link cmd} included, so a `$`-ending shape before a
 * newline is found too (#1634 review). A position `known` names as a
 * program's (where {@link view} read one) is preferred over an earlier one the
 * shape also fits: a greedy shape fits from the `gh` of an `X=gh` lead too
 * (`X=gh gh pr comment 5 --body @-`), and that position is no program, so the
 * known-program pass would yield the same command a second time (CodeRabbit
 * CLI on #1634). Never a separator: were the shape not found, the match's
 * first character that is none.
 */
function innerStart(text, m, re, known = () => false) {
  if (!re.inner) return m.index;
  const end = m.index + m[0].length;
  const sticky = compiled(re.inner, re, "y");
  const fits = (p) => {
    sticky.lastIndex = p;
    const r = sticky.exec(text);
    return !!r && p + r[0].length === end;
  };
  for (let p = m.index; p < end; p++) if (known(p) && fits(p)) return p;
  for (let p = m.index; p < end; p++) if (fits(p)) return p;
  return m.index + /^[\s|;()\x60&]*/.exec(m[0])[0].length;
}

/** A {@link matchesAt} result: the groups read from the raw command, with the match's facts. */
function rawMatch(command, { at, indices, kind, program, occurrence, decoded, sep, before, shell }) {
  // A group in an argument word the view rewrote reads the token its shell
  // hands the program, as the plain spelling's group does; `typed` reads such
  // a word whole as typed, for a reader of a path (#1877, {@link widen}).
  const v = view(command);
  const raw = indices.map((r) => r && v.argumentText.slice(r[0], r[1]));
  raw.typed = indices.map((r) => r && command.slice(...widen(v, r[0], r[1])));
  raw.index = at;
  raw.program = program;
  raw.occurrence = occurrence;
  if (decoded !== undefined) raw.decoded = decoded;
  if (sep !== undefined) raw.sep = sep;
  if (before !== undefined) raw.before = before;
  if (shell !== undefined) raw.shell = shell;
  raw.how = kind.how;
  if (kind.via) raw.via = kind.via;
  if (kind.attached) raw.attached = true;
  if (kind.moves) raw.moves = true;
  if (kind.alt) raw.alt = true;
  return raw;
}

/** The first of {@link matchesAt}, or `null`. */
export function matchAt(command, re) {
  for (const m of matchesAt(command, re)) return m;
  return null;
}

/**
 * The shell a command comes from (#1520): `ctx.shell`, bash when unset. The
 * PowerShell tool's commands are judged by every rule that is not bash syntax
 * (`checkBash` in `rules-bash.mjs`), and two things read differently there — the commands
 * that move the directory ({@link cdRe}) and a `/c/…` path ({@link resolveDir}).
 */
export const BASH = "bash";
export const POWERSHELL = "powershell";

const QUOTED_ARG = String.raw`("([^"]+)"|'([^']+)'|(\S+))`;
const CD_RE = new RegExp(String.raw`^\s*(?:\w+=\S*\s+)*cd\s+${QUOTED_ARG}\s*$`, "d");
/** PowerShell's `Set-Location` and its aliases, any case, with an optional `-Path` / `-LiteralPath`. */
const PS_CD_RE = new RegExp(
  String.raw`^\s*(?:cd|chdir|sl|set-location)(?:\s+-(?:path|literalpath))?\s+${QUOTED_ARG}\s*$`,
  "di",
);
const cdRe = (shell) => (shell === POWERSHELL ? PS_CD_RE : CD_RE);
/** `cd -` / `cd +` go back or forward in a history the hook cannot see: the directory stays put. */
const HISTORY_DIR = new Set(["-", "+"]);

/** A command that moves the directory, at the start of a chain segment: its name is group 1 ({@link dirAfter}). */
const DIR_CHANGE = /^\s*(?:\w+=\S*\s+)*(cd|pushd|popd|chdir|sl|set-location|push-location|pop-location)(?=\s|$)/i;
/**
 * Such a command behind a paren, a brace, a `!` or a keyword that opens a
 * compound command: whether, and for how long, it moves what follows is the
 * compound's to say ({@link dirAfter}).
 */
const NESTED_DIR_CHANGE =
  /^\s*(?:(?:[({!]|then|else|elif|do|if|while|until|time)\s*)+(?:\w+=\S*\s+)*(?:cd|pushd|popd|chdir|sl|set-location|push-location|pop-location)(?=\s|$)/i;

/**
 * What each `cd` among the chain segments of `text` does to the directory of
 * the shell reading `text` (#1646, CodeRabbit on PR #1788): `{ ranges, seps,
 * steps }`, `seps[k]` the separator after segment `k` (`;`, `&&`, `||`, `|`,
 * a newline) and `steps[k]` `null` for a segment that moves nothing, or `{
 * kind, to }`:
 *
 * - `"move"`: it runs, and moves the shell to `to`.
 * - `"cond"`: it runs only as the command before it fared (after `&&` or
 *   `||`), so it moves only a command reached from it through `&&` alone.
 * - `"final"`: the final stage of a pipeline, which bash runs in the shell
 *   itself only under `lastpipe` without job control, neither of which the
 *   hook can see (a profile or `BASH_ENV` may set them; a `shopt` in the
 *   command may come after the pipeline), so the directory is unknown after it.
 * - `"lost"`: one whose directory cannot be known — it expands (`cd "$X"`),
 *   steps through history (`cd -`), has no directory or has options, is a
 *   `popd`, sits inside a compound command whose extent the segment does not
 *   show (`{ cd x; …`, `then cd x`) — `strict` only, else read as the hook
 *   always read the typed command's own (`cd -` moves nothing, an expansion
 *   is a name).
 *
 * A `cd` in a pipeline stage before the last runs in a subshell under any
 * option, one in parentheses closed in its own segment (`(cd x)`) moves
 * nothing, and one inside a string a child shell runs (`bash -c 'cd x; …'`,
 * `… | bash`) moves only that child: none is a step.
 */
function cdSteps(text, shell, strict) {
  const v = view(text);
  const masked = v.text;
  const rs = ranges(masked, CHAIN);
  const seps = rs.map(([, b], k) => (k + 1 < rs.length ? masked.slice(b, rs[k + 1][0]) : undefined));
  const steps = rs.map(([a, b], k) => {
    const segment = masked.slice(a, b);
    const name = DIR_CHANGE.exec(segment)?.[1]?.toLowerCase();
    if (!name) {
      if (!strict || !NESTED_DIR_CHANGE.test(segment)) return null;
      // A subshell closed in its own segment moves nothing; any other compound is unknown.
      const opens = (segment.match(/\(/g) ?? []).length;
      if (/^\s*\(/.test(segment) && opens > 0 && opens === (segment.match(/\)/g) ?? []).length) return null;
      return { kind: "lost" };
    }
    if (shell !== POWERSHELL && !/^(?:cd|pushd|popd)$/.test(name)) return null;
    if (!strict && !/^(?:cd|chdir|sl|set-location)$/.test(name)) return null;
    // Inside a string a shell is handed: a child's own (a string `eval` runs in
    // this shell is refused, never read, #1659).
    if (stringAround(v, a + segment.search(/\S/))) return null;
    if (seps[k] === "|") return null;
    const to = /^(?:pushd|push-location)$/.test(name)
      ? argIn(text, masked, a, b, PUSHD_RE)
      : /^pop/.test(name)
        ? undefined
        : argIn(text, masked, a, b, cdRe(shell));
    if (strict ? !to || HISTORY_DIR.has(to) || /[$\x60~*?[]/.test(to) : !to) return strict ? { kind: "lost" } : null;
    if (!strict && HISTORY_DIR.has(to)) return null;
    const before = k > 0 ? seps[k - 1] : undefined;
    const kind = before === "|" ? "final" : before === "&&" || before === "||" ? "cond" : "move";
    return { kind, to };
  });
  return { ranges: rs, seps, steps };
}

/**
 * The directory a shell starting in `base` is in at segment `upTo` of `text`
 * ({@link cdSteps}, every segment before it), or `undefined` where it cannot
 * be known: a `"lost"` or `"final"` step, or a
 * `"cond"` one not followed by `&&` alone up to `upTo` — so `false && cd x;
 * pnpm …` is unknown, and `cd x && pnpm …` and `true && cd x && pnpm …` run
 * in `x`. A `"move"` is read by the outcome that reaches `upTo` within its
 * and-or list ({@link cdOutcome}): its directory after success, the one before
 * it after failure (`cd x || pnpm …` runs where it was), unknown where either
 * can (`cd x && a || pnpm …`); past the list's end it is taken to have run, as
 * a typed `cd x; …` always was. `loose` follows every step that names a
 * directory and skips the rest, never `undefined`: the fallback a lost
 * command keeps.
 */
function dirThrough({ seps, steps }, upTo, base, shell, loose = false) {
  let dir = base;
  for (let k = 0; k < upTo; k++) {
    const step = steps[k];
    if (!step || (loose && step.kind === "lost")) continue;
    if (loose) {
      dir = resolveDir(dir, step.to, { shell });
      continue;
    }
    if (step.kind === "lost" || step.kind === "final") return undefined;
    if (step.kind === "cond" && !seps.slice(k, upTo).every((s) => s === "&&")) return undefined;
    if (step.kind === "move") {
      const outcome = cdOutcome(seps, k, upTo);
      if (outcome === "both") return undefined;
      if (outcome === "failure") continue;
    }
    dir = resolveDir(dir, step.to, { shell });
  }
  return dir;
}

/**
 * Which outcome of the command at segment `k` lets segment `upTo` run, along
 * the separators `seps` between them (#1646, CodeRabbit on PR #1788):
 * `"success"`, `"failure"`, `"both"`, or `"after"` where a separator other
 * than `&&` or `||` ends its and-or list first, so `upTo` runs whatever it did.
 * Each outcome is followed through the list as bash runs it: `&&` runs the
 * next command after a success, `||` after a failure, and a command that runs
 * may itself succeed or fail.
 */
function cdOutcome(seps, k, upTo) {
  const reach = (ok) => {
    let can = new Set([ok]);
    let runs = true;
    for (let i = k; i < upTo; i++) {
      const sep = seps[i];
      const on = sep === "&&";
      runs = can.has(on);
      // A command that runs may end either way; one skipped leaves the status as it was.
      const next = new Set(runs ? [true, false] : []);
      if (can.has(!on)) next.add(!on);
      can = next;
    }
    return runs;
  };
  if (seps.slice(k, upTo).some((s) => s !== "&&" && s !== "||")) return "after";
  const success = reach(true);
  const failure = reach(false);
  return success && failure ? "both" : failure ? "failure" : "success";
}

/** `pushd <dir>` and PowerShell's `Push-Location`, as {@link CD_RE} reads a `cd`. */
const PUSHD_RE = new RegExp(
  String.raw`^\s*(?:\w+=\S*\s+)*(?:pushd|push-location)(?:\s+-(?:path|literalpath))?\s+${QUOTED_ARG}\s*$`,
  "di",
);

/**
 * Where the lines `lines` ({@link levelLead}: `{ text, shell }`, the text a
 * string's shell runs ahead of a command) leave a shell that starts in `base`
 * (#1646, CodeRabbit CLI): each line's `cd`, `pushd` or `Set-Location` steps
 * read strictly ({@link cdSteps}), through the line's end, where the next
 * line's string or the command itself is handed over ({@link dirThrough}).
 * `undefined` where the directory cannot be known, so the caller judges the
 * command lost rather than in the wrong tree.
 */
export function dirAfter(lines, base) {
  let dir = base;
  for (const { text, shell } of lines) {
    if (!/(?:cd|pushd|popd|chdir|sl|location)\b/i.test(text)) continue;
    const steps = cdSteps(text, shell, true);
    // Through the last segment, which holds the word handing the next string over, or the command.
    dir = dirThrough(steps, steps.ranges.length - 1, dir, shell);
    if (dir === undefined) return undefined;
  }
  return dir;
}

/** Git Bash's spelling of a drive, `/c/…` or `/cygdrive/c/…`, for `C:\…`. */
const GIT_BASH_DRIVE = /^(?:\/cygdrive)?\/([a-zA-Z])(?=\/|$)/;

/**
 * `dir` resolved against `base`, as the shell the command came from reads it
 * (#1520). Every directory a rule resolves goes through here: a `cd`, a
 * `git -C`, a `pnpm -C`, a worktree path, a pathspec.
 *
 * On Windows, Git Bash spells a drive `/c/…` and hands native programs `C:/…`,
 * while `path.resolve` reads `/c/…` as a folder `c` at the root of the current
 * drive: `cd /c/…/master && pnpm build` was judged in a `C:\c\…` no deck link
 * points into, and passed. PowerShell reads `/c/…` exactly as `path.resolve`
 * does, and off Windows `/c` is a real directory, so only Git Bash on Windows
 * maps it. `platform` is injectable for tests and picks the path flavour too.
 */
export function resolveDir(base, dir, { shell = BASH, platform = process.platform } = {}) {
  const flavour = platform === "win32" ? path.win32 : path.posix;
  const drive = platform === "win32" && shell !== POWERSHELL && GIT_BASH_DRIVE.exec(dir);
  return flavour.resolve(base, drive ? `${drive[1].toUpperCase()}:${dir.slice(drive[0].length) || "/"}` : dir);
}

/**
 * The directory `re` (a {@link QUOTED_ARG} regex) finds in `text[a, b)`, read
 * from the raw `command`. A word the view wrote as its token (#1877) is read
 * whole as typed ({@link widen}), as the mask's `"___"` once let a quoted one
 * be: its text between the quotes when the quotes hold it all, and otherwise
 * the word, an unquoted backslash kept as the Windows separator it is typed as.
 */
function argIn(command, text, a, b, re) {
  const m = re.exec(text.slice(a, b));
  const at = m?.indices[2] ?? m?.indices[3] ?? m?.indices[4];
  if (!at) return at;
  const [s, e] = widen(view(command), a + at[0], a + at[1]);
  const word = command.slice(s, e);
  if (s === a + at[0]) return word;
  const quoted = /^(?:"([^"]*)"|'([^']*)')$/.exec(word);
  return quoted ? (quoted[1] ?? quoted[2]) : word;
}

/**
 * The working directory of the git command a rule matched: the session cwd,
 * moved by every `cd <dir>` chained AHEAD of that command, then by the
 * command's own `-C`s ({@link gitPlace}). Pass the rule's own `cmd(...)`
 * regex as `re` so the `-C` is read off the segment it matched and never off
 * a later command in the chain — `git worktree add ../ir-5 … && git -C ../ir-5
 * log` used to resolve the new tree against itself, fail the repo-root lookup
 * there, and deny the add as "inside the repo". The `cd` walk is what lets a
 * session whose cwd is `master` be judged on the tree it pushes from:
 * `cd ../ir-1143 && git push` used to ask with "branch master".
 *
 * The chain is split, and each `cd` and `-C` found, in the trusted-masked text,
 * and the directory then read from the raw text at that spot — so a
 * `git -C ../master` quoted in a commit message moves nothing (#1321 review).
 * `shell` picks the `cd` spellings and the path reading ({@link resolveDir}).
 */
export const gitCwd = (command, cwd, re, shell = BASH) => gitPlace(command, cwd, re, shell).dir;

/**
 * Where the git command a rule matched runs, as {@link gitCwd} finds it, and
 * whether its global options or its environment move what it acts on
 * ({@link gitPlaceAt}): `{ dir, movesRepo, movesTree }`. Without `re`, the
 * first git command of the whole command is read. Where a `cd` ahead of it
 * leaves its directory unknown ({@link cwdAt}), or a package runner runs it in
 * another directory or in several packages (the match's `moves`, #1819),
 * `lost` is set, and so are `movesRepo` and `movesTree`, as for anything that
 * hides which repository it acts on; `dir` is then the fallback with every
 * `cd` that names a directory followed (#1646).
 */
export function gitPlace(command, cwd, re, shell = BASH) {
  const text = trustedMask(command);
  const segs = ranges(text, CHAIN).filter(([a, b]) => command.slice(a, b).trim());
  // The first command the rule finds ({@link matchesAt}: at command position,
  // or the first word a shell or a wrapper runs, #1634), and its segment.
  const m = re ? matchAt(command, re) : null;
  const at = m ? segs.findIndex(([a, b]) => a <= m.program && m.program < b) : -1;
  const index = at >= 0 ? segs[at][0] : command.length;
  // A package runner that runs it in another directory leaves it unknown as a `cd` may (#1819).
  const base = m?.moves ? undefined : cwdAt(command, cwd, index, shell);
  const [a, b] = at >= 0 ? segs[at] : [0, command.length];
  if (base !== undefined) return gitPlaceAt(command, m ? m.program : a, base, shell, b);
  const fallback = typedDirAt(command, cwd, shell, true)(index);
  return {
    ...gitPlaceAt(command, m ? m.program : a, fallback, shell, b),
    movesRepo: true,
    movesTree: true,
    lost: true,
  };
}

/**
 * The session cwd moved by every `cd <dir>` in the chain segments that end
 * before `index` ({@link gitCwd}'s walk, split and read as it is): where the
 * command starting at `index` runs, or `undefined` where a `cd` ahead of it
 * leaves that unknown ({@link typedDirAt}). The post-hook reads a merge's PR
 * back there, at the merge `firstMerge` found rather than the first mention
 * (#1607).
 */
export function cwdAt(command, cwd, index, shell = BASH) {
  return typedDirAt(command, cwd, shell)(index);
}

/**
 * For the typed command, a function from a view index to the directory its
 * shell is in there — every `cd` that runs in that shell, in the segments
 * ending before it, followed ({@link cdSteps}, read as the typed command's
 * always were; {@link dirThrough}) — or `undefined` where one leaves it
 * unknown (#1646, CodeRabbit on PR #1788). A `cd` inside a string a child
 * shell runs moves only that child, so `bash -c 'true; cd ../x; true'; pnpm
 * …` runs `pnpm` where it started.
 */
function typedDirAt(command, cwd, shell, loose = false) {
  const steps = cdSteps(command, shell, false);
  return (index) => {
    let upTo = 0;
    while (upTo < steps.ranges.length && steps.ranges[upTo][1] <= index) upTo++;
    return dirThrough(steps, upTo, cwd, shell, loose);
  };
}

/** The program word `git` in the rewritten text, wherever a word starts: {@link gitWord}'s fallback. */
const GIT_WORD = /(?<![^\s|;&()\x60])git(?=\s)/g;

/**
 * The git program word of the command whose text starts at `start`, as a
 * match of its rewritten name (`index`, `[0]`), or `null` (#1606 second
 * read): the first program word the lexer found there whose name is `git`, at
 * the command's own depth — never a lead's option value spelled `git`
 * (`exec -a git git -C …`), which is no program word, nor a `git` inside a
 * substitution among its words. Only where the lexer found none is the first
 * `git` word searched for.
 */
function gitWord(command, text, start, end) {
  let from = start;
  while (from < end && /[\s|;&()\x60]/.test(text[from])) from++;
  const spans = view(command)
    .programs.filter(([a, b, cut]) => a >= from && a < end && text.slice(cut, b).trim() === "git")
    .sort((x, y) => x[0] - y[0]);
  for (const [a, b] of spans) {
    const between = text.slice(from, a);
    const open = (between.match(/\(/g)?.length ?? 0) - (between.match(/\)/g)?.length ?? 0);
    if (open <= 0 && (between.match(/\x60/g)?.length ?? 0) % 2 === 0) return Object.assign(["git"], { index: b - 3 });
  }
  GIT_WORD.lastIndex = from;
  const found = GIT_WORD.exec(text);
  return found && found.index < end ? found : null;
}
/** The variables git reads for where it acts: its repository, work tree or index, or config that may set `core.worktree`. */
const GIT_ENV_NAME = String.raw`GIT_(DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|CONFIG_PARAMETERS|CONFIG_KEY_\d+)`;
/**
 * One of {@link GIT_ENV_NAME} assigned or exported, with `=` or `+=`, in bash
 * or as PowerShell's `$env:NAME` or `${env:NAME}`; the environment is
 * case-blind on Windows. The value starts where the match ends.
 */
const GIT_ENV = new RegExp(String.raw`(?<!\w)${GIT_ENV_NAME}\}?\s*\+?=\s*`, "gi");
/** PowerShell's commands that write an `Env:` item or call .NET's `SetEnvironmentVariable` (#1606 second read). */
const PS_ENV_WRITE = /(?<![\w-])(?:set-item|si|new-item|ni|setenvironmentvariable)(?![\w-])/gi;
/** What each variable moves ({@link envMoves}); a `GIT_CONFIG_KEY_<n>` moves the tree when it names `core.worktree`. */
const GIT_ENV_MOVES = {
  DIR: "repo",
  COMMON_DIR: "repo",
  WORK_TREE: "tree",
  INDEX_FILE: "index",
  CONFIG_PARAMETERS: "tree",
};

/** One shell word at the start of `s`, quotes, escapes and substitutions kept, for {@link decodeWord}. */
const LEADING_WORD = new RegExp(
  String.raw`^(?:"(?:[^"\\]|\\[\s\S])*"|${ANSI_C}|'[^']*'|\\[\s\S]|${SUBSTITUTION}|\$(?![('])|[^\s;&|()<>"'\\$\x60])*`,
);

/**
 * Whether a config key, written as raw shell text at the start of `raw`,
 * may be `core.worktree` (#1606, CodeRabbit on PR #1628). It is decoded as
 * bash reads it, so `c'ore.worktree'` and `core\.worktree` are that key, and
 * one that expands may be. `stop` cuts the key at a plain `=` (`-c k=v`).
 */
function mayNameWorktree(raw, stop = false) {
  const chars = decodeWord(LEADING_WORD.exec(raw)[0]);
  const eq = stop ? chars.findIndex((x) => !x.live && x.c === "=") : -1;
  const key = eq < 0 ? chars : chars.slice(0, eq);
  if (key.some((x) => x.live)) return true;
  return /^core\.worktree$/i.test(key.map((x) => x.c).join(""));
}

/**
 * What the environment set in the live text before `upTo` moves for a git
 * command after it: a set of `repo`, `tree` and `index` (#1606). Read are a
 * bash assignment or export, PowerShell's `$env:` and `${env:}`, `Set-Item`,
 * `New-Item` (and `si`, `ni`) on an `Env:` item and `SetEnvironmentVariable`.
 * Config given through the environment counts when it may set
 * `core.worktree`: any `GIT_CONFIG_PARAMETERS`, and a `GIT_CONFIG_KEY_<n>`
 * whose value names it or cannot be read; through a PowerShell write, whose
 * value is not read, any config key counts. On doubt it moves: a commit then
 * refuses, which costs a re-spelling.
 */
function envMoves(command, text, upTo) {
  const moves = new Set();
  const add = (name, value) => {
    const key = name.toUpperCase();
    if (!key.startsWith("CONFIG_KEY_")) moves.add(GIT_ENV_MOVES[key]);
    else if (value === undefined || mayNameWorktree(value)) moves.add("tree");
  };
  const before = text.slice(0, upTo);
  for (const m of before.matchAll(GIT_ENV)) add(m[1], command.slice(m.index + m[0].length, upTo));
  for (const m of before.matchAll(PS_ENV_WRITE)) {
    const stop = before.slice(m.index).search(/[;|&\n]/);
    const args = command.slice(m.index, stop < 0 ? upTo : m.index + stop);
    for (const a of args.matchAll(new RegExp(String.raw`(?<!\w)${GIT_ENV_NAME}(?!\w)`, "gi"))) add(a[1]);
  }
  return moves;
}

/**
 * Where the git command whose text starts at `start` runs (#1606), as
 * `{ dir, movesRepo, movesTree, movesIndex }`: `base` (the directory its `cd`s
 * left it in, a {@link chainCommands} `base`) moved by every `-C` among its
 * global options in order, each against the one before, as git applies them
 * ({@link gitGlobals}). `movesRepo` is set when a `--git-dir`, `GIT_DIR` or
 * `GIT_COMMON_DIR` names its repository, `movesTree` when a `--work-tree`, a
 * `GIT_WORK_TREE` or a `core.worktree` set by `-c` or `--config-env` (its key
 * in any case, as git reads it) names its work tree, and `movesIndex` when a
 * `GIT_INDEX_FILE` names its index (#1606 review): the hook asks git in the
 * directory, so a rule that reads that repository's branch, index or files
 * cannot know what the command acts on. A variable anywhere in the live text
 * ahead of the command counts, as a prefix, an `export` or an assignment to a
 * variable the environment may already carry. `end` bounds where the git word
 * is looked for. `config` holds the keys its `-c` and `--config-env` set
 * ({@link gitGlobals}).
 */
export function gitPlaceAt(command, start, base, shell = BASH, end = command.length) {
  const text = trustedMask(command);
  const word = gitWord(command, text, start, end);
  if (!word) return { dir: base, movesRepo: false, movesTree: false, movesIndex: false, config: [] };
  const options = gitGlobals(command, word.index + word[0].length);
  let dir = base;
  for (const d of options.dirs) dir = resolveDir(dir, d, { shell });
  // Read before the argument rewrite, so a quoted mention is no assignment ({@link envMask}).
  const env = envMoves(command, envMask(command), word.index);
  return {
    dir,
    movesRepo: options.gitDir !== undefined || options.dirUnknown || env.has("repo"),
    movesTree: options.workTree !== undefined || options.config.includes("core.worktree") || env.has("tree"),
    movesIndex: env.has("index"),
    config: options.config,
  };
}

/**
 * The global options of the git command whose program word ends at `from`
 * (`GIT_GLOBALS`, #1606), read in the rewritten text and their values from
 * the raw text at the same indices, unquoted: `{ dirs, gitDir, workTree,
 * config }`, every `-C` in order, the last `--git-dir` and `--work-tree`, and
 * the keys `-c` and `--config-env` set, lower-cased. A value that expands is
 * kept as written, quotes stripped, as the hook has always read one.
 * `dirUnknown` is set when a `-C` expands (`"$TARGET"`, `~/x`): it names a
 * directory the hook cannot resolve, where its git reads fail open, so the
 * repository counts as unknown (CodeRabbit on PR #1628).
 */
export function gitGlobals(command, from) {
  const text = trustedMask(command);
  // A value in a word the view wrote as its token (#1877) is read as that token:
  // `--git-dir="../x"` is `../x`, never the whole word.
  const args = view(command).argumentText;
  const option = new RegExp(String.raw`\s+${GIT_OPTION}`, "yd");
  const out = { dirs: [], gitDir: undefined, workTree: undefined, config: [], dirUnknown: false };
  option.lastIndex = from;
  for (let m; (m = option.exec(text));) {
    const name = m[1] ?? m[3];
    const at = m.indices[2] ?? m.indices[4];
    if (!name || !at) continue;
    const raw = args.slice(at[0], at[1]);
    const chars = decodeWord(raw);
    const value = chars.some((x) => x.live) ? raw.replace(/["']/g, "") : chars.map((x) => x.c).join("");
    if (name === "-C") {
      out.dirs.push(value);
      if (chars.some((x) => x.live) || value.startsWith("~")) out.dirUnknown = true;
    } else if (name === "--git-dir") out.gitDir = value;
    else if (name === "--work-tree") out.workTree = value;
    // A key that expands may be core.worktree: on doubt it moves (CodeRabbit on PR #1628).
    else if (name === "-c" || name === "--config-env") {
      const key = value.split("=")[0].toLowerCase();
      if (mayNameWorktree(raw, true)) out.config.push("core.worktree");
      // The key as written too: one that expands may be any other as well (#2011).
      if (key !== "core.worktree") out.config.push(key);
    }
  }
  return out;
}

/**
 * `{ start, dir }` for the command `re` finds first, when every segment ahead
 * of it, split as {@link gitCwd} splits, is a `cd <dir>` it follows (`cd -`
 * and `cd +` are not): `start` is where the command's segment begins, `dir` the
 * session cwd moved by those `cd`s alone — never by a `git -C`, which a
 * command such as gh does not take. `undefined` when anything else comes first
 * or nothing matches. The merge gate's fail-closed check (#1393): any other
 * command ahead of a merge could change what gh resolves it to — the
 * repository, the checkout, the branch — after the gate has read it.
 */
export function cdsAhead(command, re, cwd, shell = BASH) {
  const text = trustedMask(command);
  const segs = ranges(text, CHAIN).filter(([a, b]) => text.slice(a, b).trim());
  const at = segs.findIndex(([a, b]) => re.test(text.slice(a, b)));
  if (at < 0) return undefined;
  let dir = cwd;
  for (const [a, b] of segs.slice(0, at)) {
    const to = argIn(command, text, a, b, cdRe(shell));
    if (!to || HISTORY_DIR.has(to)) return undefined;
    dir = resolveDir(dir, to, { shell });
  }
  return { start: segs[at][0], dir };
}

/**
 * Every command `re` (a {@link cmd} regex) finds at command position, in chain
 * order, each with `base` — the session cwd moved by the `cd`s chained ahead of
 * it, as in {@link gitCwd} — and, read raw, `head` (the matched text) and
 * `args` (what follows it, up to the end of its command: a chain separator, a
 * lone `&`, a paren or a backtick in the masked text — a redirect's `&`, as in
 * `2>&1` or `&>log`, ends nothing). `at` is where `args` begins in `command`,
 * and `cut` the character that ended them before the chain separator, if one
 * did: a `(` or a backtick there means a substitution the shell computes, so
 * the command has words `args` does not hold; `end` is then where those words
 * end ({@link commandEnd}, its string's close at the latest), and otherwise
 * where `args` does. Where {@link gitCwd} judges the
 * first match, this judges each one, so a harmless first command cannot shield
 * a later one. The command's own `-C` is the caller's to read, since git and
 * pnpm spell it differently ({@link gitPlaceAt}). `start` is where `head`
 * begins: a match of an unanchored `re` that starts on a rewritten program
 * name is moved back to the start of that word ({@link programStart}), so
 * `head` holds the raw word whole.
 *
 * As {@link matchesAt} does, a {@link cmd} regex also finds the command where
 * its program word is the first word a fed shell or a wrapper runs (#1634),
 * with `how` and `via` saying so, and a command inside a string a
 * shell is handed ends at that string's close ({@link stringEnd}): the `args`
 * of `bash -c 'git push origin x'` are ` origin x`, not ` origin x'`.
 */
export function* chainCommands(command, cwd, re, shell = BASH) {
  const text = trustedMask(command);
  const v = view(command);
  // The directory the typed command's own `cd`s leave at a view index, and
  // that one with every conditional or final-stage `cd` followed and an
  // unknowable one skipped, which a command whose directory is lost keeps as
  // its `base` for the rules that read no `lost`.
  const dirAt = typedDirAt(command, cwd, shell);
  const looseAt = typedDirAt(command, cwd, shell, true);
  for (const [a, b] of ranges(text, CHAIN)) {
    for (const f of [...found(command, re, a, b)].sort((x, y) => x.program - y.program)) {
      // A command a string runs runs where the `cd`s ahead of it in that
      // string moved (#1646, CodeRabbit CLI): `bash -c 'cd ../ir-x; pnpm
      // dev:voices'`. They start from
      // where the typed command's own leave the word handing the string over,
      // never from a `cd` the chain ranges read inside that string.
      const root = f.before?.length ? f.before.root : a;
      const outer = dirAt(root);
      const lead = outer !== undefined && f.before?.length ? dirAfter(f.before, outer) : outer;
      const base = looseAt(root);
      const start = programStart(command, f.at);
      const from = f.end;
      const stop = text.slice(from, b).search(COMMAND_END);
      let to = stop >= 0 ? from + stop : b;
      let cut = stop >= 0 ? text[to] : undefined;
      const close = stringAround(v, from)?.[1];
      if (close !== undefined && close < to) {
        to = close;
        cut = undefined;
      }
      // Where its own words end, a `$( … )` or backtick among them included,
      // which `args` stops at (`--title "$(date)" -m 3.9`): the command's end
      // past them, its string's close at the latest (CodeRabbit CLI on #1877).
      // Live backticks only: an escaped one (`echo \``) opens nothing (PR #1946).
      const ticks =
        text
          .slice(0, start)
          .replace(/\\[\s\S]/g, "")
          .match(/\x60/g)?.length ?? 0;
      const inTick = ticks % 2 === 1;
      const end = cut === "(" || cut === "\x60" ? Math.min(commandEnd(text, from, inTick), close ?? Infinity) : to;
      yield {
        base: lead ?? base,
        start,
        head: command.slice(start, from),
        args: command.slice(from, to),
        end,
        at: from,
        cut,
        how: f.kind.how,
        program: f.program,
        occurrence: f.occurrence,
        // A package runner that runs it elsewhere leaves its directory unknown (#1819).
        ...(lead === undefined || f.kind.moves ? { lost: true } : {}),
        ...(f.decoded !== undefined ? { decoded: f.decoded } : {}),
        ...(f.kind.via ? { via: f.kind.via } : {}),
        ...(f.kind.attached ? { attached: true } : {}),
        ...(f.kind.alt ? { alt: true } : {}),
      };
    }
  }
}

/** Splits a command into rough words, respecting simple quotes. A value glued to its quote (`--x="a b"`) needs {@link shellWords}. */
export function words(command) {
  return [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

/**
 * The words of one command segment, `{ word, shape }` each: with a trusted mask
 * the `flat` text's words, each with its raw text, so a quoted value is one word
 * however many separators or flags it carries; without one the raw segment split
 * by {@link words}, every word its own shape. Shared by `parseMerge` in `merge-gate.mjs` and
 * `parseIssueEdit` in `rules-bash.mjs`.
 */
export function segmentTokens({ raw, flat, trusted }) {
  return trusted
    ? [...flat.matchAll(/\S+/g)].map((m) => ({
        word: raw.slice(rawWordStart(flat, raw, m.index), m.index + m[0].length),
        shape: m[0],
      }))
    : words(raw).map((w) => ({ word: w, shape: w }));
}

/**
 * Where the raw word starts whose word in the view's `flat` (or `text`) starts
 * at `s`, the two aligned: a rewritten program name or argument token is
 * right-aligned in its word's span (#1606, #1877), so its raw word starts
 * where the pad does, a blank of the view over a character of the raw text.
 * A reader that walks the view's words and slices the raw text at their
 * index starts here, or it reads `ocs/x.md` of `"docs/x.md"`.
 */
export function rawWordStart(flat, raw, s) {
  while (s > 0 && /\s/.test(flat[s - 1]) && !/\s/.test(raw[s - 1])) s--;
  return s;
}

/** Whether a {@link segmentTokens} word is a plain literal: its raw text is its flat shape. */
export const literal = (t) => t !== undefined && t.word === t.shape;

/**
 * A word's value when the hook can know it: a plain literal, or one in quotes
 * that expand nothing; `null` for anything else, a missing word included. The
 * mask leaves a bare `$REPO` as it is, so a `$` is refused here.
 */
export function plainValue(t) {
  if (t === undefined || /[$`]/.test(t.word)) return null;
  if (literal(t)) return t.word;
  const quoted = /^'([^']*)'$/.exec(t.word) ?? /^"([^"$`\\]*)"$/.exec(t.word);
  return quoted ? quoted[1] : null;
}

/**
 * An anchored rule ({@link cmd}) finds its command as {@link matchesAt} does —
 * at command position, or as the first word a fed shell or a wrapper runs
 * (#1634) — and stops at the first, with no sort and no groups read; an
 * unanchored one, which must fire on any occurrence, tests the raw text.
 */
export function has(command, re) {
  if (!re.anchored) return re.test(command);
  for (const f of found(command, re, 0, trustedMask(command).length)) return Boolean(f);
  return false;
}

/**
 * One token of {@link COMMAND_LEAD}: a keyword, a wrapper with its options, an
 * assignment or a redirection, as a regex fragment; `open` opens the group
 * around each wrapper's name. {@link leadStep} reads the same tokens with the
 * one word reader, which every program position comes from (#1646).
 */
function leadToken(open) {
  // A wrapper option's value: quoted runs and escapes read whole, any other
  // character but a blank, a quote, `;`, `&`, `|`, `<` or `>` plain — so the
  // value pattern, repeated for three wrappers, stays short (#1646).
  const value = String.raw`(?!-)(?:[^\s"'\\;&|<>]|"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S])+`;
  // `coproc`, and the name a `coproc NAME { … }` or `coproc NAME ( … )` gives (#1659).
  return String.raw`(?:(?:if|then|do|else|elif|while|until|!|\{)\s+|coproc\s+(?:[A-Za-z_]\w*\s+(?=[{(]))?|${open}time|command|exec|env|nohup)(?:\s+(?:-[uCa]|--unset|--chdir)\s+${value}|\s+-\S+)*\s+|${open}timeout)(?:\s+(?:-[ks]|--kill-after|--signal)\s+${value}|\s+-\S+)*\s+\d[\d.]*[smhd]?\s+|${open}xargs)(?:\s+-[IdEeLnPs]\s+${value}|\s+-\S+)*\s+|[A-Za-z_]\w*(?:\[[^\]\s]*\])?\+?=${ANGLED_PIECE}*\s+|\d*(?:<<<|[<>]&|&>>?|>>|>\||<>|<|>)\s*${WORD_PIECE}+\s+)`;
}

/**
 * What may stand between a command boundary and the command itself and still
 * leave it in command position: `VAR=value` assignments, the shell keywords
 * that open a command list (`if …; then gh pr merge …` would otherwise pass
 * every trap unchecked, #1307 review), and the wrappers that run the next
 * word as a command, with their own options — the ones that take a value
 * (`env -u NAME`, `env -C DIR`, `exec -a NAME`,
 * `timeout -k 5`, `xargs -I {}`) with it, and `timeout`'s duration, and the
 * redirections bash takes ahead of the command name (`2>/dev/null gh …`, #1606
 * review): an optional fd, one operator (`<`, `>`, `>>`, `>|`, `<>`, `&>`,
 * `&>>`, `>&`, `<&`, `<<<`) and its target, attached or not; a target holds no
 * operator character, so each redirection has one parse too. A target and
 * an assignment's value are read in {@link WORD_PIECE}s, as bash reads a
 * word, and an option's value with its quotes and escapes whole, so a quoted
 * blank or `;` stays inside it (#1646).
 * A value never starts with `-`, so every token has exactly one parse: were a
 * `-u` free to take the next `-u` as its value, a long run of them on a
 * command that does not match backtracks exponentially, and regex time is not
 * bounded by the hook's spawn deadline.
 *
 * A heuristic, not a shell parser: the hooks catch mistakes, not deliberate
 * obfuscation. A string handed to a shell (`bash -c`, `cmd /c`) is not lexed —
 * the rules read the raw text of the list element that hands it over then
 * ({@link view}, #1607), and its commands, past a lead of these tokens, are
 * read in the text that shell reads ({@link fedStarts}, #1634, #1646).
 */
export const COMMAND_LEAD = String.raw`(?:${leadToken("(?:")})*`;

/**
 * One character run of a git option's value: a quoted run (`"___"` in the
 * masked text), an escape or a command substitution stays whole, so
 * `git -c x=$(echo a b) commit` is still a commit (#1606, CodeRabbit on PR #1628),
 * and so do a process substitution, a `${ … }` and a `$[ … ]`, which bash
 * reads as part of the word, blanks inside included (`git -c
 * core.pager=<(echo a b) push`, CodeRabbit CLI on #1877); a `<` or `>` before
 * a `(`, and a `$` before a `{` or `[`, is never a plain character, so each
 * value has one parse.
 */
const PROCESS_SUB = String.raw`[<>]\((?:${SUBST_ATOM}|\((?:${SUBST_ATOM}|\((?:${SUBST_ATOM})*\))*\))*\)`;
const BRACED_EXPANSION = String.raw`\$\{[^}]*\}|\$\[[^\]]*\]`;
const GIT_VALUE_PART = String.raw`(?:"[^"]*"|${ANSI_C}|'[^']*'|\\[\s\S]|${SUBSTITUTION}|${PROCESS_SUB}|${BRACED_EXPANSION}|\$(?![('{[])|(?![<>]\()[^\s\\"'$\x60])`;
/** A git option's value in the next word, which never starts with `-` (the {@link COMMAND_LEAD} rule: one parse per token). */
const GIT_VALUE = String.raw`(?:"[^"]*"|${ANSI_C}|'[^']*'|\\[\s\S]|${SUBSTITUTION}|${PROCESS_SUB}|${BRACED_EXPANSION}|\$(?![('{[])|(?![<>]\()[^\s\\"'$\x60-])${GIT_VALUE_PART}*`;
/** git's global options that take a value in the next word. */
const GIT_VALUE_OPTIONS = String.raw`-C|-c|--git-dir|--work-tree|--namespace|--config-env|--super-prefix|--attr-source`;
/** git's global options that take a value after `=`. */
const GIT_EQ_OPTIONS = String.raw`--git-dir|--work-tree|--namespace|--config-env|--super-prefix|--attr-source|--exec-path|--list-cmds`;
/** git's global options that take no value. */
const GIT_FLAGS = String.raw`--no-pager|-p|--paginate|-P|--bare|--no-replace-objects|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--no-optional-locks|--no-advice|--no-lazy-fetch|--exec-path`;
/**
 * One global option. With `open` set to `(` its name is in group 1 or 3 and
 * its value in group 2 or 4 ({@link gitGlobals}); with `(?:` it captures
 * nothing ({@link GIT_GLOBALS}). Built both ways rather than rewritten,
 * since the value's own pattern holds escaped parentheses and classes.
 */
const gitOption = (open) =>
  String.raw`(?:${open}${GIT_VALUE_OPTIONS})\s+${open}${GIT_VALUE})|${open}${GIT_EQ_OPTIONS})=${open}${GIT_VALUE_PART}*)|(?:${GIT_FLAGS})(?=\s))`;
const GIT_OPTION = gitOption("(");

/**
 * Every global option git takes between `git` and its verb (#1606), as a
 * regex fragment: `git${GIT_GLOBALS}commit\b` is a commit whatever options
 * come first — `-C <dir>` (any number of them), `-c <key=value>`,
 * `--git-dir`, `--work-tree`, `--namespace`, `--config-env`, `--super-prefix`
 * and `--attr-source` with a value in the next word or after `=`,
 * `--exec-path[=…]`, `--list-cmds=…`, and the options that take none
 * (`--no-pager`, `-p`, `--paginate`, `-P`, `--bare`, the pathspec switches,
 * `--no-replace-objects`, `--no-optional-locks`, `--no-advice`,
 * `--no-lazy-fetch`). Each git rule hand-rolled `git` and at most a `-C`
 * until #1606, so `git -c user.name=x commit` passed the spec-commit deny;
 * `scripts/claude-hooks/shell-lexer.test.mjs` fails on a hook module that
 * does that again.
 *
 * It matches the masked text, where a quoted value is one run (`-C "___"`),
 * and an unmasked one too, quote by quote. A value never starts with `-`, so
 * every token has one parse and a long run of options cannot backtrack
 * exponentially. It holds no capture group, so a rule's own groups keep their
 * numbers. Its values are read raw by {@link gitGlobals}.
 */
export const GIT_GLOBALS = String.raw`(?:\s+${gitOption("(?:")})*\s+`;

/** A `&` that ends a command, as a separator or a background: not a redirect's own, as in `2>&1`, `<&0` or `&>log` (`assignedGhRepo`, `issueCreateRepos` in `rules-post.mjs`). */
export const BOUNDARY_AMP = String.raw`(?<![<>])&(?!>)`;

/**
 * Anchors a command regex to COMMAND POSITION: the start of the string or of
 * a line (after any indent), or right after `|` (never the `|` of `>|`,
 * #1821), `;`, `&`, `(`, `)` or a backtick, with any leading {@link
 * COMMAND_LEAD}. Without this, a grep, an
 * echo or a docs edit that merely MENTIONS a trapped shape
 * (`grep 'pnpm exec vitest'`) would be denied. The anchor adds no capture
 * group, so the rule's own groups keep their numbers. The rule's own shape is
 * kept as `inner`: {@link matchesAt}, {@link has} and {@link chainCommands}
 * also find it where its program word is the first word a fed shell or a
 * wrapper runs (#1634), which no anchor reaches.
 */
export function cmd(re) {
  const flags = new Set([...re.flags, "m"]);
  const anchored = new RegExp(
    // Bash 5.3's `${ …; }` opens a command list as a `(` does (#1659).
    String.raw`(?:^[ \t]*|(?:[;()\x60]|${BAR}|\$\{(?=\s)|${BOUNDARY_AMP})\s*)${COMMAND_LEAD}(?:${re.source})`,
    [...flags].join(""),
  );
  // Read by `has`: an anchored regex is tested on the trusted-masked text.
  anchored.anchored = true;
  anchored.inner = re;
  return anchored;
}

/**
 * Where the command whose arguments start at `from` in `text` (the
 * trusted-masked command) ends: at a newline, `;`, `|` or a lone `&` (not a
 * redirect's, as in `2>&1`, `&>` or `>|`), or at the `)` or backtick that
 * closes the substitution or subshell it runs in (`inTick`: it runs inside a backtick
 * one) — each outside the substitutions its own arguments open, so a `$( … )`
 * or backtick argument, a heredoc inside one included, is part of the command
 * rather than its end. Inert text is masked, so a paren in a quote counts nowhere.
 */
export function commandEnd(text, from, inTick) {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      if (depth === 0) return i;
      depth--;
    } else if (depth > 0) continue;
    else if (ch === "\x60") {
      const close = inTick ? -1 : text.indexOf("\x60", i + 1);
      if (close < 0) return i;
      i = close;
    } else if (
      /[\n;]/.test(ch) ||
      (ch === "|" && !clobberBar(text, i)) ||
      (ch === "&" && !/[<>]/.test(text[i - 1] ?? "") && text[i + 1] !== ">")
    )
      return i;
  }
  return text.length;
}

/**
 * The words of the command whose arguments start at `from` in `text`, read as
 * bash reads them up to the end of that command — an unquoted newline, `;`,
 * `|` (not `>|`'s), `)`, backtick, or a `&` that is no redirect's: quotes
 * removed, `\` escapes applied and `$'…'` decoded. A shell wrapper's command string is one
 * of these words, which {@link chainCommands}' `args` cannot give whole: the
 * mask is set aside over the element where a shell is fed a string ({@link
 * view}, #1607), so that element is split in the raw text, inside the string
 * too.
 */
export function commandWords(text, from) {
  const out = [];
  let word;
  const add = (s) => (word = (word ?? "") + s);
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    const piece = quotedPiece(text, i);
    if (piece) {
      add(piece[0]);
      i = piece[1] - 1;
    } else if (
      /[\n;)\x60]/.test(ch) ||
      (ch === "|" && !clobberBar(text, i)) ||
      (ch === "&" && !/[<>]/.test(text[i - 1] ?? "") && text[i + 1] !== ">")
    )
      break;
    else if (ch === " " || ch === "\t") {
      if (word !== undefined) out.push(word);
      word = undefined;
    } else add(ch);
  }
  if (word !== undefined) out.push(word);
  return out;
}

/**
 * The quoted or escaped piece of a bash word that starts at `i` in `text` — a
 * `\` escape, `'…'`, `$'…'` or `"…"` — as `[decoded, indexAfter]`, read to the
 * end of `text` when its closing quote is missing; `undefined` when no piece
 * starts at `i`. {@link commandWords} and {@link wordText} share it, so a
 * word reads the same whether it is split out of a command or decoded whole.
 */
function quotedPiece(text, i) {
  const ch = text[i];
  if (ch === "\\") return [text[i + 1] === "\n" ? "" : (text[i + 1] ?? ""), Math.min(i + 2, text.length)];
  if (ch === "'") {
    const end = text.indexOf("'", i + 1);
    return end < 0 ? [text.slice(i + 1), text.length] : [text.slice(i + 1, end), end + 1];
  }
  if (ch === "$" && text[i + 1] === "'") {
    let k = i + 2;
    let s = "";
    // Every ANSI-C escape decoded as bash decodes it (`\x20`, `\047`, `\cA`),
    // so a `$'cd\x20../x; …'` a wrapper runs is read as the line it is (#1646).
    while (k < text.length && text[k] !== "'")
      if (text[k] === "\\") {
        const [c, next] = ansiEscape(text, k + 1);
        s += c;
        k = next;
      } else s += text[k++];
    return [s, Math.min(k + 1, text.length)];
  }
  if (ch === '"') {
    let k = i + 1;
    let s = "";
    for (; k < text.length && text[k] !== '"'; k++)
      if (text[k] === "\\" && '"\\$`\n'.includes(text[k + 1] ?? "x")) s += text[++k] === "\n" ? "" : text[k];
      else s += text[k];
    return [s, Math.min(k + 1, text.length)];
  }
  return undefined;
}

/**
 * One word of a command ({@link commandWordsRaw}), decoded whole as bash reads
 * it: quotes removed, `\` escapes applied, `$'…'` decoded — and nothing else
 * read, so a `;`, `&&`, `|` or newline the quotes held is data of the word,
 * as it is to the shell that word is handed to. {@link commandWords} splits
 * where this does not (#1634, CodeRabbit CLI round 5): decoding a shell
 * wrapper's string with it ended the string at its first operator, and judged
 * `sh -c 'cd ../x && pnpm dev:voices'` as `cd ../x` alone.
 */
export function wordText(word) {
  let out = "";
  for (let i = 0; i < word.length;) {
    const piece = quotedPiece(word, i);
    if (piece) {
      out += piece[0];
      i = piece[1];
    } else out += word[i++];
  }
  return out;
}

/**
 * The words of the command whose arguments start at `from` in `text`, as
 * {@link readCommand} wants them: quotes and escapes kept, each word whole
 * ({@link COMMAND_WORD}), up to an unquoted `;`, `&`, `|`, paren, backtick or
 * newline, or to `limit` — the close of the string the command is itself
 * inside, so the words of a command found in one never run past it. They
 * stop at a substitution, which the deck-host ask marks as words it cut short
 * itself (`UNREAD` in `script-runs.mjs`), where the lexer's {@link commandOf}
 * reads on through one ({@link commandWordEnd}). The
 * deck-host ask reads every runner's words with this and decodes each whole
 * ({@link wordText}), its quoted strings included: {@link chainCommands}'
 * `args` end where the lexer's chain does, which inside a string a shell is
 * fed is the string's own first `&&` (#1607), while the string is one word to
 * the runner that hands it on. `wrapperRuns` decodes a word only once the
 * walk has chosen it, so an attached `-c"…"` is still seen as one, where
 * {@link commandWords} would have handed over `-c…` with its quotes gone
 * (#1634, CodeRabbit CLI round 4).
 */
export function commandWordsRaw(text, from, limit = text.length) {
  const out = [];
  const within = text.slice(0, limit);
  COMMAND_WORD.lastIndex = from;
  for (let m; (m = COMMAND_WORD.exec(within));) out.push(m[1]);
  return out;
}

/**
 * A command's words as the shell joins them: quoted and bare pieces with no
 * space between are one word, `--watch.onEnd="streamdeck restart x"` among
 * them, which {@link words} would split at the quote. A lone unmatched quote
 * stays a character of its word. A backslash escapes as bash reads it (#1526
 * second read): outside quotes it escapes the next character, a space
 * included, so `pnpm re\start:stream-deck` runs `restart:stream-deck`; inside
 * double quotes only before `$`, a backtick, `"`, `\` or a newline; inside
 * single quotes never. A script line's `\` is already `/` (`lineAs` in `script-runs.mjs`),
 * and a PowerShell backtick escape of an ordinary character arrives as one
 * ({@link powershellAsBash}).
 */
export function shellWords(command) {
  return shellWordPairs(command).map((w) => w.word);
}

/**
 * {@link shellWords} with each word's typed text beside it, `{ raw, word }`:
 * for a reader that must tell a typed operator from a quoted word that decodes
 * to one (`>` is a redirection, `">"` an argument).
 */
export function shellWordPairs(command) {
  return [...command.matchAll(/(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]?|[^\s"'\\]+|["'])+/g)].map((m) => ({
    raw: m[0],
    word: m[0].replace(
      /"((?:[^"\\]|\\[\s\S])*)"|'([^']*)'|\\([\s\S]?)/g,
      (_, d, s, e) =>
        d?.replace(/\\([$\x60"\\\n])/g, (_m, c) => (c === "\n" ? "" : c)) ?? s ?? (e === "\n" ? "" : e || "\\"),
    ),
  }));
}

/**
 * A PowerShell command rewritten, at the same length, so the bash lexer reads
 * its words and boundaries as PowerShell does (#1520). PowerShell's escape is
 * the backtick, not the backslash: a backtick at a line's end continues it and
 * `` `" `` or `` `; `` is a literal character, while `\` is an ordinary one —
 * so `"C:\x\"` ends at that quote, where bash reads `\"` as escaped and would
 * mask the commands after it. A continuation becomes whitespace, and a `\` a
 * `/`, which Windows paths read the same. A backtick before an ordinary
 * character — a letter or digit that is no PowerShell escape (`` `n ``, `` `t ``,
 * `` `0 ``, `` `u{…} `` and the rest), or one of `-:./=+,@%_` — stands for that
 * character, so it becomes bash's escape of it, `\` and the character: the
 * same word, with no boundary it could move, and ``re`start`` reaches the deck
 * rule as the `restart` PowerShell runs (#1526 second read; {@link shellWords}).
 * Any other backtick pair — a quote, a separator, a space — becomes two inert `_`.
 *
 * Two more rewrites read the program word as PowerShell does (#1606). A `&`
 * that leads a statement — at the start, or after `;`, `|`, `{`, `(`, a
 * newline, `&&` or `||` — is the call operator, which runs the quoted or
 * path program after it (`& "C:\…\gh.exe" pr merge 7`): it becomes a blank,
 * where bash would read a background job and the merge gate would refuse it.
 * Its dot-source operator, a statement-leading `.` with a blank after it
 * (`. gh pr merge 5`), runs the program after it too, and is blanked the same
 * way (#1606 review); in bash a `.` is `source`, and is left alone there.
 * PowerShell's curly quotes are left as they are: `checkBash` reads a command
 * holding one a second time with them as the plain ones ({@link
 * straightQuotes}).
 * And PowerShell resolves a command in any case, a cmdlet's alias included,
 * so each program word's last path segment is folded to lower case here,
 * where {@link view} keeps the case of a name bash finds by its spelling.
 */
export function powershellAsBash(command) {
  const bashed = command
    .replace(/`\r?\n|`[\s\S]?|\\/g, (m) => {
      if (m === "\\") return "/";
      if (m.endsWith("\n")) return " ".repeat(m.length);
      return PS_PLAIN_ESCAPE.test(m) ? `\\${m[1]}` : "_".repeat(m.length);
    })
    .replace(PS_CALL, "$1$2 ")
    .replace(PS_DOT, "$1$2 ");
  let folded = bashed;
  for (const [, b, cut] of view(bashed).programs) {
    const lower = bashed.slice(cut, b).toLowerCase();
    if (lower.length === b - cut) folded = folded.slice(0, cut) + lower + folded.slice(b);
  }
  return folded;
}

/** A PowerShell backtick escape that stands for the character it escapes ({@link powershellAsBash}). */
const PS_PLAIN_ESCAPE = /^`(?![0abefnrtvu])[A-Za-z0-9\-:./=+,@%_]$/;

/** PowerShell's call operator where it leads a statement ({@link powershellAsBash}): not `&&`, and not a redirect's `&`. */
const PS_CALL = /(^|[;|{(\n]|&&|\|\|)([ \t]*)&(?![&>])/g;

/** PowerShell's dot-source operator where it leads a statement ({@link powershellAsBash}): a `.` with a blank after it. */
const PS_DOT = /(^|[;|{(\n]|&&|\|\|)([ \t]*)\.(?=[ \t])/g;
