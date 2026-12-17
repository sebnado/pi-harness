# Pi harness design and implementation plan

1. **Session ownership.** Pi owns the conversation, tool dispatch, cancellation and durable session tree. The goal extension contributes the objective at turn boundaries. It yields to outstanding agents and resumes on their events. A branch change pauses inherited work.
2. **Execution scope.** The operator selects MXC, MXC with network, reviewed native execution, or explicit unrestricted execution at launch. MXC enforces filesystem and network capabilities. Native review is advisory enforcement at the tool boundary and cannot contain spawned processes.
3. **Review.** Give an independent model the proposed tool call, directories, task, recent visible conversation and previous exact decisions. Let it request one bounded project file inspection. It can allow, grant repeat use, ask or deny. Keep the review model tool-free and use the paired GPU gateway. The reviewer receives no hidden reasoning. Review failures surface as failures.
4. **Memory.** Persist project-local decisions, scoped by actor, request, execution mode and task. Reuse only explicit repeat grants. A new task, changed arguments, a denial, revocation or expiry forces fresh evaluation. Never record the full review payload in the approval log.
5. **Workers.** Dispatch durable jobs to isolated worktrees. Use the same reviewer for parent and worker. Park a worker on an unresolved decision, release the GPU slot and deliver the reason to the supervisor. Resume by sending a follow-up in the saved session. Only the interactive parent can accept a human decision.
6. **Verification.** Test tool routing, exact repeat grants, changed scope, invalid responses, cancellation, inspection limits, project isolation, worker suspension and goal resumption. Exercise the actual Pi RPC process and local gateway with disposable projects. Verify one launch and one completion wakeup on a real Q5 job.

## Ownership and recovery

The launcher selects the execution mode. Pi emits tool calls. The reviewer decides. The host validates the response and enforces capabilities. Pi Delegate owns queue order and worker lifecycle. The notifier reads persisted job state after a missed event. No model polling is needed. Session history is the recovery source for review context after restart.

The local reviewer shares the configured Pi Delegate gateway and its certificate pin. That machine receives the review context. An unreachable gateway leads to an interactive decision or a parked worker. Reopen Pi after a harness update to load all dependencies.
