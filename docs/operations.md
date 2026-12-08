# Operations, diagnostics and cleanup

[Back to the README](../README.md) | [Deployment](deployment.md)

## Migrations and password rotation

Immutable ordered SQL files live in [sql/migrations](../sql/migrations).
Use unique three-digit prefixes (`001_name.sql`, `002_name.sql`); add a new
file rather than editing applied SQL. SHA-256 covers UTF-8 SQL with CRLF
normalized to LF. Database table `field_notes.schema_migrations` records file
name, checksum and application time. The app role can **read, not alter**, it.

The runner takes a PostgreSQL transaction advisory lock, verifies that applied
history is an exact prefix of the image manifest, executes pending files, updates
history and role grants, then commits. Any error rolls back pending DDL/history/
password changes. SQL must support transactions; do not include transaction
control, concurrent-index creation, or role/password grants in migration files.
Review backwards compatibility before updating a running application.

The first migration retains `CREATE IF NOT EXISTS` so an existing lab schema
can adopt the baseline. This does **not** detect arbitrary pre-existing schema
drift; inspect existing databases before adoption.

Migration `002_note_created_at.sql` adds the creation timestamp and the
`(owner_id, created_at DESC, id DESC)` pagination index. Existing notes receive
the migration transaction's timestamp; their original creation times cannot be
reconstructed from `updated_at`. New notes use the database clock, and
resolve/reopen does not change creation order.

Lists return up to 25 notes newest-first, with UUID as the deterministic
tie-breaker. Pass `nextCursor` back as the opaque `after` value; it retains
PostgreSQL timestamp microseconds and still works if its boundary note is
deleted. Older UUID-only cursors are no longer accepted: refresh to restart.
New inserts appear on refresh or immediately after your own successful save;
they do not shift an existing cursor's remaining pages. This is keyset
pagination, not a transactionally frozen snapshot.

Existing deployments need administrator apply mode through migration
`003_notebook_features.sql` before running this image. It adds `version` to notes
and an owner-scoped retry-key table. Do not edit earlier migrations or bypass
the history check. Deploy the API and frontend together: older clients without
version preconditions cannot mutate notes against the new API.
Drain older API writers rather than splitting traffic between old/new images:
older code does not increment note versions. Direct database writers must also
follow the version contract; this is not a mixed-version, zero-downtime rollout
protocol.

### Search, edits and deliberate retries

`GET /api/notes` accepts `q` (literal, case-insensitive title/details substring,
at most 120 characters) and `status=all|open|resolved`. `%` and `_` are literal,
not SQL wildcards. Continuations must pass the same normalized filters alongside
`after`; changing filters invalidates the cursor. Earlier cursor formats require
a refresh. Search uses the existing owner/order index plus substring filtering,
not an unmeasured full-text extension; see the [baseline](performance.md).

Records include a positive integer `version`. `GET /api/notes/:id` loads the latest
owned note. PATCH accepts either `{ "title": "...", "body": "..." }` or
`{ "resolved": true }`; PATCH and DELETE require `If-Match: "1"` (replace `1`
with the loaded version). Missing/invalid preconditions return 428, stale
owned versions return 409, and missing/other-owner notes return 404. Every
successful PATCH increments the version atomically, without changing creation
order. A conflict does not overwrite the saved note or silently discard a draft.

POST optionally accepts a UUID `Idempotency-Key`. The UI always supplies one.
Within 24 hours, the same owner/key and normalized title/body create at most one
note, including concurrent retries. The first response is 201; replay returns
200 with `Idempotency-Replayed: true` and the **current** note (including later
edits), not a frozen copy of its original content. Reusing an active key with
different content returns 409. A deleted note returns 410 instead of being
recreated during that window. Other owners have independent key namespaces.
Keys expire after 24 hours and may then create a new note; they are not permanent
duplicate protection. The UI refuses an expired in-memory retry and never
replays a write automatically. Reloading/signing out loses the in-memory key:
refresh and reconcile before submitting a recovered draft as a new operation.

The retry table stores a payload hash, note ID and expiry, not a second copy of
note text. Each keyed save removes at most 100 expired records for that owner.
This is lazy expiry, **not** guaranteed physical deletion after 24 hours.
For inactive owners, schedule an approved maintenance sweep in bounded batches,
for example the following query, repeated until no rows are deleted. Do not log
its keys/owners or grant schema-administration privileges to the API:

```sql
DELETE FROM field_notes.note_request
WHERE expires_at <= clock_timestamp()
  AND (owner_id, request_key) IN (
    SELECT owner_id, request_key FROM field_notes.note_request
    WHERE expires_at <= clock_timestamp()
    ORDER BY expires_at LIMIT 1000 FOR UPDATE SKIP LOCKED
  );
```

Exports traverse unfiltered owner-scoped pages and download only after all pages
succeed. They omit `userId`; Markdown escapes note-supplied markup. Exports are
not transactionally frozen snapshots: pause edits in other tabs while exporting.
The 10,000-note/400-page safety limit fails explicitly without downloading a
partial file. Downloaded files remain private data outside the app's controls.

### Ordinary app update

1. `azd env select fieldnotes-dev`.
2. Reenter the **same** application password in `LAB_APP_DB_PASSWORD`.
3. Clear `LAB_ADMIN_PASSWORD` from the process so the job uses app-only check mode.
4. Run `azd deploy app`.

Every deploy runs a short private job using the published image and queries the
database ledger. `LAB_MIGRATED_CLUSTER_ID` and `LAB_RUN_MIGRATION` are obsolete
and ignored; stale azd state cannot skip a schema check. A missing ledger or
pending/mismatched migration fails rather than declaring success.

### Schema change, new database or password rotation

Provide the existing bootstrap administrator password and the desired application
password in the deployment process, then run `azd deploy app`. Administrator
presence selects apply mode; no force flag is needed. The job includes the
administrator secret **only in apply mode**. API revisions never receive it.

For intentional password rotation, coordinate downtime/traffic and app revision
deployment: existing connections can survive rotation but new connections need
the new secret. A successful DB migration followed by failed app deployment may
require redeploying with the new app password. This lab does not offer a
zero-downtime multi-secret rotation protocol.

Infrastructure updates use `azd provision`/`azd up` and need both passwords.
Do not change prefix/environment/region as an update shortcut.

Locally `npm run migrate` uses built code and defaults to `MIGRATION_MODE=apply`;
it requires admin `PG*` and `APP_DB_PASSWORD`. For a read-only check, set
`MIGRATION_MODE=check` and app-role `PG*`; no `APP_DB_PASSWORD` is required.
Build before running, and run from the project root so the SQL manifest resolves.

## Runtime configuration

| Variable | Meaning |
| --- | --- |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID` | Public tenant and expected audience |
| `PGHOST`, `PGPORT`, `PGDATABASE` | Actual endpoint; defaults to port 5432, lab database `postgres` |
| `PGUSER`, `PGPASSWORD` | Restricted `fieldnotes_app` credentials for API |
| `PGSSLROOTCERT` | Optional approved PEM CA file |
| `PGSSLMODE` | Only loopback allows `disable`; remote TLS always validates |
| `PORT` | API HTTP port, default 8080 |
| `MIGRATION_MODE`, `APP_DB_PASSWORD` | Migration runner only |

Each API replica has a five-connection pool, 10-second connection timeout and
15-second statement timeout. Deployment `LAB_*` values map to runtime variables
through Bicep; `.env` is not loaded automatically.

## Structured logs and metrics

JSON events include timestamp/level, bounded route template, generated
`X-Request-ID`, method, HTTP status and `durationMs`. The server does **not**
trust caller-supplied correlation IDs. Authentication/database/error events carry
the same request ID when available. It does not log bearer tokens, note content,
passwords, raw request URLs/queries or exception text. Unmatched URLs use the
constant `unmatched`, preventing route-cardinality growth.

Database readiness events carry safe driver codes and suggested actions:
check migration for `42P01`/`3F000`, credentials/grants for `28P01`/`42501`,
and DNS/network for `ENOTFOUND`/`ECONNREFUSED`/`ETIMEDOUT`. Do not paste secrets
into log queries or enable request-body logging to debug.

`migration_failed` events include a bounded `stage` (configuration, manifest,
connect, begin, lock, bootstrap, history, apply, record, role or commit), the
validated migration `version` when known, a safe `code`, a diagnostic `category`
and an operator `action`. A failed rollback also includes `rollbackCode` without
replacing the original failure stage/code. Manifest/history errors, SQL/schema
errors, constraints, credentials/grants, network failures and timeouts have
separate guidance. Raw exception messages, SQL, file paths and passwords are
never included in these events.

In the configured Log Analytics workspace, use Container Apps console logs:

```kusto
ContainerAppConsoleLogs_CL
| extend event = parse_json(Log_s)
| where tostring(event.event) == "http_request"
| extend route = tostring(event.route), status = toint(event.status),
         latency = todouble(event.durationMs)
| summarize requests=count(), errors=countif(status >= 500),
            p50Ms=percentile(latency, 50), p95Ms=percentile(latency, 95)
  by bin(TimeGenerated, 5m), route
| extend errorRatePercent = 100.0 * errors / requests
```

```kusto
ContainerAppConsoleLogs_CL
| extend event = parse_json(Log_s)
| where tostring(event.requestId) == "<X-Request-ID-from-response>"
| project TimeGenerated, event
| order by TimeGenerated asc
```

Adapt table/column names if your workspace uses another ingestion schema.
These queries derive latency/error metrics from request logs; no unauthenticated
public metrics endpoint or additional paid telemetry service is introduced.
Health probes are logged too: filter their routes for business-traffic metrics.
Set useful alert thresholds only after measuring the actual workload.

### Optional alert and budget template

[infra/operations.bicep](../infra/operations.bicep) is a **separate opt-in**
resource-group template, not included in normal `azd up`. It defines email
notification, five HTTP 5xx events/five minutes, three database readiness failures/
five minutes, and monthly RG budget notifications at 80% actual / 100% forecast.
Thresholds are starting points to tune, not a measured availability SLO.

Required parameters: `location`, `prefix`, `workspaceResourceId`, actual `appName`,
approved `notificationEmail`, `monthlyBudget` in billing currency,
`budgetStartDate` (first day of the current/approved month, UTC), and approved
`budgetEndDate`. Budget scope is **only the deployment RG**; managed environment
resource groups and other subscriptions may incur costs outside it.

Compile locally with `az bicep build --file infra/operations.bicep`. After explicit
subscription/RG/cost approval, review an ARM what-if for this separate template
before deploying it. Azure Monitor alerts can incur additional charges.
Budget notifications are delayed signals, **not spending caps or automatic
shutdown**. No real email address or approved amount is committed.

Before deploying, confirm the workspace has `ContainerAppConsoleLogs_CL` with
`ContainerAppName_s` and `Log_s`; this template retains query validation and
must fail rather than silently accepting a different ingestion schema. Test
notification delivery and alert firing/resolution after approved deployment.

See [recovery](recovery.md) for image/schema and backup/restore procedures, and
[acceptance](acceptance.md) for real Entra/two-account evidence.

## Request limits and proxy trust

The API permits 600 requests per minute per client IP and replica, including
configuration and authentication attempts. Readiness has an independent
60-request/minute budget before database access; `/health/live` stays available
without querying PostgreSQL. HTTP 429 includes `Retry-After`, standard rate-limit
headers and a request ID. Structured `request_throttled` events contain neither
tokens nor IP addresses. Wait before retrying; do not automatically replay writes.

The memory store is local to each process: replicas have separate counters and
restarts reset them. Shared/NAT users also share an IP budget. This is a lab
safeguard, not distributed abuse protection or a global traffic quota; use a
reviewed edge/shared-store design before production or large workshops.

Only when the platform-provided `CONTAINER_APP_NAME` exists does Express trust
one ingress hop. Container Apps appends the trustworthy rightmost
`X-Forwarded-For` address; user-supplied prefixes are not trusted. Local/direct
use trusts no proxy. Do not set that platform variable manually or put another
proxy in front without reviewing the topology and spoofing protections.
See the [Container Apps header contract](https://learn.microsoft.com/en-us/azure/container-apps/ingress-overview#http-headers).

## Troubleshooting

| Symptom | Diagnosis | Fix |
| --- | --- | --- |
| Doctor fails | Read the named check; tool output/config values are intentionally hidden | Follow its action; rerun doctor before starting services |
| Missing pwsh/Bash | Full hook tests require both shells | Install PowerShell 7.3+ and Bash; deploy needs only its platform shell |
| Windows Bash is WSL launcher | Check Bash executable resolution | Set `BASH_EXECUTABLE` to Git Bash |
| Port already in use | Identify the listener for 8080/5173 | Stop only your own service or coordinate with its owner |
| npm `EBUSY` | Identify this project's locked path/process | Release only that lock; do not stop all Node processes |
| Azure CLI `WinError 5` reading extension metadata | An unrelated inaccessible extension can prevent all command loading, including migration commands | Use the session-only extension directory below; do not change shared ACLs or delete other extensions |
| Preflight failed | Read the explicit account/provider/permission/RG/catalog error | Correct approved inputs or ask the authorized administrator; never guess |
| Capability GET returns 404 | Provider may be registered while singleton GET is unavailable | Use the documented regional List endpoint from the deployment guide; stop if it also fails |
| Capacity unavailable | Catalog support is not available capacity | Stop and confirm HorizonDB access/region/quotas; do not substitute databases |
| Ambiguous endpoint | More than one Cluster-scoped writer was returned | Inspect actual resources; never construct a hostname |
| Image pull fails | Inspect published digest, identity and AcrPull scope | Correct registry-scoped assignment/image and allow propagation |
| azd publish 401 `token validation failed`, then admin user disabled | ACR-only audience policy rejects azd 1.35.1's ARM-audience token | Review the deployment guide's audience-policy compatibility and approval requirement; keep admin/anonymous access disabled and do not bypass an organizational ACR-only policy |
| ACR `NetworkRuleNotSupported` with Basic | AVM's default `Deny` network action emits Premium-only network ACLs | Keep the lab's explicit `networkRuleSetDefaultAction: 'Allow'` and no IP rules; wait for the active provision to finish, then retry with the corrected Bicep |
| HorizonDB `PasswordComplexity` | Hex-only passwords contain at most two required categories | Generate/enter a 16-128 character administrator password with at least three categories using the deployment guide; never share the value |
| Environment `ResourceNotFound` while provision creates it | A premature reference can run before the environment module completes | The SPA origin now uses the AVM `defaultDomain` output and its dependency; compare current deployment timestamps before treating an old error as a new failure |
| Migration failed | Inspect retained job execution/logs and DB history | Use admin apply for pending history; investigate changed checksums |
| Readiness 503 | Correlate the safe DB code | Fix schema/grants/password, private DNS/endpoint or trusted CA |
| Public `/health/live` returns 403 but revision is Healthy | Managed environment public access can be disabled even with external app ingress | The environment module must explicitly enable public access for the Entra frontend; keep HorizonDB public access disabled |
| Sign-in/401 | Compare exact SPA origin, tenant, consent, token audience/scope | Configure v2 `access_as_user`; Graph tokens do not work |
| Reload requires sign-in | MSAL cache is memory-only | Sign in again; do not persist tokens to suppress expected behavior |
| Bicep BCP081 | Missing preview/AVM type metadata | Review contract and approved ARM preview; compilation is not cloud validation |
| Graph `Authorization_RequestDenied` / 403 | Entra app-management rights differ from subscription Contributor | Use the approved deployment account and Azure CLI authentication described in the deployment guide; ask the tenant administrator, never grant runtime Graph permissions |
| Graph app/SP temporarily not found | Directory replication can lag behind creation | Wait briefly, then rerun the same provisioning with unchanged identity scope; inspect existing deployment outputs instead of creating duplicates |
| SPA origin mismatch | Actual app URL differs from the Bicep-managed origin | Reconcile the Container App/environment names and reprovision; do not bypass the verification hook |

Never bypass TLS, expose the database publicly, enable anonymous ACR, or weaken
authorization to force a health check to pass.

### Healthy revision but public health endpoint returns 403

The managed-environment AVM defaults `publicNetworkAccess` to `Disabled`;
`internal: false` and external app ingress do not override it. The lab Bicep
explicitly enables the environment's public frontend entry point. HorizonDB
remains private and API authorization remains unchanged.

For an already provisioned environment, an authorized operator can apply the
same setting to that exact lab resource, without redeploying the app or database:

```powershell
$environmentId = (azd env get-value LAB_ENVIRONMENT_ID).Trim()
$location = (azd env get-value AZURE_LOCATION).Trim()
$requestFile = [System.IO.Path]::GetTempFileName()
try {
    @{
        location = $location
        properties = @{ publicNetworkAccess = 'Enabled' }
    } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $requestFile -Encoding utf8
    az rest --method patch --url "https://management.azure.com${environmentId}?api-version=2026-01-01" --body "@$requestFile" --output none
    if ($LASTEXITCODE -ne 0) { throw 'Environment public-access PATCH failed.' }
}
finally { Remove-Item -LiteralPath $requestFile }
```

Use this [JSON Merge Patch operation](https://learn.microsoft.com/en-us/rest/api/resource-manager/containerapps/managed-environments/update?view=rest-resource-manager-containerapps-2026-01-01),
not `az resource update`: a full read/modify/write can resend Log Analytics
configuration without its write-only shared key and fail with
`LogAnalyticsConfiguration is invalid`. The patch omits the logging settings,
preserving them without retrieving keys or disabling logs. The request file
contains only location and the public-access flag, not credentials.

The update can be asynchronous. Wait for completion before checking:

```powershell
az resource show --ids $environmentId --api-version 2026-01-01 --query '{state:properties.provisioningState,access:properties.publicNetworkAccess}' --output json
$url = (azd env get-value APP_URL).Trim()
Invoke-RestMethod "$url/health/live"
Invoke-RestMethod "$url/health/ready"
```

Keep the session-only extension-directory override below if the normal Azure
CLI extension store is inaccessible. Allow the environment update to propagate,
then verify the frontend and real Entra login too. Do not remove health probes
or expose the database to make this check pass. Where organizational policy
requires a private frontend, retain that restriction and run from an approved
private access path instead of applying this public lab configuration.

### Local Azure CLI extension loading

If Azure CLI fails while reading an unrelated extension's `.dist-info`
metadata, this is a local CLI problem, not an Azure RBAC or migration failure.
Use a new extension directory only for the current PowerShell session:

```powershell
$env:AZURE_EXTENSION_DIR = Join-Path $env:TEMP ('horizondb-az-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $env:AZURE_EXTENSION_DIR | Out-Null
azd deploy app
```

azd's child hooks inherit this setting. Azure CLI still uses the existing
authenticated configuration; no credentials are copied and no Windows
permissions are changed. This does not repair or remove the inaccessible
extension. Installed Azure CLI core commands must provide the Container Apps
job operations; if a command reports a missing extension, install only its
official required extension into this dedicated directory.
Close the terminal after deployment to discard the process-only override.
Have the owner/administrator investigate the original extension separately;
do not grant broad filesystem permissions or delete a shared extension store.

## Cleanup and stopping charges

1. Stop only this project's servers. Use [local Compose cleanup](local-development.md#stop-and-discard-local-data)
   for the exact disposable project; never stop a shared Docker daemon.
2. Delete disposable user notes through the UI if keeping the app.
3. Run [90-cleanup.sql](../sql/90-cleanup.sql) only for the synthetic exercise
   table. It neither deletes app data nor stops Azure charges.
4. Inventory the dedicated resource group and review backups/retention. After
   explicit deletion approval, use the portal or carefully reviewed `azd down`
   for **that environment only**; this destroys database resources and data.
5. Verify HorizonDB, ACR, endpoint/DNS, app/environment/logging and managed
   infrastructure removal, and check that charges stop.
6. Remove only the lab Entra application/service principal/grants separately.
   **Graph resources survive `azd down` and resource-group deletion**, even though
   Bicep creates them. Record `LAB_ENTRA_APPLICATION_OBJECT_ID` and
   `LAB_ENTRA_SERVICE_PRINCIPAL_ID` using `azd env get-value` before deleting azd
   state. Verify their tenant, display name and client ID, obtain identity
   deletion approval, then remove those exact objects in Entra. If provisioning
   failed before outputs were saved, inspect the `identity` deployment outputs
   in the dedicated resource group or locate the exact
   `LAB_ENTRA_APPLICATION_UNIQUE_NAME` alternate key declared by that deployment.
   Never delete applications by a broad prefix search.
7. Clear password/token environment values; protect local azd state while
   resources remain manageable.

PowerShell: `Remove-Item Env:\LAB_ADMIN_PASSWORD, Env:\LAB_APP_DB_PASSWORD -ErrorAction SilentlyContinue`.
Bash: `unset LAB_ADMIN_PASSWORD LAB_APP_DB_PASSWORD`.

## Live readiness and production boundaries

Record pass/fail/not-run before a live workshop: approved costs/context, real
capacity/quotas/providers/RBAC/policy, reviewed ARM what-if, private migration
success/job cleanup, HTTPS app/readiness, real Entra login and two-user isolation,
approved private endpoint/DNS, disabled public DB access, SQL exercises and cleanup.

The lab has no production HA/DR claim. Before production, validate restore/DR,
backward-compatible migration rollout, rotation, monitoring/alerts, Key Vault
integration, and Entra database identity where supported. Passwords in Container
Apps secrets are a lab decision, not a complete production secret lifecycle.
