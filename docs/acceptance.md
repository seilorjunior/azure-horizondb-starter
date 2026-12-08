# Opt-in Azure acceptance

[README](../README.md) | [Deployment](deployment.md)

## Safety and prerequisites

The automated runner targets an **already deployed**, explicitly approved HTTPS
`APP_URL`. It does not provision Azure resources, acquire user tokens, change
Entra registration, run migrations, or delete resource groups.
Use two authorized **disposable real test accounts** with delegated
`access_as_user` tokens for this API, not Microsoft Graph tokens.

Tokens are secrets: enter them without echo in the current terminal only.
Do not paste tokens into source, command-line literals, logs or CI YAML.
Never use app-only client credentials to stand in for two human accounts.

**PowerShell**

```powershell
$env:APP_URL = 'https://<approved-app-origin>'
$env:LAB_ACCEPTANCE_APPROVED = 'true'
$env:LAB_ACCEPTANCE_TOKEN_A = [System.Net.NetworkCredential]::new('', (Read-Host 'Account A delegated token' -AsSecureString)).Password
$env:LAB_ACCEPTANCE_TOKEN_B = [System.Net.NetworkCredential]::new('', (Read-Host 'Account B delegated token' -AsSecureString)).Password
try { npm run test:azure }
finally {
    Remove-Item Env:\LAB_ACCEPTANCE_TOKEN_A, Env:\LAB_ACCEPTANCE_TOKEN_B, Env:\LAB_ACCEPTANCE_APPROVED -ErrorAction SilentlyContinue
}
```

**Bash**

```bash
(
  set -euo pipefail
  trap 'unset LAB_ACCEPTANCE_TOKEN_A LAB_ACCEPTANCE_TOKEN_B LAB_ACCEPTANCE_APPROVED' EXIT
  export APP_URL='https://<approved-app-origin>' LAB_ACCEPTANCE_APPROVED=true
  read -r -s -p 'Account A delegated token: ' LAB_ACCEPTANCE_TOKEN_A; printf '\n'
  read -r -s -p 'Account B delegated token: ' LAB_ACCEPTANCE_TOKEN_B; printf '\n'
  export LAB_ACCEPTANCE_TOKEN_A LAB_ACCEPTANCE_TOKEN_B
  npm run test:azure
)
```

The runner refuses missing approval, non-HTTPS/credential-bearing/non-origin
URLs, and identical/missing tokens. Requests have 30-second timeouts, prohibit
redirects to avoid forwarding credentials, and are **never retried automatically**.

## What automation verifies

- Liveness, real database readiness, config and frontend HTTP success.
- Anonymous API access is denied.
- Both `/api/me` identities are valid and distinct.
- A creates one uniquely named synthetic note, owned by A.
- A can find it through bounded pagination (maximum 100 pages).
- B's first page excludes it; B cannot resolve or delete it.
- A can resolve and reopen it.
- Finally, only the captured generated UUID is deleted using A, including when
  a later assertion fails. Cleanup failure explicitly identifies that probe ID.

If creation succeeds but its response is lost, no safe ID may be available for
automated cleanup. Inspect **only the disposable account's** notebook for the
uniquely prefixed acceptance probe and remove it deliberately. Never broaden
cleanup to all notes or all accounts. API responses/tokens/note contents are not
written as test artifacts.

## Evidence still requiring real browser/cloud review

Automation with supplied tokens does not prove MSAL popup/PKCE, tenant consent,
assignment policy, reload/session UX, or HorizonDB's disabled public endpoint.
Before recording a live workshop as ready:

1. Confirm approved subscription/region, price/capacity/quotas/RBAC/policy.
2. Review ARM what-if, deploy using the normal hooks, and inspect job cleanup.
3. In two separate browser profiles, perform real Entra login and the workshop
   ownership exercises; do not record tokens or personal data in evidence.
4. Verify actual private endpoint approval, DNS, trusted TLS, and disabled
   database public access in Azure.
5. Verify an optional alert notification and the approved restore drill.
6. Record outcome, build digest, migration versions and cleanup/cost verification.

The default test suite mocks acceptance HTTP replies to test guardrails and
scoped cleanup. Passing those tests is **not** a live Azure acceptance result.
Actual cloud execution remains blocked until approved context and valid
two-account tokens are provided.
