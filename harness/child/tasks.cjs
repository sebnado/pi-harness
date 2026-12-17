const fs = require("node:fs"),
  path = require("node:path"),
  cp = require("node:child_process"),
  crypto = require("node:crypto");
const root = process.cwd();
function check(name) {
  if (!name || (name.includes(":") && !/^[A-Za-z]:[\\/][^:]*$/.test(name)))
    throw Error("Invalid project path");
  let p = path.resolve(name),
    rel = path.relative(root, p);
  if (
    path.isAbsolute(rel) ||
    rel
      .split(path.sep)
      .some((s) =>
        /^(\.\.|\.git|\.pi|\.codex|\.agents|\.ssh|\.aws|\.npmrc|\.env(?:\..*)?)$/i.test(
          s,
        ),
      )
  )
    throw Error("Restricted project path");
  for (let q = p; q !== root; q = path.dirname(q)) {
    if (fs.lstatSync(q, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error("Link denied");
    if (path.dirname(q) === q) throw Error("Invalid root");
  }
  return p;
}
function run(bin, args) {
  let r = cp.spawnSync(bin, args, {
    encoding: "utf8",
    maxBuffer: 8e6,
    windowsHide: true,
    timeout: 20000,
  });
  if (r.error || (r.status !== 0 && !(bin === "rg" && r.status === 1)))
    throw Error(r.error?.message || r.stderr || "Command failed");
  return r.stdout;
}
function snapshot() {
  let files = {};
  let names = fs.existsSync(".git")
    ? run("git", [
        "-c",
        "core.fsmonitor=false",
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
      ]).split("\0")
    : run("rg", ["--files", "--hidden", "-0"]).split("\0");
  let size = 0,
    count = 0,
    skipped = [];
  for (let name of new Set(names)) {
    if (!name) continue;
    let f;
    try {
      f = check(name);
    } catch {
      skipped.push(name);
      continue;
    }
    let st = fs.statSync(f, { throwIfNoEntry: false });
    if (!st?.isFile()) continue;
    if (st.size > 2e6 || size + st.size > 24e6 || count >= 10000) {
      skipped.push(name);
      continue;
    }
    size += st.size;
    count++;
    Object.defineProperty(files, name, {
      value: fs.readFileSync(f, "base64"),
      enumerable: true,
    });
  }
  return { files, skipped };
}
function language(a) {
  const ts = require("../../node_modules/typescript/lib/typescript.js"),
    file = check(a.path),
    options = {
      allowJs: true,
      checkJs: true,
      noEmit: true,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.NodeNext,
      skipLibCheck: true,
    };
  const config = fs.existsSync("tsconfig.json")
    ? path.join(root, "tsconfig.json")
    : null;
  let names = [file];
  if (config && path.dirname(config) === root) {
    let parsed = ts.parseJsonConfigFileContent(
      ts.readConfigFile(config, ts.sys.readFile).config,
      ts.sys,
      root,
    );
    Object.assign(options, parsed.options, { noEmit: true });
    names = [...new Set([...parsed.fileNames, file])];
  } else
    names.push(
      ...ts.sys
        .readDirectory(
          root,
          [".ts", ".tsx", ".js", ".jsx"],
          ["node_modules", ".git"],
          ["**/*"],
        )
        .slice(0, 500)
        .filter((p) => path.resolve(p) !== file),
    );
  const svc = ts.createLanguageService({
    ...ts.sys,
    getScriptFileNames: () => names,
    getScriptVersion: () => "0",
    getScriptSnapshot: (p) => {
      let t = ts.sys.readFile(p);
      if (t != null) return ts.ScriptSnapshot.fromString(t);
    },
    getCurrentDirectory: () => root,
    getCompilationSettings: () => options,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
  });
  let doc = svc.getProgram().getSourceFile(file);
  if (!doc) throw Error("Cannot load file");
  let loc = (f, pos) => {
    let d = svc.getProgram().getSourceFile(f);
    let l = d?.getLineAndCharacterOfPosition(pos);
    return {
      path: path.relative(root, f),
      line: l && l.line + 1,
      column: l && l.character + 1,
    };
  };
  if (a.action === "diagnostics")
    return [
      ...svc.getSyntacticDiagnostics(file),
      ...svc.getSemanticDiagnostics(file),
    ]
      .slice(0, 80)
      .map((d) => ({
        ...loc(file, d.start || 0),
        code: d.code,
        message: ts.flattenDiagnosticMessageText(d.messageText, " "),
      }));
  if (a.action === "symbols")
    return svc
      .getNavigationBarItems(file)
      .flatMap((x) => [x, ...x.childItems])
      .slice(0, 120)
      .map((x) => ({
        name: x.text,
        kind: x.kind,
        ...loc(file, x.spans[0].start),
      }));
  let pos = doc.getPositionOfLineAndCharacter(a.line - 1, a.column - 1);
  if (a.action === "type")
    return ts.displayPartsToString(
      svc.getQuickInfoAtPosition(file, pos)?.displayParts,
    );
  return (
    (a.action === "definition"
      ? svc.getDefinitionAtPosition(file, pos)
      : svc.getReferencesAtPosition(file, pos)) || []
  )
    .slice(0, 200)
    .map((r) => loc(r.fileName, r.textSpan.start));
}
function main(op, a) {
  if (op === "snapshot") return snapshot();
  if (op === "restore") {
    for (let { name, expected } of a.changes) {
      let p = check(name);
      if ((fs.existsSync(p) ? fs.readFileSync(p, "base64") : null) !== expected)
        throw Error("File changed since checkpoint: " + name);
    }
    for (let { name, prior } of a.changes) {
      let p = check(name);
      if (prior === null) fs.unlinkSync(p);
      else {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, Buffer.from(prior, "base64"));
      }
    }
    return a.changes.length;
  }
  if (op === "code")
    return /\.(pyi?|cpp|cc|cxx|c|h|hpp|hh|hxx)$/i.test(a.path)
      ? require("./lsp.cjs")(a, check(a.path))
      : language(a);
  let p = check(a.path || ".");
  if (op === "ls")
    return fs
      .readdirSync(p, { withFileTypes: true })
      .slice(0, 500)
      .map((x) => x.name + (x.isDirectory() ? "/" : ""));
  if (op === "grep" || op === "find")
    return run("rg", [
      "--color",
      "never",
      "--max-columns",
      "400",
      "--glob",
      "!.env*",
      ...(op === "grep"
        ? ["-n", "-e", a.pattern]
        : ["--files", "-g", a.pattern]),
      "--",
      p,
    ]).slice(0, 24000);
  if (op === "read") {
    if (fs.statSync(p).size > 8e6)
      throw Error("Over 8 MB. Use a targeted shell query.");
    let lines = fs.readFileSync(p, "utf8").split("\n"),
      i = Math.max(0, (a.offset || 1) - 1);
    return {
      total: lines.length,
      text: lines
        .slice(i, i + (a.limit || 300))
        .join("\n")
        .slice(0, 30000),
    };
  }
  if (op === "asset") {
    if (fs.statSync(p).size > 6e6) throw Error("Asset too large");
    return fs.readFileSync(p, "base64");
  }
  if (op === "write" || op === "edit") {
    let s = a.content;
    if (op === "edit") {
      s = fs.readFileSync(p, "utf8");
      for (const e of a.edits || [a]) {
        let old = e.oldText,
          next = e.newText;
        if (!old || typeof next !== "string")
          throw Error("Expected oldText and newText");
        if (!s.includes(old) && s.includes("\r\n")) {
          old = old.replace(/\r?\n/g, "\r\n");
          next = next.replace(/\r?\n/g, "\r\n");
        }
        if (s.split(old).length !== 2)
          throw Error("Expected one match for oldText");
        s = s.replace(old, () => next);
      }
    }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, s);
    return { path: a.path, bytes: Buffer.byteLength(s) };
  }
  throw Error("Unknown operation");
}
let data = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (s) => (data += s));
process.stdin.on("end", async () => {
  try {
    let { op, args } = JSON.parse(data);
    process.stdout.write(JSON.stringify(await main(op, args)));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
});
