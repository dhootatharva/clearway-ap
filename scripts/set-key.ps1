# Asks for the Anthropic API key with hidden typing and saves it to .env.local.
# The key is never printed.
$target = Join-Path (Split-Path $PSScriptRoot -Parent) ".env.local"
$secure = Read-Host "Paste your Anthropic API key and press Enter (typing is hidden)" -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
if (-not $key) { Write-Host "Nothing entered. No file was changed."; exit 1 }
if (-not $key.StartsWith("sk-ant-")) { Write-Host "Warning: this does not look like an Anthropic key (they start with sk-ant-). Saved anyway." }
$lines = @()
if (Test-Path $target) { $lines = @(Get-Content $target | Where-Object { $_ -notmatch '^ANTHROPIC_API_KEY=' }) }
$lines += "ANTHROPIC_API_KEY=$key"
[IO.File]::WriteAllLines($target, $lines)
Write-Host "Saved to $target ($($key.Length) characters). You can close this tab."
