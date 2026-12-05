# Session info survives iRacing's legacy session string

> **Issue:** [#1916](https://github.com/iracedeck/iracedeck/issues/1916) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## What the captures show

Raw session strings were dumped on 2026-12-05 from a test league with name overrides (`Niklas Lampén *`, `* * * *`, `%/`), once with `irsdkUTF8SessionStr=1` and once with the default `0`:

- **UTF-8 mode (`1`)** quotes every free-text field: 268 quoted lines, including `UserName`, `AbbrevName`, `Initials`, `TeamName`, `DivisionName`, `CarScreenName`, `CarScreenNameShort`, `CarClassShortName`, `CarCfgName`, `CarPath`, `CarNumber`, `TireCompoundType`, `TrackName`, `TrackDisplayName`, `TrackDisplayShortName`, `TrackConfigName`, `TrackCity`, `TrackCountry`, `TrackState`, `SessionName`, `CameraName`, `GroupName`, `FrequencyName`, `TelemetryDiskFile` and `RaceFarm`. Every override parsed, and `Lampén` arrived intact.
- **Legacy mode (`0`)** quotes 11 lines (`CarNumber`, `TireCompoundType`, `FrequencyName`, an empty `TelemetryDiskFile`) and leaves every name bare. The override lost its last name and produced `AbbrevName:  , N`, which no YAML parser accepts. `é` arrived as the single Windows-1252 byte `0xE9`.

Two independent faults follow, and both are ours to absorb because legacy mode is iRacing's default.

## Decisions

### 1. Decode the string by its bytes, in TypeScript

The addon's `GetSessionInfoStr` hands the `char*` to `Napi::String::New`, which assumes UTF-8, so a Windows-1252 byte becomes U+FFFD before any TypeScript sees it. The addon gains `getSessionInfoBytes(): Buffer | null` (a copy up to the terminating NUL), and the `IRacingNative` wrapper's `getSessionInfoStr()` keeps its signature and decodes those bytes with a pure `decodeSessionInfoBytes(bytes)`: strict UTF-8 first (`TextDecoder("utf-8", { fatal: true })`), and on failure Windows-1252. Consumers do not change; the mock keeps returning a string.

Windows-1252 is decoded by a 32-entry table for `0x80`–`0x9F` over Latin-1, not by `TextDecoder("windows-1252")`, so the result does not depend on the host's Node being built with full ICU (the three deck hosts ship their own runtimes).

A legacy string that is pure ASCII is valid UTF-8 and decodes identically either way. A Windows-1252 name that happens to form valid UTF-8 (`Ã©`) would be misread; real names do not do that, and the alternative, trusting the mode instead of the bytes, would need the mode first.

Rejected: decoding in C++ with `MultiByteToWideChar`. It works, but puts a decision that needs tests into the one layer the suite never loads (#1084).

### 2. Quote the bare free-text values before parsing

`parseSessionInfoYaml` runs a line-level pre-pass, `quoteBareFreeTextValues(text)`, before `parseDocument`. For a line `<indent>[- ]<Key>: <value>` whose key is in `FREE_TEXT_KEYS` (the UTF-8-mode list above) and whose value is not already quoted, it rewrites the value as a double-quoted YAML scalar, escaping `\` and `"`. In UTF-8 mode every such value is already quoted, so the pass changes nothing.

The pass runs on every parse, not only after a failure, because legacy mode also misreads values without failing: `TeamName: Team #7` parses as `Team`, and `UserName: Yes` would parse as the string `Yes` but `Initials: 0` as a number. Quoting the known text fields makes them strings with their whole text, which is what UTF-8 mode already gives.

The pass reports which keys it rewrote **where the quoting changed the parsed value** (the bare value would have failed, been truncated or been typed differently), and that count drives the log and the banner below. Quoting a value that parses the same bare (`UserName: Niklas`) is not reported.

### 3. A bounded generic repair for keys the list misses

When `parseDocument` still reports errors after the pre-pass, the parser takes the first error's line, quotes that line's value the same way if it is a bare `Key: value` line, and parses again, up to 20 times. Each key repaired this way is reported too, so a missing entry in `FREE_TEXT_KEYS` shows up in a log and can be added. If the error is not on a `Key: value` line, or the cap is reached, the parse throws as it does today.

This keeps a single bad value from ever costing the whole document again, the failure #1461 also had.

### 4. One log line per session, not one per update

iRacing republishes session info every couple of seconds during a race, and today each update logs the same error. `IRacingSDK` reports repairs the way it reports repeated keys: a `warn` once per key per connection ("Session info had values iRacing left unquoted; they were repaired"), the key paths at `debug`. A parse that still fails logs its error once per distinct message per connection.

### 5. The banner: only when legacy mode is actually costing something

Legacy mode is the default, so a banner for every user in it would be noise, and decisions 1–3 absorb what it breaks. The banner is raised when the current session info **needed a reported repair** (decisions 2 or 3) or **failed to parse after repair**, and cleared when a session string needs neither (a new session, or iRacing restarted after the setting was changed).

- `IRacingSDK` exposes `getSessionInfoHealth(): { repairedKeys: string[]; failed: string | null }` for the latest update.
- A pure `evaluateSessionStringWarning(health)` in `@iracedeck/deck-iracing` (iRacing-specific, beside `evaluateElevationWarning`) returns a `PiWarning | null`; a thin adapter in `plugin-runtime` checks it when the session-info update count changes and calls `setWarning` / `clearWarning`, id `session-info-legacy-mode`, level `warning`, page-wide.
- The message names the fix, not the mechanism: driver names in this session came through in iRacing's older format; set `irsdkUTF8SessionStr=1` in `Documents\iRacing\app.ini` while iRacing is closed. It does not start with an emoji (`global-settings.md`).

Rejected: reading `app.ini`. The Documents folder may be redirected (OneDrive), the file may be missing, and it would say what iRacing will do at its next start rather than what this string is. The string itself is the evidence. Rejected too: changing `app.ini` for the user, which edits another program's configuration.

### 6. The snapshot keeps the evidence

When `getSessionInfoHealth()` reports a failed parse, Take Snapshot writes the decoded raw session string beside the (null) session info as `sessionInfoRaw`, and the Markdown report says the session info did not parse. A snapshot with a successful parse writes no raw string; the repaired keys go into the `sim` section's state. The raw string carries the same names the parsed session info already does.

## Out of scope

- Changing iRacing's setting or `app.ini` on the user's behalf.
- Reporting the legacy-mode quoting behaviour to iRacing. Worth doing separately with the captures; nothing here waits on it.
- Template variables or Race Engineer calls that misbehave on a correctly parsed but odd name (`* * * *`). That is #869's ground, and nothing here changes it.
- The Telemetry Snapshot format beyond the one additive field.

## Testing

- **`decodeSessionInfoBytes`:** UTF-8 bytes with `é`, Windows-1252 bytes with `é` and a `0x80`–`0x9F` character (`€`, `Š`), pure ASCII, an empty buffer.
- **`parseSessionInfoYaml`** over fixtures cut from the captures and anonymised (no real names, neutral made-up ones): the legacy `AbbrevName:  , N` document parses with the right values; `Team #7` keeps its whole text; a UTF-8-mode document is byte-for-byte unchanged by the pre-pass and reports no repairs; a bare value under a key not in `FREE_TEXT_KEYS` is fixed by the generic repair and reported; an unrepairable document still throws; #1461's repeated-key case still merges.
- **`IRacingSDK`:** repairs log once per key per connection across repeated updates; health is reported per update.
- **`evaluateSessionStringWarning`:** raised for repairs and for a failure, cleared for a clean update.
- **Take Snapshot:** `sessionInfoRaw` present only on a failed parse.
- **By hand (Niklas):** in the test league with an override such as `<name> *`, with `irsdkUTF8SessionStr=0`: no parse errors in the log, a Chat key with driver template variables fills them in, the banner shows, and a name with an accent displays correctly. Then with `1`: no banner, same names.
