$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($PSVersionTable.PSVersion -lt [version]'7.3') {
    throw 'The azd hooks require PowerShell 7.3 or later.'
}
$PSNativeCommandUseErrorActionPreference = $true

function Get-RequiredEnvironment([string] $Name) {
    $value = [Environment]::GetEnvironmentVariable($Name)
    if ([string]::IsNullOrWhiteSpace($value)) {
        throw "Missing $Name. Configure public settings with azd env set; provide passwords only in the process environment."
    }
    return $value
}

function Assert-DeploymentApproval {
    if ((Get-RequiredEnvironment 'LAB_DEPLOY_APPROVED') -cne 'true') {
        throw 'Review subscription, region, HorizonDB capacity, RBAC and costs, then set LAB_DEPLOY_APPROVED=true.'
    }
    $subscription = Get-RequiredEnvironment 'AZURE_SUBSCRIPTION_ID'
    if ($subscription -notmatch '^[0-9a-fA-F-]{36}$') {
        throw 'AZURE_SUBSCRIPTION_ID must be an explicitly selected subscription GUID.'
    }
}

function Assert-DatabasePassword([string] $Name) {
    $value = Get-RequiredEnvironment $Name
    if ($value.Length -lt 16 -or $value.Length -gt 128) {
        throw "$Name must contain 16-128 characters."
    }
    if ($Name -eq 'LAB_ADMIN_PASSWORD') {
        $categories = 0
        foreach ($pattern in @('[A-Z]', '[a-z]', '[0-9]', '[^A-Za-z0-9]')) {
            if ($value -cmatch $pattern) { $categories++ }
        }
        if ($categories -lt 3) {
            throw "$Name must contain at least three categories: English uppercase, English lowercase, digits, non-alphanumeric characters."
        }
    }
}
