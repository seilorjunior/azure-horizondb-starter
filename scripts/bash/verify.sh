#!/usr/bin/env bash
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/common.sh"
url="$(required_environment APP_URL)"
while [[ "$url" == */ ]]; do url="${url%/}"; done
[[ "$url" =~ ^https://[a-zA-Z0-9.-]+$ ]] ||
    fail 'APP_URL must be the HTTPS origin returned by the application deployment.'
registered_origin="$(required_environment LAB_APP_ORIGIN)"
while [[ "$registered_origin" == */ ]]; do registered_origin="${registered_origin%/}"; done
[[ "$url" == "$registered_origin" ]] ||
    fail 'APP_URL differs from the Bicep-managed Entra SPA origin. Reconcile provisioning before testing sign-in.'
for path in /health/live /health/ready /; do
    ready=false
    for ((attempt = 0; attempt < 20; attempt++)); do
        status="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
            --max-time 30 "$url$path")"
        if [[ "$status" == '200' ]]; then
            ready=true
            break
        fi
        sleep 5
    done
    [[ "$ready" == true ]] ||
        fail "Deployment verification failed: $url$path did not return HTTP 200."
done
printf 'Application ready: %s\n' "$url"
printf '%s\n' 'The SPA redirect origin is managed by Bicep. Verify tenant consent, real sign-in and owner-isolated CRUD.'
