import fs from "node:fs";
import path from "node:path";
import { hash, workspace } from "./runtime.mjs";
import { profile, review } from "./reviewer.mjs";

const lifetime = 30 * 86400000;

function transcript(ctx) {
  const entries = ctx.sessionManager?.getBranch?.() ?? [];
  return entries
    .slice(-16)
    .flatMap(({ message }) => {
      if (
        !message ||
        !["user", "assistant", "toolResult"].includes(message.role)
      )
        return [];
      const parts =
        typeof message.content === "string"
          ? [{ type: "text", text: message.content }]
          : message.content || [];
      const text = parts
        .flatMap((part) => {
          if (part.type === "text") return [part.text];
          if (part.type === "toolCall")
            return [JSON.stringify([part.name, part.arguments])];
          return [];
        })
        .join("\n");
      return text ? [{ role: message.role, text: text.slice(0, 1200) }] : [];
    })
    .slice(-6);
}

export class ReviewError extends Error {}

export class Approvals {
  constructor(r, worker = false, predict, native = false) {
    this.native = native;
    this.root = r.root;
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
    const mode = this.mode();
    const external = scope && !granted;
    if (!native && !external && !a.network) return "MXC";
    const actor = this.worker ? "worker" : "parent";
    const tool = native?.tool ?? "terminal";
    const input = native?.input ?? a;
    const project =
      (this.worker && process.env.PI_HARNESS_PROJECT) || this.root;
    const kind = external ? "single external read" : tool;
    const request = {
      cwd: this.root,
      project,
      actor,
      tool,
      input,
      task,
      execution: native
        ? "native"
        : { sandbox: "MXC", network: !!a.network, extraRead: scope },
    };
    const id = hash(JSON.stringify(["review-v2", request]));
    const previous = this.learned().get(id);
    const audit = (outcome, extra = {}) =>
      this.append(this.log, {
        id: id.slice(0, 12),
        actor,
        kind,
        mode,
        outcome,
        ...extra,
      });
    const remember = (action) =>
      this.append(this.history, { id, kind, action, summary: tool });
    const shell = ["bash", "powershell", "terminal"].includes(tool);
    const repeatable = shell && !external && !previous?.no;
    if (mode === "auto" && repeatable && previous?.reuse) {
      audit("reused " + previous.reuse);
      return "remembered " + previous.reuse;
    }
    const started = performance.now();
    const model = profile();
    let verdict, issue;
    if (mode !== "off") {
      try {
        verdict = await review(
          {
            ...request,
            model,
            context: transcript(ctx),
            history: {
              approved: previous?.yes || 0,
              denied: previous?.no || 0,
            },
          },
          signal,
          this.predict,
        );
      } catch (error) {
        issue =
          error.name === "AbortError" ? "Review timed out" : error.message;
      }
    } else issue = "Manual review";
    signal?.throwIfAborted();
    const event = {
      model,
      ms: Math.round(performance.now() - started),
      choice: verdict?.choice,
      issue,
    };
    if (mode === "auto" && verdict) {
      if (verdict.choice === "deny") {
        audit("model denied", event);
        throw new ReviewError("Reviewer denied this action. " + verdict.reason);
      }
      if (
        !external &&
        !previous?.no &&
        ["allow", "reuse"].includes(verdict.choice)
      ) {
        if (repeatable && verdict.choice === "reuse") remember("model");
        audit("auto", event);
        return "auto";
      }
    }
    const explanation =
      issue || (previous?.no ? "Previously denied. " : "") + verdict.reason;
    if (this.worker || !ctx.hasUI) {
      audit("needs approval", event);
      throw new ReviewError("Approval required. " + explanation);
    }
    const options = ["Deny", "Approve once"];
    if (repeatable && verdict?.choice === "reuse")
      options.push("Approve and remember for 30 days");
    const title = [
      model + " · " + (verdict?.choice || "manual"),
      explanation,
      "Working directory " + this.root,
      tool + " " + JSON.stringify(input),
    ].join("\n");
    const selected = await ctx.ui.select(title, options, { signal });
    signal?.throwIfAborted();
    const action = ["deny", "once", "approve"][options.indexOf(selected)];
    if (action) remember(action);
    audit(action || "cancelled", event);
    if (!action)
      throw new ReviewError(
        "Approval dialog cancelled. No decision recorded. Wait for explicit approval before retrying.",
      );
    if (action === "deny") throw new ReviewError("User denied this action.");
    return "approved " + action;
  }
}
