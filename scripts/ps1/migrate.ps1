. (Join-Path $PSScriptRoot 'common.ps1')
Assert-DeploymentApproval
Assert-DatabasePassword 'LAB_APP_DB_PASSWORD'
$env:LAB_MIGRATION_MODE = 'check'
if (-not [string]::IsNullOrWhiteSpace($env:LAB_ADMIN_PASSWORD)) {
    Assert-DatabasePassword 'LAB_ADMIN_PASSWORD'
    if ($env:LAB_ADMIN_PASSWORD -ceq $env:LAB_APP_DB_PASSWORD) {
        throw 'Administrator and application database passwords must differ.'
    }
    $env:LAB_MIGRATION_MODE = 'apply'
}
foreach ($name in @('AZURE_LOCATION', 'LAB_PREFIX', 'LAB_ENVIRONMENT_ID', 'LAB_PULL_IDENTITY_ID',
    'AZURE_CONTAINER_REGISTRY_ENDPOINT', 'SERVICE_APP_IMAGE_NAME', 'LAB_DB_HOST')) {
    $null = Get-RequiredEnvironment $name
}
$subscription = Get-RequiredEnvironment 'AZURE_SUBSCRIPTION_ID'
$group = Get-RequiredEnvironment 'AZURE_RESOURCE_GROUP'
$job = "$($env:LAB_PREFIX)-migrate"
$parameters = Join-Path $PSScriptRoot '..\..\infra\migration.bicepparam'
az deployment group create --subscription $subscription --resource-group $group --name "$job-setup" --parameters $parameters --output none
$execution = az containerapp job start --subscription $subscription --resource-group $group --name $job --query name --output tsv
if ([string]::IsNullOrWhiteSpace($execution)) {
    throw 'Migration did not return an execution ID. Application deployment is blocked.'
}
$deadline = [datetime]::UtcNow.AddMinutes(10)
do {
    $status = az containerapp job execution show --subscription $subscription --resource-group $group --name $job --job-execution-name $execution --query properties.status --output tsv
    if ($status -eq 'Succeeded') {
        az containerapp job delete --subscription $subscription --resource-group $group --name $job --yes --output none
        Write-Host "Database migration $env:LAB_MIGRATION_MODE succeeded; the temporary job was removed."
        return
    }
    if ($status -notin @('Running', 'Processing', 'Pending')) {
        throw "Migration execution $execution ended with status '$status'. Inspect job $job logs; application deployment is blocked. Pending migrations require LAB_ADMIN_PASSWORD; the job is retained for diagnosis."
    }
    Start-Sleep -Seconds 5
} while ([datetime]::UtcNow -lt $deadline)
throw "Migration execution $execution timed out. Inspect job $job before retrying; application deployment is blocked."
