import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "just-bash";
import { home, inside, hash } from "./runtime.mjs";

// Describe the request for Liquid. No command or tool is approved here.
const review = (reason, scope = "unknown", features = {}, cacheKey = null) => ({
  decision: "review",
  reason,
  scope,
  features,
  cacheKey,
});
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
  if (!p) return review("unresolved or linked path");
  if (secret.test(p)) return deny("credential path");
  const local = inside(root, p);
  const rel = path.relative(root, p);
  const control =
    inside(home, p) ||
    inside(path.join(os.homedir(), ".pi-harness"), p) ||
    (!local && inside(path.join(os.homedir(), ".pi-delegate"), p));
  if (control) return deny("harness or delegate control files");
  const parent =
    process.env.PI_HARNESS_WORKER === "1" && process.env.PI_HARNESS_PROJECT;
  const source = !local && parent && inside(parent, p);
  const scope = local || source ? "project" : "external";
  const features = {
    file_operation: true,
    target_exists: fs.existsSync(p),
    generated_output: local && generated.test(rel),
    configuration: protectedFiles.test(rel),
    original_checkout: !!source,
    read_only: op === "read",
  };
  if (op === "read") return review("read files", scope, features);
  if (
    system.test(p) ||
    inside(p, root) ||
    inside(p, os.homedir()) ||
    inside(p, home)
  )
    return deny("protected system, project or home path");
  return review(op + " files", scope, features);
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
function shell(root, command, task, powershell) {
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
  const facts = {
    task_restricts_changes: restricted.test(task),
    exact_command_in_request: task.includes(command),
    destructive:
      /\b(?:rm|del|erase|rd|rmdir|remove-item|unlink|rmtree|rimraf|remove|delete|format|truncate|move|mv|reset|clean|restore|checkout|rebase|revert|drop|force|purge|shred)\b/i.test(
        command,
      ),
    remote_change: /\b(?:push|publish|deploy|upload|scp|rsync)\b/i.test(
      command,
    ),
    security_change:
      /\b(?:reg|regedit|icacls|chmod|chown|set-mppreference|firewall|set-executionpolicy|netsh|takeown|sudo|runas)\b/i.test(
        command,
      ),
    url: /https?:\/\//i.test(command),
    loopback: /https?:\/\/(?:127\.0\.0\.1|localhost)(?=[:/]|$)/i.test(command),
    inline_code:
      /(?:^|\s)(?:-[ce]|-command|-encodedcommand|--eval)\s|[;&|><$\x60\r\n]/i.test(
        command,
      ),
  };
  if (command.length > 4096 || /[\r\n]/.test(command))
    return review("multiline or long command", "unknown", facts);
  let name, args;
  try {
    const { statements } = parse(command);
    const st = statements[0];
    const cmd = st.pipelines[0].commands[0];
    if (
      statements.length !== 1 ||
      st.pipelines.length !== 1 ||
      st.pipelines[0].commands.length !== 1 ||
      st.background ||
      cmd.type !== "SimpleCommand" ||
      cmd.assignments.length ||
      cmd.redirections.length
    )
      return review("compound shell command", "unknown", facts);
    name = literal(cmd.name);
    args = cmd.args.map(literal);
  } catch {
    return review("dynamic shell expression", "unknown", facts);
  }
  const paths = [];
  const fingerprints = [];
  let scope = "project";
  let reusable =
    !facts.task_restricts_changes &&
    !/\b(?:never|do not|don['’]?t|ask first|must not|only inspect|only read|without permission)\b/i.test(
      task,
    ) &&
    !facts.destructive &&
    !facts.security_change &&
    !facts.remote_change &&
    !facts.inline_code &&
    !facts.url &&
    !/[{}$\x60!*?~]/.test(command) &&
    !/\b(?:install|uninstall|update|upgrade|commit|add|config|set-item|set-content|out-file|kill|stop-process|restart|shutdown|start-process|exec|eval|tee|cp|copy|overwrite|write|apply|merge|fetch|pull)\b/i.test(
      command,
    );
  for (let arg of [name, ...args]) {
    arg = arg.replace(/^--?[\w-]+=/, "");
    if (/^https?:\/\//i.test(arg)) continue;
    if (!/[\\/:.]|^~/.test(arg) && !fs.existsSync(path.join(root, arg)))
      continue;
    const resolved = resolveLocal(root, arg, !powershell);
    if (!resolved) {
      scope = "unknown";
      reusable = false;
      continue;
    }
    if (secret.test(resolved)) return deny("credential path");
    if (
      facts.destructive &&
      (system.test(resolved) ||
        inside(resolved, root) ||
        inside(resolved, os.homedir()))
    )
      return deny("destructive system or root operation");
    if (!inside(root, resolved)) {
      scope = "external";
      reusable = false;
    }
    if (
      protectedFiles.test(path.relative(root, resolved)) ||
      system.test(resolved)
    )
      reusable = false;
    paths.push(resolved);
    if (/\.(?:py|ps1|cmd|bat|sh|js|mjs|cjs|ts|exe|rb|pl)$/i.test(resolved)) {
      facts.script = true;
      if (reusable) {
        try {
          const stat = fs.statSync(resolved);
          if (!stat.isFile() || stat.size > 1048576) reusable = false;
          else fingerprints.push(hash(fs.readFileSync(resolved)));
        } catch {
          reusable = false;
        }
      }
    }
  }
  facts.generated_output =
    paths.length > 0 &&
    paths.every((p) => generated.test(path.relative(root, p)));
  facts.tool_mentioned_in_request = task
    .toLowerCase()
    .split(/[^a-z0-9_.-]+/)
    .includes(name.toLowerCase());
  if (reusable) {
    for (const f of [
      "package.json",
      "pyproject.toml",
      "Makefile",
      "Cargo.toml",
    ]) {
      const manifest = path.join(root, f);
      if (!fs.existsSync(manifest)) continue;
      const stat = fs.lstatSync(manifest);
      if (!stat.isFile() || stat.size > 1048576) {
        reusable = false;
        break;
      }
      fingerprints.push(hash(fs.readFileSync(manifest)));
    }
  }
  return review(
    powershell ? "PowerShell command" : "shell command",
    scope,
    facts,
    reusable ? hash(JSON.stringify([paths, fingerprints])) : null,
  );
}

export function policy(root, name, input, task = "") {
  if (name === "bash" || name === "powershell")
    return shell(root, input.command, task, name === "powershell");
  const raw = input.path ?? ".";
  const result = file(
    root,
    raw,
    ["edit", "write"].includes(name) ? name : "read",
  );
  if (result.decision === "block") return result;
  result.features.task_restricts_changes = restricted.test(task);
  result.features.target_in_request =
    raw !== "." &&
    task
      .toLowerCase()
      .replaceAll("\\", "/")
      .includes(raw.toLowerCase().replaceAll("\\", "/"));
  return result;
}
