[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PreviousDistPath,
    [Parameter(Mandatory)][string]$DistPath,
    [Parameter(Mandatory)][string]$PreviousVersion,
    [Parameter(Mandatory)][string]$Version
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PreviousDistPath = (Resolve-Path -LiteralPath $PreviousDistPath).Path
$DistPath = (Resolve-Path -LiteralPath $DistPath).Path
$previousSetup = Join-Path $PreviousDistPath 'TautWeekly-Setup.exe'
$previousPortable = Join-Path $PreviousDistPath 'TautWeekly-windows.zip'
$currentSetup = Join-Path $DistPath 'TautWeekly-Setup.exe'
$tempParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$testRoot = [IO.Path]::GetFullPath((Join-Path $tempParent ('tautweekly-installer-test-published-' + [Guid]::NewGuid().ToString('N'))))
if (-not $testRoot.StartsWith($tempParent, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Upgrade test root is outside the temporary directory.'
}
$originalLocalAppData = $env:LOCALAPPDATA
$env:LOCALAPPDATA = Join-Path $testRoot 'isolated-local-app-data'

function Install-TestRelease([string]$Setup, [string]$ApplicationRoot, [string]$DataRoot) {
    $logFile = Join-Path $testRoot 'installer.log'
    $arguments = @('--test-mode', '--no-launch', '--install-dir', ('"{0}"' -f $ApplicationRoot),
        '--data-dir', ('"{0}"' -f $DataRoot), '--log', ('"{0}"' -f $logFile))
    $process = Start-Process -FilePath $Setup -ArgumentList $arguments -Wait -PassThru -WindowStyle Hidden
    try {
        if ($process.ExitCode -ne 0) {
            if (Test-Path -LiteralPath $logFile) { Get-Content -LiteralPath $logFile -Tail 12 }
            throw "Published Setup exited with code $($process.ExitCode)."
        }
    }
    finally { $process.Dispose() }
}

function Assert-ManagerVersion([string]$ApplicationRoot, [string]$Expected) {
    $manager = Join-Path $ApplicationRoot 'tautweekly-manager.exe'
    $output = & $manager version
    if ($LASTEXITCODE -ne 0 -or $output -cne "TautWeekly Manager $Expected") {
        throw "Packaged Manager reports '$output' in place of release $Expected."
    }
    $versionLine = "Repository version: $Expected"
    if ($versionLine -cnotin [IO.File]::ReadAllLines((Join-Path $ApplicationRoot 'RELEASE-METADATA.txt'))) {
        throw "Published package metadata does not identify release $Expected."
    }
}

try {
    New-Item -ItemType Directory -Path $testRoot | Out-Null
    $installedRoot = Join-Path $testRoot 'installed'
    $installedData = Join-Path $testRoot 'installed-data'
    Install-TestRelease $previousSetup $installedRoot $installedData

    $portableArchiveRoot = Join-Path $testRoot 'portable'
    $portableData = Join-Path $testRoot 'portable-data'
    Expand-Archive -LiteralPath $previousPortable -DestinationPath $portableArchiveRoot
    $portableRoot = Join-Path $portableArchiveRoot 'TautWeekly-windows'
    $legacyManagerRoot = Join-Path $portableRoot '.manager-data'
    New-Item -ItemType Directory -Path $legacyManagerRoot | Out-Null
    $legacyState = '{"marker":"published-portable-upgrade"}'
    $utf8 = [Text.UTF8Encoding]::new($false)
    [IO.File]::WriteAllText((Join-Path $legacyManagerRoot 'access-state.json'), $legacyState, $utf8)

    $config = @'
{
  "CustomTextCardEnabled": true,
  "CustomTextCardTitle": "Synthetic notice",
  "CustomTextCardTitleGif": "tickets",
  "CustomTextCardBody": "  **Literal** <service> & \uD83D\uDD27\r\nSecond line\n",
  "PickOfTheWeek": {
    "Enabled": true,
    "ShowAutomatic": true,
    "Selection": {
      "RatingKey": "9007199254740993", "ServerId": "fixture-current", "SectionId": "10",
      "Type": "movie", "Guid": "plex://movie/pick-9007199254740993"
    },
    "Heading": "Fictional pick",
    "Review": "Keep this review.",
    "Stars": 4,
    "StackedBorderColor": "#72aef7",
    "StackedBorderOpacity": 34
  }
}
'@
    foreach ($scenario in @(
        @{ Name = 'installed'; Root = $installedRoot; Data = $installedData },
        @{ Name = 'portable'; Root = $portableRoot; Data = $portableData }
    )) {
        Assert-ManagerVersion $scenario.Root $PreviousVersion
        $configPath = Join-Path $scenario.Root 'config.json'
        [IO.File]::WriteAllText($configPath, $config, $utf8)
        $before = (Get-FileHash -LiteralPath $configPath -Algorithm SHA256).Hash
        Install-TestRelease $currentSetup $scenario.Root $scenario.Data
        Assert-ManagerVersion $scenario.Root $Version
        if ((Get-FileHash -LiteralPath $configPath -Algorithm SHA256).Hash -cne $before) {
            throw "Published $($scenario.Name) upgrade changed the legacy announcement or pick settings."
        }
        Write-Host "[PASS] Published Windows $($scenario.Name) upgrade from $PreviousVersion to $Version retained config bytes."
    }
    if ((Get-Content -LiteralPath (Join-Path $portableData 'access-state.json') -Raw) -cne $legacyState -or
        (Test-Path -LiteralPath $legacyManagerRoot)) {
        throw 'Published portable migration did not relocate private Manager state.'
    }
}
finally {
    $env:LOCALAPPDATA = $originalLocalAppData
    if (Test-Path -LiteralPath $testRoot) {
        $resolved = (Resolve-Path -LiteralPath $testRoot).Path
        if ($resolved.StartsWith($tempParent, [StringComparison]::OrdinalIgnoreCase) -and
            (Split-Path -Leaf $resolved).StartsWith('tautweekly-installer-test-published-', [StringComparison]::Ordinal)) {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
