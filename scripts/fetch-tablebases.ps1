<#
.SYNOPSIS
    Downloads the 3-4-5 piece Syzygy endgame tablebases for Next Move.

.DESCRIPTION
    Fetches 290 files (about 940 MB) from the lichess.org mirror, checks every file against
    syzygy-345.sha256 and stores them where Next Move looks for tablebases. Files that are
    already present and correct are skipped, so running the script again resumes a download.

.PARAMETER Destination
    Target folder. Defaults to %LOCALAPPDATA%\in.kukzze.nextmove\syzygy, the folder the app reads.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\fetch-tablebases.ps1
#>
param([string]$Destination = (Join-Path $env:LOCALAPPDATA 'in.kukzze.nextmove\syzygy'))

$ErrorActionPreference = 'Stop'
$Mirror = 'https://tablebase.lichess.ovh/tables/standard'

$manifest = Get-Content (Join-Path $PSScriptRoot 'syzygy-345.sha256') | Where-Object { $_.Trim() } | ForEach-Object {
    $hash, $name = $_.Trim() -split '\s+', 2
    if ($name -notmatch '^K[QRBNP]*vK[QRBNP]*\.rtb[wz]$') { throw "Unexpected manifest entry: $_" }
    [pscustomobject]@{ Name = $name; Hash = $hash.ToUpperInvariant() }
}

New-Item -ItemType Directory -Force -Path $Destination | Out-Null
$Destination = (Resolve-Path $Destination).Path

function Test-Table($file) {
    $path = Join-Path $Destination $file.Name
    (Test-Path $path) -and (Get-FileHash $path -Algorithm SHA256).Hash -eq $file.Hash
}

Write-Host "Checking $($manifest.Count) files in $Destination ..."
$missing = @($manifest | Where-Object { -not (Test-Table $_) })
if ($missing.Count -eq 0) {
    Write-Host 'All tablebase files are present and verified.'
    exit 0
}

# One curl run fetches every missing file; curl reads the URL/output pairs from a config file.
$config = [IO.Path]::GetTempFileName()
$lines = foreach ($file in $missing) {
    $folder = if ($file.Name.EndsWith('.rtbw')) { '3-4-5-wdl' } else { '3-4-5-dtz' }
    $part = (Join-Path $Destination "$($file.Name).part").Replace('\', '/')
    "url = `"$Mirror/$folder/$($file.Name)`""
    "output = `"$part`""
}
Set-Content -Path $config -Value $lines -Encoding Ascii

$parallel = @()
if ((& curl.exe --help all 2>$null | Out-String) -match '--parallel-max') { $parallel = '--parallel', '--parallel-max', '6' }

Write-Host "Downloading $($missing.Count) files ..."
try {
    & curl.exe @parallel --fail --location --retry 3 --show-error --config $config
} finally {
    Remove-Item -Force $config -ErrorAction SilentlyContinue
}

$failed = 0
foreach ($file in $missing) {
    $part = Join-Path $Destination "$($file.Name).part"
    if ((Test-Path $part) -and (Get-FileHash $part -Algorithm SHA256).Hash -eq $file.Hash) {
        Move-Item -Force $part (Join-Path $Destination $file.Name)
    } else {
        Remove-Item -Force $part -ErrorAction SilentlyContinue
        Write-Warning "$($file.Name) did not download or failed its checksum."
        $failed++
    }
}

if ($failed -gt 0) {
    Write-Host "$failed file(s) failed. Run the script again to retry them."
    exit 1
}
Write-Host "Done: all $($manifest.Count) files verified in $Destination"
Write-Host 'Restart Next Move to start using them.'
