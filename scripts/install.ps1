& {
    $ErrorActionPreference = "Stop"
    $ProgressPreference = "SilentlyContinue"

    if ($PSVersionTable['PSEdition'] -ne "Core") {
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        } catch {
        }
    }

    $Repo = "hamza-hesham/cuasoh"
    $InstallDir = if (-not [string]::IsNullOrWhiteSpace($env:CUASOH_INSTALL_DIR)) {
        $env:CUASOH_INSTALL_DIR.Trim()
    } elseif (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        Join-Path $env:LOCALAPPDATA "Programs\cuasoh"
    } else {
        Join-Path $HOME "AppData\Local\Programs\cuasoh"
    }
    $Version = if (-not [string]::IsNullOrWhiteSpace($env:CUASOH_VERSION)) {
        $env:CUASOH_VERSION.Trim()
    } else {
        "latest"
    }

    # 1. Verify architecture (currently windows-x64 only)
    $Arch = $null
    try {
        $OsArch = if ($PSVersionTable['PSEdition'] -eq "Core") {
            [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
        } else {
            [System.Runtime.InteropServices.RuntimeInformation, mscorlib]::OSArchitecture
        }
        if ($null -ne $OsArch) {
            $Arch = $OsArch.ToString()
        }
    } catch {
    }
    if (-not $Arch) {
        $RawArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
        if ($RawArch) {
            $Arch = switch ($RawArch) {
                "AMD64" { "X64" }
                "ARM64" { "Arm64" }
                "x86"   { "X86" }
                default { $RawArch }
            }
        } elseif ([Environment]::Is64BitOperatingSystem) {
            $Arch = "X64"
        } else {
            $Arch = "X86"
        }
    }
    if ($Arch -ine "X64") {
        throw "Unsupported Windows architecture: $Arch (currently windows-x64 only)"
    }

    $Archive = "cuasoh-windows-x64.zip"
    $BaseUrl = if (-not [string]::IsNullOrWhiteSpace($env:CUASOH_BASE_URL)) {
        $env:CUASOH_BASE_URL.Trim().TrimEnd([char[]]'/')
    } elseif ($Version -eq "latest") {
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
        foreach ($Line in (Get-Content -Path $SumsPath)) {
            if ($Line -match '^([0-9a-fA-F]{64})\s+(.+)$' -and $Matches[2].Trim() -eq $Archive) {
                $Expected = $Matches[1].ToLowerInvariant()
                break
            }
        }
        if (-not $Expected) {
            throw "Checksum entry not found for $Archive"
        }

        $FileHash = Get-FileHash -Path $ArchivePath -Algorithm SHA256
        if ($null -eq $FileHash -or [string]::IsNullOrEmpty($FileHash.Hash)) {
            throw "Failed to compute SHA-256 checksum for $Archive"
        }
        $Actual = $FileHash.Hash.ToLowerInvariant()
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
        if (Test-Path $OldExe) {
            Remove-Item -Path $OldExe -Force -ErrorAction SilentlyContinue
        }

        Write-Host "Installed cuasoh to $TargetExe"
        & $TargetExe --version

        # 5. Add InstallDir to the user PATH (and current session) if missing
        $TrimChars = [char[]]'\/'
        $Normalized = $InstallDir.TrimEnd($TrimChars)

        $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
        $Entries = @(if ($UserPath) { $UserPath -split ";" | Where-Object { $_.Trim() -ne "" } })
        $AlreadyPresent = @($Entries | Where-Object { $_.Trim().TrimEnd($TrimChars) -ieq $Normalized })
        if ($AlreadyPresent.Count -eq 0) {
            $NewPath = ($Entries + $InstallDir) -join ";"
            [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
            Write-Host "Added $InstallDir to your user PATH. Open a new terminal to use 'cuasoh'."
        }

        $SessionEntries = @(if ($env:Path) { $env:Path -split ";" | Where-Object { $_.Trim() -ne "" } })
        if (@($SessionEntries | Where-Object { $_.Trim().TrimEnd($TrimChars) -ieq $Normalized }).Count -eq 0) {
            $env:Path = ($SessionEntries + $InstallDir) -join ";"
        }
    } finally {
        Remove-Item -Path $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
