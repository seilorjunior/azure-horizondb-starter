# Deploy with Azure Developer CLI

[Back to the README](../README.md) | [Operations](operations.md)

## Approvals and prerequisites

This prepares one Container Apps image with Entra sign-in and **private
HorizonDB**, not Flexible Server. Local PostgreSQL tests do
not prove live HorizonDB capacity. Obtain an approved subscription, region,
budget, runtime and cleanup deadline before provisioning **or image push**.

Use Node 24, Docker Linux containers, Azure CLI **2.73+** with Bicep **0.36.1+** and `containerapp`,
azd **1.35.1+**, and PowerShell 7.3+ on Windows or Bash/curl on Linux/macOS.
Bicep creates the single-tenant Entra application and service principal; do not
create a client secret or supply tenant/client IDs manually. Run commands from
the repository root.
The Container Apps environment explicitly permits the public HTTPS frontend;
HorizonDB remains private. External app ingress alone does not override the
managed environment's public-access policy.

The deploying identity needs **Entra application-management permission**, in
addition to Azure RBAC. Tenant policy may allow app creation by ordinary members;
otherwise ask an administrator for an appropriate role such as Application
Developer (for owned apps), not blanket Global Administrator. Interactive Graph
deployment requires delegated `Application.ReadWrite.All`; unattended deployment
requires an approved deployment identity with `Application.ReadWrite.OwnedBy`
and ownership of the managed objects, or a separately reviewed broader grant.
These are **deployment** permissions, never runtime app permissions. Review the
[Graph deployment permissions](https://learn.microsoft.com/en-us/graph/templates/bicep/concept-permissions-and-privileges).
User/admin consent to sign in remains subject to tenant policy; Bicep does not
grant consent or directory roles.

### Registry authentication compatibility

The lab explicitly enables `azureADAuthenticationAsArmPolicyStatus` for native
azd publishing: azd 1.35.1 exchanges an ARM-audience Entra token at the registry.
The AVM default is `disabled` (ACR-audience-only), which rejects that exchange
with HTTP 401 `token validation failed`, even when azd is signed in.
Enabling this policy accepts **both ACR- and ARM-audience Entra tokens**; it
does not enable registry admin passwords, anonymous access or extra RBAC grants.
Publishing still requires appropriate push permissions.

This is a less restrictive audience policy than ACR-only authentication. Obtain
organizational approval before applying it. If policy requires ACR-only tokens,
stop and use an approved publishing toolchain that requests that audience;
do not enable admin credentials or create a policy exemption as a workaround.
See [Microsoft's audience-policy guidance](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-disable-authentication-as-arm).

For an already provisioned lab, changing Bicep alone does not update the live
registry. After approval, an authorized operator can apply the specific policy
without reprovisioning the database, then retry deployment:

```powershell
$subscription = (azd env get-value AZURE_SUBSCRIPTION_ID).Trim()
$registry = (azd env get-value AZURE_CONTAINER_REGISTRY_ENDPOINT).Trim().Split('.')[0]
az acr config authentication-as-arm update --subscription $subscription --registry $registry --status enabled
azd deploy app
```

The Bicep declaration keeps this setting consistent on subsequent provisioning.

Review current regional pricing for HorizonDB compute/storage/backups, ACR,
Private Link/DNS, Container Apps, networking and Log Analytics using the
[pricing calculator](https://azure.microsoft.com/pricing/calculator/).
Use the dated [cost worksheet and resource inventory](costs.md) to record
assumptions and the approved cleanup deadline.
There is no assumed free tier or verified monthly quote. Scaling the API to zero
does not stop database/registry billing. The 1 GiB/day log cap is **not** a budget.

## Which environment file is used?

There are two configuration layers; they intentionally use different variable
names.

| File | Purpose | When to use it |
| --- | --- | --- |
| `.azure/<environment>/.env` | The selected azd environment's deployment inputs and generated outputs | Provisioning and deploying with azd |
| [`.env.example`](../.env.example) | A reference for the environment variables read directly by the Node API | Configuring the API manually outside the azd deployment |

For example, an environment named `fieldnotes-dev` uses
`.azure/fieldnotes-dev/.env`. Values such as `AZURE_RESOURCE_GROUP`,
`LAB_CLUSTER_ID`, `APP_URL` and `SERVICE_APP_IMAGE_NAME` describe the deployment;
the API does not read those names directly.

The [app parameters](../infra/app.parameters.json) pass selected azd values to
[Bicep](../infra/app.bicep), which configures the deployed container:

| azd environment value | API environment variable |
| --- | --- |
| `LAB_TENANT_ID` | `ENTRA_TENANT_ID` |
| `LAB_CLIENT_ID` | `ENTRA_CLIENT_ID` |
| `LAB_DB_HOST` | `PGHOST` |

Bicep also sets `PGPORT=5432`, `PGDATABASE=postgres` and
`PGUSER=fieldnotes_app`. It supplies `PGPASSWORD` through a Container Apps
secret reference. Database passwords are not Entra client secrets; the browser
sign-in flow does not need a client secret.

**For azd deployment, do not rename these keys or copy your deployment values
into `.env.example`.** Use `azd env set` for the documented deployment inputs;
provisioning and hooks record generated outputs automatically. The application
does not automatically load either file: azd reads its own environment, while
the deployed API receives process environment variables from Container Apps.
The example is not an executable PowerShell script.

For local development, follow the [local setup](local-development.md#first-five-minutes).
You can [reuse the provisioned Entra IDs](local-development.md#entra-application-for-interactive-use)
with the disposable local database; connecting directly to the Azure database
still requires private-network connectivity.

Keep `.azure/` private and ignored by Git: local deployment state can contain
credentials and deployment metadata. Keep only placeholders in `.env.example`;
never publish the real environment file.

## 1. Select the intended account and environment

```text
az login
azd config set auth.useAzCliAuth true
az account set --subscription "<approved-subscription-guid>"
azd env new fieldnotes-dev
azd env set AZURE_SUBSCRIPTION_ID "<approved-subscription-guid>"
azd env set AZURE_LOCATION "<approved-region>"
azd env set LAB_PREFIX "fieldnotes-dev"
```

This explicitly delegates azd authentication to Azure CLI, whose interactive
Graph deployment permissions are documented. It changes a persistent azd
authentication setting; use `az login`, not `azd auth login`, in this mode.
Both tools must use the intended tenant/account. Environment names must be
3-32 lowercase letters/digits/hyphens, beginning with a letter; `LAB_PREFIX`
is 3-16 with the same character rules. Keep environment, prefix and location
stable. The template creates **dedicated** `rg-<environment>` and deterministic
registry/cluster names; never reuse a shared group.

The [Graph bootstrap](../infra/modules/identity.bicep) creates an app/service
principal with a stable alternate key before billable platform modules run.
The [configuration module](../infra/modules/identity-configuration.bicep) then
uses the generated client ID to set `api://<client-id>/access_as_user`, v2 tokens,
and SPA redirects for localhost ports 5173/8080 and the actual managed
environment domain. It requests no Microsoft Graph data permissions, disables
implicit grants and creates no client secret. The frontend keeps code + PKCE.
Provision outputs populate azd and the app parameters automatically.

Reprovisioning with the same tenant/subscription/environment/location updates
the same registration. Redirects and declared permissions are Bicep-managed;
manual changes to these lists will be overwritten. Renaming or moving that
identity scope can leave an old registration requiring explicit cleanup.
Keep the output object IDs, including after a partially failed deployment; see
[identity cleanup](operations.md#cleanup-and-stopping-charges).

## 2. Read-only preflight and remaining manual gates

Inspect the actual regional catalog using approved values (replace placeholders):

```text
az rest --subscription "<approved-subscription-guid>" --method get --url "https://management.azure.com/subscriptions/<approved-subscription-guid>/providers/Microsoft.HorizonDb/locations/<approved-region>/capabilities?api-version=2026-10-01-preview"
azd env set LAB_DB_GENERATION "<advertised-AMD-generation>"
```

The `preprovision` hook automatically runs [the shared preflight](../scripts/lib/preflight.mjs):

- selected CLI subscription is enabled and matches the explicit approved input;
- HorizonDB, App, Network, ManagedIdentity, ContainerRegistry and OperationalInsights
  providers are already `Registered`;
- an existing target group has the same location and `azd-env-name` tag;
- effective subscription permissions advertise required resource creation,
  image push and role-assignment actions, accounting for `notActions`;
- the catalog advertises PostgreSQL 17, AMD, the selected generation and
  Provisioned compute with the configured 2-vCore size.

Use the [regional capability List endpoint](https://learn.microsoft.com/en-us/rest/api/horizondb/capabilities/list?view=rest-horizondb-2026-10-01-preview).
The documented singleton GET `capabilities/default` can return 404 even when
List succeeds. Inspect the single `value` entry: live replies can place
`clusterCapabilities`/`poolCapabilities` directly on a regional item, while the
published ARM schema wraps them in `properties`. The preflight accepts both
shapes, rejects empty/multiple/incomplete lists and mismatched regions, and
never substitutes a guessed generation.

Select `computeGeneration` only under processor `AMD` with a `Provisioned`
model advertising `vCores: 2`; also verify PostgreSQL 17. Do not copy the
recommended processor if it is Intel. If List fails too, inspect provider
registration, approved subscription access and regional availability. A feature
listed as NotRegistered alone does not establish that it caused the failure;
do not register unrelated preview features or bypass preflight.

It issues **only read commands**, never registers providers or changes context.
To run it alone, export the public values `AZURE_SUBSCRIPTION_ID`, `AZURE_LOCATION`,
`AZURE_ENV_NAME`, and `LAB_DB_GENERATION` into the process and run `npm run preflight`.
Unlike azd hooks, a standalone npm invocation does not load azd environment state.

**Still required:** verify real 2-vCore/one-node non-HA capacity, Container Apps
and network quotas, private-endpoint approval, deny assignments, conditional
permissions, Azure Policy and costs. Advertised compute is not reservable
capacity. The permission check intentionally requires subscription-level grants;
it is conservative and not a complete ARM authorization evaluator. Contributor
alone cannot assign AcrPull. Have an authorized administrator register missing
providers after approval; wait for registration to complete.

## 3. Supply secrets only in the deployment process

Use two distinct randomly generated **16-128 character** passwords held in an
approved password manager. Do not use command-line literals, `azd env set`,
tracked parameters, tracing, screenshots or shared logs for secrets.
The HorizonDB administrator password must contain at least **three** of:
English uppercase, English lowercase, digits and non-alphanumeric characters.
Hexadecimal-only generation does not meet this requirement; the hooks now
reject it before preflight.

**PowerShell**

```powershell
$env:LAB_ADMIN_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host 'HorizonDB bootstrap administrator password' -AsSecureString)).Password
$env:LAB_APP_DB_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host 'Application database password' -AsSecureString)).Password
```

Alternatively, generate two independent passwords directly into the process
without printing them. The fixed prefix guarantees all four categories; each
password additionally contains 36 cryptographically random bytes:

```powershell
$env:LAB_ADMIN_PASSWORD = 'Aa1!' + [Convert]::ToBase64String([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(36))
$env:LAB_APP_DB_PASSWORD = 'Bb2#' + [Convert]::ToBase64String([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(36))
```

Save them in your approved password manager before ending the terminal session.
Do not regenerate an existing database's credentials unless you intend to
rotate them and update dependent secrets through the documented workflow.

**Bash**

```bash
read -r -s -p 'HorizonDB bootstrap administrator password: ' LAB_ADMIN_PASSWORD; printf '\n'
read -r -s -p 'Application database password: ' LAB_APP_DB_PASSWORD; printf '\n'
export LAB_ADMIN_PASSWORD LAB_APP_DB_PASSWORD
```

Protect ignored `.azure/` state: azd may persist sensitive deployment state even
though Bicep parameters are secure. Do not enable `set -x` or PowerShell tracing.

After review, explicitly record the decision:

```text
azd env set LAB_DEPLOY_APPROVED true
azd provision --preview
```

Review ARM what-if and resolve policy, permissions, quotas, capacity and cost
blockers. Only then run `azd up` in the same terminal. This document and a `true`
flag are not authorization to use an arbitrary default subscription.

## 4. Lifecycle and scripts

[azure.yaml](../azure.yaml) uses native PowerShell in [scripts/ps1](../scripts/ps1)
and equivalent Bash in [scripts/bash](../scripts/bash). POSIX launches Bash
explicitly through `sh`; executable bits are not required.

| Pair (`.ps1` / `.sh`) | Stage | Responsibility |
| --- | --- | --- |
| `common` | Shared helpers | Strict errors, required values, approval and password validation |
| `preprovision` | Root preprovision | Validate inputs/passwords; run shared read-only Azure preflight |
| `postprovision` | Root postprovision | Discover exactly one Cluster-scoped read-write FQDN; never guess one |
| `prepublish` | App prepublish | Recheck approval/subscription before every image push |
| `migrate` | App predeploy | Run the published image in a temporary private job; check or apply database history |
| `verify` | App postdeploy | Match the registered SPA origin; require liveness, real database readiness and frontend HTTP 200 |

Flow: provision registry/identity/network/database, discover endpoint, publish
image, run migration job, remove successful job, deploy app revision, verify.
There is no public placeholder revision. Job and API use the same published
`SERVICE_APP_IMAGE_NAME`; the browser never receives database secrets.

The job always consults the **database ledger**, not local completion markers:
with administrator password it applies pending migrations and rotates/configures
the restricted application role; without it, it checks history using **only the
application credential**. Pending, missing or mismatched history blocks deploy.
Initial deployment requires administrator apply mode. See [migration operations](operations.md#migrations-and-password-rotation).

Hooks poll execution every 5 seconds for up to 10 minutes; job timeout is 300
seconds with no retries. Failed/unknown/timed-out jobs remain for diagnosis and
block the API revision. Cleanup failure also blocks deployment. Health checks
retry HTTP failures 20 times, 5 seconds apart, with 30-second request timeouts;
TLS/transport failures stop immediately.

Prefer hooks through azd: it injects outputs and published image at the right
stage. Direct hook execution does not load environment state or publish an image.

## Configuration

| Public/deployment variable | Source / meaning |
| --- | --- |
| `AZURE_ENV_NAME`, `AZURE_SUBSCRIPTION_ID`, `AZURE_LOCATION` | Explicit azd environment/context |
| `LAB_PREFIX`, `LAB_DB_GENERATION` | Stable resource prefix, advertised AMD generation |
| `LAB_TENANT_ID`, `LAB_CLIENT_ID` | Generated provision outputs; not operator inputs |
| `LAB_APP_ORIGIN` | Provisioned HTTPS origin registered for SPA authentication |
| `LAB_ENTRA_APPLICATION_OBJECT_ID`, `LAB_ENTRA_SERVICE_PRINCIPAL_ID`, `LAB_ENTRA_APPLICATION_UNIQUE_NAME` | Provision outputs for identity inventory/cleanup |
| `LAB_DEPLOY_APPROVED` | Exact operator-approved string `true` |
| `LAB_ADMIN_PASSWORD` | Process only; provisioning/apply mode; omit on ordinary app deploy |
| `LAB_APP_DB_PASSWORD` | Process only; application deployments/check job |
| `AZURE_RESOURCE_GROUP`, `AZURE_CONTAINER_REGISTRY_ENDPOINT` | Provision outputs |
| `LAB_PULL_IDENTITY_ID`, `LAB_ENVIRONMENT_ID`, `LAB_CLUSTER_ID` | Provision outputs |
| `LAB_DB_HOST` | Discovered actual write endpoint |
| `SERVICE_APP_IMAGE_NAME`, `APP_URL` | Published image and deployed HTTPS origin |
| `LAB_MIGRATION_MODE` | Hook-derived `apply` or `check`; do not override manually |

After deploy the exact `APP_URL` is already registered as a SPA redirect. Open the app and
perform two-account CRUD/isolation tests. HTTP health alone does not validate
sign-in/consent. Clear terminal secrets afterward; keep originals in the
approved password manager for controlled updates.
