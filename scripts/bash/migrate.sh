#!/usr/bin/env bash
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/common.sh"
assert_deployment_approval
assert_database_password LAB_APP_DB_PASSWORD
export LAB_MIGRATION_MODE=check
if [[ -n "${LAB_ADMIN_PASSWORD-}" ]]; then
    assert_database_password LAB_ADMIN_PASSWORD
    [[ "$LAB_ADMIN_PASSWORD" != "$LAB_APP_DB_PASSWORD" ]] ||
        fail 'Administrator and application database passwords must differ.'
    export LAB_MIGRATION_MODE=apply
fi
for name in AZURE_LOCATION LAB_PREFIX LAB_ENVIRONMENT_ID LAB_PULL_IDENTITY_ID \
    AZURE_CONTAINER_REGISTRY_ENDPOINT SERVICE_APP_IMAGE_NAME LAB_DB_HOST; do
    required_environment "$name" > /dev/null
done
subscription="$(required_environment AZURE_SUBSCRIPTION_ID)"
group="$(required_environment AZURE_RESOURCE_GROUP)"
job="$LAB_PREFIX-migrate"
parameters="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../infra" && pwd)/migration.bicepparam"
az deployment group create --subscription "$subscription" --resource-group "$group" \
    --name "$job-setup" --parameters "$parameters" --output none
execution="$(az containerapp job start --subscription "$subscription" --resource-group "$group" \
    --name "$job" --query name --output tsv)"
[[ "$execution" =~ [^[:space:]] ]] ||
    fail 'Migration did not return an execution ID. Application deployment is blocked.'
deadline=$((SECONDS + 600))
while true; do
    status="$(az containerapp job execution show --subscription "$subscription" --resource-group "$group" \
        --name "$job" --job-execution-name "$execution" --query properties.status --output tsv)"
    case "$status" in
        Succeeded)
            az containerapp job delete --subscription "$subscription" --resource-group "$group" \
                --name "$job" --yes --output none
            printf 'Database migration %s succeeded; the temporary job was removed.\n' "$LAB_MIGRATION_MODE"
            exit 0
            ;;
        Running|Processing|Pending) ;;
        *) fail "Migration execution $execution ended with status '$status'. Inspect job $job logs; application deployment is blocked. Pending migrations require LAB_ADMIN_PASSWORD; the job is retained for diagnosis." ;;
    esac
    sleep 5
    [[ "$SECONDS" -lt "$deadline" ]] ||
        fail "Migration execution $execution timed out. Inspect job $job before retrying; application deployment is blocked."
done
