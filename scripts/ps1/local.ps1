$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Push-Location (Join-Path $PSScriptRoot '..\..')
$npmCommand = if ($IsWindows) { 'npm.cmd' } else { 'npm' }
try { & $npmCommand run local '--' @args }
finally { Pop-Location }
