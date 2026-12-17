import { workspace, hash } from "./runtime.mjs";
import { Approvals, ReviewError } from "./approvals.mjs";
import { policy } from "./native-policy.mjs";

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
      sessions.set(cwd, {
        root: r.root,
        approvals: new Approvals(r, worker, predict, true),
      });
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
            JSON.stringify(
              handler(project(ctx.cwd).approvals, args.trim()),
              null,
              2,
            ),
            "info",
          );
        },
      });
  }
  pi.on("session_start", (_, ctx) => {
    task = "";
    pending = false;
    if (!worker && ctx.mode === "tui")
      ctx.ui.setStatus("harness", "Trusted · reviewed");
  });
  pi.on("before_agent_start", (e) => {
    const goal = {};
    pi.events.emit("harness:goal-state", goal);
    if (e.messageType === "user" || goal.objective)
      task = [goal.objective, e.prompt].filter(Boolean).join("\n");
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
      if (worker && !pending) {
        pending = true;
        ctx.ui.notify("PI_HARNESS_REVIEW " + name + " — " + reason, "warning");
      }
      return {
        block: true,
        reason: reason + ". This action did not run. Continue independent work and respect this decision.",
      };
    };
    let risk = "";
    try {
      const { root, approvals } = project(ctx.cwd);
      const result = policy(root, name, input, task);
      if (result.decision === "block") {
        approvals.append(approvals.log, {
          actor: worker ? "worker" : "parent",
          kind: result.reason,
          outcome: "blocked",
        });
        return block("Blocked by trusted policy: " + result.reason);
      }
      const command = input.command ?? name + " " + input.path;
      risk = result.reason;
      const native = {
        ...result,
        fingerprint: hash(JSON.stringify([root, worker, name, input])),
      };
      if (!worker && ["edit", "write"].includes(name)) {
        const text = JSON.stringify(input.edits ?? input.content ?? "");
        native.preview =
          "Proposed change " +
          text.slice(0, 1200) +
          (text.length > 1200 ? " … (truncated)" : "");
      }
      await approvals.check({
        native,
        a: { command, shell: name, network: true },
        task,
        ctx,
        signal: ctx.signal,
      });
    } catch (err) {
      const msg = err instanceof ReviewError
        ? err.message
        : ctx.signal?.aborted
          ? "Review interrupted"
          : "Native tool review failed";
      return block(risk ? msg + " · " + risk : msg);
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
