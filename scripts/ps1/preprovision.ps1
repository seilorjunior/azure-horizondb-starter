. (Join-Path $PSScriptRoot 'common.ps1')
Assert-DeploymentApproval

foreach ($name in @('AZURE_ENV_NAME', 'AZURE_LOCATION', 'LAB_PREFIX', 'LAB_DB_GENERATION')) {
    $null = Get-RequiredEnvironment $name
}
if ($env:LAB_PREFIX -cnotmatch '^[a-z][a-z0-9-]{2,15}$') {
    throw 'LAB_PREFIX must be 3-16 lowercase letters, digits or hyphens, starting with a letter.'
}
if ($env:LAB_DB_GENERATION -notmatch '^[1-9][0-9]*$') {
    throw 'LAB_DB_GENERATION must be the positive integer returned by regional HorizonDB capabilities.'
}
Assert-DatabasePassword 'LAB_ADMIN_PASSWORD'
Assert-DatabasePassword 'LAB_APP_DB_PASSWORD'
if ($env:LAB_ADMIN_PASSWORD -ceq $env:LAB_APP_DB_PASSWORD) {
    throw 'Administrator and application database passwords must differ.'
}
node (Join-Path $PSScriptRoot '..\lib\preflight.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Read-only Azure preflight failed; provisioning is blocked.' }
Write-Host "Approved environment $env:AZURE_ENV_NAME in subscription $env:AZURE_SUBSCRIPTION_ID, region $env:AZURE_LOCATION."
