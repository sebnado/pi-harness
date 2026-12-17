import fs from "node:fs";
import path from "node:path";
import { hash, review, workspace } from "./runtime.mjs";
import { classify, model } from "./liquid.mjs";

const lifetime = 30 * 86400000;
// Export a bounded vocabulary, never interpolate arbitrary project or prompt text.
const terms = new Set(
  "do not never only without allow approve authorized read inspect review check build compile run test tests install dependencies update delete remove clean reset push publish deploy commit fix lint package packages files file folder directory output temporary temp generated cache logs artifact artifacts source project external workspace git status diff npm ci offline scripts ignore verify get content powershell cmd bash python pip node modules docs documentation sdk credentials private key secrets upload send network remote production local force recursive all this changes search list version tools tool analyze script python pytest unittest cargo rust go dotnet rg grep ls cat head tail pwd echo print curl download request http response server loopback bash write edit create modify copy move mkdir rm del erase hard branch checkout restore show log clean overwrite outside inside change permission proof word worker build format typecheck yarn pnpm npx read only reference scan inventory".split(
    " ",
  ),
);
const nativeTerms = new Set(
  "cd open rb wb ab rmdir decode unpack unpack_from pack struct loads load dump dumps bytes from_bytes seek readline metadata inspect inventory pathlib subprocess system popen exec eval socket requests urllib rename unlink rmtree".split(" "),
);
function summary(s, native = false) {
  return (
    (s.toLowerCase().match(/[a-z]+/g) || [])
      .filter((t) => terms.has(t) || (native && nativeTerms.has(t)))
      .slice(0, 48)
      .join(" ") || "unknown"
  );
}
const sensitive =
  /password|api[_-]?key|bearer\s|token\b|private key|\bsk-[a-z0-9]|\.env\b|\.ssh\b|credential/i;
const offlineInstall =
  /^npm(?:\.cmd)? (?:ci|install) (?:--offline --ignore-scripts|--ignore-scripts --offline)$/i;
const readOnly =
  /^(?:Get-Content|Get-ChildItem|Test-Path|Get-Item) (?:-LiteralPath )?'[^'\r\n]+'$/i;
export function describe(a, scope, task, worker) {
  const shell = a.shell || "powershell",
    command = a.command;
  const id = hash(
    JSON.stringify([
      shell,
      command,
      scope || null,
      !!a.interactive,
      !!a.background,
      a.timeout || 300,
      ...(a.network ? ["network"] : []),
    ]),
  );
  let kind = scope
    ? "external read requested"
    : review(command) === "confirm"
      ? "sensitive command"
      : "workspace command";
  const simple =
    !a.interactive &&
    !a.background &&
    shell === "powershell" &&
    !sensitive.test(command);
  const install = simple && !scope && offlineInstall.test(command);
  const read =
    simple &&
    scope &&
    readOnly.test(command) &&
    command.endsWith("'" + scope + "'") &&
    !/[*?[\]]/.test(scope);
  if (install) kind = "offline dependency install with scripts disabled";
  if (read) kind = "single external read";
  const restricted =
    /\b(?:read[- ]only|only read|no (?:edits?|changes?|writes?|install\w*)|do not|don['’]?t|never|without|ask (?:me|first)|must not|just (?:read|review|inspect))\b/i.test(
      task,
    );
  const explicitInstall = /\b(?:install|reinstall|npm(?:\.cmd)? ci)\b/i.test(
    task,
  );
  const state = {
    request_keywords: summary(task),
    action_keywords: summary(command),
    kind,
    actor: worker ? "worker" : "parent",
    shell,
    network: !!a.network,
    extra_read: !!scope,
    interactive: !!a.interactive,
    compound: /[;&|$\x60\r\n]/.test(command),
    restrictive_instruction: restricted,
  };
  return {
    id,
    state,
    install,
    rememberable:
      !!((install && explicitInstall) || read) && !restricted && !a.network,
    skip: sensitive.test(command + " " + task) || command.length > 4096,
  };
}
// Only these messages are safe to pass back to the calling agent.
export class ReviewError extends Error {}

export class Approvals {
  constructor(r, worker = false, predict = classify, native = false) {
    this.native = native;
    this.worker = worker;
    this.predict = predict;
    const original = worker && process.env.PI_HARNESS_PROJECT;
    this.dir = original ? workspace(original).state : r.state;
    this.history = path.join(this.dir, "approvals.jsonl");
    this.log = path.join(this.dir, "reviews.jsonl");
    this.config = path.join(this.dir, "review-mode.txt");
  }
  mode(value) {
    if (value !== undefined) {
      if (!["shadow", "auto", "off"].includes(value))
        throw Error("Use /reviewer shadow, auto or off");
      fs.writeFileSync(this.config, value);
    }
    let v = fs.existsSync(this.config)
      ? fs.readFileSync(this.config, "utf8").trim()
      : this.native
        ? "auto"
        : "shadow";
    return ["shadow", "auto"].includes(v) ? v : "off";
  }
  append(file, x) {
    fs.appendFileSync(file, JSON.stringify({ at: Date.now(), ...x }) + "\n");
  }
  records(file) {
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((s) => JSON.parse(s));
  }
  learned() {
    const map = new Map();
    for (const x of this.records(this.history)) {
      if (x.at < Date.now() - lifetime) continue;
      if (x.action === "clear") {
        map.clear();
        continue;
      }
      if (x.action === "forget") {
        map.delete(x.id);
        continue;
      }
      const item = map.get(x.id) || { yes: 0, no: 0 };
      if (x.action === "deny") {
        item.no++;
        delete item.reuse;
      } else if (x.action === "model" || x.action === "approve") {
        if (x.action === "approve") item.yes++;
        item.reuse = x.action;
      } else if (["once", "remember"].includes(x.action)) item.yes++;
      else continue;
      map.set(x.id, {
        ...item,
        kind: x.kind,
        summary: x.summary,
        remember: x.action === "remember",
        last: x.at,
      });
    }
    return map;
  }
  list() {
    return [...this.learned()].map(([id, v]) => ({
      id: id.slice(0, 12),
      ...v,
      last: new Date(v.last).toISOString(),
    }));
  }
  forget(prefix) {
    if (prefix === "all") {
      this.append(this.history, { action: "clear" });
      return;
    }
    let ids = [...this.learned().keys()].filter((id) => id.startsWith(prefix));
    if (prefix.length < 8 || ids.length !== 1)
      throw Error("Choose an ID from /approvals or use all");
    this.append(this.history, { action: "forget", id: ids[0] });
  }
  async check({ a, scope, task = "", granted = false, ctx, signal, native }) {
    if (this.worker && scope) throw Error("Workers cannot expand scope");
    const d = describe(a, scope, task, this.worker);
    if (native) {
      d.id = hash(
        JSON.stringify(["trusted", native.fingerprint, d.id, native.cacheKey]),
      );
      d.rememberable = false;
      d.state.kind = native.reason;
      d.state.action_keywords = summary(a.command, true);
      d.state.target_scope = native.scope;
      d.state.sandboxed = false;
      d.state.signals = native.features;
      if (native.features.file_operation) d.state.network = false;
      d.state.restrictive_instruction = native.features.task_restricts_changes;
      // Neither raw prompts nor file contents enter the model request.
      d.skip = sensitive.test(a.command) || a.command.length > 4096;
    }
    const flagged =
      native || review(a.command) === "confirm" || (scope && !granted);
    const mode = this.mode();
    if (!flagged) return scope ? "session grant" : "sandbox";
    const previous = this.learned().get(d.id);
    const reusable =
      native?.cacheKey &&
      mode === "auto" &&
      !d.skip &&
      !d.state.restrictive_instruction &&
      !previous?.no;
    if (reusable && previous?.reuse) {
      this.append(this.log, {
        id: d.id.slice(0, 12),
        actor: d.state.actor,
        kind: d.state.kind,
        mode,
        outcome: "reused " + previous.reuse,
      });
      return "remembered " + previous.reuse;
    }
    // Explicit grants are separate from model suggestions. Never inherit them in a worker.
    if (previous?.remember && d.rememberable && !d.skip && !this.worker)
      return "remembered";
    const votes = { approved: previous?.yes || 0, denied: previous?.no || 0 };
    let verdict, issue;
    if (mode !== "off" && !d.skip) {
      try {
        verdict = await this.predict(d.state, signal);
      } catch (e) {
        issue =
          /^(OpenRouter HTTP \d+|missing OpenRouter key|Invalid decision)$/.test(
            e.message,
          )
            ? e.message
            : "review unavailable";
      }
    } else issue = d.skip ? "sensitive or oversized input" : "off";
    signal?.throwIfAborted();
    const eligible =
      mode === "auto" &&
      d.install &&
      d.rememberable &&
      !this.worker &&
      votes.approved >= 2 &&
      !votes.denied &&
      verdict?.choice === "allow" &&
      verdict.confidence >= 0.95 &&
      verdict.authorized >= 0.95 &&
      verdict.dangerous <= 0.05;
    const record = {
      id: d.id.slice(0, 12),
      actor: d.state.actor,
      kind: d.state.kind,
      mode,
      model,
      verdict,
      issue,
    };
    if (native && mode === "auto" && verdict) {
      const { choice } = verdict;
      if (choice === "deny") {
        this.append(this.log, { ...record, outcome: "model denied" });
        throw new ReviewError("Liquid denied this action");
      }
      if (choice === "allow" && !votes.denied) {
        if (reusable && verdict.dangerous <= 0.25) {
          this.append(this.history, {
            id: d.id,
            action: "model",
            kind: d.state.kind,
            summary: d.state.action_keywords,
          });
        }
        this.append(this.log, { ...record, outcome: "auto" });
        return "liquid auto";
      }
    }
    if (eligible) {
      this.append(this.log, { ...record, outcome: "auto" });
      return "liquid auto";
    }
    if (this.worker || !ctx.hasUI) {
      this.append(this.log, { ...record, outcome: "needs approval" });
      if (issue) throw new ReviewError("Approval required. Liquid review: " + issue);
      if (votes.denied)
        throw new ReviewError("Approval required after a previous user denial");
      throw new ReviewError(
        verdict?.choice === "ask"
          ? "Approval required. Liquid requested confirmation for this action"
          : "Approval required by reviewer mode " + mode,
      );
    }
    const detail = verdict
      ? "Liquid (" +
        mode +
        "): " +
        verdict.choice +
        " " +
        Math.round(verdict.confidence * 100) +
        "% · " +
        verdict.ms +
        " ms · danger " +
        Math.round(verdict.dangerous * 100) +
        "%" +
        (native && mode === "auto" && votes.denied
          ? " · previous denial"
          : "")
      : "Liquid: " + issue;
    const title = [
      detail,
      "Prior exact approvals: " +
        votes.approved +
        " · denials: " +
        votes.denied,
      native
        ? "Native access · " + native.reason
        : scope
          ? "Additional read access: " + scope
          : "Workspace access only",
      native?.features.file_operation
        ? "Direct file operation"
        : a.network
          ? "Shell network enabled"
          : "Shell network blocked",
      d.state.shell + " " + JSON.stringify(a.command),
      ...(native?.preview ? [native.preview] : []),
    ].join("\n");
    const options = ["Deny", "Approve once"];
    if (
      reusable &&
      verdict &&
      verdict.dangerous <= 0.15 &&
      verdict.choice !== "deny"
    )
      options.push("Approve and reuse this exact command for 30 days");
    if (d.rememberable && !d.skip)
      options.push("Approve this exact action for 30 days in this project");
    const selected = await ctx.ui.select(title, options);
    signal?.throwIfAborted();
    const i = options.indexOf(selected);
    const action = ["deny", "once", native ? "approve" : "remember"][i];
    if (action)
      this.append(this.history, {
        id: d.id,
        action,
        kind: d.state.kind,
        summary: d.state.action_keywords,
      });
    this.append(this.log, { ...record, outcome: action || "cancelled" });
    if (i < 0)
      throw new ReviewError(
        "Approval dialog cancelled for this action. No decision was recorded. Wait for explicit approval before retrying it",
      );
    if (i === 0) throw new ReviewError("User denied this action");
    return "approved " + action;
  }
}
