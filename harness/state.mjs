import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { hash } from "./runtime.mjs";
const read = (p, def) =>
  fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : def;
const save = (p, s) => {
  let tmp = p + "." + randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, p);
};
export class State {
  constructor(r, session) {
    this.r = r;
    this.dir = r.state;
    this.planFile = path.join(
      this.dir,
      "plan-" + hash(session).slice(0, 16) + ".json",
    );
    this.memFile = path.join(this.dir, "memory.json");
  }
  get plan() {
    return read(this.planFile, []);
  }
  update(steps) {
    if (
      !Array.isArray(steps) ||
      steps.length > 30 ||
      steps.some(
        (s) =>
          !s.task?.trim() ||
          s.task.length > 300 ||
          !["pending", "active", "done", "blocked"].includes(s.status),
      ) ||
      steps.filter((s) => s.status === "active").length > 1
    )
      throw Error("Use up to 30 steps and one active step");
    save(this.planFile, steps);
    return steps;
  }
  memory({ action, key, value, query = "" }) {
    let list = read(this.memFile, []);
    if (action === "search")
      return list
        .filter((x) =>
          (x.key + " " + x.value).toLowerCase().includes(query.toLowerCase()),
        )
        .slice(0, 30);
    if (!key?.trim() || key.length > 80) throw Error("Use a short key");
    list = list.filter((x) => x.key !== key);
    if (action === "save") {
      if (
        !value?.trim() ||
        value.length > 1200 ||
        /(?:password|token|secret|api[_ -]?key)\s*[:=]|PRIVATE KEY|sk-[\w-]{15}/i.test(
          value + key,
        )
      )
        throw Error("Save only brief non-secret notes");
      list.unshift({ key, value });
    } else if (action !== "delete") throw Error("Unknown action");
    save(this.memFile, list.slice(0, 100));
    return { key, action };
  }
  audit(tool, decision, command = "") {
    fs.appendFileSync(
      path.join(this.dir, "audit.jsonl"),
      JSON.stringify({ at: new Date(), tool, decision, hash: hash(command) }) +
        "\n",
    );
  }
  list() {
    return fs
      .readdirSync(this.dir)
      .filter((s) => /^\d+-[\da-f]{8}\.gz$/.test(s))
      .sort()
      .reverse();
  }
  async begin() {
    if (!this.starting)
      this.starting = this.r
        .helper("snapshot")
        .catch((e) => ({ error: e.message }));
    return this.starting;
  }
  async finish() {
    if (!this.starting) return;
    let before = await this.starting;
    this.starting = null;
    if (before.error) return { error: before.error };
    const after = await this.r.helper("snapshot"),
      skipped = new Set([...before.skipped, ...after.skipped]),
      changes = [];
    for (let name of new Set([
      ...Object.keys(before.files),
      ...Object.keys(after.files),
    ])) {
      if (skipped.has(name)) continue;
      let prior = Object.hasOwn(before.files, name) ? before.files[name] : null,
        next = Object.hasOwn(after.files, name) ? after.files[name] : null;
      if (prior !== next)
        changes.push({ name, prior, after: next === null ? null : hash(next) });
    }
    if (!changes.length) return { skipped: skipped.size };
    let id = Date.now() + "-" + randomUUID().slice(0, 8) + ".gz";
    fs.writeFileSync(
      path.join(this.dir, id),
      gzipSync(JSON.stringify(changes)),
      { flag: "wx" },
    );
    for (let old of this.list().slice(20)) fs.rmSync(path.join(this.dir, old));
    return { id, changed: changes.map((x) => x.name), skipped: skipped.size };
  }
  entries(id) {
    if (!id || !this.list().includes(id)) throw Error("Checkpoint not found");
    return JSON.parse(gunzipSync(fs.readFileSync(path.join(this.dir, id))));
  }
  async undo(id) {
    if ([...this.r.jobs.values()].some((j) => !j.result))
      throw Error("Stop background commands before undo");
    let changes = this.entries(id),
      current = await this.r.helper("snapshot");
    for (let c of changes) {
      c.expected = Object.hasOwn(current.files, c.name)
        ? current.files[c.name]
        : null;
      if (
        current.skipped.includes(c.name) ||
        (c.expected === null ? null : hash(c.expected)) !== c.after
      )
        throw Error("Refusing to overwrite later edits to " + c.name);
    }
    let n = await this.r.helper("restore", { changes });
    fs.rmSync(path.join(this.dir, id));
    return n;
  }
}
