# Cost planning and cleanup

[README](../README.md) | [Deployment](deployment.md) | [Operations](operations.md)

## Dated planning example

Prepared **2026-12-07**. This is a calculation worksheet, **not an Azure quote**.
The [official HorizonDB pricing page](https://azure.microsoft.com/en-us/pricing/details/horizondb/)
uses region/currency/offer selectors; its fetched public table did not expose a
selected-region price. Do not borrow another region's search snippet as a quote.
Export a dated estimate from the
[Azure calculator](https://azure.microsoft.com/en-us/pricing/calculator/)
for the approved subscription offer/region before proceeding.

Example assumptions: one 2-vCore provisioned primary, no HA/read replicas,
six hours from provisioning to deletion, low synthetic traffic, no geo-backup,
one Basic registry, one private endpoint and one log workspace. Include setup,
idle time and failed attempts, not just the workshop's one-hour teaching slot.

Let **R** be the approved price per vCore-hour. Compute subtotal is
`2 * 6 * R = 12R`. Leaving it running for 730 hours changes that to `1460R`.
If the quote instead gives a **2-vCore node-hour** price **N**, use `6N` or
`730N`, **not** `12N` or `1460N`. Add allocated data/log storage, excess backups
and all supporting services below. No numerical dollar total is claimed without
the missing regional rates, allocated storage and usage assumptions.

## Resource inventory

| Component | Configured lab shape | Cost / cleanup consideration |
| --- | --- | --- |
| HorizonDB cluster/pool | Provisioned AMD 2 vCores, 1 node, HA off | Compute continues while provisioned; include allocated data/log storage |
| Backups | 7 days, no geo-redundancy | Check included/excess storage and retention after deletion |
| ACR | Basic, authenticated public endpoint, no network ACLs or anonymous/admin access | Premium is required for network restrictions; registry/storage costs continue without app traffic |
| Container App | Consumption, 0-2 replicas, 0.5 CPU/1 GiB | Requests/active/idle usage; jobs also consume compute |
| Migration job | Temporary private job | Failed jobs retained for diagnosis; review explicitly |
| VNet, private endpoint, DNS/link | Private DB route | Private Link/data processing/DNS; inventory managed infrastructure |
| Log Analytics | PerGB2018, 1 GiB/day cap | Ingestion/retention; cap is not a spending limit |
| Managed identity / AcrPull | Registry-scoped | No broad grants; remove assignments with resources |
| Entra app/service principal | Created/configured by Graph Bicep during provision | Requires tenant permissions; survives azd down, so explicitly remove exact identity objects |
| Optional operations template | Alerts/email/budget | Not deployed by default; alerts may incur fees |
| Optional private workstation/VPN | Not in lab templates | Needs separate approval and cost estimate |

Local Docker does not create Azure resources but consumes your workstation's
resources. App scale-to-zero does not stop DB/registry/endpoint charges.
Budget alerts are delayed notifications, not a shutdown or spending cap.

## Approval record

Privately record region/currency/offer, dated unit rates and calculator export,
runtime including setup, storage/backup assumptions, owners, cleanup deadline,
approved total and contingency. Do not commit billing/account/personal details.
Revisit the estimate after a failed deployment or added replicas/services.

## Cleanup evidence

1. Identify the exact environment, subscription, dedicated RG and managed RGs.
2. Inventory resources and confirm ownership, data retention and deletion approval.
3. Follow [scoped cleanup](operations.md#cleanup-and-stopping-charges); never
   issue bulk subscription deletion or delete shared networking.
4. Verify the cluster/pool, registry, jobs/app/environment, private endpoint,
   dedicated DNS/link, logs and approved managed infrastructure are removed.
5. Check retained backups/soft-deleted items and separately owned identity resources.
6. Review Cost Management after billing data has arrived; investigate residual
   charges instead of assuming successful deletion means an immediate zero bill.
7. Record pass/fail/not-run and any retained resource with an owner/deadline.

Do not upload resource inventories containing account details to public issues.
