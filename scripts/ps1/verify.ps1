. (Join-Path $PSScriptRoot 'common.ps1')
$url = (Get-RequiredEnvironment 'APP_URL').TrimEnd('/')
if ($url -notmatch '^https://[a-zA-Z0-9.-]+$') {
    throw 'APP_URL must be the HTTPS origin returned by the application deployment.'
}
$registeredOrigin = (Get-RequiredEnvironment 'LAB_APP_ORIGIN').TrimEnd('/')
if ($url -cne $registeredOrigin) {
    throw 'APP_URL differs from the Bicep-managed Entra SPA origin. Reconcile provisioning before testing sign-in.'
}
foreach ($path in @('/health/live', '/health/ready', '/')) {
    $ready = $false
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        $response = Invoke-WebRequest -Uri "$url$path" -SkipHttpErrorCheck -TimeoutSec 30
        if ($response.StatusCode -eq 200) {
            $ready = $true
            break
        }
        Start-Sleep -Seconds 5
    }
    if (-not $ready) {
        throw "Deployment verification failed: $url$path did not return HTTP 200."
    }
}
Write-Host "Application ready: $url"
Write-Host 'The SPA redirect origin is managed by Bicep. Verify tenant consent, real sign-in and owner-isolated CRUD.'
