# Session-descriptor fixtures

Session info for `resolveSessionDescriptor` (`src/session-descriptor.ts`, issue #1814), one file per kind of session, each `{ sessionNum, sessionInfo }`: the session the tick's `SessionNum` named when it was captured, and the session YAML as the SDK parses it. Read by `src/session-descriptor.fixtures.test.ts`, which pins each file's whole descriptor, and `src/translator-session-descriptor.test.ts`.

## Trimmed and anonymised

This repository is public, so each file keeps only the fields the descriptor reads and nothing about a person or an event:

- `WeekendInfo`: `TrackID`, `TrackName`, `TrackDisplayName`, `TrackConfigName`, `EventType`, `SimMode`, `Official`, `LeagueID`, `SubSessionID`, `TeamRacing`;
- `SessionInfo.Sessions[]`: `SessionNum`, `SessionType`, `SessionTime`, `SessionLaps`;
- `DriverInfo`: `DriverCarIdx`, and of each entry `CarIdx`, `CarID`, `CarScreenName`, `CarClassShortName`, `CarIsAI`, `CarIsPaceCar`, `IsSpectator`. Only the player, the first two other cars and the pace car are kept: every kind of entry the descriptor reads.

No name, user, team or customer id, club, iRating, licence, car number, abbreviation or initials is kept. `SubSessionID` and `LeagueID` are replaced by the synthetic `1000000` when the capture's was above 0 and kept at 0 otherwise, so online vs offline and league vs not survive and no real id does; `SessionID`, `SeriesID`, `SeasonID` and `LeagueSeasonID` are dropped. Track and car ids and names and class short names are iRacing's public catalog and stay.

## Where each comes from

Eight are real captures, the `sessionInfo` of a `local/telemetry-snapshot-*.json` (or, for the AI race, the raw session YAML of #1461), cut as above:

| File | Capture | Session | What it pins |
| --- | --- | --- | --- |
| `offline-ai-race.json` | `local/1461-session-yaml/session-info-2026-10-19T15-37-05-873Z.txt` | 2, Race | `ai`; 900 s, no lap limit; a blank class |
| `offline-ai-lap-race.json` | `telemetry-snapshot-20260929-182921-601.json`, Red Bull Ring | 0, Race | `ai` race set to 3 laps; iRacing's `"86400.0000 sec"` beside them read as no time limit (#1933) |
| `official-race.json` | `telemetry-snapshot-20260624-214043-904.json`, Talladega | 2, Race | `official`; 16 laps, no time limit; a track with no config name |
| `official-pre-race-practice.json` | `telemetry-snapshot-20260923-204645-762.json`, Charlotte | 0, Practice | `official` practice before an official race (`Official` 1); its qualifying (300 s, 2 laps) and race (25 laps) |
| `official-practice.json` | `telemetry-snapshot-20260713-171511-677.json`, Spa | 0, Practice | a standalone official practice (`EventType: Practice`, `Official` 1); 7200 s |
| `hosted.json` | `telemetry-snapshot-20260810-201649-561.json`, Zolder | 1, Race | `hosted` (online, not official, no league); 3300 s |
| `offline-testing.json` | `telemetry-snapshot-20261129-101151-753.json`, Tsukuba | 0, Offline Testing | `test`; no time or lap limit |
| `replay.json` | `telemetry-snapshot-20260626-231719-490.json`, the official race above | 2, Race | `replay` kind (`SimMode: replay`); iRacing leaves the class short name blank in it |

Four are edits of those, for sessions nobody has recorded yet:

| File | From | Edit |
| --- | --- | --- |
| `league.json` | `hosted.json` | `LeagueID: 1000000` |
| `team.json` | `official-race.json` | `TeamRacing: 1` |
| `hosted-ai.json` | `hosted.json` | both other cars `CarIsAI: 1` |
| `no-player-car.json` | `hosted.json` | the player's own entry removed from `Drivers`, so `DriverCarIdx` names no car |

`no-player-car.json` is a guess at spectating: a real one may instead list the player with `IsSpectator: 1`, which the unit tests cover synthetically.

## Captures still missing

Record these with `local/1461-session-yaml/dump-session-yaml.mjs` (or `pnpm telemetry-snapshot`), cut them the same way and replace the edited file; a capture that contradicts the event-type table in `session-descriptor.ts` changes that row, not the descriptor's shape:

- a **league** session, for `league.json`;
- a **team** event, for `team.json`;
- a **hosted session with AI cars**, for `hosted-ai.json`;
- **spectating** an online session, for `no-player-car.json`.
