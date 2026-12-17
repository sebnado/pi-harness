import { workspace } from "./runtime.mjs";
import { Approvals, ReviewError } from "./approvals.mjs";

const native = new Set([
  "bash",
  "powershell",
  "read",
  "edit",
  "write",
  "grep",
  "find",
  "ls",
]);
export function install(pi, worker = false, predict) {
  let task = "",
    pending = false,
    queue = Promise.resolve();
  const sessions = new Map();
  function project(cwd) {
    if (!sessions.has(cwd)) {
      const r = workspace(cwd);
      sessions.set(cwd, new Approvals(r, worker, predict, true));
    }
    return sessions.get(cwd);
  }
  if (!worker) {
    for (const [name, handler] of [
      [
        "reviewer",
        (a, v) => ({
          mode: a.mode(v && v !== "status" ? v : undefined),
          recent: a.records(a.log).slice(-5),
        }),
      ],
      ["approvals", (a) => a.list()],
      [
        "forget-approval",
        (a, v) => {
          a.forget(v);
          return "Cleared approval memory.";
        },
      ],
    ])
      pi.registerCommand(name, {
        description: "Trusted tool reviews · " + name,
        handler: async (args, ctx) => {
          ctx.ui.notify(
            JSON.stringify(handler(project(ctx.cwd), args.trim()), null, 2),
            "info",
          );
        },
      });
  }
  function restore(_, ctx) {
    const user = ctx.sessionManager
      ?.getBranch?.()
      .findLast((e) => e.message?.role === "user")?.message.content;
    task =
      typeof user === "string"
        ? user
        : (user || [])
            .filter((p) => p.type === "text")
            .map((p) => p.text)
            .join("\n");
    pending = false;
    if (!worker && ctx.mode === "tui")
      ctx.ui.setStatus("harness", "Trusted · local review");
  }
  pi.on("session_start", restore);
  pi.on("session_tree", restore);
  pi.on("before_agent_start", (e) => {
    if (e.messageType === "user") task = e.prompt;
    return {
      systemPrompt:
        e.systemPrompt +
        "\nNative file and shell actions are reviewed. Do not work around blocks or denied approvals. Use simple commands. If a worker action needs approval, leave it for the supervisor to review and perform through its own tools.",
    };
  });
  async function check(e, ctx) {
    const { toolName: name, input } = e;
    if (worker && pending)
      return {
        block: true,
        reason: "Approval already requested. End this turn.",
      };
    const block = (reason) => {
      if (!worker) pi.events.emit("harness:review-stopped", { reason });
      if (worker && !pending) {
        pending = true;
        ctx.ui.notify("PI_HARNESS_REVIEW " + name + " — " + reason, "warning");
      }
      return {
        block: true,
        reason:
          reason +
          " This action did not run. Continue independent work and respect this decision.",
      };
    };

    try {
      const goal = {};
      pi.events.emit("harness:goal-state", goal);
      await project(ctx.cwd).check({
        native: { tool: name, input },
        task: [goal.objective, task].filter(Boolean).join("\n"),
        ctx,
        signal: ctx.signal,
      });
    } catch (err) {
      const msg =
        err instanceof ReviewError
          ? err.message
          : ctx.signal?.aborted
            ? "Review interrupted"
            : "Native tool review failed";
      return block(msg);
    }
  }
  pi.on("tool_call", (e, ctx) => {
    if (!native.has(e.toolName)) return;
    // Serialize concurrent dialogs, never infer approval from a missing UI.
    const run = queue.then(() => check(e, ctx));
    queue = run.catch(() => {});
    return run.catch(() => ({
      block: true,
      reason: "Native tool review failed",
    }));
  });
}
