# Azure HorizonDB Starter

[![Validate lab](https://github.com/seilorjunior/azure-horizondb-starter/actions/workflows/validate.yml/badge.svg?branch=main)](https://github.com/seilorjunior/azure-horizondb-starter/actions/workflows/validate.yml)
[![Security checks](https://github.com/seilorjunior/azure-horizondb-starter/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/seilorjunior/azure-horizondb-starter/actions/workflows/security.yml)

**Build an authenticated notebook. Deploy one container with azd. Trace identity,
private PostgreSQL storage, migrations and request diagnostics end to end.**

**Field Notes** is the included TypeScript workshop app: participants create, search, edit, export, resolve,
reopen and delete their own observations. Microsoft Entra authenticates users;
the API enforces ownership; Azure HorizonDB stays private.

Notes are listed newest-first. Saving, resolving, reopening or deleting a note
keeps already loaded pages visible. If a write times out or loses its connection,
refresh before submitting again: it may already have completed.
Search matches literal title/details text; All/Open/Resolved filters keep pagination
owner-scoped. Edits and deletes reject stale versions. Deliberate creation retries
reuse an in-memory request key for up to 24 hours; failed writes are never replayed
automatically. JSON/Markdown exports include every saved page (up to 10,000 notes),
not just the current filters, and require confirmation before downloading private content.

![Field Notes notebook showing one synthetic browser-test observation](docs/images/field-notes.png)

*Synthetic browser fixture, not a live Azure session.*
[Watch the short UI walkthrough](docs/images/walkthrough.webm) or follow the
[three-minute demo](docs/demo.md). Real sign-in and cloud acceptance are separate.

**Validation:** local checks verified; the maintainer reported the Azure app
working on **2026-12-08** after deployment fixes. Hosted CI and complete
two-account/cloud acceptance are separate gates; a working frontend alone does
not prove them. See the [release checklist](docs/public-release.md) for evidence.

| At a glance | |
| --- | --- |
| Audience / duration | JavaScript/TypeScript developers; 60 minutes after setup |
| Frontend / API | Vite + MSAL Browser / Express + `pg` + `jose` |
| Deployment | One Linux image, Bicep, Azure Developer CLI 1.35.1+ |
| Database | PostgreSQL 17 / Azure HorizonDB over private endpoint |
| Automation | Equivalent PowerShell and Bash hooks; Windows/Linux CI |
| Local option | Disposable loopback-only PostgreSQL Compose; real Entra auth |

> **Readiness boundary:** this educational starter is not production certification.
> Approve subscription, region, actual capacity, permissions, policies and budget
> before provisioning or image push. There is no assumed free tier. Scaling the
> API to zero does not stop database/registry charges.

Azure provisioning also creates the Entra app/client ID, service principal,
delegated scope and local/cloud SPA redirects through Microsoft Graph Bicep.
No client secret is needed. The deployer needs tenant app-management rights
separately from Azure RBAC; consent is not auto-granted. Graph identities require
[separate cleanup](docs/operations.md#cleanup-and-stopping-charges).

**Which environment file?** azd uses `.azure/<environment>/.env` for deployment
inputs and outputs; [`.env.example`](.env.example) documents the API's runtime
variables for manual configuration. Bicep maps between them automatically.
See [environment files and variable mapping](docs/deployment.md#which-environment-file-is-used).

## Start here

Clone the repository, then follow the guide for your goal:

```text
git clone https://github.com/seilorjunior/azure-horizondb-starter.git
cd azure-horizondb-starter
```

Forks should replace the repository URL with their own.

| Your goal | Start here | Done when |
| --- | --- | --- |
| Run locally | [Local setup](docs/local-development.md#first-five-minutes) | You sign in and create a note |
| Deploy to Azure | [Deployment](docs/deployment.md) and [costs](docs/costs.md) | Approved live acceptance passes |
| Lead a session | [Facilitator guide](docs/facilitator.md) | Participants complete the workshop checkpoints |
| Contribute / publish | [Contributing](CONTRIBUTING.md) / [release checklist](docs/public-release.md) | Reviewed checks and publication gates pass |

Use Node **24**, npm, Docker Linux containers, PowerShell **7.3+** and Bash.
Full automated hook tests need both shells; deployment only needs your platform's
shell. Node 22.12+ in the 22.x line is also supported; Node 26 is outside the range.

```text
npm ci
npm run check
npm run build
npm run test:integration
```

Tests use mocked Azure responses and temporary JWT keys; integration creates and
removes its own isolated PostgreSQL container. No Azure resource is created.

| Guide | What it covers |
| --- | --- |
| [Local development](docs/local-development.md) | Node selection, Compose, Entra registration, both-shell startup |
| [Azure deployment](docs/deployment.md) | Cost/context approval, read-only preflight, azd, scripts and configuration |
| [Workshop](docs/workshop.md) | 60-minute exercises, two-account isolation, transactions and aggregation |
| [Operations](docs/operations.md) | Versioned migrations, rotation, log queries/metrics, troubleshooting and cleanup |
| [Recovery](docs/recovery.md) | Previous-image recovery, additive-schema compatibility and disposable restore drill |
| [Performance baseline](docs/performance.md) | Opt-in synthetic query measurements in a disposable local database |
| [Azure acceptance](docs/acceptance.md) | Opt-in real-token tests, manual browser evidence and cloud gates |

After setting your real `ENTRA_TENANT_ID` and `ENTRA_CLIENT_ID`, `npm run local`
builds/migrates a uniquely scoped disposable database and starts both servers.
Ctrl+C removes only that session's database. See the local guide for equivalent
PowerShell/Bash entry points and the required Entra redirect URI.

## Architecture and trust boundaries

[Detailed architecture and component diagrams](.github/modernize/assessment/engines/facts/architecture-diagram.md)
show the VNet/private endpoint boundary, identity flow, deployment gate and source-level responsibilities.

```mermaid
flowchart LR
    Browser["Browser / MSAL"] -->|"Code + PKCE"| Entra["Microsoft Entra ID"]
    Browser -->|"HTTPS + bearer token"| App["Container Apps / UI + API"]
    App -->|"Signature, issuer, audience, tenant, scope"| Entra
    App -->|"TLS / restricted SQL role"| Private["Private endpoint + DNS"]
    Private --> DB["Azure HorizonDB / PostgreSQL 17"]
    Job["Temporary migration/check job"] --> Private
    Registry["ACR / managed-identity pull"] --> App
    Registry -->|"Same published image"| Job
```

- **Browser:** authorization code + PKCE, memory-only tokens, no client secret or
  database connection. Reload requires sign-in again.
- **API:** validates RS256, v2 issuer/audience/expiry, `tid`, `oid` and delegated
  `access_as_user`; owner comes from signed `tid:oid`, never browser input.
  Cross-owner mutation and missing IDs both return 404.
- **Request limits:** per-instance/per-client-IP budgets of 600 API requests and
  60 database readiness checks per minute. Excess requests return correlated
  HTTP 429 responses with `Retry-After`; liveness has no database work or limit.
  See [proxy and scaling limits](docs/operations.md#request-limits-and-proxy-trust).
- **Database:** public access disabled; VNet/private endpoint and
  `privatelink.horizondb.azure.com`. App role has note CRUD and read-only migration
  history, never administrator credentials. Remote TLS validates certificates.
- **Identity:** registry-scoped AcrPull for image pulls, **not DB login**.
- **Registry authentication:** the lab accepts ARM- and ACR-audience Entra
  tokens for native azd compatibility; admin/anonymous access remain disabled.
  Review the [audience-policy trade-off](docs/deployment.md#registry-authentication-compatibility)
  before provisioning in an organization requiring ACR-only authentication.
- **Deployment:** every published image checks database migration history.
  Only apply mode receives an administrator secret; pending/mismatched history
  blocks rollout. Successful temporary jobs are removed.
- **Diagnostics:** structured redacted JSON, generated request IDs and bounded
  routes; derive latency/error metrics in Log Analytics.

Lab sizing: Provisioned AMD **2 vCores**, one database node, HA off, seven-day
backups without geo-redundancy; Consumption app **0-2 replicas**, 0.5 CPU/1 GiB;
ACR Basic; Log Analytics 1 GiB/day cap (**not a spending limit**).
This is not a production availability, restore, performance or DR benchmark.

## Repository

```text
src/web/           Browser UI and MSAL
src/api/           Express, auth, database, migrations and telemetry
src/shared/        Note types and validation
infra/             azd Bicep provisioning, app revision and private job
scripts/ps1/       PowerShell hooks
scripts/bash/      Equivalent Bash hooks
scripts/lib/       Shared preflight, onboarding doctor, local and acceptance runners
sql/migrations/    Immutable versioned application migrations
sql/               Independent workshop SQL exercises
tests/             Unit, shared shell contracts and PostgreSQL integration
docs/              Focused English guides
.github/workflows/ Windows/Linux validation
azure.yaml         Platform-specific azd lifecycle
compose.yaml       Optional disposable local database
Dockerfile         Single production image
```

One npm project, one lockfile and one application image are intentional.
Generated output goes into `dist/web`, `dist/api`, and `dist/shared`.

## Community and license

Community educational sample; not an official Microsoft support offering.
See [MIT license](LICENSE), [contribution guide](CONTRIBUTING.md),
[code of conduct](CODE_OF_CONDUCT.md), [support](SUPPORT.md) and
[private security reporting](SECURITY.md). Product names belong to their
respective owners. Review ownership and third-party notices before publishing.

## References

- [Azure HorizonDB quickstart](https://learn.microsoft.com/en-us/azure/horizondb/configure-maintain/quickstart-create-cluster)
- [HorizonDB ARM contract](https://learn.microsoft.com/en-us/azure/templates/microsoft.horizondb/clusters)
- [Private Link and DNS](https://learn.microsoft.com/en-us/azure/horizondb/network/concepts-network-private-link)
- [MSAL Browser](https://learn.microsoft.com/en-us/entra/msal/javascript/browser/)
- [azd lifecycle hooks](https://learn.microsoft.com/en-us/azure/developer/azure-developer-cli/azd-extensibility)
- [Container Apps deployment strategies](https://learn.microsoft.com/en-us/azure/developer/azure-developer-cli/container-apps-workflows)
