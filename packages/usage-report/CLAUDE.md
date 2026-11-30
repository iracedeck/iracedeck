# @iracedeck/usage-report

The wire contract of opt-in usage data (#1814): the report envelope, the install and session report schemas, the erase request and the response, the closed vocabularies and length buckets, and the type rule that decides which settings may be reported (`reportableValues` with its `usageMeta` annotations). Design record: `docs/superpowers/specs/2026-11-28-issue-1814-usage-data.md` (§3 the schemas, §4 the type rule).

**A leaf. `zod` is its only dependency, and that is the point.** The plugin's client (`@iracedeck/usage-data`) builds and validates reports with these schemas and the endpoint (`@iracedeck/usage-endpoint`) validates with the very same ones, bundled, so the two cannot disagree about what a valid report is. Nothing only the client needs lives here (the descriptor, the consent scope, the sim and source interfaces): the endpoint must bundle nothing it does not validate with. `@iracedeck/settings` depends on it for the `usageMeta` annotations on `GlobalSettingsSchema`.

## Modules (`src/`)

- `vocabulary.ts` — `USAGE_SCHEMA_VERSION`, the grammars (slug, sim id, track/car id, device model, setting path and value, binding key, error kind, plugin version, voice pack, install id), the reserved words (`OTHER`, `NO_MODE` `-`, `NO_SIM`, `NO_SESSION`), every closed enum, and the predicates the client filters with before building a report (`isSlug`, `isSettingPath`, `isSettingValue`).
- `buckets.ts` — `bucketSeconds` (lower edge inclusive: 20, 45, 90, 180, 360 minutes) and `scheduledLengthKey` (a positive time limit gives its bucket even beside a lap limit; else a lap limit gives `laps-only`; else `unlimited`; zero, negative and non-finite limits count as none).
- `fields.ts` — one zod schema per grammar, `CountSchema` (a non-negative safe integer), the date and ISO-week-Monday schemas, the capped uncontrolled string, and `uniqueArray`.
- `install-report.ts`, `session-report.ts` — the two report kinds, schema 1, with `INSTALL_REPORT_CAPS`.
- `envelope.ts` — the envelope and erase request (each a discriminated union on `schema`), the response, the caps and `MAX_ENVELOPE_BYTES` / `ENVELOPE_PACKING_BYTES`.
- `usage-meta.ts` — `usageMeta.never()` / `usageMeta.closedOutput(values)`, the branded `UsageDirective`, `readUsageMeta`.
- `reportable.ts` — `reportableValues`, `closedValuesAt`, `reportedEnumValue`.
- `test-fixtures.ts` — valid bodies and a schema key walker for the tests; not exported.

## Invariants

- **Every request object is `.strict()`**: an unknown key is a refusal, so a field reaches the table only through a schema change. The response alone strips unknown keys, so a key a later endpoint adds never turns an old client's accepted send into a daily retry.
- **Every array and map has an entry cap, and every count array is unique by its key fields**, a flat object per entry, so it maps onto a BigQuery `REPEATED RECORD` as it is; `settings` and `bindings` are flat maps stored as `JSON`.
- **The session report holds only what was raced** (no count, id, version or time finer than the ISO week), **and the install report no track, car or event type at any depth**; tests walk both schemas for it. This is the privacy invariant of spec §1; a field that breaks it is a design change, not a schema edit.
- **A string the client cannot control** (track name and configuration, car class, the deck host's name) is capped at 100 characters and refused with a control character. Every other string is a closed enum or grammar-shaped.

## Versioning

The bodies carry `schema: 1`. **A change to a report's shape is a new version**, added beside the old one as another member of the discriminated union; the endpoint accepts every version it ever accepted, and a released version is never edited. **A new value in a grammar-shaped field (action, mode, device, sim, callout, error kind, setting path) is not a new version; a new member of a closed enum is.** Setting paths, binding keys and error sub keys are camelCase-capable grammars rather than slugs, because the schemas' keys and the catalog's event names are.

## The type rule, in brief

`reportableValues(schema, parsed)` walks `schema._zod.def`: it unwraps `default`, `prefault`, `catch`, `optional`, `nullable`, `nonoptional`, `readonly`, follows a `pipe` to its output, and recurses into nested objects with dotted paths, reading only own keys of the shape (a passthrough key is never read). A leaf is reported only when schema and value agree: a boolean; a transform from a boolean (or a union holding one) whose value is a boolean; an enum member; a number with both bounds, at most 10 000 apart, in range. Everything else (string, literal, record, array, union, lazy, a transform from anything else) is not. `usageMeta.never()` anywhere on a field's chain (the pipe's input side included) removes it; `usageMeta.closedOutput(values)` additionally admits a slug in that list. Metadata can never admit a free string: the helpers refuse a non-slug value, `readUsageMeta` reads any malformed directive as `never`, a misspelt helper is a compile error, and the branded `UsageDirective` type cannot be written as a literal. `GlobalMeta` is not augmented with the key: `declare module "zod"` is a module reference `scripts/cross-package-reach.test.mjs` cannot follow, and the runtime check makes a hand-written directive harmless anyway. Bounds are read from the `greater_than` / `less_than` checks in `def.checks`; a zod upgrade that moves them makes numbers unreportable (fails closed), which the tests catch.
