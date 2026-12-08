# Release recovery and restore rehearsal

[README](../README.md) | [Operations](operations.md)

## Before each release

Record the approved subscription/RG/app, current healthy revision, exact image
**digest**, migration versions/checksums, application password version (never its
value), and verification results. Keep the prior image in ACR until recovery
has been rehearsed. A unique tag is useful; a digest is the immutable reference.
Do not delete the previous image as part of routine cleanup before that window.

Use expand/contract migrations: add nullable columns/tables first, deploy code
that supports both schemas, backfill deliberately, and remove old fields only
after the previous version is no longer an allowed rollback target. Do not
combine destructive schema changes with a routine UI release.

The integration test keeps the original API process running while an additive
column migration is applied and verifies it can still list its notes. This proves
that tested expansion, not compatibility of arbitrary future migrations.

## When database migration succeeded but app deploy failed

1. Stop further deploy attempts and inspect correlated errors/job status.
2. Leave immutable migration history intact. Never edit checksums or mark failed
   migrations successful to force deployment.
3. If the application password rotated, use the **new** credential for subsequent
   app deployments. Old pooled connections surviving does not prove old login works.
4. Prefer fixing forward and redeploying the current image with the actual DB
   state. Pending changes apply transactionally; a failed migration rolls back.
5. If returning to an older application, first establish that it supports the
   **current** schema and credential. A previous-image deploy is not a DB rollback.

An older image whose manifest lacks a now-applied migration intentionally fails
the normal migration check. Do not relax that check. For a reviewed emergency
rollback, verify current schema with the current migration image, then use an
explicitly approved Container Apps image update to the exact known-compatible
previous digest. For example, with approved values:

```text
az containerapp update --subscription "<approved-subscription>" --resource-group "<dedicated-rg>" --name "<app-name>" --image "<registry>/repository@sha256:<approved-digest>"
```

This is an operator procedure, **not an automatic action in the lab**. Confirm
the new revision is healthy, frontend/assets load, real Entra login works,
two-account CRUD/isolation passes, and new connections use the correct secret.
Record the emergency configuration drift and reconcile it on the next controlled
azd release; do not immediately rebuild/deploy the faulty version again.

The production image smoke test can target the previous retained local image
through `LAB_TEST_IMAGE`, but its fresh PostgreSQL DB does not establish
compatibility with the current cloud schema. Perform schema-compatibility checks
and approved canary validation separately before a cloud rollback.

## Disposable dump/restore drill

Back up and restore the whole `field_notes` schema, including note versions and
the retry-key ledger. Restoring notes without active retry records can permit
duplicates when a client deliberately retries a pre-restore save. Ledger expiry
uses absolute database timestamps; restoring a backup does not extend its
24-hour retry window. Drain incompatible older API writers during a versioned
client/API rollout; do not split write traffic between versions.

```text
npm run test:integration
```

The test creates synthetic notes and migration history in its own PostgreSQL
container, takes an in-memory custom-format `pg_dump` of `field_notes`, restores
into a **new disposable database**, and compares all note fields and history
checksums using the restricted role. It also checks the restored role cannot
delete migration history. Dumps and credentials are not committed or printed;
the entire owned container is removed afterward.

This is a logical restore rehearsal of the application schema. It does **not**
prove Azure HorizonDB point-in-time restore, recovery time/objectives, cluster
roles, private endpoints, Entra registration, or recovery of an entire environment.

## Approved HorizonDB recovery exercise

Before claiming cloud recoverability, obtain approval for the target region,
recovery point, temporary resources/costs, network and retention/cleanup scope.
Follow the current HorizonDB-supported restore workflow; do not guess a Flexible
Server command or overwrite the original cluster.

Restore into a separately named target, verify endpoint/DNS/TLS and DB roles,
check migration history and representative authorized data, deploy the exact
compatible application image, and execute [acceptance](acceptance.md). Measure
actual recovery time and recovered-data point. Cut over only after approval,
retain the original according to policy, then deliberately clean only the
approved temporary resources and verify charges. This cloud drill is not yet run.
