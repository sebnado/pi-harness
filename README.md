# Pi Harness for Windows

A Windows launcher and extensions for the [Pi coding agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent). The harness adds sandboxed execution, configurable approvals, project memory, undo, code intelligence, research tools and optional [Pi Delegate](https://github.com/sebnado/pi-delegate) workers.

**Clone only this repository.** Setup installs the official Pi npm package locally at the locked version. Use **-Delegate** to fetch and install the pinned bridge client automatically. Both clients use the same Pi runtime. No global Pi installation or manual bridge clone is required.

[Installation](#installation) · [Launch modes](#one-installation-three-launch-modes) · [Updates](#update-pi)

## One installation, three launch modes

Start from a project directory. PowerShell and Command Prompt use pi.cmd. Git Bash uses the extensionless pi script. Both call the same launcher, Node executable and Pi package. Windows workers use that package too. Put the mode flag first, before any other arguments.

| Command | Parent session | Delegated Q5 and IQ4 workers |
| --- | --- | --- |
| **pi** | Harness with MXC, project filesystem and shell networking off | MXC, shell networking off |
| **pi --network** | Harness with MXC and outbound shell networking on, project filesystem limits retained | MXC, shell networking off |
| **pi --trusted** | Native filesystem and network access with tool review | Native tools with review and escalation to parent |
| **pi --yolo** | Native user access without harness review or MXC | New local workers also bypass harness review and MXC |

For downloads or a project-local Python package, try **pi --network** first. For example, ask Pi to run **python -m pip install --target .\vendor packaging** using its terminal. Installation approvals still apply. The network setting allows outbound traffic for commands and their children, including possible uploads. Only use it with projects you trust. It does not give access to system install locations.

During a sandboxed session use **/sandbox** to check the mode, **/sandbox network** to enable shell networking after confirmation, or **/sandbox on** to stop active shell jobs and restore network isolation. The startup flag applies to the launched process. Starting a fresh **pi** restores defaults. Session read grants and offline approvals do not automatically approve package installs in network mode.

For user-wide installers, native Git Bash, or unrestricted paths, launch **pi --trusted** explicitly. This affects the entire parent process and new local workers it starts, including model-issued shell commands. Only use it with trusted projects and tasks. A worktree separates edits but provides no security boundary in this mode. It does not grant administrator rights. Exit the session and run **pi** when finished. Login, Pi settings, compaction preferences and the installed MCP registration use the same user profile in every mode.

## Installation

1. Use Windows 11 x64 with MXC ProcessContainer support, PowerShell 7.2+, Node 24 LTS with npm, Microsoft Edge and Git for Windows in its standard Program Files folder. For delegation install Python 3.11+ with the py launcher and arrange network access to your existing GPU gateway. For optional C/C++ intelligence install LLVM with clangd or Visual Studio 2022 with its LLVM component. Set PI_CLANGD to the full path of clangd.exe if installed elsewhere.
2. Open PowerShell 7.2 or newer and choose an empty installation directory outside your projects. For standalone use, omit **-Delegate**.

~~~powershell
$install = Join-Path $HOME 'PiHarness'
git clone https://github.com/sebnado/pi-harness.git $install
Set-Location $install
.\setup.ps1 -Delegate -AddToPath
~~~
The installer downloads dependencies, including private Node 24.24.0, and tests the sandbox, tools, checkpoints and Edge. With -Delegate it installs the local Python bridge in ~/.pi-delegate and registers the pi_delegate MCP server and notifier for Pi. On the first installation run **pi-gpu pair** privately on the configured GPU host. Paste its output only at the hidden setup prompt on the new PC. Existing paired clients reuse their connection. Do not copy client.json, auth.json or another machine's virtual environment. Delegation requires an existing GPU server. The installer fetches the revision specified in install-delegate.ps1 into a temporary directory and removes the checkout when finished. It does not deploy a model server.

Omit -Delegate for standalone use. Omit -AddToPath to leave PATH alone. If script execution is restricted, inspect the scripts and use your organization's approved method to run them. After moving an installation run setup again and reopen terminals. To enable delegation after a successful standalone install, use **.\setup.ps1 -Delegate -SkipInstall**. Stop active workers before upgrading. This updates the shared local worker installation used by other clients too. A previous local_agent.py is backed up. Existing conflicting MCP registrations, skills or notifier files can require manual reconciliation.

3. From a dedicated project folder run the launcher. The absolute path avoids conflicts with a globally installed Pi. Use a trusted Git repo root with a commit for delegation.

~~~powershell
Set-Location C:\Projects\MyProject
& "$install\pi.cmd"
~~~

In Pi, run **/login openrouter** (or choose another configured provider) and **/model**. Select a tool-capable model. Account details and model selection are per machine. Standard provider charges apply. Use **Get-Command pi.cmd -All** to confirm which launcher PATH selects. Running the upstream CLI directly bypasses this harness.

4. Verify the installation from its directory.

~~~powershell
Set-Location $install
.\pi.cmd --version
npm.cmd test
npm.cmd run test:live
.\pi.cmd mcp list
.\tests\delegate.ps1 -Model iq4
# Optional second model
.\tests\delegate.ps1 -Model q5
~~~

The offline suite uses disposable repositories and actual MXC processes. C++ tests skip if clangd is absent. The live suite also queries public indexes and reads a web page. The last three commands require the bridge. Delegation uses your configured parent model and GPU time, creates a random proof in a fresh temporary Git repo, and checks worker tool traces, the exact answer, patch verification, and the untouched parent. The temporary repository and saved job are retained for inspection. Clean up reviewed worktrees with Git before removing their test repos. No automatic merge.

## Persistent goals

In interactive Pi or persistent RPC, give Pi an objective with a checkable finish line. This works with or without Pi Delegate, in sandbox, network and trusted modes.

~~~text
/goal Fix the parser failures. Preserve the public API, run the parser suite and report the passing tests.
~~~

| Command | Behavior |
| --- | --- |
| /goal or /goal status | Show the current objective, state, evidence or blocker and pending agent count. |
| /goal <objective> | Start immediately or replace the idle goal in this session. |
| /goal pause | Pause the parent and hold worker notifications. Running workers keep their worktrees and continue. |
| /goal resume | Reactivate the saved objective and deliver held results. |
| /goal clear | Remove the goal and restore normal worker notifications. This does not cancel agents. |
| /agents | List agent IDs, models, states and repositories for this session without a model request. Requires Pi Delegate. |

When Pi would otherwise finish, it continues an unfinished goal automatically. While tracked agents run, Pi can do independent work. Once it yields, worker events wake it. The model must call goal_update with evidence to complete a goal or explain a genuine blocker. Evidence is model-assessed. Specify exact tests or acceptance criteria. Approvals and sandbox restrictions still apply. Use /goal resume after resolving a blocker.

Active goals persist on the saved session branch and can restart automatically when you reopen that session. Use /goal pause before closing if you want to keep it stopped. Escape during a run, provider errors, switching to a fork or tree branch with an active goal, and three consecutive runs without successful tool use or a goal decision pause automatic continuation. There is no fixed runtime or spending cap. Normal model charges apply. Print and one-shot JSON modes do not support goals.

## Background workers

**Worker permissions are fixed when a job is created.** In a new **pi --trusted** session, start a new agent to work with Git-ignored files, external tools or downloads. Pass the absolute path to the original input directory. Each worker still starts in a separate checkout, so a relative path like ref/ does not include the parent's ignored files. Keep edits in the worker's worktree for patch review. Direct external changes are outside the patch and undo system.

Check the access field in the dispatch result. A trusted job has reviewed native read, write, edit and bash tools. A yolo job uses native tools without harness review. A sandbox job uses MXC with shell networking disabled. Existing and legacy sandbox jobs stay sandboxed even when resumed from trusted Pi. To steer or resume a trusted job, start Pi with --trusted again. Queued workers keep their original mode even if another session advances the queue. Closing Pi does not revoke permissions of already dispatched jobs. Cancel unwanted jobs explicitly.

Pi calls spawn_agent through the MCP bridge, so a nested mcp__pi_delegate__pi_start in the execution log is expected. Bridge health checks still use pi_health directly.

Interactive Pi exposes spawn_agent, send_message, list_agents, inspect_agent, agent_patch and cancel_agent. The current project is supplied automatically. Use send_message with the job ID and mode resume to continue an existing agent. The Pi tools route through the existing MCP permissions and sandbox. Each worker still uses its own process, context and worktree based on committed HEAD. The GPU queue runs one job at a time. Other MCP clients retain their original tools.

Leave interactive Pi or its RPC process open. After dispatch, Pi can work on something else or end its turn. The notifier watches local worker state changes through filesystem events. Waiting costs no parent model requests. A completion, failure, cancellation or request for input triggers a follow-up with a short summary once the parent is idle. Queued workers have no notification timeout.

If you close Pi, use **pi --resume** from the same project and select the original session. Use **pi --trusted --resume** if you need the same trusted mode. Pi checks for missed results when reopening that branch. A worker interrupted by shutdown may need to be restarted. One-shot print and JSON processes cannot wake after exit.

Run these checks from the installation directory with a configured parent model. Both use provider tokens.

~~~powershell
.\node_modules\node-win-x64\bin\node.exe tests/notifications.mjs
.\node_modules\node-win-x64\bin\node.exe tests/notify-live.mjs --trusted
~~~

The first check simulates a two-hour-old queue entry and verifies a proof word after automatic wakeup. The second exercises /goal, spawn_agent, a terminal notification and goal completion with a disposable Q5 job. The trusted check requires the worker to read a Git-ignored file by absolute path and retrieve a second random value from a loopback HTTP server. It verifies both tool results in the worker transcript. If still queued after 23 seconds, the test cancels only that fixture to verify cancellation delivery. Check the final state for which path ran. The trusted check requires a completed job to pass. Omit **--trusted** or replace it with **--network** to exercise a sandboxed worker. The separate delegate.ps1 tests use one-shot mode and explicitly wait to verify worker execution and patches.

## Everyday use

- Pi uses the current directory as its workspace. Launch from the repo root. Drive roots, the home directory and the harness installation are unsuitable workspaces. The launcher disables project-local resource approval, auto-discovered extensions and built-in command/file tools. It explicitly loads this extension, MCP and the installed delegate notifier. Use trusted global Pi configuration. Management commands such as **pi.cmd mcp list** use upstream Pi.
- Ask for a plan or inspect **/tasks**. **/notes** searches persistent project notes. The model can save, search or delete notes with project_memory. Plans are per session. Notes are per absolute project path and the six most recent are included in prompts. Avoid sensitive content.
- **project_read**, **project_write**, **project_edit**, **project_ls**, **project_find** and **project_grep** run inside MXC. **project_code** provides JS/TS, Python and optional C/C++ diagnostics, symbols, references, definitions and types. Lines and columns start at 1. Large native projects need compile_commands.json and headers available in the sandbox. Language servers start per query.
- **terminal** defaults to Windows PowerShell. Use npm.cmd for npm. cmd supports native commands. Bash mode uses just-bash built-ins and pipelines with the project mounted at /. Native Git Bash cannot initialize under this MXC backend. Use PowerShell for Git, Node, Python and builds. **!** commands also use sandboxed PowerShell.
- Set background or interactive on terminal calls. Use **process_control** to list, poll, send input with a newline, send EOF or stop. These are session-bound processes with pipes, up to six jobs and a one-hour timeout. Closing Pi stops them. Output is limited to the last 32,000 characters with a local log capped around 16 MB. Full terminal emulation is unavailable.
- **/changes** shows Git status and tracked diffs. **/checkpoints** lists recorded changes. **/undo** restores the latest checkpoint after confirmation. **/undo ID** targets a specific one. The harness compares before/after snapshots of tracked and nonignored untracked files and refuses to overwrite subsequent changes. It leaves the Git index alone. Avoid simultaneous edits during an agent run, including while background commands are writing. The snapshot spans the whole operation, so it can include concurrent user edits. Restores are preflighted but multi-file writes are not atomic. Ignored, restricted, linked, large and excess files are outside undo coverage. Limits are 2 MB per file, 24 MB total, 10,000 files and 20 checkpoints. Workers rely on their detached worktrees and pi_patch.
- **web_search** queries MDN, Microsoft Learn, GitHub repositories, npm and Wikipedia by default. Configure **BRAVE_SEARCH_API_KEY** in the parent environment before launching for general web search through Brave. Queries leave the machine. **web_open** and **web_find** handle public HTTPS pages and text PDFs (first 60 pages, 6 MB). Cached results last 10 minutes. Use live=true to refresh. No private network, HTTP, literal IP or nonstandard port access.
- **browser_check** uses a fresh headless Edge profile and accepts a workspace HTML path or a public HTTPS URL. It supports click, fill, press and wait steps with Playwright selectors. Returns visible text, JS errors and a JPEG screenshot. Only same-origin GET resources are routed. It cannot sign into sites, submit forms over POST, access localhost servers or run arbitrary browser scripts supplied as tool parameters. For local apps build static output first.
- To delegate, ask Pi to send a specific task to IQ4 or Q5, wait, inspect and review pi_patch. Workers see committed HEAD in an isolated worktree, with read-only Git metadata. They have sandboxed file tools, code intelligence, terminal and report. They cannot grant themselves additional permissions, browse, or start other workers. pi_delegate requires the current absolute project path except for health.

## Trusted mode safety

**--trusted runs with your Windows permissions.** The harness reviews Pi's native Bash, PowerShell, read, edit, write, grep, find and ls tool requests. It cannot contain a process once launched. Third-party tools, manually entered shell commands, scripts, build hooks, package lifecycle scripts and child processes can have effects beyond the reviewed arguments. Use the default sandbox for untrusted projects. The --yolo flag explicitly skips these harness checks. Neither mode grants administrator rights.

**Trusted Pi defaults to /reviewer auto** for the parent and local workers. Explicit project settings take precedence. Use /reviewer to see the mode and recent decisions. Liquid decides on new native tool requests including ordinary commands and file reads or edits. Recognized system destruction, credential paths and harness control files have a local veto. Liquid receives task and operation keywords, scope and risk signals. It does not see raw commands, paths, source files or the contents of a proposed edit. Those summaries can miss intent and side effects.

- In trusted auto mode Liquid judges scope and danger together. **Allow** runs immediately unless you previously denied that exact action within 30 days. **Ask** prompts and **deny** blocks. Numeric scores never override the execution decision. Estimated danger above 25% prevents saving an automatic grant for later. Sensitive or oversized inputs, invalid responses and service failures require confirmation.
- **Model approvals carry over.** An eligible command automatically approved by Liquid can run again in the same project for 30 days without a prompt or a second model request. The record is separate from human votes. Reuse does not extend its expiry. The key includes the actor, working directory, shell, exact arguments, resolved paths, identifiable script contents and common build manifests. It does not track every dependency. A different worker worktree has a different key.
- Destructive, external, network, installation, security-related, dynamic and compound commands are excluded from reuse when recognized. File operations receive fresh decisions. Keep sensitive operations explicit. Choose **Approve and reuse** when offered to save a human grant, or **Approve once** for a single execution. Use **/approvals** to inspect history and **/forget-approval ID** or **/forget-approval all** to revoke it.
- **/reviewer shadow** shows the recommendation and requires confirmation. **/reviewer off** disables Liquid. Both modes bypass saved native grants and require manual confirmation. When trusted review needs a human decision, the worker stops, releases its GPU slot and wakes the parent with `needs_input`. The parent can steer it toward a safe alternative or perform the scoped action through its own reviewed tools and resume the saved worker session. If the action still needs human approval, that part of the task waits while independent work can continue.
- Run **npm.cmd test** for offline checks with temporary data. Run **node tests/native.mjs --live** to verify real Liquid approval and reuse in two fresh Pi processes. Run **node tests/notify-live.mjs --trusted** to test automatic review of Q5 reads and network calls. **node tests/notify-live.mjs --review** checks escalation using a disposable file. Live results depend on the models and incur provider charges.

## Liquid approvals and local learning

Restart Pi after updating. For a second machine follow setup above and log in to OpenRouter with Pi or provide OPENROUTER_API_KEY in the launcher environment. The reviewer uses the standard Pi OpenRouter login stored in ~/.pi/agent/auth.json or the environment variable. It sends requests only to OpenRouter's Decisions API. This can incur provider charges. No extra model runs on the GPU gateway.

Start with **/reviewer** to see the project mode and the five most recent reviews. The default in MXC mode is **/reviewer shadow**. The following grant rules apply to MXC sessions. When a terminal command needs confirmation, the dialog shows Liquid's recommendation, its probability for the selected answer, timing, the exact command and the count of prior human decisions. Normal commands inside the sandbox take the fast path. In MXC mode file edits and browser actions do not go through Liquid. Trusted mode additionally reviews native file operations as described above. This is a lightweight classifier without independent tool access.

- **Approve once** records positive feedback. The next matching request shows that history. **Deny** records negative feedback. Cancelling or a model recommendation adds no vote.
- **Approve this exact action for 30 days in this project** is offered only for narrow PowerShell operations. These include a single quoted literal read matching the granted path, or npm ci/install with both --offline and --ignore-scripts when the task requests installation. A remembered permission can run without another prompt. Even offline installs can replace dependencies. Deletes, pushes, compound commands and interactive shells cannot receive these grants.
- **/approvals** shows IDs, summarized action keywords, dates, vote counts and remembered grants. **/forget-approval ID** or **/forget-approval all** invalidates the corresponding history and permissions for future decisions. **/revoke-reads** also clears remembered external reads. Session grants from /grant-read are separate.
- **/reviewer auto** opts into limited automatic approval for those exact offline npm installs only. This requires two matching human approvals, no denial within 30 days, an explicit install request, no detected restrictive instruction, at least 95% model confidence and authorization, and at most 5% estimated danger. Everything else requiring confirmation still asks. Recognition of restrictive language uses English heuristics. The scores are model estimates. The initial synthetic benchmark does not establish safety on real projects.
- **/reviewer off** stops Liquid requests. To clear existing permissions too, run /forget-approval all and /revoke-reads. Missing credentials, sensitive inputs, invalid answers or a four-second timeout leave unapproved actions subject to manual confirmation. Sandboxed workers use the parent project's mode but cannot reuse grants, change the policy, widen their access or generate approval votes. Restart the bridge after updating and rerun setup with -Delegate to install the updated worker client.

Approval feedback stays local. The harness matches a hash of the exact command, shell, scope, flags and timeout under the workspace's private state directory. It never generalizes an approval to a command prefix. Liquid receives a fixed-vocabulary keyword summary of task and operation plus flags such as shell and requested scope. This limits disclosure but loses context. Full paths, raw prompts, command strings and prior votes are not sent by the reviewer. The primary Pi provider still receives normal conversation and tool context. The review and feedback logs in ~/.pi-harness are append-only. Votes and grants expire logically after 30 days. Forgetting invalidates entries without erasing historical logs.

Use **npm.cmd test** for offline tests including reviewer policy. To repeat the optional paid tests use **npm.cmd run test:reviewer** for 12 synthetic Decisions API calls and **.\node_modules\node-win-x64\bin\node.exe tests/reviewer-pi.mjs** for three fresh Pi sessions. The latter requires a working parent model and OpenRouter. It automatically approves only a generated temporary read, verifies reuse after two restarts and removes its test state.

## Security and recovery

In harness mode, MXC enforces filesystem and shell network restrictions. Ordinary project commands auto-run. A deterministic policy flags recognized destructive commands, installs and expanded reads for the approval system above. Detection is heuristic. Scripts can change any writable project files. An approval never disables MXC. No unsandboxed retry is performed. Use the explicit launch modes above when needed.

The terminal read_path option requests a one-time local read grant. To preapprove a specific external directory or file, use **/grant-read C:\SDK\Include**. **/grant-read** lists session grants and **/revoke-reads** clears future access. Existing processes keep their original scope. Workers cannot request grants. Approve only trusted directories. Git metadata and selected existing project control files are read-only. Top-level .env variants and selected credential paths are blocked. Other project secrets, including nested files, may be visible. Exclude them before use.

MXC covers execution tools and child processes. Pi itself, the bridge's Git operations, the model connection, research broker and headless browser are trusted host services. GUI initialization is enabled for Windows compatibility with clipboard and input injection disabled. Use trusted repos and global extensions. Review patches. Treat websites and model output as untrusted. Prompts and tool outputs may reach your model providers. This setup is not a VM for running malicious repositories.

Local logs, audit entries, plans, compressed snapshots and memory persist in **~/.pi-harness** under a hash of the workspace path. They can contain sensitive data. Remove only the chosen project's state while Pi is closed if you want to forget it. Pi sessions and worker jobs are independently stored in ~/.pi and ~/.pi-delegate. If a bridge update replaces local_agent.py, rerun setup with -Delegate before resuming delegation. For MXC startup failures, verify Windows compatibility and run tests from a normal PowerShell session outside any existing sandbox.

## Update Pi

Run **pi update** from PowerShell to update the single Pi package shared by the interactive harness and IQ4 and Q5 workers. The launcher saves the exact version in the local package files. Your harness code, settings, login, approval history and bridge configuration stay in place. **Avoid installing Pi globally with npm** because that creates a second launcher that can bypass the harness.

Finish delegated jobs and close Pi sessions first. In PowerShell 7, switch to the installation directory and run the following commands. Replace C:\Pi with your installation path if it differs. Using .\pi.cmd selects this installation even if another launcher is on PATH.

~~~powershell
Set-Location C:\Pi
.\pi.cmd update
.\pi.cmd --version
npm.cmd test
~~~

Once the tests pass, restart your clients. An upstream Pi update changes package.json and package-lock.json locally. Review and commit those changes to share the version with other installations.

| Command | What it updates |
| --- | --- |
| pi update | Shared Pi runtime |
| pi update --models | Model catalogs only |
| pi update --extensions | Installed Pi packages only |
| pi update --all | Pi runtime and installed Pi packages |

## Maintenance

**npm.cmd run test:network** tests a PyPI installation into a temporary folder. **.\tests\delegate.ps1 -Model q5 -Trusted** runs the live worker test with an unrestricted parent.

### Update the harness and optional bridge

Stop active sessions and workers. From your harness checkout, review any local edits, then run the following commands. Omit **-Delegate** if you do not use the bridge.

~~~powershell
git status --short
git pull --ff-only
.\setup.ps1 -Delegate
~~~

Existing connections reuse their saved pairing. Use **.\install-delegate.ps1 -CheckOnly** to check an existing bridge and its GPU routes without reinstalling it. Keep ~/.pi-delegate for its Python environment, connection and saved jobs, ~/.pi for login and settings, and ~/.pi-harness for project state. Never commit these directories. If Get-Command pi -All lists a global npm copy, confirm the harness works before removing the global package with **npm.cmd uninstall -g --ignore-scripts @earendil-works/pi-coding-agent**. Reopen terminals after PATH changes.
