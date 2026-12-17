const fs = require("node:fs"),
  path = require("node:path"),
  { pathToFileURL, fileURLToPath } = require("node:url");
const rpc = require("vscode-jsonrpc/node"),
  { spawn } = require("node:child_process");
module.exports = async function (a, file) {
  const py = /\.pyi?$/i.test(file),
    lang = py ? "python" : file.endsWith(".c") ? "c" : "cpp";
  if (!py && !process.env.HARNESS_CLANGD)
    throw Error(
      "Install clangd or set PI_CLANGD to an absolute clangd.exe path",
    );
  let p = py
    ? spawn(process.execPath, [
        require.resolve("pyright/langserver.index.js"),
        "--stdio",
      ])
    : spawn(process.env.HARNESS_CLANGD, [
        "--background-index=false",
        "--enable-config=false",
        "--log=error",
      ]);
  let err = "";
  p.stderr.on("data", (s) => (err = (err + s).slice(-800)));
  let c = rpc.createMessageConnection(
    new rpc.StreamMessageReader(p.stdout),
    new rpc.StreamMessageWriter(p.stdin),
  );
  let uri = pathToFileURL(file).href,
    rootUri = pathToFileURL(process.cwd()).href;
  let resolve,
    ready = new Promise((r) => (resolve = r));
  c.onNotification("textDocument/publishDiagnostics", (d) => {
    if (path.resolve(fileURLToPath(d.uri)).toLowerCase() === file.toLowerCase())
      resolve(d.diagnostics);
  });
  c.onRequest("workspace/configuration", (p) => p.items.map(() => null));
  c.onRequest("client/registerCapability", () => null);
  c.listen();
  const location = (u, r) => ({
    path: path.relative(process.cwd(), fileURLToPath(u)),
    line: r.start.line + 1,
    column: r.start.character + 1,
  });
  let timeout;
  async function query() {
    await c.sendRequest("initialize", {
      processId: null,
      rootUri,
      capabilities: { textDocument: { publishDiagnostics: {} } },
      workspaceFolders: [{ uri: rootUri, name: "workspace" }],
    });
    await c.sendNotification("initialized", {});
    await c.sendNotification("textDocument/didOpen", {
      textDocument: {
        uri,
        version: 1,
        languageId: lang,
        text: fs.readFileSync(file, "utf8"),
      },
    });
    const params = {
      textDocument: { uri },
      position: { line: (a.line || 1) - 1, character: (a.column || 1) - 1 },
    };
    if (a.action === "diagnostics")
      return (await ready)
        .slice(0, 80)
        .map((d) => ({
          ...location(uri, d.range),
          message: d.message,
          severity: d.severity,
        }));
    if (a.action === "type")
      return (
        (await c.sendRequest("textDocument/hover", params))?.contents ||
        "No type information"
      );
    const method = a.action === "symbols" ? "documentSymbol" : a.action;
    const items = await c.sendRequest("textDocument/" + method, {
      ...params,
      context: { includeDeclaration: true },
    });
    return [items || []]
      .flat()
      .slice(0, 200)
      .map((x) => ({
        name: x.name,
        ...location(
          x.location?.uri || x.targetUri || x.uri || uri,
          x.location?.range || x.targetRange || x.range,
        ),
      }));
  }
  try {
    return await Promise.race([
      query(),
      new Promise((_, reject) => {
        timeout = setTimeout(
          () => reject(Error("Language server timeout " + err)),
          18000,
        );
        p.on("error", reject);
        p.on("exit", () => reject(Error("Language server exited " + err)));
      }),
    ]);
  } finally {
    clearTimeout(timeout);
    c.dispose();
    p.kill();
  }
};
