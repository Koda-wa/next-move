<#
.SYNOPSIS
    Downloads the official Stockfish 19 Windows build to engine\stockfish.exe.

.DESCRIPTION
    Next Move embeds this binary at compile time, so it is required before building.
    The extracted executable is checked against a pinned SHA-256 checksum.

.PARAMETER ZipPath
    Use an already downloaded stockfish-windows-x86-64-universal.zip instead of downloading it.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\fetch-engine.ps1
#>
param([string]$ZipPath)

$ErrorActionPreference = 'Stop'

$Url    = 'https://github.com/official-stockfish/Stockfish/releases/download/sf_19/stockfish-windows-x86-64-universal.zip'
$Entry  = 'stockfish-windows-x86-64-universal.exe'
$Sha256 = '45BC8E4969147DB9C2EB533810637994619BFF0EACC81CCFD9854394901BCBD0'

$target = Join-Path (Split-Path -Parent $PSScriptRoot) 'engine\stockfish.exe'

if ((Test-Path $target) -and (Get-FileHash $target -Algorithm SHA256).Hash -eq $Sha256) {
    Write-Host 'engine\stockfish.exe is already in place.'
    exit 0
}

$work = Join-Path ([IO.Path]::GetTempPath()) ('next-move-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
try {
    if (-not $ZipPath) {
        $ZipPath = Join-Path $work 'stockfish.zip'
        Write-Host 'Downloading Stockfish 19 (about 80 MB)...'
        & curl.exe --fail --location --retry 3 --silent --show-error --output $ZipPath $Url
        if ($LASTEXITCODE -ne 0) { throw "Download failed (curl exit code $LASTEXITCODE)." }
    }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path $ZipPath))
    try {
        $item = $zip.Entries | Where-Object { $_.Name -eq $Entry } | Select-Object -First 1
        if (-not $item) { throw "$Entry was not found in the archive." }
        $exe = Join-Path $work 'stockfish.exe'
        [IO.Compression.ZipFileExtensions]::ExtractToFile($item, $exe)
    } finally {
        $zip.Dispose()
    }

    $hash = (Get-FileHash $exe -Algorithm SHA256).Hash
    if ($hash -ne $Sha256) { throw "Checksum mismatch: expected $Sha256, got $hash." }

    New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
    Move-Item -Force $exe $target
    Write-Host 'Stockfish 19 saved to engine\stockfish.exe'
} finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
