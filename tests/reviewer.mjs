import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { Approvals } from "../harness/approvals.mjs";
import { install } from "../harness/trusted.mjs";
import { workspace } from "../harness/runtime.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-review-"));
const fixture = () => ({
  root: fs.mkdtempSync(path.join(tmp, "project-")),
  state: fs.mkdtempSync(path.join(tmp, "state-")),
});
const action = {
  native: { tool: "bash", input: { command: "python probe.py" } },
  task: "Investigate fixture",
  ctx: { hasUI: false },
};
const answer = (choice) => ({ choice, reason: "test reason" });
const dialog = (i) => ({
  hasUI: true,
  ui: { select: async (_, options) => options[i] },
});
test("Pi hook passes exact input, active goal and visible branch through follow-ups", async () => {
  const { root } = fixture(),
    handlers = {},
    seen = [];
  const ctx = {
    cwd: root,
    hasUI: false,
    sessionManager: {
      getBranch: () => [
        { message: { role: "user", content: "Inspect the project" } },
        {
          message: {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "private" },
              { type: "text", text: "Reading file" },
            ],
          },
        },
      ],
    },
  };
  try {
    install(
      {
        on: (name, fn) => (handlers[name] = fn),
        registerCommand() {},
        events: {
          emit(_, g) {
            g.objective = "Verify";
          },
        },
      },
      false,
      async (req) => {
        seen.push(req);
        return answer("allow");
      },
    );
    handlers.session_start({}, ctx);
    handlers.before_agent_start({
      messageType: "custom",
      prompt: "notification",
      systemPrompt: "",
    });
    const input = { command: "python - <<'PY'\nprint(1)\nPY" };
    assert.equal(
      await handlers.tool_call({ toolName: "bash", input }, ctx),
      undefined,
    );
    assert.deepEqual(seen[0].input, input);
    assert.equal(seen[0].task, "Verify\nInspect the project");
    assert.equal(seen[0].context.at(-1).text, "Reading file");
    assert(!JSON.stringify(seen).includes("private"));
  } finally {
    fs.rmSync(workspace(root).state, { recursive: true, force: true });
  }
});
test("repeat grants persist across sessions, are scoped, expire and can be forgotten", async () => {
  const r = fixture();
  const p = new Approvals(r, false, async () => answer("reuse"), true);
  await p.check(action);
  const q = new Approvals(r, false, async () => answer("ask"), true);
  assert.equal(await q.check(action), "remembered model");
  await assert.rejects(
    q.check({ ...action, task: "Read only" }),
    /Approval required/,
  );
  await assert.rejects(
    q.check({
      ...action,
      native: { ...action.native, input: { command: "python other.py" } },
    }),
    /Approval required/,
  );
  q.mode("shadow");
  await assert.rejects(q.check(action), /Approval required/);
  q.mode("auto");
  q.forget(q.list()[0].id);
  await assert.rejects(q.check(action), /Approval required/);
  await p.check(action);
  fs.appendFileSync(
    p.history,
    JSON.stringify({ at: 0, action: "clear" }) + "\n",
  );
  const rows = p
    .records(p.history)
    .map((row) => JSON.stringify({ ...row, at: 0 }));
  fs.writeFileSync(p.history, rows.join("\n") + "\n");
  await assert.rejects(q.check(action), /Approval required/);
});
test("ask, cancellation, explicit votes, model denial, manual mode and invalid responses", async () => {
  const r = fixture(),
    seen = [];
  let choice = "ask";
  const p = new Approvals(
    r,
    false,
    async (req) => {
      seen.push(req);
      return answer(choice);
    },
    true,
  );
  await assert.rejects(p.check({ ...action, ctx: dialog(-1) }), /cancelled/);
  assert.equal(p.list().length, 0);
  await p.check({ ...action, ctx: dialog(1) });
  await assert.rejects(p.check({ ...action, ctx: dialog(0) }), /User denied/);
  choice = "allow";
  await assert.rejects(p.check(action), /Previously denied/);
  assert.deepEqual(seen.at(-1).history, { approved: 1, denied: 1 });
  choice = "deny";
  await assert.rejects(p.check(action), /Reviewer denied/);
  choice = "invalid";
  await assert.rejects(p.check(action), /Invalid review/);
  p.mode("off");
  const count = seen.length;
  await assert.rejects(p.check(action), /Manual/);
  assert.equal(seen.length, count);
  for (const f of [p.history, p.log])
    assert(!fs.readFileSync(f, "utf8").includes("probe.py"));
});
test("bounded inspection handles file changes and refuses escapes", async () => {
  const r = fixture(),
    file = path.join(r.root, "probe.py");
  fs.writeFileSync(file, "print(42)");
  let target = "probe.py",
    inspected;
  const p = new Approvals(
    r,
    false,
    async (req) => {
      if (!req.inspection) return { choice: "inspect", path: target };
      inspected = req.inspection;
      return answer("reuse");
    },
    true,
  );
  await p.check(action);
  assert.equal(inspected.text, "print(42)");
  fs.writeFileSync(file, "print(43)");
  await p.check(action);
  assert.equal(inspected.text, "print(43)");
  target = "../outside";
  fs.writeFileSync(path.join(tmp, "outside"), "secret");
  await p.check(action);
  assert.equal(typeof inspected, "string");
});
test("MXC capabilities and worker escalation", async () => {
  const r = fixture(),
    ctx = dialog(-1);
  const p = new Approvals(r, false, async () => answer("allow"));
  p.mode("auto");
  assert.equal(await p.check({ a: { command: "pwd" }, ctx }), "MXC");
  await assert.rejects(
    p.check({ a: { command: "pwd" }, scope: "external", ctx }),
    /cancelled/,
  );
  const worker = new Approvals(r, true, async () => answer("ask"));
  await assert.rejects(
    worker.check({ ...action, ctx: dialog(1) }),
    /Approval required/,
  );
  await assert.rejects(
    worker.check({ ...action, scope: "external" }),
    /cannot expand/,
  );
});
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
