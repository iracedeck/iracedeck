# iRaceDeck — Project memory

What every session needs. Everything else loads when it is needed: a rule in `.claude/rules/` when a file its `paths` name is read or edited, a package's own `CLAUDE.md` with its files, and a skill at its step of the work.

- **Read a file with the Read tool before you change it from the shell.** Only reading or editing it with a tool loads its rules; `sed -i` or a script loads none.
- **Working an issue? Start with `issue-workflow.md`**, the ordered pipeline from filing to merge. Each step names the skill that carries it; load that skill when you reach the step.
- **In a claude.ai project thread** (`CLAUDE_CODE_REMOTE` is `true`), read the `cloud-thread` skill before the first change: no hook runs there and `gh pr` does not work.
- **Designing a feature? Read `docs/PRODUCT.md` first**: what iRaceDeck is for, who uses it and what it won't do.

## Packages

All are `@iracedeck/<name>` in `packages/<name>`. What a package is in detail, its invariants and its traps are in its own `CLAUDE.md`; `icons`, `rasterizer` and `pi-components` have none and are covered by rules.

Sim and telemetry

- `iracing-native` — native addon: keyboard input, window focus, the elevation probe; mocked off Windows
- `iracing-sdk` — TypeScript over the native SDK: `SDKController`, session YAML, `Commands`
- `event-bus` — typed pub/sub and the canonical sim-event catalog; sim- and audio-agnostic
- `sim-events-iracing` — the iRacing translator, SDK ticks to bus events; owns the live order (`race-positions.md`)
- `track-data` — sim-neutral corner markers, pit-lane landmarks, the pit entry and the fuel lap model; a corner a refresh adds needs a `corner-names` entry in every voice
- `race-model` — sim-neutral: the race around the player (gaps and their trends) from plain readings and the race order
- `sim-contract` — sim-neutral: the state a sim fills, the intents a button sends, and how an action moves onto both
- `template-engine` — sim-neutral: resolves `{{variable}}` and `{{= expression }}` over the contexts it is handed

Audio and the Race Engineer

- `audio-native` — native miniaudio 6-channel mixer
- `audio-service` — the mixer singleton: buses, volumes, the device lifecycle
- `audio-feedback` — sim-neutral: press sounds, the volume step tick, the volume levels and the audio session hold
- `audio-assets` — voice clips, `sfx/`, the ElevenLabs generator, the packer and the catalog
- `callout-script` — the `callouts.json` grammar and its coverage rules
- `voice-packs` — installs and updates the voice packs
- `callout-settings` — the registry of every `calloutEnabled*` opt-in
- `audio-scenarios` — the Race Engineer catalog: contracts, vocabulary, speak gates
- `race-engineer-wiring` — `wireRaceEngineer`, shared by the plugins and the harness
- `scenario-harness` — local QA web UI (`127.0.0.1:5750`); a new bus event needs an `src/event-names.ts` entry, a new callout a shortcut button

Icons and rendering

- `icons` — Mustache SVG key icons (`icons.md`)
- `icon-composer` — zero-dependency SVG icon assembly
- `rasterizer` — SVG to PNG through resvg, with bundled fonts (`svg-platform-compatibility.md`)

Deck layer

- `logger` — the logger, the error boundary, the per-day log file
- `app-constants` — zero-import constants every layer and the PI bundle share
- `fetch-utils` — request helpers Node and the PI bundle share
- `persisted-file` — the atomic write and preserve-aside step every store runs through
- `settings` — global settings, store, migrations, warnings; import and mock its names here, never via deck-core
- `replay-store` — per-session replay markers, laps and incidents
- `shared-file-store` — the engine for JSON files several plugin processes share: merge on every write
- `track-store` — learned pit-lane landmarks, pit-zone clips and fuel laps, one file per track, shared by every host
- `replay-engine` — the iRacing replay engine and its one command gate
- `diagnostics` — watchdog, resource monitor, CPU profiles, snapshot sections
- `app-updates` — the changelog opener and the update check
- `settings-window` — the settings window's loopback server and request guard
- `deck-core` — the deck abstraction; sim-neutral, sees a sim only through `SimConnection` and `sim-contract`
- `deck-iracing` — iRacing's side of that seam: `SimIRacingAction`, the SDK singleton, `getCommands()`
- `deck-adapter-elgato`, `-mirabox`, `-ulanzi` — each host adapted to `IDeckPlatformAdapter`
- `iracing-actions` — every action, one folder each; never imports `@elgato/streamdeck`
- `plugin-runtime` — the composition root: `startPlugin(host, product)`; names no sim
- `iracing-runtime` — iRacing as the product the three plugins start: its sim, the shared action list, its Race Engineer and replay
- `plugin-build` — the Rollup config the three plugins share
- `pi-components` — the Property Inspector framework (`pi-templates.md`, `settings-window.md`)
- `iracing-plugin-stream-deck`, `-mirabox`, `-ulanzi` — the three plugin shells; of the sim they import only `iracing-runtime`, the product

Usage data (opt-in, `usage-data.md`)

- `usage-report` — the wire contract the plugin and the endpoint share
- `usage-data` — the client in the plugin
- `usage-endpoint` — the Cloud Run function; in no plugin build

Website

- `website` — the Astro + Starlight site at iracedeck.com (`website` skill)

## Working with agents

- **The agent team (#1520).** Niklas starts one PO session with `/po <milestone>`; it orders the milestone, writes specs to `master` and starts one issue-lead session per issue (`issue-lead` skill), which works it through the role agents `architect`, `implementer`, `documenter` and `qa`; for an epic it also starts an epic lead (#1920). Leads report to the PO, and only the PO asks Niklas anything. Inside a session, run independent agents in parallel and coordinate them through `SendMessage`.
- **Choose the model when you spawn an agent** — match it to the complexity of THAT task, never to the issue as a whole or the session's model, and say the model and the reason in one line when dispatching:
  - `fable` — demanding programming: a new seam across packages, a generator or linter other artifacts depend on, a subtle refactor, anything where a wrong result is expensive to discover.
  - `opus` — ordinary domain code and prose that needs judgement: a family file, an action, a website page, a rule edit, and every review that must weigh a claim against the code.
  - `sonnet` — mechanical or read-only work: a rename or extraction by recipe, a fixture update, a scoped re-check of a small fix diff, research fan-outs where the bottleneck is reading breadth.
  - `haiku` — trivial lookups and single-file mechanical passes.

  `model` is ignored for `subagent_type: "fork"`, which inherits the parent's.
- **Worktrees are per issue, not per agent.** An issue is solved in one `../ir-<issue>` worktree; several agents may work inside it on disjoint files, each committing with `git commit --only -F <msg> -- <paths>` (the index is shared) and running tests only on its OWN files. Never `isolation: "worktree"` on a spawn. Multi-agent *workflows* are a separate, much heavier tier and need an explicit per-use request.

## Keep it in sync, in the same change

- **Instructions.** When a change alters a convention, pattern, API or workflow described in a `CLAUDE.md`, a rule or a skill, update that file.
- **`README.md`** — project structure, action count, features, development workflow.
- **The developer Architecture page** (`packages/website/src/content/docs/docs/development/architecture.md`), its Mermaid diagrams and prose — when a change alters packages or their boundaries, the four abstraction seams (`event-bus`, `sim-contract`, `SimConnection`, `IDeckPlatformAdapter`), runtime data or control flow, the internal dependency graph, or adds or removes a sim translator or device adapter. An action that moves onto `sim-contract` changes its *What has moved* table, the dated counts under the leaks and, when a package's dependencies change, the import table.

Development works on Windows and macOS; both native addons are mocked off Windows (`cross-platform-development` skill).
