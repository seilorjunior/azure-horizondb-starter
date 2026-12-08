# Local development

[Back to the README](../README.md)

## First five minutes

You need Node 24, npm and an accessible Docker **Linux** engine. Interactive use
also needs a real single-tenant Entra app; there is no anonymous demo login.
If you do not have tenant consent/registration rights, arrange an app and two
test accounts with your tenant administrator before the session.

1. Select Node 24 and open a terminal at the project root.
2. Run `npm run doctor -- --help`, then `npm run doctor`.
   The doctor uses only Node built-ins, so it works before `npm ci`.
3. Expect `PASS` for Node, npm, Compose, Linux Docker and ports 8080/5173.
   Missing Entra IDs are a deliberate `FAIL`; follow
   [Entra setup](#entra-application-for-interactive-use), then set the real public
   GUIDs as process environment values. `.env.example` is not auto-loaded.
4. Run `npm ci`, then `npm run local`.
5. Expect `Local lab ready at http://localhost:5173`. Open that exact origin,
   sign in and save a synthetic observation. Ctrl+C discards this session's DB.

PowerShell: `$env:ENTRA_TENANT_ID = '<real-guid>'` and
`$env:ENTRA_CLIENT_ID = '<real-guid>'`.
Bash: `export ENTRA_TENANT_ID='<real-guid>' ENTRA_CLIENT_ID='<real-guid>'`.
Never invent IDs to pass interactive setup: format validation is not real consent.

`npm run doctor -- --tests` requires both shells; `--azure` checks Azure CLI,
Bicep and azd without login/cloud API calls or changing context. No installs,
containers or secrets are created. Ports are probed on loopback only. A passing
doctor is not a cloud capacity, Entra registration or authorization check.
Fixture-based unit/browser tests do not require your Entra IDs.

## Requirements and checks

Use Node 24 (or Node 22.12+ in the 22.x line), npm, Docker with Linux containers,
PowerShell 7.3+ and Bash. The full automated hook suite needs both shells; Azure
deployment itself needs only the platform's shell. Windows tests use Git Bash,
not the Windows WSL launcher. Override `BASH_EXECUTABLE` if necessary.

Run from the repository root:

```text
npm ci
npm run check
npm run build
npm run test:integration
docker build --tag fieldnotes-lab:local .
```

`check` typechecks application code, tests and shared JavaScript helpers, then
runs unit, observability, preflight and both-shell hook tests. All Azure CLI
responses in these tests are mocked. Integration tests create their own uniquely
named PostgreSQL 17 container with random passwords, loopback networking and
tmpfs storage, then remove only that container. Named scenarios share that
disposable fixture and cover real JWT-authenticated CRUD, owner isolation,
newest-first pagination (including timestamp ties and microseconds), migration
upgrades/checksums, rollback, role grants, persistence and dump/restore.
One scenario deliberately drops a committed save's response: the client reports
an uncertain outcome, never retries the write, and a read finds exactly one note.

CI runs checks/build/Bicep on Windows and Ubuntu 24.04, plus PostgreSQL integration and
the production Docker build on Linux. Node 22/24 are both checked; Node 24 jobs
also run browser tests, and Linux Node 24 runs native azd build/package and
production-image smoke. Both workflows run on pull requests and pushes to `main`,
not feature-branch pushes, so an open PR does not run each check twice. The
security workflow also retains its weekly scheduled scan.
Workflow concurrency cancels superseded runs only for the same pull request
and workflow. Different PRs, pushes to `main` and weekly scans stay independent;
non-PR runs use unique concurrency groups and are not cancelled by new PR commits.
Native Docker/azd checks deliberately do not run on
Windows hosted runners without a Linux Docker engine. A workflow file is not
evidence that CI has run on a remote repository.
The Linux runner is pinned because the pinned Playwright version does not support
Ubuntu 26.04; do not replace it with `ubuntu-latest` without browser validation.

## One-command local lab

After `npm ci`, set real public `ENTRA_TENANT_ID` and `ENTRA_CLIENT_ID` in the
terminal and configure SPA redirect URI `http://localhost:5173`. An azd-provisioned
registration already includes it; see [identity setup](#entra-application-for-interactive-use).
Then use:

```text
npm run local
```

Equivalent native entry points are:

```powershell
pwsh -File scripts/ps1/local.ps1
```

```bash
bash scripts/bash/local.sh
```

The shared launcher requires ports **8080 and 5173** to be free, generates
separate random administrator/app passwords without persisting or printing them,
starts a uniquely named loopback/tmpfs PostgreSQL Compose project on a random DB
port, builds, migrates, and starts the actual API and Vite. The API gets only the
restricted database credential. No npm dependency installation is performed by
the launcher; run `npm ci` first.

Both servers are checked for responsiveness. Ctrl+C or a service failure stops
only owned processes and removes only that session's Compose project. **This
discards all notes from the disposable session.** Do not use the launcher against
a database you intend to retain. `npm run local -- --smoke` performs startup/
readiness/cleanup then exits; it does not prove real Entra login.

## Unsaved notes

For a new note, any text in the title or details field is an unsaved draft,
including a partial or whitespace-only entry. For an existing note, changes
relative to the version loaded into the editor are a draft. Signing out asks before discarding it; cancelling
keeps the session and draft. A successful sign-out clears both fields. Failed
saves and session expiry keep the draft in the current page so it can be saved
after recovery or sign-in.

While a draft exists, the page requests the browser's standard leave/reload
warning. Browsers control its wording and may suppress it without prior user
interaction or during mobile/process shutdown. Saving successfully or clearing
both fields removes the warning. Drafts are not written to local/session storage
or sent to the API until Save; closing/reloading after accepting the warning
discards them. This is a loss-prevention warning, not durable draft storage.
Switching notes, cancelling editing or loading the latest version after a
conflict asks before replacing changed text. A stale edit stays in the editor
until explicitly replaced; it is not automatically merged or resubmitted.

## Notebook controls and recovery

Apply search/status filters to restart pagination; load-next retains those
filters. Saving/editing/toggling updates the loaded pages locally, removing
notes that no longer match. Export ignores the current filters and warns before
downloading all saved pages as JSON or escaped Markdown. No partial download
is produced after a failed page, repeated cursor or 10,000-note limit.

Connection and service errors expose an explicit **Refresh notebook** action.
Startup configuration errors expose **Retry configuration** without needing a
page reload or replaying a write.
Session expiry exposes sign-in while preserving the in-memory draft.
Conflicting edits expose **Load latest note**, with confirmation before
replacing unsaved text. A 429 disables API actions for `Retry-After` seconds
(or its HTTP date); drafting remains available. Invalid/missing retry headers
use a conservative 60-second wait. Expiry of that wait only re-enables actions:
it does not automatically send a request. Failed creates retain their request
key for a deliberate unchanged-content retry; see [API semantics](operations.md#search-edits-and-deliberate-retries).

## Browser and production-image checks

Install the declared optional Python tooling once:

```text
python -m pip install -r tests/browser/requirements.txt
python -m playwright install chromium
npm run test:browser
```

Linux may need `python -m playwright install --with-deps chromium`. The browser
runner starts/stops its own loopback Vite server and requires port 5173 to be
free. It tests CRUD, paging, pending controls/no duplicate submit, cancelled
sign-in, expiry/401 recovery, configuration failure and correlated errors.
Additional scenarios keep later pages visible across resolve/reopen/delete and
creation, and recover a committed save's simulated timeout by refreshing without
resubmitting. Keyboard scenarios keep focus on resolve/reopen, move delete focus
to the next note (or previous note, then the title field when empty), and retain
the original control after a failed action.
When a status toggle removes a note from the active filter, focus moves to an
adjacent toggle, or the title field if no matching notes remain.
Draft scenarios cover cancelled/confirmed sign-out, navigation warnings, and
preservation after a failed save or expired session.
Additional scenarios cover filtered multi-page lists, conflict recovery,
full-notebook JSON/Markdown downloads, deliberate idempotent retries, throttle
waits, and a 375-pixel mobile layout. Automated axe-core WCAG A/AA checks run
signed out, signed in and editing; they supplement, not replace, keyboard and
screen-reader review.
MSAL/API network fixtures exist **only in tests**, not the production app.
These are UI-flow tests, not evidence of real Entra authentication.

Selected CRUD, edit/filter/export, accessibility and mobile-layout checks also
run in Firefox and WebKit on Linux CI. To run them locally:

```powershell
python -m playwright install firefox webkit
$env:BROWSER_SMOKE_ONLY = 'true'
$env:BROWSER_ENGINE = 'firefox'
npm run test:browser
$env:BROWSER_ENGINE = 'webkit'
npm run test:browser
Remove-Item Env:BROWSER_SMOKE_ONLY, Env:BROWSER_ENGINE
```

On Bash, use `BROWSER_ENGINE=firefox BROWSER_SMOKE_ONLY=true npm run test:browser`
and repeat for `webkit`; Linux may require `playwright install --with-deps`.
On POSIX, the port probe permits reuse after the previous owned server leaves
connections in `TIME_WAIT`; an active listener on port 5173 still blocks the run.
Narrow viewport checks do not certify every mobile device, touch interaction,
assistive technology or real Safari version.

To target an already running approved test server, set `BROWSER_BASE_URL`; that
server is not stopped by the runner. Do not point fixture tests at production.

```text
docker build --tag horizondb-ci .
npm run test:container
```

`LAB_TEST_IMAGE` can select an existing locally built/azd-packaged image.
The smoke test checks actual production-image migrations, app-only schema check,
health, public config, HTML/JS assets, request IDs and anonymous denial, using
only uniquely named disposable containers. It does not publish an image.

### Select Node 24 on Windows without replacing global Node

```powershell
$npmCli = Join-Path (Split-Path (Get-Command npm.cmd).Source) 'node_modules\npm\bin\npm-cli.js'
$node24 = (npm exec --yes --package=node@24 -- node -p 'process.execPath').Trim()
$env:Path = "$(Split-Path $node24);$env:Path"
& $node24 $npmCli ci
& $node24 $npmCli run check
```

On Linux/macOS, select Node 24 with your usual version manager.

## Optional disposable PostgreSQL with Compose

The [Compose file](../compose.yaml) starts **only PostgreSQL**, not a fake identity
provider or unauthenticated API. Storage is tmpfs: stopping/recreating the
container destroys its data. It binds only to `127.0.0.1`, defaults to host port
5433, requires a process-supplied password and waits for database health.

Use a unique `COMPOSE_PROJECT_NAME` if multiple people share the Docker engine.
Keep that value and the port stable for the whole session; choose another
`LOCAL_POSTGRES_PORT` if 5433 is occupied.

**PowerShell**

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$env:COMPOSE_PROJECT_NAME = 'fieldnotes-my-local'
$env:LOCAL_POSTGRES_PASSWORD = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
$env:LOCAL_POSTGRES_PORT = '5433'
npm run local:up
$env:PGHOST = '127.0.0.1'
$env:PGPORT = $env:LOCAL_POSTGRES_PORT
$env:PGDATABASE = 'postgres'
$env:PGUSER = 'postgres'
$env:PGPASSWORD = $env:LOCAL_POSTGRES_PASSWORD
$env:PGSSLMODE = 'disable'
$env:APP_DB_PASSWORD = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
npm run build
npm run migrate
$env:PGUSER = 'fieldnotes_app'
$env:PGPASSWORD = $env:APP_DB_PASSWORD
Remove-Item Env:\APP_DB_PASSWORD
$env:ENTRA_TENANT_ID = '<directory-tenant-guid>'
$env:ENTRA_CLIENT_ID = '<application-client-guid>'
npm run dev:api
```

**Bash**

```bash
set -euo pipefail
export COMPOSE_PROJECT_NAME=fieldnotes-my-local LOCAL_POSTGRES_PORT=5433
export LOCAL_POSTGRES_PASSWORD="$(node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")"
npm run local:up
export PGHOST=127.0.0.1 PGPORT="$LOCAL_POSTGRES_PORT" PGDATABASE=postgres PGUSER=postgres
export PGPASSWORD="$LOCAL_POSTGRES_PASSWORD" PGSSLMODE=disable
export APP_DB_PASSWORD="$(node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")"
npm run build
npm run migrate
export PGUSER=fieldnotes_app PGPASSWORD="$APP_DB_PASSWORD"
unset APP_DB_PASSWORD
export ENTRA_TENANT_ID='<directory-tenant-guid>'
export ENTRA_CLIENT_ID='<application-client-guid>'
npm run dev:api
```

In a second terminal run `npm run dev`, then open **http://localhost:5173**.
Vite proxies `/api` and `/health` to port 8080. For the built same-origin app,
use `npm start` at `http://localhost:8080`. Register this additional SPA redirect
for a manually created app; azd includes it automatically.

An existing local PostgreSQL works too: skip Compose, choose its host port, and
enter its administrator password securely. The API does **not** automatically
load `.env` files; [.env.example](../.env.example) is a reference only.
Remote database TLS always verifies certificates; only loopback permits
`PGSSLMODE=disable`. No authentication-bypass flag or demo user exists.

## Entra application for interactive use

**Already provisioned with azd?** Bicep registered both localhost origins and
the deployed app. Reuse its public outputs; no additional registration is needed.
Before running `npm run local`, load them into the same terminal:

```powershell
$env:ENTRA_TENANT_ID = (azd env get-value LAB_TENANT_ID).Trim()
$env:ENTRA_CLIENT_ID = (azd env get-value LAB_CLIENT_ID).Trim()
```

```bash
export ENTRA_TENANT_ID="$(azd env get-value LAB_TENANT_ID)"
export ENTRA_CLIENT_ID="$(azd env get-value LAB_CLIENT_ID)"
```

**Local-only, without Azure provisioning?** An authorized operator can register
an app manually:

1. Register a **single-tenant** app; record its Directory and Application IDs.
2. Add **Single-page application** redirect URI `http://localhost:5173`.
   Use authorization code + PKCE, not implicit grants; no client secret is needed.
3. Expose API URI `api://<client-id>` and delegated scope `access_as_user`.
   Arrange user/admin consent according to tenant policy.
4. Set `api.requestedAccessTokenVersion` to **2** in the application manifest.
5. To restrict attendance, enable **Assignment required?** on the enterprise app
   and assign participants. Otherwise consented users of the tenant are accepted.
6. For a manually hosted app add its exact HTTPS origin as a SPA redirect URI.
   The azd workflow instead creates/manages its own registration automatically.

Use two actual accounts for the [workshop](workshop.md). Public tenant/client IDs
are not credentials. Never place tokens/passwords/client secrets in `VITE_*`.

## Stop and discard local data

Stop only this project's API/frontend processes. In the **same terminal** with
the same Compose project and password environment, deliberately run:

```text
npm run local:down
```

This destroys that project's disposable database. Do not stop a shared daemon
or remove other containers/volumes. Clear secret environment variables after
cleanup. Restarting the lab requires migration again.
