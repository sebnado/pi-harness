import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID, createHash } from "node:crypto";
import { spawn } from "@microsoft/mxc-sdk/v1";
import { once } from "node:events";
export const home = path.resolve(import.meta.dirname, ".."),
  node = path.join(home, "node_modules/node-win-x64/bin/node.exe");
const npm = path.join(process.env.ProgramFiles, "nodejs");
const python = process.env.PATH.split(";").find(
  (s) =>
    /\\Python3\d+\\?$/i.test(s) && fs.existsSync(path.join(s, "python.exe")),
);
export const clangd = [
  process.env.PI_CLANGD,
  path.join(process.env.ProgramFiles, "LLVM/bin/clangd.exe"),
  ...["Community", "Professional", "Enterprise", "BuildTools"].map((edition) =>
    path.join(
      process.env.ProgramFiles,
      "Microsoft Visual Studio/2022",
      edition,
      "VC/Tools/Llvm/x64/bin/clangd.exe",
    ),
  ),
].find((p) => p && path.isAbsolute(p) && fs.existsSync(p));
const runtimes = [npm, python].filter((p) => p && fs.existsSync(p));
const git = path.join(process.env.ProgramFiles, "Git"),
  rg = path.join(home, "node_modules/@vscode/ripgrep-win32-x64/bin"),
  win = process.env.SystemRoot,
  sys = path.join(win, "System32"),
  ps = path.join(sys, "WindowsPowerShell/v1.0");
export const hash = (s) => createHash("sha256").update(s).digest("hex");
export const inside = (root, p) => {
  let rel = path.relative(root, p);
  return (
    !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep)
  );
};
export function review(cmd) {
  if (
    /(?:\bgit\s+(?:push|reset\s+--hard|clean|restore|checkout\s+--)|\b(?:rm|del|rmdir|rd|remove-item|erase|format-volume|clear-disk|npm(?:\.cmd)?\s+(?:install|i|ci)|pip(?:\.exe)?\s+install)\b)/i.test(
      cmd,
    )
  )
    return "confirm";
  return "sandbox";
}
// Grants are local, exact and read-only. Never open a share while validating a request.
export function readScope(root, raw) {
  if (!/^[a-z]:[\\/][^:\x00-\x1f]+$/i.test(raw))
    throw Error("Use a local absolute path");
  const p = fs.realpathSync.native(raw);
  if (
    !/^[a-z]:[\\/]/i.test(p) ||
    inside(root, p) ||
    inside(p, root) ||
    inside(p, home) ||
    inside(p, os.homedir()) ||
    /(?:^|[\\/])(?:\.ssh|\.gnupg|\.aws|\.git|\.npmrc|\.env[^\\/]*|\.pi[^\\/]*|\.codex|AppData|\.claude|\.azure)(?:[\\/]|$)/i.test(
      p,
    )
  )
    throw Error("Restricted read scope");
  return p;
}
export function workspace(dir) {
  let root = fs.realpathSync.native(dir);
  if (
    [home, os.homedir(), path.parse(root).root].some((p) => inside(root, p)) ||
    inside(home, root) ||
    [".pi", ".pi-harness", ".codex", ".ssh", ".aws"].some((d) =>
      inside(path.join(os.homedir(), d), root),
    )
  )
    throw Error(
      "Launch Pi in a dedicated project folder outside the harness installation and its dependencies.",
    );
  let state = path.join(
    os.homedir(),
    ".pi-harness",
    hash(root.toLowerCase()).slice(0, 20),
  );
  if (inside(root, state)) throw Error("Workspace overlaps private state");
  fs.mkdirSync(state, { recursive: true });
  return { root, state };
}
export function request(
  root,
  command,
  seconds,
  readOnly = false,
  extra = [],
  network = false,
) {
  const ro = [
    path.join(home, "node_modules"),
    git,
    ps,
    path.join(home, "harness/child"),
    path.join(home, "package.json"),
    ...runtimes,
    ...extra,
  ];
  if (process.env.PI_HARNESS_WORKER === "1" && process.env.PI_HARNESS_GIT)
    ro.push(process.env.PI_HARNESS_GIT);
  const rw = readOnly ? [] : [root];
  if (readOnly) ro.push(root);
  const hidden = [
    ".git",
    ".pi",
    ".codex",
    ".agents",
    ".github/workflows",
    ".vscode",
    "AGENTS.md",
    "CLAUDE.md",
  ]
    .map((x) => path.join(root, x))
    .filter((x) => fs.existsSync(x) && !fs.lstatSync(x).isSymbolicLink());
  if (!readOnly) ro.push(...hidden);
  let deniedPaths = fs
    .readdirSync(root)
    .filter((x) => /^(\.env($|\.)|\.npmrc$|\.ssh$|\.aws$|\.gnupg$)/i.test(x))
    .map((x) => path.join(root, x));
  if (clangd) ro.push(path.resolve(clangd, "../.."));
  const env = {
    HARNESS_CLANGD: clangd,
    SystemRoot: win,
    windir: win,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    USERPROFILE: process.env.USERPROFILE,
    ComSpec: path.join(sys, "cmd.exe"),
    PATHEXT: process.env.PATHEXT,
    PATH: [
      path.dirname(node),
      path.join(git, "cmd"),
      rg,
      ps,
      sys,
      win,
      ...runtimes,
    ].join(";"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "NUL",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    TEMP: root,
    TMP: root,
    HOME: root,
  };
  return {
    command,
    workingDirectory: root,
    environment: env,
    filesystem: { readwritePaths: rw, readonlyPaths: ro, deniedPaths },
    ui: { disable: false, clipboard: "none", allowInputInjection: false },
    network: {
      egress: {
        default:
          network && process.env.PI_HARNESS_WORKER !== "1" ? "allow" : "deny",
      },
    },
    timeoutMs: Math.min(3600, Math.max(1, seconds)) * 1000,
  };
}
export function shell(command, shell = "powershell") {
  if (shell === "bash")
    return (
      '"' +
      node +
      '" "' +
      path.join(home, "harness/child/bash.cjs") +
      '" ' +
      Buffer.from(command).toString("base64")
    );
  if (shell === "cmd")
    return '"' + path.join(sys, "cmd.exe") + '" /d /s /c "' + command + '"';
  return (
    '"' +
    path.join(ps, "powershell.exe") +
    '" -NoLogo -OutputFormat Text -NoProfile -EncodedCommand ' +
    Buffer.from(
      '$ProgressPreference="SilentlyContinue";[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); ' +
        command +
        "\nif (!$?) { if ($LASTEXITCODE) {exit $LASTEXITCODE};exit 1 }",
      "utf16le",
    ).toString("base64")
  );
}
export class Runner {
  jobs = new Map();
  constructor(dir) {
    Object.assign(this, workspace(dir));
  }
  async start(
    command,
    {
      seconds = 120,
      input,
      readOnly = false,
      signal,
      internal = false,
      network = false,
      extra = [],
      notify,
    } = {},
  ) {
    signal?.throwIfAborted();
    if (
      !internal &&
      [...this.jobs.values()].filter((x) => !x.result).length >= 6
    )
      throw Error("Six running commands maximum");
    const p = await spawn(
      request(
        this.root,
        command,
        seconds,
        readOnly,
        extra,
        network && !internal,
      ),
    );
    let id = randomUUID().slice(0, 8),
      file = internal ? null : path.join(this.state, id + ".log");
    let j = { id, command, p, file, output: "", result: null };
    if (!internal) this.jobs.set(id, j);
    const abort = () => {
      if (!j.result) p.kill();
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const streams = [p.standardOutput, p.standardError].filter(Boolean);
    let size = 0,
      overflow = false;
    const drains = streams.map((s, i) => {
      s.setEncoding("utf8");
      s.on("data", (b) => {
        if (internal && i) {
          j.error = ((j.error || "") + b).slice(-4000);
          return;
        }
        size += b.length;
        if (file && size < 16e6) fs.appendFileSync(file, b);
        if (internal && size > 48e6) {
          overflow = true;
          abort();
          return;
        }
        j.output = internal ? j.output + b : (j.output + b).slice(-32000);
      });
      return once(s, "end").catch(() => {});
    });
    p.standardInput?.on("error", () => {});
    if (input !== undefined) p.standardInput?.end(input);
    j.done = (async () => {
      try {
        j.result = await p.wait();
        await Promise.all(drains);
        if (overflow)
          j.result = { exitCode: 1, error: "Output exceeded 48 MB" };
      } catch (e) {
        j.result = { exitCode: 1, error: e.message };
      } finally {
        signal?.removeEventListener("abort", abort);
        p.dispose();
        notify?.(id, j.result);
      }
    })();
    return j;
  }
  async helper(op, args = {}, signal) {
    const command =
      '"' + node + '" "' + path.join(home, "harness/child/tasks.cjs") + '"';
    let j = await this.start(command, {
      internal: true,
      seconds: 60,
      readOnly: !["write", "edit", "restore"].includes(op),
      input: JSON.stringify({ op, args }),
      signal,
    });
    await j.done;
    if (j.result.exitCode !== 0 || j.result.timedOut)
      throw Error(j.error || JSON.stringify(j.result));
    return JSON.parse(j.output);
  }
  async poll(j, ms = 1000) {
    if (!j) throw Error("Unknown job");
    let t;
    await Promise.race([
      j.done,
      new Promise((r) => {
        t = setTimeout(r, Math.min(ms, 60000));
      }),
    ]);
    clearTimeout(t);
    return {
      job: j.id,
      status: j.result || "running",
      output: j.output,
      log: j.file,
    };
  }
  async close() {
    for (let j of this.jobs.values()) if (!j.result) j.p.kill();
    await Promise.all([...this.jobs.values()].map((j) => j.done));
  }
}
