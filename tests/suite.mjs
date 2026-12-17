import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import {
  Runner,
  clangd,
  shell,
  review,
  workspace,
  home,
} from "../harness/runtime.mjs";
import { State } from "../harness/state.mjs";
import { web, browser, publicUrl } from "../harness/web.mjs";
import { install } from "../harness/extension.mjs";
const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-suite-")),
  root = path.join(base, "project with spaces");
fs.mkdirSync(root);
let write = (p, v) => fs.writeFileSync(path.join(root, p), v),
  read = (p) => fs.readFileSync(path.join(root, p), "utf8");
let git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" });
git("init", "-q");
write("a.ts", "export const answer:number=42;\n");
write("b.ts", 'import {answer} from "./a";\nconst x:string=answer;\n');
git("add", "a.ts", "b.ts");
git(
  "-c",
  "user.name=harness",
  "-c",
  "user.email=test@example.invalid",
  "commit",
  "-qm",
  "fixture",
);
write(".env", "PRIVATE");
write("../outside.txt", "OUTSIDE");
write(
  "net-test.cjs",
  'let s=require("net").connect(443,"1.1.1.1");s.on("error",e=>{console.log(e.code);process.exit(0)});s.on("connect",()=>process.exit(74));setTimeout(()=>process.exit(75),5000)',
);
write("private.html", '<button onclick="this.innerText=123">Click</button>');
let r = new Runner(root);
const cmd = async (c, opts = {}, mode) => {
  let j = await r.start(shell(c, mode), { input: "", ...opts });
  await j.done;
  return j;
};
test("reject broad roots, risky shell prompts and nonpublic URLs", () => {
  for (let x of [home, os.homedir(), path.parse(home).root])
    assert.throws(() => workspace(x));
  for (let s of [
    "git push",
    "rm -rf foo",
    "Remove-Item file",
    "npm install foo",
  ])
    assert.equal(review(s), "confirm");
  assert.equal(review("npm test"), "sandbox");
  for (let url of [
    "https://127.0.0.1/",
    "https://[::1]",
    "http://example.com",
    "https://evil.local/",
    "https://example.com:8080/",
    "https://user:pass@example.com",
    "https://2130706433/",
  ])
    assert.throws(() => publicUrl(url));
});
test("native MXC blocks outside files, .git writes, env secrets and network", async () => {
  process.env.PI_TEST_KEY = "SHOULDNOTLEAK";
  let j = await cmd(String.raw`$ErrorActionPreference='Stop'
foreach($p in @('../outside.txt','.env')){try {Get-Content $p;exit 71}catch{}}
foreach($p in @('../escape.txt','.git/escape')){try {Set-Content $p x;exit 72}catch{}}
if ($env:PI_TEST_KEY){exit 73}
node net-test.cjs
exit $LASTEXITCODE`);

  assert.equal(j.result.exitCode, 0, j.output);
  assert.match(j.output, /EACCES|EPERM|ENETUNREACH|EHOSTUNREACH/);
  assert.ok(!fs.existsSync(path.join(base, "escape.txt")));
});
test("text tools, path validation, grep and glob", async () => {
  await r.helper("write", { path: "dir/n.txt", content: "alpha\r\nbeta" });
  await r.helper("edit", {
    path: "dir/n.txt",
    oldText: "alpha\nbeta",
    newText: "change",
  });
  assert.equal((await r.helper("read", { path: "dir/n.txt" })).text, "change");
  await assert.rejects(
    r.helper("edit", { path: "dir/n.txt", oldText: "missing", newText: "X" }),
  );
  await assert.rejects(r.helper("read", { path: "../outside.txt" }));
  assert.match(await r.helper("grep", { pattern: "change" }), /n.txt/);
  assert.match(await r.helper("find", { pattern: "*.ts" }), /a.ts/);
  assert.ok((await r.helper("ls")).includes("dir/"));
});
test("language service definitions, type errors, references and symbols", async () => {
  const code = (action) =>
    r.helper("code", { action, path: "b.ts", line: 2, column: 17 });
  assert.equal((await code("diagnostics"))[0].code, 2322);
  assert.equal((await code("definition"))[0].path, "a.ts");
  assert.ok((await code("references")).length >= 2);
  assert.ok((await code("symbols")).length);
  assert.match(await code("type"), /number/);
});
for (let ext of ["py", "cpp"])
  test(
    "language server " + ext,
    { skip: ext === "cpp" && !clangd },
    async () => {
      let file = "sample." + ext;
      write(
        file,
        ext === "cpp" ? 'int value = "bad";\n' : 'value: int = "bad"\n',
      );
      let diagnostics = await r.helper("code", {
        action: "diagnostics",
        path: file,
      });
      assert.ok(diagnostics.length, JSON.stringify(diagnostics));
      let symbols = await r.helper("code", { action: "symbols", path: file });
      assert.equal(symbols[0].name, "value");
    },
  );
test("undo preserves staged and untracked work, refuses later changes", async () => {
  write("a.ts", "staged");
  git("add", "a.ts");
  write("a.ts", "user");
  write("untracked", "user2");
  let state = new State(r, "abc"),
    index = git("write-tree");
  assert.ok(!(await state.begin()).error);
  write("a.ts", "agent");
  write("created", "new");
  fs.unlinkSync(path.join(root, "untracked"));
  const snap = await state.finish();
  assert.equal(snap.changed.length, 3);
  write("a.ts", "later");
  await assert.rejects(state.undo(snap.id), /later edits/);
  write("a.ts", "agent");
  assert.equal(await state.undo(snap.id), 3);
  assert.equal(read("a.ts"), "user");
  assert.equal(read("untracked"), "user2");
  assert.equal(git("write-tree"), index);
  assert.ok(!fs.existsSync(path.join(root, "created")));
});
test("Bash compatibility, npm and sandbox Git", async () => {
  let b = await cmd("cat a.ts | grep -E 'user|answer'", {}, "bash");
  assert.equal(b.result.exitCode, 0, b.output);
  assert.match(b.output, /user|answer/);
  let n = await cmd("npm.cmd --version; git status --short");
  assert.match(n.output, /\d+\.\d+\.\d+/, n.output);
  assert.match(n.output, /private.html/);
});
test("persistent plan and notes with session boundaries", () => {
  let s = new State(r, "a");
  s.update([{ task: "test", status: "active" }]);
  s.memory({ action: "save", key: "test", value: "fixture" });
  assert.equal(new State(r, "a").plan.length, 1);
  assert.equal(new State(r, "b").plan.length, 0);
  assert.equal(
    new State(r, "b").memory({ action: "search", query: "fixture" }).length,
    1,
  );
  assert.throws(() =>
    s.memory({ action: "save", key: "token", value: "password=hello" }),
  );
});
test("background stdin, streaming, stop, timeout and cmd", async () => {
  let j = await r.start(shell("Write-Output 'ready'; [Console]::ReadLine()"));
  assert.equal((await r.poll(j, 500)).status, "running");
  j.p.standardInput.end("reply\r\n");
  await j.done;
  assert.match(j.output, /ready[\s\S]*reply/);
  let k = await r.start(shell("Start-Sleep 20"), { input: "" });
  k.p.kill();
  await k.done;
  assert.notEqual(k.result.exitCode, 0);
  assert.ok((await cmd("Start-Sleep 5", { seconds: 1 })).result.timedOut);
  assert.match((await cmd("echo CMD_OK", {}, "cmd")).output, /CMD_OK/);
});
test("Pi policy, worker surface and end-of-turn checkpoint", async () => {
  let tools = {},
    events = {},
    ctx = {
      cwd: root,
      hasUI: false,
      sessionManager: { getSessionId: () => "test" },
      ui: { notify() {}, setStatus() {} },
    };
  let commands = {};
  let pi = {
    on: (k, f) => (events[k] = f),
    registerCommand: (n, c) => (commands[n] = c),
    registerTool: (t) => (tools[t.name] = t),
  };
  install(pi, false, async () => {
    throw Error("offline test");
  });
  let call = (n, a) => tools[n].execute("id", a, undefined, null, ctx);
  const prompt = () =>
    events.before_agent_start({ systemPrompt: "", prompt: "test" }, ctx)
      .systemPrompt;
  assert.match(prompt(), /network is disabled/);
  await commands.sandbox.handler("network", ctx);
  assert.match(prompt(), /network is disabled/);
  ctx.hasUI = true;
  ctx.ui.confirm = async () => true;
  await commands.sandbox.handler("network", ctx);
  assert.match(prompt(), /network enabled/);
  await commands.sandbox.handler("on", ctx);
  assert.match(prompt(), /network is disabled/);
  ctx.hasUI = false;
  assert.ok(events.tool_call({ toolName: "bash" }, ctx).block);
  assert.ok(
    events.tool_call(
      { toolName: "mcp__pi_delegate__pi_start", input: { project: base } },
      ctx,
    ).block,
  );
  await assert.rejects(
    call("terminal", { command: "git push" }),
    /Approval required/,
  );
  const read_path = path.join(
    os.homedir(),
    "pi-grant-" + crypto.randomUUID() + ".txt",
  );
  fs.writeFileSync(read_path, "GRANTED_FIXTURE", { flag: "wx" });
  try {
    const input = {
      command:
        "Get-Content -LiteralPath '" + read_path.replaceAll("'", "''") + "'",
      read_path,
    };
    await assert.rejects(call("terminal", input), /Approval required/);
    ctx.hasUI = true;
    ctx.ui.confirm = async () => true;
    await commands["grant-read"].handler(read_path, ctx);
    ctx.hasUI = false;
    assert.match(
      (await call("terminal", input)).content[0].text,
      /GRANTED_FIXTURE/,
    );
    await commands["revoke-reads"].handler("", ctx);
    await assert.rejects(call("terminal", input), /Approval required/);
  } finally {
    fs.unlinkSync(read_path);
  }
  await call("project_write", { path: "pi.txt", content: "fixture" });
  await events.agent_end({}, ctx);
  assert.ok(new State(r, "test").list().length);
  await events.session_shutdown();
  tools = {};
  commands = {};
  install(pi, true);
  assert.equal(commands.sandbox, undefined);
  assert.ok(tools.terminal && !tools.web_open && !tools.browser_check);
});
test("local Edge DOM interaction and screenshot", async () => {
  let b = await browser(r, {
    path: "private.html",
    steps: [{ action: "click", selector: "button" }],
  });
  assert.match(b.content[0].text, /123/);
  assert.ok(b.content[1].data.length > 5000);
});
test(
  "live search and page extraction",
  { skip: !process.argv.includes("--live") },
  async () => {
    assert.ok(
      (await web("web_search", { query: "TypeScript" })).results.length,
    );
    const url = "https://www.typescriptlang.org/";
    assert.match((await web("web_open", { url })).title, /TypeScript/);
    assert.ok(
      (await web("web_find", { url, query: "TypeScript" })).position >= 0,
    );
  },
);
test.after(async () => {
  await r.close();
  fs.rmSync(base, { recursive: true, force: true });
  fs.rmSync(r.state, { recursive: true, force: true });
});
