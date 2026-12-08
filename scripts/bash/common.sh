#!/usr/bin/env bash
set -Eeuo pipefail
trap 'printf "Deployment hook failed at line %s.\n" "$LINENO" >&2' ERR

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

required_environment() {
    local name="$1" value="${!1-}"
    [[ "$value" =~ [^[:space:]] ]] ||
        fail "Missing $name. Configure public settings with azd env set; provide passwords only in the process environment."
    printf '%s' "$value"
}

assert_deployment_approval() {
    local approval subscription
    approval="$(required_environment LAB_DEPLOY_APPROVED)"
    [[ "$approval" == 'true' ]] ||
        fail 'Review subscription, region, HorizonDB capacity, RBAC and costs, then set LAB_DEPLOY_APPROVED=true.'
    subscription="$(required_environment AZURE_SUBSCRIPTION_ID)"
    [[ "$subscription" =~ ^[0-9a-fA-F-]{36}$ ]] ||
        fail 'AZURE_SUBSCRIPTION_ID must be an explicitly selected subscription GUID.'
}

assert_database_password() {
    local name="$1" value pattern categories=0
    value="$(required_environment "$name")"
    [[ "${#value}" -ge 16 && "${#value}" -le 128 ]] ||
        fail "$name must contain 16-128 characters."
    if [[ "$name" == 'LAB_ADMIN_PASSWORD' ]]; then
        for pattern in '[A-Z]' '[a-z]' '[0-9]' '[^A-Za-z0-9]'; do
            if [[ "$value" =~ $pattern ]]; then
                categories=$((categories + 1))
            fi
        done
        [[ "$categories" -ge 3 ]] ||
            fail "$name must contain at least three categories: English uppercase, English lowercase, digits, non-alphanumeric characters."
    fi
}
