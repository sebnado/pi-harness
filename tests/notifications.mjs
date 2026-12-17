// Real Pi RPC + configured parent model. Use isolated worker files instead of the shared GPU queue.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { home, node } from "../harness/runtime.mjs";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-wakeup-"));
const id = "abcde1234567",
  root = path.join(tmp, "jobs"),
  job = path.join(root, "fixture", id);
fs.mkdirSync(job, { recursive: true });
fs.writeFileSync(
  path.join(job, "meta"),
  JSON.stringify({ model: "test", repo: tmp }),
);
fs.writeFileSync(path.join(job, "state"), JSON.stringify("queued"));
const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
fs.utimesSync(path.join(job, "state"), old, old);
const ext = path.join(tmp, "worker.ts");
fs.writeFileSync(
  ext,
  `export default function(pi:any){
 for(const name of ['pi_start','pi_wait','pi_list','pi_inspect','pi_patch']){
 pi.registerTool({name,label:name,description:name==='pi_start'?'Start the test worker.':name,
 parameters:{type:'object',properties:{},required:[]},
 async execute(){return {content:[{type:'text',text:JSON.stringify(name==='pi_patch'?{patch:""}:{job:'abcde1234567',state:'queued'})}],details:{}}}})
 }
}`,
);
const notifier =
  process.argv[2] ||
  path.join(os.homedir(), ".pi/agent/extensions/pi-delegate-notify.ts");
const p = spawn(
  node,
  [
    path.join(
      home,
      "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
    ),
    "--no-session",
    "--no-mcp",
    "--no-extensions",
    "--no-skills",
    "--no-builtin-tools",
    "--mode",
    "rpc",
    "-e",
    ext,
    "-e",
    path.resolve(notifier),
  ],
  {
    cwd: tmp,
    env: { ...process.env, PI_DELEGATE_JOBS: root },
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  },
);
const limit = setTimeout(() => p.kill(), 90000);
const proof = crypto.randomUUID().slice(0, 8);
let launches = 0;
let started = 0,
  ended = 0,
  completion,
  received = false;
try {
  p.stdin.write(
    JSON.stringify({
      type: "prompt",
      message:
        "Start one test worker with pi_start. When it is done, give me the exact proof word from its summary. It makes no edits.",
    }) + "\n",
  );
  for await (const line of createInterface({ input: p.stdout })) {
    const e = JSON.parse(line);
    if (e.type === "agent_start") {
      started++;
      assert.ok(started <= 2);
      console.log("Parent turn", started);
    }
    if (e.type === "tool_execution_start") {
      console.log("Tool", e.toolName);
      if (started === 2 && e.toolName === "pi_patch") continue;
      assert.equal(++launches, 1);
      assert.equal(e.toolName, "pi_start");
    }
    if (e.type === "message_end" && e.message?.role === "assistant") {
      if (e.message.errorMessage) throw Error(e.message.errorMessage);
      if (JSON.stringify(e.message.content).includes(proof)) received = true;
    }
    if (e.type === "agent_end") {
      ended++;
      if (ended === 1) {
        console.log("Parent idle. Completing queued fixture in three seconds.");
        completion = setTimeout(() => {
          fs.writeFileSync(
            path.join(job, "events"),
            JSON.stringify([
              0,
              "assistant",
              "Done. Proof word " + proof + ". No edits.",
            ]),
          );
          fs.writeFileSync(path.join(job, "state.tmp"), JSON.stringify("done"));
          fs.renameSync(path.join(job, "state.tmp"), path.join(job, "state"));
        }, 3000);
      } else break;
    }
  }
  assert.equal(launches, 1);
  assert.equal(ended, 2);
  assert.ok(received, "Missing proof from automatic follow-up");
  console.log("PASS: one prompt, automatic wakeup and verified proof.");
} finally {
  clearTimeout(limit);
  clearTimeout(completion);
  if (p.exitCode === null && p.signalCode === null) {
    const exit = once(p, "exit");
    p.kill();
    await exit;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}
