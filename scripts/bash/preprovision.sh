#!/usr/bin/env bash
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/common.sh"
assert_deployment_approval

for name in AZURE_ENV_NAME AZURE_LOCATION LAB_PREFIX LAB_DB_GENERATION; do
    required_environment "$name" > /dev/null
done
[[ "$LAB_PREFIX" =~ ^[a-z][a-z0-9-]{2,15}$ ]] ||
    fail 'LAB_PREFIX must be 3-16 lowercase letters, digits or hyphens, starting with a letter.'
[[ "$LAB_DB_GENERATION" =~ ^[1-9][0-9]*$ ]] ||
    fail 'LAB_DB_GENERATION must be the positive integer returned by regional HorizonDB capabilities.'
assert_database_password LAB_ADMIN_PASSWORD
assert_database_password LAB_APP_DB_PASSWORD
[[ "$LAB_ADMIN_PASSWORD" != "$LAB_APP_DB_PASSWORD" ]] ||
    fail 'Administrator and application database passwords must differ.'
node "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../lib" && pwd)/preflight.mjs"
printf 'Approved environment %s in subscription %s, region %s.\n' \
    "$AZURE_ENV_NAME" "$AZURE_SUBSCRIPTION_ID" "$AZURE_LOCATION"
