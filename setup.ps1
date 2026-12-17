#requires -Version 7.2
param([switch]$Delegate,[switch]$AddToPath,[switch]$SkipInstall)
$ErrorActionPreference='Stop'
Push-Location $PSScriptRoot
try {
 if (-not [Environment]::Is64BitOperatingSystem -or -not $IsWindows) {throw 'Windows 11 x64 required.'}
 foreach($cmd in 'git','node','npm.cmd'){Get-Command $cmd -ErrorAction Stop | Out-Null}
 if(!(Test-Path "$env:ProgramFiles\Git\cmd\git.exe")){throw 'Install Git for Windows to Program Files\Git.'}
 if(-not $SkipInstall){
  npm.cmd ci --ignore-scripts --no-fund --no-audit
  if ($LASTEXITCODE){throw 'npm ci failed'}
 }
 $node=Join-Path $PSScriptRoot 'node_modules/node-win-x64/bin/node.exe'
 & $node --input-type=module -e "import {getPlatformSupport} from '@microsoft/mxc-sdk/v1';if(!getPlatformSupport().availableMethods.includes('processcontainer'))throw Error('This PC lacks native MXC ProcessContainer support')"
 if ($LASTEXITCODE){throw 'MXC unavailable, no unsafe fallback'}
 & $node tests/suite.mjs
 if ($LASTEXITCODE){throw 'Harness checks failed. Resolve the failures before enabling the harness.'}
 & $node tests/reviewer.mjs
 if ($LASTEXITCODE){throw 'Approval checks failed.'}
 & $node tests/goal.mjs
 if ($LASTEXITCODE){throw 'Goal lifecycle checks failed.'}
 & $node tests/native.mjs
 if ($LASTEXITCODE){throw 'Trusted worker review checks failed.'}
 if($Delegate){ & "$PSScriptRoot\install-delegate.ps1" }
 if($AddToPath){
  $old=[Environment]::GetEnvironmentVariable('Path','User')
  $items=@($PSScriptRoot)+@($old -split ';'|Where-Object {$_ -and $_.TrimEnd('\') -ne $PSScriptRoot})
  [Environment]::SetEnvironmentVariable('Path',($items -join ';'),'User')
  $env:Path="$PSScriptRoot;$env:Path"
 }
 $others=Get-Command pi -All -ErrorAction SilentlyContinue | Where-Object {$_.Source -and (Split-Path $_.Source -Parent) -ne $PSScriptRoot}
 if($others){Write-Warning "Other Pi launchers found: $($others.Source -join ', '). Check Get-Command pi -All and remove redundant global packages."}
 Write-Host "Ready. From a project directory run & '$PSScriptRoot\pi.cmd'"
} finally {Pop-Location}
