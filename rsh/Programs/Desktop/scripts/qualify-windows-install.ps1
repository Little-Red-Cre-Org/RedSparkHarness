param(
  [Parameter(Mandatory = $true)][string]$PreviousInstaller,
  [Parameter(Mandatory = $true)][string]$CandidateInstaller,
  [Parameter(Mandatory = $true)][string]$RepositoryRoot,
  [Parameter(Mandatory = $true)][string]$EvidenceRoot
)

$ErrorActionPreference = 'Stop'

function Install-Desktop([string]$Installer, [string]$InstallLocation) {
  $process = Start-Process -FilePath $Installer -ArgumentList '/S', "/D=$InstallLocation" -Wait -PassThru
  if ($process.ExitCode -ne 0) {
    throw "Installer failed with exit code $($process.ExitCode): $Installer"
  }
  $executable = Join-Path $InstallLocation 'RedSpark Harness.exe'
  $deadline = [DateTime]::UtcNow.AddSeconds(120)
  while ([DateTime]::UtcNow -lt $deadline) {
    if (Test-Path -LiteralPath $executable -PathType Leaf) { return $executable }
    Start-Sleep -Seconds 1
  }
  throw "Installer did not create $executable"
}

function Get-PackagedVersion([string]$InstallLocation) {
  $node = Join-Path $InstallLocation 'resources\runtime\node\node.exe'
  $cli = Join-Path $InstallLocation 'resources\dsh\node_modules\@redspark\rsh\lib\bin.js'
  if (-not (Test-Path -LiteralPath $node) -or -not (Test-Path -LiteralPath $cli)) {
    throw "Packaged Node or dsh CLI is missing from $InstallLocation"
  }
  $version = & $node $cli --version
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($version)) {
    throw "Packaged dsh --version failed in $InstallLocation"
  }
  return $version.Trim()
}

function Write-SessionFixture([string]$Root) {
  $sessions = Join-Path $Root 'sessions\qualification'
  New-Item -ItemType Directory -Path $sessions -Force | Out-Null
  $session = Join-Path $sessions 'session.jsonl.zstd'
  [IO.File]::WriteAllBytes($session, [Text.Encoding]::UTF8.GetBytes('released-session-fixture'))
  return $session
}

New-Item -ItemType Directory -Path $EvidenceRoot -Force | Out-Null
$rshHome = Join-Path $EvidenceRoot 'rsh-home'
$installLocation = 'C:\RSHDesktopSmoke'
$env:RSH_HOME = $rshHome
$session = Write-SessionFixture $rshHome
$beforeHash = (Get-FileHash -LiteralPath $session -Algorithm SHA256).Hash
$integrity = Join-Path $RepositoryRoot 'rsh\Programs\Desktop\scripts\session-tree-integrity.mjs'
$snapshot = Join-Path $EvidenceRoot 'sessions-before.json'

Install-Desktop $PreviousInstaller $installLocation
$previousVersion = Get-PackagedVersion $installLocation
& node $integrity snapshot (Join-Path $rshHome 'sessions') $snapshot
if ($LASTEXITCODE -ne 0) { throw 'Session snapshot failed after previous installation.' }

Install-Desktop $CandidateInstaller $installLocation
$candidateVersion = Get-PackagedVersion $installLocation
& node $integrity verify (Join-Path $rshHome 'sessions') $snapshot | Tee-Object -FilePath (Join-Path $EvidenceRoot 'session-verify.json')
if ($LASTEXITCODE -ne 0) { throw 'Session tree changed across the installer upgrade.' }

$node = Join-Path $installLocation 'resources\runtime\node\node.exe'
$cli = Join-Path $installLocation 'resources\dsh\node_modules\@redspark\rsh\lib\bin.js'
& $node $cli --profile native-headless --dump-config *> (Join-Path $EvidenceRoot 'packed-profile.txt')
if ($LASTEXITCODE -ne 0) { throw 'Packaged native-headless profile failed to resolve.' }

$afterHash = (Get-FileHash -LiteralPath $session -Algorithm SHA256).Hash
if ($afterHash -ne $beforeHash) { throw 'Session fixture hash changed across the installer upgrade.' }

$result = [ordered]@{
  previousVersion = $previousVersion
  candidateVersion = $candidateVersion
  installLocation = $installLocation
  sessionSha256 = $afterHash
  sessionPreserved = $true
  packedProfileResolved = $true
}
$result | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $EvidenceRoot 'windows-install-result.json') -Encoding utf8
$result | ConvertTo-Json
