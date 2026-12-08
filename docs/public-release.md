# Public release checklist

[README](../README.md) | [Contributing](../CONTRIBUTING.md)

## Current evidence and blockers

The publication target is **seilorjunior/azure-horizondb-starter**.
Record actual local/hosted results below rather than inferring them from workflow
files. Local file scanning is not a full-history scan. The maintainer reported
the Azure application working on **2026-12-08**, but complete two-account live
acceptance, independent participant rehearsal and recovery remain unverified.
Publishing this educational source does not certify those cloud scenarios.

The project includes an MIT license using contributor attribution. Before
publication, the rights holder must approve that license/attribution, confirm
employer/client permissions where applicable, and review dependency notices.
`private: true` in package.json prevents accidental npm publication; keep it.
It does not prevent publishing the source on GitHub.

## 1. Review what will become public

- [ ] Confirm intended GitHub owner/name and rights to distribute all code/media.
- [ ] Review third-party license notices and dependency licenses; do not assume
  the repository license replaces upstream licenses or trademark rights.
- [ ] Inspect all files, commits, branches, tags, LFS objects, submodules,
  release assets and existing CI artifacts for secrets/private information.
- [ ] Keep `.azure/`, `.env*` (except `.env.example`), dependencies and generated
  builds out of tracked content. `.gitignore` does not untrack existing files.
- [ ] Exclude local planning transcripts/state and internal/customer references.
- [ ] Revoke/rotate exposed credentials before any history remediation. Agree on
  history rewriting with collaborators; do not rewrite or force-push silently.

### Redacted scans

From the actual Git clone, use the same local-only containerized scanner as CI:

```bash
docker run --rm --mount "type=bind,source=$PWD,target=/repo,readonly" \
  zricethezav/gitleaks:v8.24.3 git /repo --config /repo/.gitleaks.toml \
  --redact=100 --no-banner --log-opts=--all
```

PowerShell equivalent:

```powershell
docker run --rm --mount "type=bind,source=$((Get-Location).Path),target=/repo,readonly" `
  zricethezav/gitleaks:v8.24.3 git /repo --config /repo/.gitleaks.toml `
  --redact=100 --no-banner --log-opts=--all
```

Also run the scanner's `dir /repo` mode to cover uncommitted files. The committed
config excludes only installed dependencies and generated `dist`; do not blanket
allowlist credentials, test folders or local Azure state. The image scans locally;
do not upload private source to an external scanning website. Review findings
privately. A clean scanner result is not proof of no secrets or vulnerabilities.
The current full-history CI job scans all locally available refs; separately
fetch/review any remote refs or assets not included by checkout.

## 2. Configure the confirmed GitHub repository

These are maintainer actions, not settings that YAML enables automatically:

- [ ] Start private while reviewing if the code has never been published.
- [ ] Enable private vulnerability reporting and verify the report button works.
- [ ] Enable secret scanning/push protection and Dependabot alerts/updates where available.
- [ ] Enable code scanning; the provided CodeQL workflow needs appropriate GitHub
  plan/features while private. Do not weaken checks to hide plan restrictions.
- [ ] Run validation and security workflows, inspect results, then require their
  actual successful check names in a default-branch ruleset.
- [ ] Require PR review, block force pushes/deletion, restrict bypass, and enable
  dismissal of stale approvals as appropriate for the maintainer team.
- [ ] Keep Actions token permissions read-only by default; allow security-events
  write only to CodeQL. Never give PRs Azure credentials.
- [ ] Set repository description/topics/social preview and add real workflow
  badges only after the owner/name, default branch and run URLs are known.

Dependabot covers npm, Actions, Docker and browser-test pip dependencies.
Security CI includes redacted Git-history scanning and JS/TS CodeQL. Neither
workflow deploys to Azure. A separate lockfile advisory audit fails on high/
critical advisories or registry errors; it does not silently pass an unavailable
audit service. For a public repository, follow GitHub's fork-PR
workflow approval model rather than executing untrusted code with elevated tokens.

### Release images, SBOM and provenance

Both Node container stages use the same verified manifest digest. Dependabot's
existing weekly Docker updates propose pin updates for review; do not auto-merge
them without the ordinary checks. This pins the base image, not the Debian
package repository used by `apt-get`; it is not a byte-for-byte reproducibility
claim for every future rebuild.

The separate `release.yml` publishes **only stable published GitHub releases**
with `vMAJOR.MINOR.PATCH` tags whose commit is on `main`. It does not publish on
PRs, ordinary pushes or prereleases, and never deploys to Azure. Configure the
`release` environment with required reviewers/tag restrictions **before**
publishing a stable release: merely naming an environment in YAML does not
enable protection. Restrict release/tag creation to maintainers and require
successful validation/security checks on `main`.

The publishing job alone receives `packages: write` for its ephemeral GitHub
token and pushes `ghcr.io/<lowercase-owner>/<lowercase-repository>:<release-tag>`.
Confirm the GHCR package's visibility and repository access separately; source
visibility does not imply package visibility. BuildKit attaches an SPDX SBOM
and maximum-mode provenance to the published image index. The job summary records
the immutable image digest; deploy by that digest, not by a mutable release tag.
These attestations describe the build, not a vulnerability scan or a separate
cryptographic GitHub artifact signature.

After an approved publication, inspect the exact digest and its attachments:

```text
docker buildx imagetools inspect ghcr.io/<owner>/<repository>@sha256:<digest>
docker buildx imagetools inspect ghcr.io/<owner>/<repository>@sha256:<digest> --format "{{ json .SBOM }}"
docker buildx imagetools inspect ghcr.io/<owner>/<repository>@sha256:<digest> --format "{{ json .Provenance }}"
```

Verify provenance identifies the intended source revision and that the SBOM
covers the final runtime filesystem. Keep evidence with the release. Adding or
locally validating this workflow does not mean an image has been published.

## Clean-clone rehearsal

In a new directory, clone the confirmed repo. Do not copy existing `node_modules`,
`dist`, `.env` or `.azure` state. Use Node 24 and run:

```text
npm run doctor -- --help
npm ci
npm run check
npm run build
npm run test:integration
docker build --tag horizondb-ci .
npm run test:container
python -m pip install -r tests/browser/requirements.txt
python -m playwright install chromium
npm run test:browser
azd build app --no-prompt
azd package app --no-prompt
```

Linux may need `playwright install --with-deps chromium`. Native azd commands
build/package locally, not publish; they may create an ignored local environment.
Run doctor with real Entra IDs, then `npm run local` and perform real two-account
workshop checks. Ask someone without author context to follow the guides and
record friction. Automated fixtures cannot replace that participant rehearsal.

## 3. Verify cloud claims and release

Source previews may be published with explicitly documented cloud checks still
pending; they must not claim workshop or production readiness. A stable workshop
release requires the live and independent-participant evidence below.

- [ ] Obtain explicit subscription/region, price/capacity/RBAC/policy and cleanup approval.
- [ ] Complete [live acceptance](acceptance.md), private SQL exercises and scoped
  cleanup; record pass/fail/not-run without credentials or personal data.
- [ ] Capture actual CI URLs, commit/image digest, supported versions and limitations.
- [ ] Resolve required checks, then approve the GitHub visibility change deliberately.
- [ ] Tag a reviewed release (for example `v1.0.0` only if unused) and write notes
  distinguishing local evidence, live evidence and untested claims.
- [ ] Verify public links, media, security reporting and a fresh public clone.

Do not create a success badge without its actual successful run or claim
cloud/workshop readiness while these gates remain incomplete. Label a source
preview as a GitHub prerelease and list its unverified scenarios. Forks must
replace repository-specific links/badges.

## Notebook expansion: local evidence (2026-12-08)

| Check | Result |
| --- | --- |
| `npm run check` | Pass: application/test/helper types and 61 unit/hook tests |
| `npm run build` | Pass: compiled API and production Vite frontend |
| `npm run test:integration` | Pass: 12 PostgreSQL scenarios plus their parent, including owner-scoped search, version conflicts, concurrent/replayed/expired keys and restore |
| `npm run test:browser` | Pass: 21 Chromium flows, including export cancellation/failure, offline/throttle recovery, filtered keyboard focus and axe checks |
| Firefox and WebKit selected browser runs | Pass: 3 smoke/accessibility/mobile-layout flows in each engine; see the commands in [local development](local-development.md#browser-and-production-image-checks) |
| Opt-in `npm run benchmark` | Pass: 25,000 synthetic rows; measured results and limitations in [performance](performance.md) |
| Release workflow | YAML/Bash, pinned-action references, event scope and permission checks pass locally; publishing/attached attestations not executed |
| `docker build --tag horizondb-ci .` | Blocked: npm registry TLS handshake failure inside Docker; certificate validation was not disabled |

The base-image digest resolved successfully, but the failed registry download
means the updated production image and its container smoke remain unverified
locally. An offline-cache fallback was unavailable for the locked tarballs.
No image was pushed, no stable release was created, and no Azure deployment or
real-account cloud acceptance was performed in this expansion.

The following publication snapshots predate this feature expansion.

## Publication preparation evidence (2026-12-08)

| Check | Result |
| --- | --- |
| Public-source portability | All 162 tarball URLs use registry.npmjs.org; original versions/integrities preserved, with express-rate-limit and its new dependency added |
| Source-only clean install | Pass using the local tarball cache; no copied node_modules, dist or Azure settings |
| Node 24 checks | App/test/helper typechecks and all 46 tests pass in that isolated source copy |
| Node 22 fresh GitHub clone | Cached clean install, all 46 tests/typechecks and production build pass; no local Azure settings copied |
| Node 24 production build | Pass in the isolated copy |
| PostgreSQL integration | Pass: real authenticated CRUD, isolation, pagination, persistence and migrations |
| Chromium UI fixtures | All 5 flows pass |
| Rate-limit regression checks | Node 24 typechecks/build, all 48 tests and PostgreSQL integration pass after hardening |
| Native Linux hooks/preflight | All 19 tests pass |
| Bicep entry points | All 4 compile; preview/AVM type-metadata warnings remain |
| Source-only Gitleaks scan | No findings; local Azure state not included in the publication copy |
| Dependency license metadata | 160 packages: 150 MIT, 7 ISC, 2 BSD-3-Clause, 1 Apache-2.0; not legal clearance |
| Public npm network/audit from this machine | Blocked by TLS handshake failure on Windows and Linux; certificate validation was not disabled |
| Hosted clean install/advisory audit | Initial Windows/Linux Node 22/24 installs passed; public npm advisory audit and Git-history scan passed |
| Live Azure application | Maintainer reported working; complete two-account acceptance and recovery remain unverified |

The GitHub repository was created private for initial review, then made public
at the maintainer's request after source/history scans and the hosted install
and dependency audit passed. Public secret scanning, push protection, private
vulnerability reporting and read-only workflow defaults are enabled. Actions
references are pinned by SHA and enforced by repository policy. Final branch
protection, hosted CI and prerelease outcomes are recorded in the release notes.
No Azure resource change is part of this publication pass.

The initial hosted runs exposed two CI configuration issues: CodeQL needed
job-scoped `actions: read` to read workflow metadata, and the pinned Playwright
version cannot install Chromium on the new Ubuntu 26.04 `ubuntu-latest`.
The fixes retain all checks: grant read-only Actions metadata access only to
CodeQL and pin validation to supported Ubuntu 24.04. A subsequent successful
workflow run is required before marking either workflow complete.
Current hosted results are linked by the real workflow badges in the README;
the prerelease notes record the final publication outcome.

The corrected hosted workflows passed, including Windows/Linux Node 22/24,
Docker image smoke, local-only azd packaging, browser fixtures, CodeQL upload,
history scanning and dependency audit. CodeQL then reported six missing-rate-
limiting alerts, which prompted explicit API/readiness budgets, proxy-spoofing
regressions and correlated HTTP 429 responses. Do not equate a successful
CodeQL upload with zero alerts: verify the subsequent analysis and open-alert
state before publishing the prerelease.

## Local preparation evidence (2026-12-07)

| Check | Result |
| --- | --- |
| Node 22 and 24 checks | App/test/helper typechecks and all 36 tests pass |
| Node 24 production build | Pass |
| Chromium UI flows | All 5 pass; screenshot/video capture uses only synthetic fixtures |
| New doctor on native Linux | All 4 focused tests pass |
| Actual Windows doctor | Tool checks pass; missing IDs fail explicitly; synthetic GUID startup checks do not prove Entra access |
| Local Gitleaks file scan | No findings; dependencies/dist excluded; not a history scan |
| Dependency license metadata | 160 package records: MIT, ISC, BSD-3-Clause and Apache-2.0; no missing metadata, not legal clearance |
| npm advisory audit | Not verified: configured registry returned HTTP 429; rerun before release |
| Docs/config/media | Local links/anchors/fences, YAML/TOML and playable fixture video checked |
| Fresh-reader review | No material contradictions in identity, private access or readiness boundaries |

These are local results, not hosted CI results or a public/cloud release.
No tests or scans remove the rights-holder, history-review or live-rehearsal gates.
