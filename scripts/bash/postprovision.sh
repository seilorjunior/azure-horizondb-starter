#!/usr/bin/env bash
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/common.sh"
assert_deployment_approval
cluster_id="$(required_environment LAB_CLUSTER_ID)"
subscription="$(required_environment AZURE_SUBSCRIPTION_ID)"
host_name="$(az rest --subscription "$subscription" --method get \
    --url "https://management.azure.com$cluster_id/endpoints?api-version=2026-10-01-preview" \
    --output json | node -e '
const response = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const endpoints = response.value.filter(endpoint =>
    endpoint.properties.scope === "Cluster" &&
    typeof endpoint.properties.fullyQualifiedDomainName === "string" &&
    endpoint.properties.fullyQualifiedDomainName.trim().length > 0);
if (endpoints.length !== 1) {
    console.error("Expected exactly one Cluster-scoped read-write HorizonDB endpoint. Inspect endpoint discovery; no hostname was guessed.");
    process.exit(1);
}
process.stdout.write(endpoints[0].properties.fullyQualifiedDomainName);
')"
azd env set LAB_DB_HOST "$host_name"
printf '%s\n' 'Saved the actual cluster-scoped database endpoint for deployment.'
