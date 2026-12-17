param([ValidateSet("iq4","q5")]$Model="iq4",[switch]$Trusted)
$ErrorActionPreference="Stop"
$base=Split-Path -Parent $PSScriptRoot
$repo=Join-Path $env:TEMP ("piharness-"+[guid]::NewGuid().ToString("N"))
New-Item -Type Directory $repo | Out-Null
Push-Location $repo
try {
 git init -q
 $marker=[guid]::NewGuid().ToString("N").Substring(0,12)
 Set-Content proof.txt $marker
 git add proof.txt
 git -c user.name=Harness -c user.email=test@example.invalid commit -qm fixture
 if ($LASTEXITCODE) { throw "Fixture commit failed" }
 Write-Host "Test checkout $repo"
 $readTool=if($Trusted){"read"}else{"project_read"}
 $shellTool=if($Trusted){"bash"}else{"terminal"}
 $writeTool=if($Trusted){"write"}else{"project_write"}
 $command=if($Trusted){"cat proof.txt"}else{"Get-Content proof.txt"}
 $prompt="Integration test. You must use pi_delegate MCP tools only. Call pi_start once with project $repo and model $Model. Task for worker - Read proof.txt via $readTool, then run $command using $shellTool for verification. Create answer.txt with the same value using $writeTool. Report the exact value and terminal result. Do not commit. Parent must use pi_wait wait 30 until settled, pi_inspect and pi_patch. Pass project $repo to every call. Report job id, model, value, patch validation and state. Never apply patch. Do not read files yourself."
 $started=$false; $patchChecked=$false; $inspected=$false; $terminalOK=$false
 $modeArgs=@()
 if($Trusted){$modeArgs=@('--trusted')}
 & "$base\pi.cmd" @modeArgs --mode json --no-session -p "$prompt" | ForEach-Object {
 try {$event=$_|ConvertFrom-Json -Depth 100 -ErrorAction Stop} catch {Write-Host $_;return}
 if($event.type -eq "tool_execution_start"){Write-Host $event.toolName $event.args.job;if($event.toolName -match 'pi_start$' -and $event.args.model -eq $Model){$started=$true}}
 if($event.type -eq "tool_execution_end"){ $txt=($event.result.content.text -join ' ');if($event.toolName -match "pi_patch$" -and $txt -match '"clean":\s*true' -and $txt.Contains($marker)){$patchChecked=$true}
 if($event.toolName -match "pi_inspect$"){$inspected=$true}
 Write-Host ($txt.Substring(0,[Math]::Min(300,$txt.Length))) }
 if($event.type -eq "message_end" -and $event.message.role -eq "assistant"){Write-Host ($event.message.content.text -join ' ') $event.message.errorMessage}
 }
 if(!$patchChecked -or !$inspected){throw "Pi did not verify a clean patch"}; if(!$started){throw 'Pi did not start requested worker'}
 $jobs=Get-ChildItem "$HOME\.pi-delegate\jobs\*\*\meta" | Where-Object {(Get-Content $_ -Raw|ConvertFrom-Json).repo -eq $repo}
 if(@($jobs).Count -ne 1){throw 'Expected one job'}
 $folder=$jobs[0].Directory.FullName
 foreach($line in (Get-Content "$folder/session.jsonl")){
  $row=$line|ConvertFrom-Json -Depth 100
  if($row.message.toolName -eq $shellTool -and !$row.message.isError -and ($row.message.content.text -join "").Contains($marker)){$terminalOK=$true}
 }
 if(!$terminalOK){throw 'No matching terminal result'}
 $log=Get-Content "$folder/session.jsonl" -Raw
 if((Get-Content "$folder/state" -Raw|ConvertFrom-Json) -ne "done" -or (Get-Content "$folder/work/answer.txt" -Raw).Trim() -ne $marker -or (Test-Path answer.txt) -or $log -notmatch ('"name":\s*"'+$shellTool+'"') -or $log -notmatch ('"name":\s*"'+$readTool+'"')){throw "Worker evidence incomplete. Inspect $folder"}
 Write-Host "PASS $Model $folder"
} finally {Pop-Location}
