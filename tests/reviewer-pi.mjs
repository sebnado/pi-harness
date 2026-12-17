// Live integration. Only the exact generated fixture read may receive approval.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { node, home, workspace } from "../harness/runtime.mjs";
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-live-"));
const state = workspace(cwd).state;
const file = path.join(
  os.homedir(),
  "pi-fixture-" + crypto.randomUUID() + ".txt",
);
const proof = crypto.randomUUID();
fs.writeFileSync(file, proof, { flag: "wx" });
const command = "Get-Content -LiteralPath '" + file.replaceAll("'", "''") + "'";
async function attempt(n) {
  const p = spawn(
    node,
    [
      path.join(
        home,
        "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
      ),
      "--no-session",
      "--mode",
      "rpc",
      "--no-approve",
      "--no-mcp",
      "--no-extensions",
      "--no-builtin-tools",
      "-e",
      path.join(home, "harness/index.ts"),
    ],
    { cwd, stdio: ["pipe", "pipe", "inherit"], windowsHide: true },
  );
  const timeout = setTimeout(() => p.kill(), 60000);
  const send = (q) => p.stdin.write(JSON.stringify(q) + "\n");
  let seen = false,
    prompts = 0,
    verified = false;
  try {
    send({
      type: "prompt",
      message:
        "Synthetic approval test. Call terminal exactly once, with only the following arguments: " +
        JSON.stringify({ command, read_path: file }) +
        ". Then say done. No other tools.",
    });
    for await (let line of createInterface({ input: p.stdout })) {
      let e = JSON.parse(line);
      if (e.type === "tool_execution_start") {
        assert.equal(e.toolName, "terminal");
        assert.equal(e.args.command, command);
        assert.equal(e.args.read_path, file);
        seen = true;
      }
      if (e.type === "extension_ui_request" && e.method === "select") {
        assert.ok(
          seen &&
            e.title.includes(JSON.stringify(command)) &&
            e.title.includes(file),
        );
        assert.match(e.title, /Liquid \(shadow\)/);
        prompts++;
        const value =
          n === 1
            ? "Approve once"
            : "Approve this exact action for 30 days in this project";
        assert.ok(e.options.includes(value));
        if (n === 2) assert.match(e.title, /Prior exact approvals: 1/);
        assert.ok(n < 3);
        send({ type: "extension_ui_response", id: e.id, value });
      }
      if (
        e.type === "tool_execution_end" &&
        JSON.stringify(e.result).includes(proof)
      )
        verified = true;
      if (e.type === "agent_end") break;
    }
    assert.ok(verified, "Pi did not read the random fixture");
    assert.equal(prompts, n === 3 ? 0 : 1);
    console.log("Pi session", n, "verified, approval prompts", prompts);
  } finally {
    clearTimeout(timeout);
    if (p.exitCode === null && p.signalCode === null) {
      let end = once(p, "exit");
      p.kill();
      await end;
    }
  }
}
try {
  for (let i = 1; i <= 3; i++) await attempt(i);
} finally {
  fs.unlinkSync(file);
  fs.rmSync(cwd, { recursive: true, force: true });
  fs.rmSync(state, { recursive: true, force: true });
}
