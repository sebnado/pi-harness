#requires -Version 7.2
param([switch]$CheckOnly)
$ErrorActionPreference='Stop'
# Review this revision before changing the installer run on users' machines.
$revision='b3a0bc1d7c191c466b787f796f547a0cca354c70'
$root=[IO.Path]::GetFullPath($PSScriptRoot)
$work=(New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ("pi-delegate-setup-"+[guid]::NewGuid().ToString("N")))).FullName
function Invoke-BridgeGit {
    & git -C $work -c core.autocrlf=false @args
    if ($LASTEXITCODE) { throw 'Unable to prepare the pinned Pi Delegate client.' }
}
try {
    Invoke-BridgeGit init --quiet
    Invoke-BridgeGit fetch --quiet --depth=1 --no-tags https://github.com/sebnado/pi-delegate.git $revision
    if ((Invoke-BridgeGit rev-parse FETCH_HEAD) -ne $revision) { throw 'Unexpected Pi Delegate revision.' }
    Invoke-BridgeGit checkout --quiet --detach $revision
    $installer=Join-Path $work 'setup_local.py'
    if (!$CheckOnly) {
        $dst=Join-Path $HOME '.pi-delegate'
        if (Test-Path "$dst/local_agent.py") {
            Copy-Item "$dst/local_agent.py" "$dst/local_agent.$([DateTime]::UtcNow.Ticks).bak"
        }
        & py -3 $installer --harness $root --clients pi
        if ($LASTEXITCODE) { throw 'Bridge setup failed.' }
    }
    & py -3 $installer --harness $root --check
    if ($LASTEXITCODE) { throw 'Bridge connectivity check failed.' }
    & "$root\pi.cmd" mcp list
    if ($LASTEXITCODE) { throw 'MCP listing failed.' }
} finally {
    $temp=Get-Item -LiteralPath $work -Force
    if (!$temp.LinkType -and $temp.FullName -eq $work -and $temp.Name -like 'pi-delegate-setup-*' -and
        $temp.Parent.FullName -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())) {
        Remove-Item -LiteralPath $temp.FullName -Force -Recurse
    }
}
