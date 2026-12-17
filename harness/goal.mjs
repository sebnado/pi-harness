// Parent only. Use Pi's settlement boundary, never a timer or a synthetic user reply.
const key = "harness-goal";
const tool = "goal_update";
const guidance =
  "Work toward the goal until every requirement is verified. Resolve routine choices yourself. Continue independent work while agents run. If only agents remain, end this turn and await automatic notification. Handle agent questions yourself where authorized. Do not ask whether to continue. Respect approvals, scope, and user corrections. When achieved call goal_update with completed and concrete evidence, then summarize. Use blocked only for a genuine external dependency or required decision after safe alternatives are exhausted. Never treat a plan, handoff, or partial result as success.";

export default function install(pi) {
  let goal,
    ui,
    startup,
    persistent = false,
    waitingFor = [],
    reviewBlock,
    continuation = false;
  const active = () => goal?.state === "active";
  const pending = () => {
    const request = { jobs: [] };
    pi.events.emit("pi-delegate:pending", request);
    return request.jobs;
  };
  function render() {
    ui?.setStatus(
      "goal",
      goal
        ? "Goal · " +
            (waitingFor.length
              ? "waiting for " + waitingFor.length + " agent(s)"
              : goal.state) +
            " · " +
            goal.objective.split("\n")[0].slice(0, 64)
        : undefined,
    );
  }
  function enable() {
    const names = pi.getActiveTools();
    if (active() !== names.includes(tool))
      pi.setActiveTools(
        active() ? [...names, tool] : names.filter((n) => n !== tool),
      );
  }
  function save(next) {
    waitingFor = [];
    reviewBlock = undefined;
    continuation = false;
    goal = next;
    pi.appendEntry(key, goal ?? null);
    render();
    enable();
  }
  function pause(reason) {
    if (!active()) return;
    save({ ...goal, state: "paused", reason });
    ui?.notify("Goal paused. " + reason + " Use /goal resume.", "warning");
  }
  const instruction = () =>
    "Active user goal\n" + goal.objective + "\n" + guidance;
  function start(ctx) {
    if (!active() || !ctx.isIdle() || ctx.hasPendingMessages()) return;
    pi.sendMessage(
      { customType: key, content: "Goal\n" + goal.objective, display: true },
      { triggerTurn: true, deliverAs: "followUp" },
    );
  }
  pi.events.on("harness:goal-state", (request) => {
    request.paused = goal?.state === "paused";
    if (active()) request.objective = goal.objective;
  });
  pi.events.on("harness:review-stopped", ({ reason }) => {
    if (active()) reviewBlock = reason;
  });
  function restore(event, ctx) {
    clearImmediate(startup);
    persistent = ["tui", "rpc"].includes(ctx.mode);
    goal = undefined;
    waitingFor = [];
    reviewBlock = undefined;
    continuation = false;
    ui = ctx.ui;
    if (!persistent) return;
    const entry = ctx.sessionManager
      .getBranch()
      .findLast((e) => e.type === "custom" && e.customType === key);
    goal = entry?.data ?? undefined;
    enable();
    render();
    if (
      active() &&
      (event.type === "session_tree" || event.reason === "fork")
    ) {
      pause("Switched to a different branch.");
    } else if (active())
      startup = setImmediate(() => {
        waitingFor = pending();
        render();
        if (!waitingFor.length) start(ctx);
      });
  }
  pi.on("session_start", restore);
  pi.on("session_tree", restore);
  pi.on("session_shutdown", () => {
    clearImmediate(startup);
    goal = undefined;
    ui?.setStatus("goal", undefined);
    ui = undefined;
  });
  pi.registerCommand("goal", {
    description:
      "Set or view an ongoing objective. /goal [objective | pause | resume | clear]",
    handler: async (args, ctx) => {
      if (!persistent)
        throw Error("Use /goal in interactive Pi or persistent RPC.");
      const value = args.trim();
      if (!value || value === "status") {
        ctx.ui.notify(
          goal
            ? [
                goal.state.toUpperCase(),
                goal.objective,
                goal.reason,
                ...pending().map((id) => "Pending worker " + id),
              ]
                .filter(Boolean)
                .join("\n")
            : "No goal. Use /goal <objective>.",
          "info",
        );
        return;
      }
      clearImmediate(startup);
      if (value === "pause" || value === "clear") {
        const running = active() && !ctx.isIdle();
        if (value === "clear") {
          save(undefined);
          ctx.ui.notify("Goal cleared. Workers are independent.", "info");
          pi.events.emit("pi-delegate:release", {});
        } else if (active()) pause("Paused by user.");
        else ctx.ui.notify("No active goal.", "info");
        if (running) ctx.abort();
        return;
      }
      if (value === "resume" && !goal) {
        ctx.ui.notify("No saved goal.", "warning");
        return;
      }
      if (!ctx.isIdle()) {
        ctx.ui.notify(
          "Pause the current run before replacing or resuming its goal.",
          "warning",
        );
        return;
      }
      if (value === "resume" && active()) {
        ctx.ui.notify("Goal is already active.", "info");
        return;
      }
      save({
        objective: value === "resume" ? goal.objective : value,
        state: "active",
      });
      // On resume the next request must also see any results held while paused.
      const request = { delivered: false };
      pi.events.emit("pi-delegate:release", request);
      if (request.delivered) return;
      if (value === "resume") waitingFor = pending();
      render();
      if (!waitingFor.length) start(ctx);
    },
  });
  pi.registerTool({
    name: tool,
    label: "Goal",
    defaultActive: false,
    executionMode: "sequential",
    description:
      "Finish the active goal with verification evidence, or report a concrete blocker requiring human input. Continue ordinary work without calling this tool.",
    parameters: {
      type: "object",
      properties: {
        state: { type: "string", enum: ["completed", "blocked"] },
        reason: { type: "string", minLength: 1 },
      },
      required: ["state", "reason"],
      additionalProperties: false,
    },
    async execute(_id, { state, reason }) {
      if (!active()) throw Error("No active goal.");
      if (!reason.trim()) throw Error("Supply specific evidence or a blocker.");
      if (pending().length)
        throw Error(
          "Agents are still working. End the turn for automatic notification.",
        );
      save({ ...goal, state, reason: reason.trim() });
      return {
        content: [
          { type: "text", text: "Goal " + state + ". Summarize for the user." },
        ],
        details: { state },
      };
    },
  });
  pi.on("before_agent_start", (e) => {
    clearImmediate(startup);
    const trusted = ["1", "yolo"].includes(
      process.env.PI_HARNESS_TRUSTED_WORKERS,
    );
    if (!active() && !trusted) return;
    waitingFor = [];
    continuation = false;
    reviewBlock = undefined;
    render();
    const scope = trusted
      ? "New local Pi Delegate jobs use native tools with full user filesystem and network access. Check the returned access mode. Workers start in separate worktrees. Pass absolute paths to ignored or uncommitted inputs. Existing jobs retain their original permissions."
      : "";
    return {
      systemPrompt: [e.systemPrompt, scope, active() && instruction()]
        .filter(Boolean)
        .join("\n"),
    };
  });
  pi.on("tool_execution_end", (e) => {
    if (active() && !e.isError && e.toolName !== tool) continuation = false;
  });
  pi.on("agent_before_settle", (e) => {
    if (!active()) return;
    if (e.outcome !== "completed") {
      pause(e.outcome === "aborted" ? "Run interrupted." : "Provider error.");
      return;
    }
    if (e.continue || e.context.pendingMessages.length) return;
    waitingFor = pending();
    if (waitingFor.length) {
      render();
      return;
    }
    if (reviewBlock) {
      pause(reviewBlock);
      return;
    }
    if (continuation) {
      pause(
        "The agent yielded without taking the next step or reporting a decision.",
      );
      return;
    }
    continuation = true;
    return {
      entries: [
        ...e.entries,
        {
          type: "custom_message",
          customType: key,
          display: false,
          content:
            "Continue the active goal. Take the next concrete step or call goal_update with verified completion evidence or a genuine blocker.\n" +
            goal.objective,
        },
      ],
      continue: true,
    };
  });
  pi.on("agent_settled", (e) => {
    if (e.aborted) pause("Run interrupted.");
  });
}
