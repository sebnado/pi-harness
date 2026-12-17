import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "just-bash";
import { home, inside } from "./runtime.mjs";

const allow = { decision: "allow" };
const ask = (reason, scope = "unknown") => ({ decision: "ask", reason, scope });
const deny = (reason) => ({ decision: "block", reason });
const secret =
  /(?:^|[\\/\s"'=])(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.env(?:\.[^\\/\s"']*)?|id_(?:rsa|ed25519)|auth\.json|credentials(?:\.json)?|[^\\/\s"']+\.(?:pem|pfx|key))(?:$|[\\/\s"'])/i;
const system =
  /(?:^|[\\/])(?:windows|system32|syswow64|program files(?: \(x86\))?|programdata|boot|efi)(?:[\\/]|$)|%systemroot%|%windir%|\$env:(?:systemroot|windir)/i;
const protectedFiles =
  /(?:^|[\\/])(?:\.git|\.pi|\.pi-harness|\.codex|\.claude|\.vscode|\.github|\.bashrc|\.profile|\.gitconfig)(?:[\\/]|$)/i;
const generated =
  /^(?:build|dist|out|coverage|\.next|\.pytest_cache|__pycache__)(?:[\\/]|$)/i;
const restricted =
  /\b(?:read[- ]only|no (?:edits?|changes?|writes?|installs?|deletions?)|do not (?:write|edit|delete|install|modify)|without (?:editing|modifying|deleting))\b/i;

// Resolve existing ancestors too. A new file under a junction can be external.
function resolveLocal(root, raw, bash = false) {
  let value = raw.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ");
  if (!bash) value = value.replace(/^@/, "");
  if (bash) value = value.replace(/^\/([a-z])(?=\/|$)/i, "$1:");
  if (/^~(?:[\\/]|$)/.test(value)) value = os.homedir() + value.slice(1);
  if (!value || /^[\\/]{2}|[\x00-\x1f]|^[a-z]:[^\\/]|:(?![\\/])/i.test(value))
    return;
  let current = path.resolve(root, value);
  const rest = [];
  while (true) {
    try {
      const stat = fs.lstatSync(current);
      if (stat.isFile() && stat.nlink > 1) return;
      return path.join(fs.realpathSync.native(current), ...rest);
    } catch (e) {
      if (e.code !== "ENOENT" || path.dirname(current) === current) return;
      rest.unshift(path.basename(current));
      current = path.dirname(current);
    }
  }
}
function file(root, raw, op, bash = false) {
  if (secret.test(raw)) return deny("credential path");
  const p = resolveLocal(root, raw, bash);
  if (!p) return ask("unresolved or linked path");
  if (secret.test(p)) return deny("credential path");
  const local = inside(root, p);
  const rel = path.relative(root, p);
  const control =
    inside(home, p) ||
    inside(path.join(os.homedir(), ".pi-harness"), p) ||
    (!local && inside(path.join(os.homedir(), ".pi-delegate"), p));
  if (control) return deny("harness or delegate control files");
  if (op === "read") return allow;
  if (
    system.test(p) ||
    inside(p, root) ||
    inside(p, os.homedir()) ||
    inside(p, home)
  )
    return deny("protected system, project or home path");
  if (!local) return ask("outside project " + op, "external");
  if (protectedFiles.test(rel))
    return ask("project configuration " + op, "project");
  if (op === "delete" && !generated.test(rel))
    return ask("delete project data", "project");
  return allow;
}
function literal(word) {
  if (!word) throw Error();
  return word.parts
    .map((p) => {
      if (["Literal", "SingleQuoted"].includes(p.type)) return p.value;
      if (p.type === "DoubleQuoted") return literal(p);
      throw Error();
    })
    .join("");
}
function shell(root, command, readOnly, powershell) {
  const flat = command.replace(/["']/g, "").replaceAll("\\", "/");
  if (
    secret.test(command) ||
    /private key|bearer\s+|(?:api[_-]?key|password|access_token)\s*=|\$(?:env:)?\w*(?:TOKEN|SECRET|PASSWORD|API_KEY)\b/i.test(
      command,
    )
  )
    return deny("credential access");
  if (
    /\b(?:clear-disk|format-volume|diskpart|mkfs|bcdedit)\b/i.test(command) ||
    (/\b(?:rm|del|erase|rd|rmdir|remove-item|unlink|rmtree|rimraf|remove|delete|format|truncate|move|mv|set-content|out-file|writefile|dd)\b|>/i.test(
      command,
    ) &&
      system.test(flat)) ||
    /\b(?:rm|rd|rmdir|del|erase|remove-item)\s+(?:(?:-[\w-]+|\/[qs])\s+)*(?:[a-z]:\/?|\/[a-z]?(?:\/)?|~\/?|\.\.?\/?|\$HOME\/?|%USERPROFILE%\/?)\*?(?:\s|$|[;&|])/i.test(
      flat,
    )
  )
    return deny("destructive system or root operation");
  if (powershell) return ask("native PowerShell command");
  if (command.length > 4096 || /[\r\n]/.test(command))
    return ask("long or multiline shell command");
  let cmd, name, args;
  try {
    const { statements } = parse(command);
    const st = statements[0];
    if (
      statements.length !== 1 ||
      st.pipelines.length !== 1 ||
      st.pipelines[0].commands.length !== 1 ||
      st.background
    )
      return ask("compound shell command");
    cmd = st.pipelines[0].commands[0];
    if (
      cmd.type !== "SimpleCommand" ||
      cmd.assignments.length ||
      cmd.redirections.length
    )
      return ask("shell redirection or assignment");
    name = literal(cmd.name)
      .toLowerCase()
      .replace(/\.(?:exe|cmd)$/, "");
    args = cmd.args.map(literal);
  } catch {
    return ask("dynamic or unrecognized shell command");
  }
  if (args.some((x) => /[{}$\x60!~]/.test(x)))
    return ask("dynamic shell argument");
  const targets = args.filter((x) => !x.startsWith("-"));
  if (
    [
      "cat",
      "head",
      "tail",
      "wc",
      "ls",
      "pwd",
      "stat",
      "du",
      "file",
      "type",
      "which",
      "whoami",
      "echo",
      "printf",
    ].includes(name)
  ) {
    for (const x of targets) {
      const result = file(root, x, "read", true);
      if (result.decision !== "allow") return result;
    }
    return allow;
  }
  if (name === "git") {
    if (
      [
        "status",
        "diff",
        "log",
        "show",
        "ls-files",
        "rev-parse",
        "branch",
      ].includes(args[0]) &&
      !args.some((s) =>
        /^(-[cC]|--(?:output|ext-diff|textconv|exec|upload-pack|config|paginate))/i.test(
          s,
        ),
      ) &&
      (args[0] !== "branch" || args.length === 1)
    )
      return allow;
    return ask("Git changes or advanced Git options");
  }
  if (readOnly && name !== "curl") return ask("task restricts writes");
  if (
    ["rm", "rmdir", "del", "erase", "rd", "remove-item", "unlink"].includes(
      name,
    )
  ) {
    if (
      !targets.length ||
      args.some(
        (s) =>
          s.startsWith("-") &&
          !/^-(?:[rfRi]+|-|force|recurse|literalpath|path)$/i.test(s),
      )
    )
      return ask("unresolved deletion");
    for (const x of targets) {
      const result = file(root, x, "delete", true);
      if (result.decision !== "allow") return result;
    }
    return allow;
  }
  if (name === "curl") {
    let urls = 0;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (/^https?:\/\/[^@\s]+$/i.test(a)) {
        urls++;
        continue;
      }
      if (
        /^-[fsSL]+$/.test(a) ||
        ["--fail", "--silent", "--location", "--show-error"].includes(a)
      )
        continue;
      if (a === "-o" || a === "--output") {
        if (readOnly) return ask("task restricts writes");
        const result = file(root, args[++i] || "", "write", true);
        if (result.decision !== "allow") return result;
        continue;
      }
      return ask("network request with extra options");
    }
    if (urls === 1) return allow;
  }
  if (["npm", "pip", "pip3", "python", "python3"].includes(name)) {
    const rest = [...args];
    if (name.startsWith("python")) {
      if (rest.shift() !== "-m" || rest.shift() !== "pip")
        return ask("script or interpreter");
    }
    const op = rest.shift();
    if (
      ["install", "i", "ci"].includes(op) &&
      rest.every(
        (x) =>
          /^(?:@[\w-]+\/)?[a-z0-9][\w.-]*(?:(?:@|==)[\w.-]+)?$/i.test(x) ||
          [
            "--user",
            "--ignore-scripts",
            "--no-fund",
            "--no-audit",
            "--offline",
            "--save-dev",
            "-D",
          ].includes(x),
      )
    )
      return allow;
  }
  if (
    ["npm", "pnpm", "yarn"].includes(name) &&
    /^(?:run )?(?:test|build|lint|typecheck)$/.test(args.join(" "))
  )
    return allow;
  if (
    ["mkdir", "touch"].includes(name) &&
    targets.length &&
    args.every((x) => !x.startsWith("-") || x === "-p")
  ) {
    for (const x of targets) {
      const result = file(root, x, "write", true);
      if (result.decision !== "allow") return result;
    }
    return allow;
  }
  return ask("unrecognized or potentially modifying shell operation");
}
export function policy(root, name, input, task = "") {
  const readOnly = restricted.test(task);
  if (name === "bash" || name === "powershell")
    return shell(root, input.command, readOnly, name === "powershell");
  const write = ["edit", "write"].includes(name);
  const result = file(root, input.path ?? ".", write ? "write" : "read");
  if (write && result.decision === "allow" && readOnly)
    return ask("task restricts writes", "project");
  return result;
}
