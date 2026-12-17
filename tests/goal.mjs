// Real Pi RPC, local deterministic provider. No API credentials or GPU needed.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { EventEmitter, once } from "node:events";
import install from "../harness/goal.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { home, node } from "../harness/runtime.mjs";
// Simulate an hour-long worker. A pause, resume and settlement must not
// create extra provider requests while the worker is still pending.
{
  const handlers = {},
    commands = {},
    events = new EventEmitter();
  let dispatches = 0,
    enabled = [],
    update,
    saved,
    working = false;
  const ctx = {
    mode: "tui",
    ui: { setStatus() {}, notify() {} },
    isIdle: () => true,
    hasPendingMessages: () => false,
    sessionManager: { getBranch: () => [] },
  };
  events.on("pi-delegate:pending", (r) => {
    if (working) r.jobs = ["abcdef123456"];
  });
  install({
    events,
    on: (k, h) => (handlers[k] = h),
    registerCommand: (k, c) => (commands[k] = c),
    registerTool: (t) => (update = t),
    appendEntry: (_, state) => (saved = state),
    setActiveTools: (a) => (enabled = a),
    getActiveTools: () => enabled,
    sendMessage: () => dispatches++,
  });
  handlers.session_start({}, ctx);
  const goal = (s) => commands.goal.handler(s, ctx);
  await goal("verify worker");
  working = true;
  assert.equal(
    handlers.agent_before_settle({
      outcome: "completed",
      context: { pendingMessages: [] },
    }),
    undefined,
  );
  await assert.rejects(
    update.execute("id", { state: "completed", reason: "premature" }),
    /still working/,
  );
  await goal("pause");
  const gate = {};
  events.emit("harness:goal-state", gate);
  assert.equal(gate.paused, true);
  await goal("resume");
  assert.equal(saved.state, "active");
  assert.equal(dispatches, 1);
  handlers.agent_settled({ aborted: true });
  assert.equal(saved.state, "paused");
  working = false;
  await goal("resume");
  events.emit("harness:review-stopped", { reason: "User denied this action" });
  handlers.agent_before_settle({
    outcome: "completed",
    context: { pendingMessages: [] },
  });
  assert.equal(saved.state, "paused");
  assert.equal(saved.reason, "User denied this action");
  handlers.session_shutdown();
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-goal-"));
const requests = [];
const session = path.join(tmp, "fixture.jsonl");
const steps = [
  "partial",
  { state: "completed", reason: "fixture passed" },
  "finished",
  "no progress",
  "no progress",
  { state: "blocked", reason: "Missing user credential" },
  "blocked",
  "ordinary",
  { state: "completed", reason: "reopened goal verified" },
  "resumed",
];
const server = createServer(async (req, res) => {
  let buf = "";
  for await (const part of req) buf += part;
  const step = steps[requests.length];
  requests.push(JSON.parse(buf));
  if (!step) {
    res.writeHead(400);
    res.end("unexpected request");
    return;
  }
  const call = typeof step !== "string";
  const delta = call
    ? {
        tool_calls: [
          {
            index: 0,
            id: "fixture" + requests.length,
            type: "function",
            function: { name: "goal_update", arguments: JSON.stringify(step) },
          },
        ],
      }
    : { content: step };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const [data, finish_reason] of [
    [{ role: "assistant", ...delta }, null],
    [{}, call ? "tool_calls" : "stop"],
  ])
    res.write(
      "data: " +
        JSON.stringify({
          id: "test",
          object: "chat.completion.chunk",
          created: 1,
          model: "test",
          choices: [{ index: 0, delta: data, finish_reason }],
        }) +
        "\n\n",
    );
  res.end("data: [DONE]\n\n");
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
fs.writeFileSync(
  path.join(tmp, "models.json"),
  JSON.stringify({
    providers: {
      fixture: {
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
        apiKey: "test",
        models: [{ id: "test", contextWindow: 64000, maxTokens: 2048 }],
      },
    },
  }),
);
const launch = () =>
  spawn(
    node,
    [
      path.join(
        home,
        "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
      ),
      "--offline",
      "--session",
      session,
      "--no-mcp",
      "--no-skills",
      "--no-extensions",
      "--no-builtin-tools",
      "--mode",
      "rpc",
      "--model",
      "fixture/test",
      "-e",
      path.join(home, "harness/goal.mjs"),
    ],
    {
      cwd: tmp,
      env: { ...process.env, PI_CODING_AGENT_DIR: tmp },
      windowsHide: true,
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
let p = launch();
const limit = setTimeout(() => p.kill(), 25000);
const prompt = (message) =>
  p.stdin.write(JSON.stringify({ type: "prompt", message }) + "\n");
let settled = 0;
try {
  prompt("/goal verify the fixture");
  for await (const line of createInterface({ input: p.stdout })) {
    const e = JSON.parse(line);
    if (
      e.type === "extension_error" ||
      (e.type === "response" && !e.success) ||
      e.isError
    )
      throw Error(line.slice(0, 500));
    if (e.type === "message_end" && e.message.errorMessage)
      throw Error(e.message.errorMessage);
    if (e.type !== "agent_settled") continue;
    console.log("Settled", ++settled, "requests", requests.length);
    if (settled === 1) {
      assert.equal(requests.length, 3);
      assert.match(
        JSON.stringify(requests[1].messages),
        /Continue the active goal/,
      );
      prompt("/goal Second fixture");
    } else if (settled === 2) {
      assert.equal(requests.length, 5);
      prompt("/goal resume");
    } else if (settled === 3) {
      assert.equal(requests.length, 7);
      assert.match(JSON.stringify(requests[5].messages), /Second fixture/);
      prompt("/goal clear");
      prompt("ordinary prompt");
    } else break;
  }
  assert.equal(settled, 4);
  assert.equal(requests.length, 8);
  const history = fs
    .readFileSync(session, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    history
      .filter((e) => e.type === "custom" && e.customType === "harness-goal")
      .map((e) => e.data?.state ?? "clear"),
    ["active", "completed", "active", "paused", "active", "blocked", "clear"],
  );
  assert.ok(
    !requests.at(-1).tools?.some((t) => t.function.name === "goal_update"),
  );
  // Reopen a history snapshot taken before the first completion was recorded.
  const exit = once(p, "exit");
  p.kill();
  await exit;
  const cut = history.findIndex(
    (e) => e.type === "custom" && e.data?.state === "completed",
  );
  const snapshot = history
    .slice(0, cut)
    .filter((e) => e.type !== "message" || e.message.stopReason !== "toolUse");
  fs.writeFileSync(
    session,
    snapshot.map((e) => JSON.stringify(e)).join("\n") + "\n",
  );
  p = launch();
  let resumed = false;
  for await (const line of createInterface({ input: p.stdout })) {
    const e = JSON.parse(line);
    if (e.type === "extension_error" || e.isError)
      throw Error(line.slice(0, 400));
    if (e.type === "agent_settled") {
      resumed = true;
      break;
    }
  }
  assert.ok(resumed, "Active goal should restart without a new prompt");
  assert.equal(requests.length, 10);
  assert.match(JSON.stringify(requests[8].messages), /verify the fixture/);
  console.log(
    "Goal continuation, completion, stall pause, resume, blocker and clear passed.",
  );
} finally {
  clearTimeout(limit);
  if (p.exitCode === null && p.signalCode === null) {
    const exit = once(p, "exit");
    p.kill();
    await exit;
  }
  server.close();
  server.closeAllConnections();
  fs.rmSync(tmp, { recursive: true, force: true });
}
