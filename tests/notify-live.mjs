// Live persistent parent, real MCP bridge. If GPU is busy, cancel ONLY our
// own low-priority fixture after the old queue timeout. Never poll via Pi.
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { home, node } from "../harness/runtime.mjs";
const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pi-live-notify-"));
const bridge = path.join(os.homedir(), ".pi-delegate");
const word = crypto.randomUUID().slice(0, 12);
const git = (...args) =>
  execFileSync("git", args, { cwd: repo, windowsHide: true });
git("init", "-q");
fs.writeFileSync(path.join(repo, "proof.txt"), word);
git("add", "proof.txt");
git(
  "-c",
  "user.name=Test",
  "-c",
  "user.email=test@example.invalid",
  "commit",
  "-qm",
  "fixture",
);
const p = spawn(
  node,
  [
    path.join(home, "harness/launch.mjs"),
    ...(process.argv.includes("--trusted") ? ["--trusted"] : []),
    "--mode",
    "rpc",
    "--no-session",
  ],
  { cwd: repo, windowsHide: true, stdio: ["pipe", "pipe", "inherit"] },
);
let completed = false;
let starts = 0,
  finishes = 0,
  launches = 0,
  receipt = false,
  echo = false,
  id,
  delay,
  dir;
const limit = setTimeout(() => p.kill(), 180000);
const state = () =>
  JSON.parse(fs.readFileSync(path.join(dir, "state"), "utf8"));
try {
  p.stdin.write(
    JSON.stringify({
      type: "prompt",
      message:
        "/goal Test notifications. Use spawn_agent exactly once with priority -100, model q5, to read proof.txt and report the proof word in its final answer without editing. Only the worker may read the file. Treat this as a background job. When notified, report the worker state and proof if available. If cancelled, just confirm cancellation. Do not retry.",
    }) + "\n",
  );
  for await (const line of createInterface({ input: p.stdout })) {
    const e = JSON.parse(line);
    if (e.type === "extension_error" || (e.type === "response" && !e.success))
      throw Error(JSON.stringify(e));
    if (e.type === "tool_execution_end" && e.isError)
      throw Error(JSON.stringify(e.result.content).slice(0, 450));
    if (e.type === "tool_execution_end" && e.toolName === "goal_update")
      completed = e.result.details.state === "completed";
    if (e.type === "agent_start") {
      console.log("Parent run", ++starts);
      assert.ok(starts <= 2);
      if (starts === 2)
        assert.ok(["done", "cancelled"].includes(state()), "premature wake");
    }
    if (e.type === "tool_execution_start") {
      console.log("Call", e.toolName);
      assert.doesNotMatch(
        e.toolName,
        /pi_(wait|list|inspect)$|^(list_agents|inspect_agent)$/,
      );
      if (e.toolName === "spawn_agent") assert.equal(++launches, 1);
    }
    if (e.type === "tool_execution_end" && e.toolName === "spawn_agent") {
      let result = JSON.parse(e.result.content[0].text);
      id = result.job;
      assert.match(id, /^[a-f0-9]{12}$/);
      dir = path.dirname(result.worktree);
      assert.equal(path.basename(dir), id);
      assert.equal(
        path.resolve(
          JSON.parse(fs.readFileSync(path.join(dir, "meta"), "utf8")).repo,
        ),
        repo,
      );
      console.log("Dispatch", id, result.state);
      delay = setTimeout(() => {
        if (state() !== "queued") return;
        console.log("Still queued after 23s. Cancelling only fixture", id);
        execFileSync(
          path.join(bridge, "venv/Scripts/python.exe"),
          [
            "-c",
            "import client,sys;client.pi_cancel(sys.argv[1],project=sys.argv[2])",
            id,
            repo,
          ],
          { cwd: bridge, windowsHide: true },
        );
      }, 23000);
    }
    if (e.type === "message_end") {
      if (
        e.message?.customType === "pi-delegate" &&
        JSON.stringify(e.message).includes(id)
      )
        receipt = true;
      if (e.message?.role === "assistant" && starts === 2) {
        const answer = JSON.stringify(e.message.content);
        if (
          answer.includes(word) ||
          (/cancel/i.test(answer) && state() === "cancelled")
        )
          echo = true;
      }
    }
    if (e.type === "agent_settled") {
      if (++finishes === 1) {
        assert.ok(id);
        console.log("Idle", state());
      } else break;
    }
  }
  assert.equal(starts, 2);
  assert.equal(finishes, 2);
  assert.ok(completed);
  assert.ok(receipt);
  assert.ok(echo);
  console.log(
    "PASS",
    id,
    state(),
    "receipt event",
    receipt,
    "no polling calls",
  );
} finally {
  clearTimeout(limit);
  clearTimeout(delay);
  if (p.exitCode === null && p.signalCode === null) {
    let exit = once(p, "exit");
    p.kill();
    await exit;
  }
}
