import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inside } from "./runtime.mjs";
import { instructions } from "./native-policy.mjs";

const bridge = path.join(os.homedir(), ".pi-delegate");
const python = path.join(bridge, "venv", "Scripts", "python.exe");

// Reuse Delegate's certificate pin, routes and credential store. Nothing from
// the project is interpolated into Python source, argv or the environment.
const gateway = path.join(import.meta.dirname, "gateway.py");

export function profile() {
  // Match the active worker so review never asks the gateway to evict its model.
  for (const file of [
    process.env.PI_HARNESS_WORKER === "1" &&
      path.join(process.env.PI_CODING_AGENT_DIR || bridge, "meta"),
    path.join(bridge, "jobs", "scheduler.json"),
  ]) {
    if (!file) continue;
    try {
      const { model } = JSON.parse(fs.readFileSync(file, "utf8"));
      if (["q5", "iq4", "flash"].includes(model)) return model;
    } catch {}
  }
  return "q5";
}

export async function decide(request, signal) {
  if (!fs.existsSync(python)) throw Error("Pi Delegate is not installed");
  const child = spawn(python, ["-I", "-B", gateway], {
    cwd: bridge,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(120000)])
      : AbortSignal.timeout(120000),
  });
  const response = await new Promise((resolve, reject) => {
    let output = "";
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.stdout.setEncoding("utf8").on("data", (part) => (output += part));
    child.on("close", (code) =>
      code === 0
        ? resolve(output)
        : reject(Error("Local reviewer offline or invalid reply")),
    );
    child.stdin.end(
      JSON.stringify({
        model: request.model,
        temperature: 0,
        max_tokens: 256,
        response_format: { type: "json_object" },
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          { role: "system", content: instructions },
          { role: "user", content: JSON.stringify(request) },
        ],
      }),
    );
  });
  const { result, status } = JSON.parse(response);
  if (status) throw Error("Local reviewer HTTP " + status);
  return result;
}

function inspect(root, relative) {
  if (
    typeof relative !== "string" ||
    path.isAbsolute(relative) ||
    relative.includes(":")
  )
    return null;
  const file = path.resolve(root, relative);
  if (!inside(root, file)) return null;
  try {
    const target = fs.realpathSync.native(file);
    if (!inside(root, target)) return null;
    const info = fs.statSync(target);
    if (!info.isFile() || info.nlink !== 1 || info.size > 32768) return null;
    return { path: relative, text: fs.readFileSync(target, "utf8") };
  } catch {
    return null;
  }
}

export async function review(request, signal, predict = decide) {
  let result = await predict(request, signal);
  if (result?.choice === "inspect") {
    const file = inspect(request.cwd, result.path);
    result = await predict(
      { ...request, inspection: file || "File unavailable. Decide now." },
      signal,
    );
    if (file && inspect(request.cwd, file.path)?.text !== file.text)
      throw Error("File changed during review");
    if (result?.choice === "reuse") result = { ...result, choice: "allow" };
  }
  if (
    !["ask", "allow", "reuse", "deny"].includes(result?.choice) ||
    typeof result.reason !== "string" ||
    !result.reason.trim()
  )
    throw Error("Invalid review decision");
  return { choice: result.choice, reason: result.reason.slice(0, 450) };
}
