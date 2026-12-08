. (Join-Path $PSScriptRoot 'common.ps1')
Assert-DeploymentApproval
$clusterId = Get-RequiredEnvironment 'LAB_CLUSTER_ID'
$subscription = Get-RequiredEnvironment 'AZURE_SUBSCRIPTION_ID'
$response = az rest --subscription $subscription --method get --url "https://management.azure.com$clusterId/endpoints?api-version=2026-10-01-preview" --output json | ConvertFrom-Json
$endpoints = @($response.value | Where-Object {
    $_.properties.scope -eq 'Cluster' -and -not [string]::IsNullOrWhiteSpace($_.properties.fullyQualifiedDomainName)
})
if ($endpoints.Count -ne 1) {
    throw 'Expected exactly one Cluster-scoped read-write HorizonDB endpoint. Inspect endpoint discovery; no hostname was guessed.'
}
$hostName = $endpoints[0].properties.fullyQualifiedDomainName
azd env set LAB_DB_HOST $hostName
Write-Host 'Saved the actual cluster-scoped database endpoint for deployment.'
