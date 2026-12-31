$ErrorActionPreference = "Stop"

$Repo = "hamza-hesham/cuasoh"
$InstallDir = if ($env:CUASOH_INSTALL_DIR) { $env:CUASOH_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\cuasoh" }
$Version = if ($env:CUASOH_VERSION) { $env:CUASOH_VERSION } else { "latest" }

# 1. Verify architecture (currently windows-x64 only)
$Arch = if ([Environment]::Is64BitOperatingSystem) {
    [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
} else {
    "x86"
}
if ($Arch -ne "X64") {
    throw "Unsupported Windows architecture: $Arch (currently windows-x64 only)"
}

$Archive = "cuasoh-windows-x64.zip"
$BaseUrl = if ($Version -eq "latest") {
    "https://github.com/$Repo/releases/latest/download"
} else {
    "https://github.com/$Repo/releases/download/$Version"
}

# 2. Download archive and checksums into a temp directory
$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("cuasoh-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null

try {
    $ArchivePath = Join-Path $TmpDir $Archive
    $SumsPath = Join-Path $TmpDir "SHA256SUMS.txt"

    Write-Host "Downloading $Archive ($Version)..."
    Invoke-WebRequest -Uri "$BaseUrl/$Archive" -OutFile $ArchivePath -UseBasicParsing
    Invoke-WebRequest -Uri "$BaseUrl/SHA256SUMS.txt" -OutFile $SumsPath -UseBasicParsing

    # 3. Verify SHA-256 before unpacking
    $Expected = $null
    foreach ($Line in Get-Content -Path $SumsPath) {
        if ($Line -match '^([0-9a-fA-F]{64})\s+(.+)$' -and $Matches[2].Trim() -eq $Archive) {
            $Expected = $Matches[1].ToLowerInvariant()
            break
        }
    }
    if (-not $Expected) {
        throw "Checksum entry not found for $Archive"
    }

    $Actual = (Get-FileHash -Path $ArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Expected -ne $Actual) {
        throw "Checksum mismatch! Expected $Expected, got $Actual"
    }

    # 4. Unpack and install
    $ExtractDir = Join-Path $TmpDir "extract"
    Expand-Archive -Path $ArchivePath -DestinationPath $ExtractDir -Force
    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null

    $TargetExe = Join-Path $InstallDir "cuasoh.exe"
    $OldExe = "$TargetExe.old"
    if (Test-Path $OldExe) {
        Remove-Item -Path $OldExe -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path $TargetExe) {
        Rename-Item -Path $TargetExe -NewName "cuasoh.exe.old" -Force
    }
    Move-Item -Path (Join-Path $ExtractDir "cuasoh.exe") -Destination $TargetExe -Force

    Write-Host "Installed cuasoh to $TargetExe"
    & $TargetExe --version

    # 5. Add InstallDir to the user PATH if missing
    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $Entries = if ($UserPath) { $UserPath -split ";" | Where-Object { $_ -ne "" } } else { @() }
    $Normalized = $InstallDir.TrimEnd("\")
    $AlreadyPresent = $Entries | Where-Object { $_.TrimEnd("\") -ieq $Normalized }
    if (-not $AlreadyPresent) {
        $NewPath = (@($Entries) + $InstallDir) -join ";"
        [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
        Write-Host "Added $InstallDir to your user PATH. Open a new terminal to use 'cuasoh'."
    }
} finally {
    Remove-Item -Path $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
