# The 60-minute workshop

[Back to the README](../README.md)

## Learning goals and prerequisites

By the end, you can explain each identity/network boundary, demonstrate
server-enforced note ownership, validate a transaction and aggregation, trace an
API request, and identify which resources must be removed to stop charges.
Bring basic JavaScript/HTTP/SQL familiarity and complete the
[local](local-development.md) or approved [Azure setup](deployment.md) first.
Facilitators use the [session guide](facilitator.md); hints are in
[solutions](solutions.md). The [safe demo](demo.md) is not live Azure evidence.

Provisioning, real Entra registration/consent, capacity/cost review and local
validation happen **before** the hour. Use two genuine participant accounts and
separate browser profiles. The browser never connects directly to PostgreSQL.

| Minutes | Activity | Evidence |
| --- | --- | --- |
| 0-10 | Trace browser, Entra, API, VNet, registry and DB | Explain browser token, API authorization, DB credential and managed identity |
| 10-25 | A creates/resolves a note, refreshes/reloads | Note persists; memory-only sign-in requires authentication after reload |
| 25-35 | B signs in separately | B cannot list or mutate A's notes |
| 35-45 | SQL inspection and transaction exercises | All four transaction-validation booleans are true |
| 45-52 | PostgreSQL aggregation | Two open and one resolved synthetic record |
| 52-60 | Inspect correlated request logs; debrief | Separate observed outcomes from untested production claims; scope cleanup |

## Guided exercises

### 1. Draw the trust boundaries

Without looking at the README diagram, draw browser, Entra, API and database.
Add image pulls and the migration job. Label each connection's identity.
**Checkpoint:** explain why the browser cannot execute SQL and why AcrPull does
not grant database access. **Hint:** there are delegated tokens and SQL passwords,
not one universal credential.

### 2. Observe persistence and session lifetime

As A, create a synthetic note, resolve it, reopen it, then refresh. Reload the
page and sign in again. **Checkpoint:** the note survives reload; tokens are
memory-only. Do not stop the local launcher during this exercise: Ctrl+C destroys
the disposable database, not just the page session.

### 3. Prove ownership isolation

Open a separate browser profile as B. Follow the [ownership cases](#a-api-ownership-boundaries)
below using only authorized disposable accounts. **Checkpoint:** B sees none of
A's notes; cross-owner mutations return 404; browser-supplied owner is rejected.
**Hint:** hiding a button is not authorization. Never put tokens in history.

### 4. Validate SQL behavior

Use the [SQL connection and scripts](#b-postgresql-transactions-and-aggregation)
below. **Checkpoint:** all four validation booleans are true and the synthetic
aggregate is two open/one resolved. **Hint:** exercise data and application notes
are separate tables. Do not bypass private networking to finish.

### 5. Follow one request

Use browser developer tools to inspect an API response's `X-Request-ID` without
copying its authorization header. Find the event in local API output or the
approved Log Analytics workspace. **Checkpoint:** match one ID, status and
duration. **Hint:** route templates are bounded and omit note IDs/content.

### 6. Explain and perform scoped cleanup

Identify the exact project/environment you own. Follow the operations cleanup
guide after deletion approval. **Checkpoint:** distinguish clearing notes,
stopping the app, deleting the disposable DB, and stopping Azure charges.
Document retained resources with an owner/deadline; do not bulk-delete shared RGs.

### Optional challenges

- Inspect the owner/cursor index and use `EXPLAIN` on synthetic queries.
- Diagnose a deliberately stopped **owned local** DB using readiness/log codes;
  expect the disposable data to disappear and rerun setup afterward.
- Add a nullable-column migration only in a disposable copy and test old-API
  compatibility. Never edit applied SQL or repair history by deleting rows.

## Completion checklist

- [ ] Explain delegated token, SQL credential and image-pull identity separately.
- [ ] Demonstrate create/resolve/reopen/persistence and two-account isolation.
- [ ] Produce the expected SQL checks and synthetic aggregate.
- [ ] Correlate a request without exposing secrets or note contents.
- [ ] Complete scoped cleanup, or record the approved retention owner/deadline.
- [ ] Mark cloud objectives not-run if only local/fixture tests were performed.

## A. API ownership boundaries

Use actual delegated tokens only in the appropriate session; never save tokens
in screenshots, history, tickets or documents.

| Request | Expected |
| --- | --- |
| Anonymous `GET /api/notes` | 401 |
| B lists after A creates | A's note absent |
| B `PATCH /api/notes/<A-id>` with `{"resolved":true}` | 404; unchanged |
| B deletes A's note | 404 |
| Create includes browser-supplied `userId` | 400 |
| Patch includes `userId` or string `"false"` | 400 |
| A creates over 25 notes and loads next page | No duplicate notes between pages |
| A saves a new note after loading multiple pages | New note appears first; loaded notes remain visible |
| A resolves/reopens/deletes a note on a later page | Loaded pages and next-page cursor are preserved |

The API derives owner `tid:oid` from signed claims and filters SQL by that owner.
This is **application authorization**, not PostgreSQL row-level security.
The API also has authenticated `/api/me`, public `/api/config`, and liveness/
readiness endpoints. It supports create/list/resolve/reopen/delete, not arbitrary
SQL or general title/body editing.

Inspect `X-Request-ID` and find the corresponding structured log event using
the [operations queries](operations.md#structured-logs-and-metrics).

## B. PostgreSQL transactions and aggregation

Use an approved private-network route for Azure, database `postgres`, the
administrator account and verified TLS. A normal public laptop cannot directly
access this private database. Set `psql` `PGSSLMODE=verify-full` and an approved CA
as needed; libpq modes differ from the Node API's TLS handling.

| SQL file | Purpose |
| --- | --- |
| [001_notes.sql](../sql/migrations/001_notes.sql) | Versioned app schema; applied only by migration runner |
| [002_note_created_at.sql](../sql/migrations/002_note_created_at.sql) | Creation timestamps and newest-first pagination index; migration runner only |
| [01-inspect.sql](../sql/01-inspect.sql) | Identity, version, database and extensions |
| [02-create-and-seed.sql](../sql/02-create-and-seed.sql) | Independent synthetic table and three idempotent records |
| [03-transactions.sql](../sql/03-transactions.sql) | Rollback/commit validation |
| [04-analytics.sql](../sql/04-analytics.sql) | Native PostgreSQL aggregation, plus separate application aggregate |
| [90-cleanup.sql](../sql/90-cleanup.sql) | Remove only the synthetic table |

From the repository root, after securely configuring SQL client connection values:

```text
psql -v ON_ERROR_STOP=1 -f sql/01-inspect.sql
psql -v ON_ERROR_STOP=1 -f sql/02-create-and-seed.sql
psql -v ON_ERROR_STOP=1 -f sql/03-transactions.sql
psql -v ON_ERROR_STOP=1 -f sql/04-analytics.sql
```

Require `three_seed_records`, `one_resolved_record`, `two_open_records`, and
`rollback_preserved_titles` all to be **true**. Synthetic table
`public.horizon_lab_field_note` is separate from real `field_notes.note` data.
Sample text is illustrative, not verified product capability documentation.

Finish with [deliberate cleanup](operations.md#cleanup-and-stopping-charges).
