# Session-descriptor fixtures

Session info for `resolveSessionDescriptor` (`src/session-descriptor.ts`, issue #1814), one file per kind of session, each `{ sessionNum, sessionInfo }`: the session the tick's `SessionNum` names, and the session YAML parsed as the SDK parses it, trimmed to the fields the descriptor reads:

- `WeekendInfo`: `TrackID`, `TrackName`, `TrackDisplayName`, `TrackConfigName`, `SeriesID`, `SubSessionID`, `LeagueID`, `Official`, `EventType`, `SimMode`, `TeamRacing`;
- `SessionInfo.Sessions[]`: `SessionNum`, `SessionType`, `SessionTime`, `SessionLaps`;
- `DriverInfo`: `DriverCarIdx`, and of each entry `CarIdx`, `CarID`, `CarScreenName`, `CarClassShortName`, `CarIsAI`, `CarIsPaceCar`, `IsSpectator`. Only the player, the first two other cars and the pace car are kept: every kind of entry the descriptor reads.

Read by `src/session-descriptor.test.ts`, which pins each file's whole descriptor, and `src/translator-session-descriptor.test.ts`.

## Origin: derived, not captured

None of these is a capture of the session it names. Two real session infos exist, and every file is one of them with named fields edited:

- **The Adelaide capture**, `local/1461-session-yaml/session-info-2026-10-19T15-37-05-873Z.txt` (issue #1461): an offline race against 19 AI cars at Adelaide Street Circuit (`TrackID` 580) in the Euro NASCAR V8GP (`CarID` 213, no class short name), with a 1800 s practice, a 600 s open qualifying and a 900 s race, all of unlimited laps; the pace car is idx 64.
- **The native mock**, `MOCK_SESSION_INFO_YAML` in `packages/iracing-native/src/mock-data/session-info.ts`: a test session at Spa (`TrackID` 13, Grand Prix) in a mock GT3 (`CarID` 1), unlimited time and laps, its class short name blank (`null` once parsed).

| File | Source | Session | Edits |
| --- | --- | --- | --- |
| `offline-ai-race.json` | Adelaide | 2, Race | none |
| `replay.json` | Adelaide | 2, Race | `SimMode: replay` |
| `official-race.json` | Adelaide | 2, Race | `SeriesID: 101`, `SubSessionID: 50000001`, `Official: 1`; every car but the pace car `CarIsAI: 0` and `CarClassShortName: V8GP` |
| `official-practice.json` | Adelaide | 0, Practice | as the official race but `SubSessionID: 50000002`, `Official: 0`, `EventType: Practice`; the sessions cut to the practice alone, `SessionTime: 7200.0000 sec` |
| `league.json` | Adelaide | 2, Race | `SubSessionID: 50000003`, `LeagueID: 9001`; every car `CarIsAI: 0` |
| `hosted.json` | Adelaide | 1, Open Qualify | `SubSessionID: 50000004`; every car `CarIsAI: 0` |
| `hosted-ai.json` | Adelaide | 2, Race | `SubSessionID: 50000005`; the AI cars kept |
| `offline-testing.json` | mock | 0 | `SessionType: Offline Testing` (the mock says `Practice`, which a real test session does not) |
| `team.json` | Adelaide | 2, Race | the official race with `SubSessionID: 50000006`, `TeamRacing: 1`, the race's `SessionTime: 21600.0000 sec` |
| `no-player-car.json` | Adelaide | 1, Open Qualify | the hosted session with the player's own entry (idx 0) removed from `Drivers` |
| `unlimited.json` | Adelaide | 0, Practice | the practice's `SessionTime: unlimited` |
| `laps-only.json` | Adelaide | 2, Race | the race's `SessionLaps: 25`, `SessionTime: unlimited` |

Every id an edit introduces (`SeriesID`, `SubSessionID`, `LeagueID`) is made up. Two of the derivations are assumptions about iRacing that no capture has checked: that an official series' practice reads `Official: 0` with its `SeriesID` set (which is why the event-type rule reads `SeriesID`), and that a session with no player car reads as a `DriverCarIdx` naming no entry (spectating may instead list the player with `IsSpectator: 1`, which the unit tests cover synthetically).

## Captures that should replace them

Record these with `local/1461-session-yaml/dump-session-yaml.mjs` and replace (or add beside) the derived file; a capture that contradicts the event-type table in `session-descriptor.ts` changes that row, not the descriptor's shape:

- a **league** session, for `league.json`;
- a **hosted** online session, for `hosted.json`;
- a **team** event, for `team.json`;
- a **hosted session with AI cars**, for `hosted-ai.json`;
- **spectating** an online session, for `no-player-car.json`;
- an **official series practice** and an **official race**, for `official-practice.json` and `official-race.json`;
- **offline testing**, for `offline-testing.json`, whose source is the mock rather than a capture.
