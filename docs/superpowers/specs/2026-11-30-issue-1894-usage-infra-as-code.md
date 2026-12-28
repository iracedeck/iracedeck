# The usage endpoint's Google Cloud setup as code

> **Issue:** [#1894](https://github.com/iracedeck/iracedeck/issues/1894) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Sim boundary

None: the usage endpoint's cloud setup.

## Context

#1814 ships the opt-in usage endpoint with its Google Cloud setup done by hand from a maintainer checklist (`packages/usage-endpoint/CLAUDE.md`, *Maintainer checklist*, items 1 to 7). Some of that setup backs a promise the Privacy page makes. "No address is stored" holds only while the Cloud Logging exclusion of the `usage` service's request log exists and Firebase Hosting's Cloud Logging integration stays off. A hand-made setting can drift with nothing to notice it and no record of who changed it.

Niklas asked whether new infrastructure should use Terraform (2026-11-30). The answer: yes, as this follow-up in 3.13.0, so #1814 ships on its checklist first.

## Decisions

### 1. OpenTofu, pinned

OpenTofu: the open-source fork of Terraform, with the same configuration language and the same `hashicorp/google` provider. The version is pinned in `.opentofu-version`, and the provider pins are recorded in the committed lock file. Terraform would work identically. OpenTofu is chosen for its MPL licence, which leaves no licensing question if the project's terms change.

Pulumi was weighed, since it is TypeScript like the rest of the repo. It was rejected: Google's Terraform provider is the most complete there is, and declarative configuration reads better in review than a program does. Plain `gcloud` scripts were rejected too: they create, but they cannot tell you what has drifted.

### 2. What it manages

| Resource | Managed | Why |
| --- | --- | --- |
| The `usage` dataset (location `EU`, time travel 48 h) | yes | |
| Tables and views | **no**: `bigquery/schema.sql` stays their source | A schema change in Terraform can force a table replacement, which deletes its rows. The DDL with `ALTER` stays reviewed with the code that writes the rows. |
| The daily erase (BigQuery Data Transfer scheduled query running `erase.sql`) | yes | The query text is read from `erase.sql`, so it has one source. |
| The runtime service account `usage-endpoint@`, and BigQuery Data Editor on the dataset | yes | |
| The deploy identity and its roles | yes | |
| The `_Default` sink exclusion of the `usage` request log | yes | This is the privacy promise's guard. |
| The *Query usage per day* quota override (30 GiB) | yes, if the provider covers it | |
| The $5 billing budget and its alerts | yes, if Niklas's account can manage the billing account | |
| Firebase Hosting's Cloud Logging integration | **no**, unless an API turns up while implementing | No provider resource is known for it. It stays on the checklist as a step to check by hand. |
| The Blaze plan and the data processing terms (items 1 and 2) | no | Account-level, done once. |
| The function itself | no | The Firebase CLI and `deploy-usage-endpoint.yml` keep deploying it. They already handle its build and its rewrite. |

Every resource #1814 created by hand is brought in with `import` blocks. The first plan must show no changes. Nothing is destroyed and recreated.

### 3. Where it lives and where the state is kept

The configuration lives in `packages/usage-endpoint/infra/`, beside the code it serves. It is not built by turbo or rollup.

The state lives in a Cloud Storage bucket in the `iracedeck` project, with versioning on and access limited to Niklas and the CI identity. The bucket is the one resource created by hand (a bootstrap step written into the checklist), since the state cannot hold the bucket it lives in. The state never enters the repository.

### 4. CI: plan on PRs, apply by hand

- A workflow runs `tofu fmt -check`, `tofu validate` and `tofu plan` on every PR that touches `infra/`, and posts the plan's summary.
- It signs in through GitHub's OIDC token and Workload Identity Federation, as an identity that can only read. It holds no stored key.
- `tofu apply` runs only on Niklas's PC, signed in with his own `gcloud` credentials, after his go in chat, as deploys do today. A hook guard asks before `tofu apply` and `terraform apply`, with a `hooks.md` row.

### 5. The deploy workflow drops its JSON key

`deploy-usage-endpoint.yml` signs in through Workload Identity Federation too, bound to this repository and the `master` branch. The `USAGE_DEPLOY_SA_KEY` secret and its key are deleted. A long-lived key in a repository secret is the setup's largest standing risk, and the federation configuration comes with this change anyway.

## Out of scope

- The website's own hosting and its deploy.
- Any other Google Cloud or Firebase project, and any infrastructure outside the usage endpoint.
- Moving the BigQuery tables into the configuration (decision 2).
- Applying from CI.

## Testing

- **After import:** `tofu plan` against the live project shows no changes. The PR shows that plan.
- **Drift is visible:** on the live project, change the billing budget's alert threshold by hand. The CI plan on a PR, and a local plan, must both report the difference. `tofu apply` restores it, and the next plan is clean.
- **The privacy guard:** a plan that would remove or loosen the log exclusion is visible in the PR summary, demonstrated on a throwaway branch that edits its filter. That branch is never applied.
- **CI cannot write:** the CI identity is refused when it tries to apply. The workflow log shows the refusal.
- **The deploy still deploys:** after the key is deleted, `deploy-usage-endpoint.yml` dispatched with `intake: open` deploys and the endpoint answers. Dispatched with `intake: stop`, it stops intake.
- **The hook:** `tofu apply` in a live session raises the ask; `tofu plan` doesn't.
- This is dev tooling, so the `qa` agent runs these steps for real. The deploy and apply steps wait for Niklas's go.
