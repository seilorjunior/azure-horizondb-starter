# Workshop hints and solutions

[Exercises](workshop.md) | [Facilitator guide](facilitator.md)

Try each checkpoint before opening its solution.

<details>
<summary>1. Which identity reaches which service?</summary>

Browser uses delegated Entra access tokens. API validates them and derives owner
from signed tenant/object IDs. API connects using restricted PostgreSQL
credentials. The managed identity only pulls the image from ACR. Browser does
not get DB credentials; this lab does not use managed identity for DB login.
</details>

<details>
<summary>2. Why does reloading require sign-in, but notes persist?</summary>

MSAL stores tokens in memory, while notes live in PostgreSQL. Reload drops
the browser's local authentication state, not the database rows. Tenant SSO may
make the next interactive login quick. Ctrl+C on the disposable local launcher
destroys its database: that is a different lifecycle from a page reload.
</details>

<details>
<summary>3. Why does account B receive 404 for A's note?</summary>

Mutation queries include both note ID and signed owner. Zero matching rows
returns the same 404 for absent and other-owner records. The API does not trust
browser `userId`; application filtering is not PostgreSQL RLS.
</details>

<details>
<summary>4. What SQL results should I expect?</summary>

Run the numbered scripts in order with `ON_ERROR_STOP=1`.
`three_seed_records`, `one_resolved_record`, `two_open_records` and
`rollback_preserved_titles` must all be true. The analytics exercise reports two
open and one resolved synthetic row. The synthetic table is independent of
application notes, so app aggregate counts depend on your own test actions.
</details>

<details>
<summary>5. Where do I find an API error?</summary>

Copy only the generated `X-Request-ID` (not a bearer token) and use the exact-ID
Log Analytics query in the operations guide. Inspect safe status/code fields.
For local use, inspect the owned API terminal's structured event. A successful
health endpoint alone is not proof of real Entra authorization or database privacy.
</details>

<details>
<summary>Optional index and migration challenges</summary>

Inspect the existing owner/cursor index before proposing one. Use `EXPLAIN`
against synthetic records; avoid `EXPLAIN ANALYZE` on destructive statements.
Measure rather than promising speedups on a tiny table.

For expansion, add a new numbered migration with a nullable column in a
disposable DB, keep the old API running, then verify both old/new behavior and
history checksums. Never modify applied migration 001 or remove ledger entries.
</details>
