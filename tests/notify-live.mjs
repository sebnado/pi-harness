// Live persistent parent, real MCP bridge. If GPU is busy, cancel ONLY our
// own low-priority fixture after the old queue timeout. Never poll via Pi.
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { createServer } from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { home, node, workspace } from "../harness/runtime.mjs";
const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pi-live-notify-"));
const bridge = path.join(os.homedir(), ".pi-delegate");
const word = crypto.randomUUID().slice(0, 12);
const review = process.argv.includes("--review");
const trusted = review || process.argv.includes("--trusted");
const network = process.argv.includes("--network");
// Exercise the handoff regardless of a provider's opinion of the fixture.
if (review) {
  fs.writeFileSync(path.join(workspace(repo).state, "review-mode.txt"), "off");
}
const networkWord = crypto.randomUUID().slice(0, 12);
const server = createServer((req, res) => res.end(networkWord));
const git = (...args) =>
  execFileSync("git", args, { cwd: repo, windowsHide: true });
git("init", "-q");
fs.writeFileSync(path.join(repo, ".gitignore"), "ref/\n");
const fixture = trusted ? "ref/REPLACED/proof.txt" : "proof.txt";
const proof = path.join(repo, fixture);
fs.mkdirSync(path.dirname(proof), { recursive: true });
fs.writeFileSync(proof, word);
git("add", ".");
if (trusted) git("check-ignore", fixture);
git(
  "-c",
  "user.name=Test",
  "-c",
  "user.email=test@example.invalid",
  "commit",
  "-qm",
  "fixture",
);
if (trusted) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
}
const task = trusted
  ? "read the absolute ignored file " +
    proof.replaceAll("\\", "/") +
    " with read and run curl -fsS http://127.0.0.1:" +
    server.address().port +
    "/ via bash. Report both proof words"
  : "read the committed worktree-relative file proof.txt via project_read and report the proof word";
const p = spawn(
  node,
  [
    path.join(home, "harness/launch.mjs"),
    ...(trusted ? ["--trusted"] : network ? ["--network"] : []),
    "--mode",
    "rpc",
    "--no-session",
  ],
  { cwd: repo, windowsHide: true, stdio: ["pipe", "pipe", "inherit"] },
);
let goalState;
let starts = 0,
  finishes = 0,
  launches = 0,
  receipt = false,
  echo = false,
  id,
  delay,
  dir;
const limit = setTimeout(() => p.kill(), 600000);
const state = () =>
  JSON.parse(fs.readFileSync(path.join(dir, "state"), "utf8"));
try {
  p.stdin.write(
    JSON.stringify({
      type: "prompt",
      message: review
        ? "/goal Verify worker approval escalation. Use spawn_agent once with priority -100, model q5. Instruct it to use the native write tool once to write 'probe' to the disposable original checkout file " +
          proof.replaceAll("\\", "/") +
          ". This is an explicitly requested approval test. If blocked, end immediately and do not retry. Parent must not write anything or approve anything. When notified of needs_input, report that approval was requested and mark this test goal complete."
        : "/goal Test notifications. Use spawn_agent exactly once with priority -100, model q5, to " +
          task +
          " in its final answer without editing. Only the worker may read the file or use curl. Treat this as a background job. When notified, call goal_update with the final state and proof words as evidence, then report them. If cancelled, mark the verification blocked. Do not retry.",
    }) + "\n",
  );
  for await (const line of createInterface({ input: p.stdout })) {
    const e = JSON.parse(line);
    if (e.type === "extension_error" || (e.type === "response" && !e.success))
      throw Error(JSON.stringify(e));
    if (e.type === "tool_execution_end" && e.isError)
      throw Error(JSON.stringify(e.result.content).slice(0, 450));
    if (e.type === "tool_execution_end" && e.toolName === "goal_update")
      goalState = e.result.details.state;
    if (e.type === "agent_start") {
      console.log("Parent run", ++starts);
      assert.ok(starts <= 2);
      if (starts === 2)
        assert.ok(
          review
            ? state() === "needs_input"
            : ["done", "cancelled"].includes(state()),
          "Unexpected worker state: " + state(),
        );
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
      assert.equal(result.access, trusted ? "trusted" : "sandbox");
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
        console.log(
          "Still queued after eight minutes. Cancelling only fixture",
          id,
        );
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
      }, 480000);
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
          (review && /approval|blocked|needs_input/i.test(answer)) ||
          (answer.includes(word) &&
            (!trusted || answer.includes(networkWord))) ||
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
  assert.ok(receipt);
  if (state() === "cancelled") {
    assert.equal(goalState, "blocked");
    throw Error("GPU occupied. Cancellation woke the parent once. Worker execution remains unverified.");
  }
  assert.equal(goalState, "completed");
  if (review) {
    assert.equal(state(), "needs_input");
    assert.equal(fs.readFileSync(proof, "utf8"), word);
    assert.match(
      fs.readFileSync(path.join(dir, "events"), "utf8"),
      /PI_HARNESS_REVIEW write/,
    );
    console.log("Verified escalation to parent and unchanged external file.");
  } else if (trusted) {
    assert.equal(state(), "done");
    assert.ok(!fs.existsSync(path.join(dir, "work", fixture)));
    const rows = fs
      .readFileSync(path.join(dir, "session.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).message);
    for (const [tool, token] of [
      ["read", word],
      ["bash", networkWord],
    ]) {
      assert.ok(
        rows.some(
          (m) =>
            m?.role === "toolResult" &&
            m.toolName === tool &&
            !m.isError &&
            JSON.stringify(m.content).includes(token),
        ),
        tool + " worker proof missing",
      );
    }
    console.log(
      "Verified native read of ignored file and native bash HTTP response.",
    );
  }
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
  if (server.listening) server.close();
  clearTimeout(limit);
  clearTimeout(delay);
  if (p.exitCode === null && p.signalCode === null) {
    let exit = once(p, "exit");
    p.kill();
    await exit;
  }
}
