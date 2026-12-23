# @iracedeck/usage-endpoint

The opt-in usage data endpoint (#1814): the `usage` Cloud Run function behind the Firebase Hosting rewrite of `iracedeck.com/api/usage/**`, which validates reports with `@iracedeck/usage-report` and writes them to BigQuery, plus the committed BigQuery DDL, the scheduled erase and a local dev server. Design record: `docs/superpowers/specs/2026-11-28-issue-1814-usage-data.md` (§1 the invariant, §8 the endpoint, §9 BigQuery, §10 erasure, §11 logs, §12 deploy). Not part of any plugin build; nothing imports it.

## Modules (`src/`)

- `handler.ts` — `handleUsageRequest(request, deps)`, the whole decision, pure. `USAGE_ROUTES`, `INTAKE_VALUES`, `shuffle`.
- `rate-limiter.ts` — `createRateLimiter` (in memory) and `createClientKeyHasher` (salted SHA-256 of the forwarded address).
- `rows.ts` — the rows of `install_reports`, `session_reports` and `erasures`, mapped from validated reports; `USAGE_TABLES`, `DATE_COLUMNS`. A session report's `scheduled` and `driven` are each a word and a number: `scheduled STRING` (`minutes`, `laps-only`, `unlimited`) with `scheduled_minutes INT64`, and `driven STRING` (`minutes`, `none`) with `driven_minutes INT64` (#1933), each number null unless its word is `minutes`; `scheduledLaps` is `scheduled_laps INT64`, null without a lap limit. The DDL test admits those three count-shaped columns by name, as facts of the session itself and not usage counts, and refuses every other.
- `writer.ts` — the `UsageWriter` interface the handler writes through.
- `bigquery-writer.ts` — the writer over one `TableAppender` per table (no Google import); `storage-write.ts` — the appender on the Storage Write API default stream (`@google-cloud/bigquery-storage`'s managed JSON writer). It listens for the connection's `error` before any append: unheard, an error the managed writer does not retry throws out of the gRPC stream and ends the process. Such an error rejects the append on its way and breaks the appender, so the next append fails and the writer reopens; one the managed writer retries (`RETRIED_BY_THE_WRITER`, its own list) is left to it. `storage-write.test.ts` drives the real `WriterClient`, connection and JSON writer over a fake transport (`setClient`).
- `request.ts` — the HTTP request to `UsageRequest` (the one place the address is read; it leaves only as the hash) and the result to a JSON `no-store` response. The address is the `TRUSTED_FORWARDED_HOPS`th (2nd) entry from the right of `X-Forwarded-For`, the one Firebase Hosting appended, else the socket's peer.
- `function.ts` — the `firebase-functions` v2 `onRequest` adapter; `function-options.ts` its options and the `USAGE_INTAKE` param, readable without loading Firebase; `index.ts` exports `usage`.
- `dev-server.ts`, `dev-main.ts` — the dev server.
- `build/runtime-manifest.mjs` — the deploy bundle's externals and its generated `package.json`.
- `clock.ts`, `test-fixtures.ts` (tests only).

`bigquery/schema.sql` (dataset, tables, views) and `bigquery/erase.sql` (the scheduled erase) sit beside `src/`; `firebase.json` is the functions deploy config.

## The handler contract

`handleUsageRequest({ method, path, contentType, rawBody, clientKey }, { writer, limiter, clock, config, logger, randomIndex? })` never throws and answers, in this order:

1. `404 { error: "not-found" }` unless `POST`, `application/json` (parameters and case ignored), to `/api/usage/report` or `/api/usage/erase` exactly.
2. `413` for a body over `MAX_ENVELOPE_BYTES`, before the handler parses it. Deployed, the Functions Framework has already buffered the body, and may answer `400` itself to malformed JSON; the client treats the two alike.
3. `429` past the global limit (50 a second) or the client key's (20 an hour from its first request).
4. `400 { error: "invalid" }` for a body that is not UTF-8 JSON or fails `UsageEnvelopeSchema` / `UsageEraseRequestSchema`; then, for a report, `429` past the install id's 4 report requests a UTC day, and the date checks, from `usage-report`'s `REPORT_DATE_WINDOW` (the client drops a report outside it from the same code): an install `date` more than 14 days old or after tomorrow (UTC), a session `week` more than three weeks before this week's Monday or after the Monday of tomorrow's week. The one day of slack on the future side is a client clock running ahead. **A report outside them is skipped, not refused**: the envelope is still written and answered `200 { accepted: true }`, and the log counts the skipped rows (`skippedInstallRows`, `skippedSessionRows`). The client validated the report, so a stale date is a report that waited too long (a session a crash left open is reported with the week it ended in) or a skewed clock, and a `400` would make the client drop every other report in the envelope. A malformed envelope is still `400`.
5. Intake `stop`: `200 { accepted: false, stop: true }`, nothing written.
6. The install rows in one write, then the session rows, shuffled, in a separate write; either failing is `503 { error: "unavailable" }` (install first: only install rows can be de-duplicated, by id and date, after a retry).
7. `200 { accepted: true }`.

An erase takes steps 1–4 and writes one `erasures` tombstone per id, dated today, **whatever the intake**: the off switch stops collection, never erasure. It does not count against the install limit.

The logger gets one entry per request: route, outcome, status, row counts and, on a failed write, which write and the error's class and numeric code. Never a body, header, key, address or error message (a BigQuery message can quote a row). The Firebase adapter logs it with `firebase-functions/logger`.

The rate limits are per instance and approximate by design (`maxInstances` bounds the whole): they bound cost and noise, they never authenticate. **The client key is the address the trusted front end appended, not the first `X-Forwarded-For` entry**: a Google front end keeps what the client sent and appends `<client-ip>,<proxy-ip>` (Google's documented load balancer format), and behind the Hosting rewrite the last entry is Hosting's proxy, shared by every client, so the key is the second from the right (`request.ts` cites the sources). An entry a client prepends never changes its key; only a request sent straight to the function's run.app address, whose front end appends one entry, can choose one. Both maps are swept of expired windows and capped at 50 000 keys, and **a full map evicts its oldest window** (the map holds windows in start order; a renewed one moves to the end): both keys are the client's to choose, so refusing new keys let anyone rotating them lock every real client out for the hour. An evicted key only starts its count over.

## The invariant: nothing stored links a session row to an install

Spec §1. Held structurally, so no reviewer has to re-derive it:

- The handler never sees the address or a header: `toUsageRequest` replaces the forwarded address with a SHA-256 under a per-instance random salt that lives only in a closure, held by the limiter for its hour and written nowhere.
- A session row is built from its session report alone (`toSessionRow`), with no install id, request id, timestamp or count; the session rows are shuffled with `crypto.randomInt` and written apart from the install rows. Nothing adds a request id (the default stream has none).
- `session_reports` has no id (but the sim's `track_id` and `car_id`), timestamp or count column, and is clustered by track, which reorders storage away from arrival order. The dataset's time travel is the 48-hour minimum, the only place BigQuery records a row's write time.

`handler.test.ts` asserts the address and forwarded header reach no row, log entry or response, on the serialized values, with a positive control; `bigquery-ddl.test.ts` holds the session table's columns to the session report's fields and refuses a linking column (planted control); `source.test.ts` holds that the endpoint imports its schemas from `usage-report` and defines none.

## The bundle

`rollup -c` bundles `src/index.ts` into `dist/index.js` (ESM) with `@iracedeck/usage-report` and `zod` **inlined**, because Cloud Build runs `npm install` and cannot resolve a workspace package, and the Google packages **external**. It writes `dist/package.json`: `main: index.js`, `engines.node: "24"` (the `nodejs24` runtime), and `dependencies` listing exactly `@google-cloud/bigquery-storage`, `firebase-functions` and `firebase-admin` (a required peer of `firebase-functions`, loaded at start, listed so npm installs the tested version) at the exact versions this package declares. `build/runtime-manifest.mjs` throws on a runtime dependency undeclared or ranged, on a package dependency neither inlined nor listed, and on a bundle importing anything else; it lives in the package so the build reads nothing outside it but the plugins' log policy (`scripts/lib/rollup-logs.mjs`, a declared turbo input). The build empties `dist/` first, since everything in it is uploaded. The package exports `dist/index.js` without types: Firebase loads it by `main`, and nothing imports it.

A new runtime dependency goes in `package.json` at an exact version and in `RUNTIME_DEPENDENCIES`; a new inlined workspace package goes in `INLINED_DEPENDENCIES`, and the deploy workflow's push paths must follow (its test derives them from that list).

## The dev server

`pnpm run dev` (after `pnpm build` of `usage-report`): plain Node `http` on `127.0.0.1:5760` (`USAGE_DEV_PORT` moves it, `USAGE_INTAKE=stop` starts it stopped), running the real handler and limiter with a writer that prints each row as `[table] {json}` and each request's log entry. QA points a dev plugin build at it with `IRACEDECK_USAGE_ENDPOINT`; the routes are the production paths, `/api/usage/report` and `/api/usage/erase`. It answers `413` as soon as a body passes the cap, without waiting for the rest of the upload, which it then drains; a body of exactly the cap is read to its end.

## Deploy

`.github/workflows/deploy-usage-endpoint.yml`: on a push to `master` touching the bundled inputs, and on `workflow_dispatch` from any ref with `intake` `open` / `stop`. It builds and tests the endpoint, `npm install`s `dist/` (the CLI loads the bundle to discover the function; `firebase.json` keeps `node_modules` out of the upload), writes `dist/.env` with `USAGE_INTAKE`, and runs `firebase deploy --only functions:usage --config packages/usage-endpoint/firebase.json`. It reads the `USAGE_DEPLOY_SA_KEY` secret, the `USAGE_FIREBASE_PROJECT` repository variable and the `USAGE_INTAKE` variable. Without the secret or the project it ends green with a `::notice::` and deploys nothing.

- **`USAGE_INTAKE` is the off switch's source of truth for every run**, a push or a dispatch: the intake deployed is `stop` when the variable or the dispatch says `stop`, else `open` (unset reads as `open`). The concurrency group keeps one pending run, so a push merged while a deploy runs replaces a pending `stop` dispatch and deploys the variable's value; a dispatch alone cannot hold a stop. **To turn intake off: set the `USAGE_INTAKE` repository variable to `stop`, then dispatch `stop`. To turn it back on: set it to `open`, then dispatch `open`.** A dispatch of `open` while the variable says `stop` deploys `stop` with a `::warning::` to set it to `open` first; a dispatch of `stop` while it does not deploys `stop` (never refused, whatever the variable holds) with a `::warning::` to set it to `stop`, since the next push would reopen intake. A variable that is neither `open` nor `stop` fails a push or an `open` dispatch.
- **The job times out at 20 minutes**, so a stalled install, test or deploy cannot hold the group, and a pending off switch behind it, for the runner's six hours.

- **The functions config is this package's `firebase.json`, not the website's**: the Firebase CLI refuses a functions `source` outside the directory of the `firebase.json` naming it ("is outside of project directory"). The website's `firebase.json` carries only the Hosting rewrite.
- **The rewrite resolves at the website's deploy.** A hosting deploy looks the function up and writes a Cloud Run rewrite when it finds the v2 function; one deployed before the function exists (or by an identity that cannot see it) keeps a plain function rewrite, which is not the Cloud Run route a v2 function needs. So deploy the endpoint before the release's website deploy, and give the hosting deploy's service account read access to Cloud Functions and Cloud Run.
- **`workflow_dispatch` needs the workflow on the default branch**, so a dispatch from an issue branch works only once a copy of the workflow is on `master`.

## Maintainer checklist (spec §12)

Done once, before the manual test against the real endpoint:

1. The Blaze plan on the `iracedeck` project and its billing account.
2. Accept the Google Cloud data processing terms.
3. The `usage` dataset, tables and views, applied from the repository root with `bq query --project_id=<project> --location=europe-west1 --use_legacy_sql=false < packages/usage-endpoint/bigquery/schema.sql`, and the scheduled erase: a daily BigQuery scheduled query in `europe-west1` running `bigquery/erase.sql`. `schema.sql` creates with `IF NOT EXISTS`, so a `session_reports` created before #1933 survives re-applying it, and it held only test rows. Recreate it with intake stopped, because neither order fails safe: the endpoint encodes each row with the descriptor of the table it opened, so the #1933 endpoint against the old table drops `driven_minutes` and `scheduled_laps` without an error, and the old endpoint against the new table writes the old `driven` ranges, both accepted and acknowledged. This applies once the `USAGE_DEPLOY_SA_KEY` secret is set: until then no push deploys anything (*Deploy* below), which is how #1933 merged. In order: set the `USAGE_INTAKE` variable to `stop` before the key is added; add the key, so the deploy that follows deploys `stop`; run `DROP TABLE usage.session_reports` and apply `schema.sql` again (it re-creates `v_session_reports` too); then set `USAGE_INTAKE` to `open` and dispatch `open`, which deploys a fresh revision whose appenders open the new table.
4. Two service accounts. The function's runtime identity, `usage-endpoint@<project>.iam.gserviceaccount.com` (the function names it as `usage-endpoint@`), holding only BigQuery Data Editor on the `usage` dataset. The deploy identity, whose JSON key becomes the `USAGE_DEPLOY_SA_KEY` secret, with what a functions deploy needs (Cloud Functions Admin, Cloud Run Admin, Artifact Registry Administrator for the image cleanup policy, Firebase Viewer, and Service Account User on the runtime account; the first deploy names any role still missing). Set the `USAGE_FIREBASE_PROJECT` repository variable to the project id.
5. The Cloud Logging exclusion on the `_Default` sink for the `usage` service's request log, which records `remoteIp`: `resource.type="cloud_run_revision" AND resource.labels.service_name="usage" AND log_id("run.googleapis.com/requests")`. Excluded logs are neither stored nor billed. **Firebase Hosting's Cloud Logging integration stays off**: check it is off in the Hosting console; it would log every request's address.
6. The custom quota *Query usage per day* at 30 GiB, and a billing budget of $5 a month with alerts at 50, 90 and 100 %.
7. At the release, right after the website deploy that makes the rewrite live (a request straight to the function's `run.app` URL cannot test it), confirm the client key, since Firebase documents no `X-Forwarded-For` format for the rewrite: from one network, send 45 `POST`s of the body `{}` with `Content-Type: application/json` to `https://iracedeck.com/api/usage/report` (each `400` while admitted, nothing written; the limiter counts before the schema). Each of up to two instances admits 20, so the last ones must all be `429`, and stay `429` with a different made-up first `X-Forwarded-For` entry on each request; from another network, a request must then be `400`. A `429` on the second network means the key is a shared proxy address: `TRUSTED_FORWARDED_HOPS` is wrong for the deployed chain.

## Querying

Query through `usage.v_install_reports` and `usage.v_session_reports`, always with a filter on `report_date` / `week`: both report tables require a partition filter, and the install view's filter reaches the table because `report_date` is a key of its de-duplicating window. Anything published or shared is an aggregate over at least ten installs or ten session reports (spec §1).
