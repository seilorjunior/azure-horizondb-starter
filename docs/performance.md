# Disposable query baseline

[Local development](local-development.md) | [Operations](operations.md)

This opt-in benchmark creates its own uniquely named PostgreSQL 17 container
with random credentials, loopback binding and tmpfs storage, applies the real
migrations, seeds synthetic notes, measures the **same `listNotes` implementation**
used by the API with the restricted app role, and removes only its container.
It accepts no external database target and never calls Azure.

Use the supported Node version, `npm ci` and a Linux Docker engine:

```powershell
$env:LAB_BENCHMARK_APPROVED = 'true'
npm run benchmark
Remove-Item Env:LAB_BENCHMARK_APPROVED
```

Bash: `LAB_BENCHMARK_APPROVED=true npm run benchmark`.
Optional process variables `LAB_BENCHMARK_ROWS` (1,000-100,000, default 25,000)
and `LAB_BENCHMARK_SAMPLES` (5-200, default 40) bound resource usage.
The script reserves 20% of rows for another owner, analyzes the table and
performs five unmeasured warmups per scenario. JSON output reports runtime/DB
versions, row counts, actual indexes and measured p50/p95/min/max milliseconds.
Keep output as local evidence, without adding credentials or private data.

## Initial local measurement

Measured on Windows/Node 24 with PostgreSQL 17.12 on 2026-12-08, using 25,000
synthetic rows (20,000 owned by the measured identity), 40 samples per scenario:

| Query | p50 ms | p95 ms |
| --- | ---: | ---: |
| First page | 14.496 | 46.586 |
| Next page | 12.627 | 21.925 |
| Open filter | 9.040 | 14.740 |
| Resolved filter | 9.798 | 14.716 |
| Common title search | 10.941 | 17.704 |
| Rare details search | 78.694 | 106.322 |
| No-match search | 83.307 | 114.483 |

Other local validation was running concurrently, so these observations are not
a controlled regression budget. Rare/no-match substring searches scan more rows
than a full first page; no new search index is claimed or added from this single
measurement. The existing note indexes are the primary key and
`(owner_id, created_at DESC, id DESC)`.

Repeat on a quiet machine with the same rows, samples, versions and resource
allocation before comparing changes. These sequential warm query timings exclude
HTTP, Entra, TLS, HorizonDB/network latency, cold caches and concurrent users.
No arbitrary latency threshold fails CI, and these are not production capacity
or service-level claims. Investigate actual query plans and workload distributions
before introducing indexes or larger-load claims.
