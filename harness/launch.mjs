// One entry point for Windows and Git Bash, with explicit per-process modes.
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
const root = path.resolve(import.meta.dirname, "..");
const cli = path.join(
  root,
  "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
);
const args = process.argv.slice(2);
const modes = ["--network", "--trusted", "--yolo"];
const mode = modes.includes(args[0])
  ? args.shift()
  : "--sandbox";
if (modes.includes(args[0]))
  throw Error("Choose one Pi mode.");
const manage = [
  "mcp",
  "install",
  "remove",
  "uninstall",
  "update",
  "list",
  "config",
].includes(args[0]);
// Tell upstream Pi to update this local package, including "update --all".
process.env.PI_HARNESS_UPDATER = path.join(import.meta.dirname, "update.cjs");
process.env.PI_SELF_UPDATE_COMMAND =
  "node -e require(process.env.PI_HARNESS_UPDATER) {version}";
delete process.env.PI_HARNESS_WORKER;
delete process.env.PI_HARNESS_PROJECT;
delete process.env.PI_HARNESS_GIT;
delete process.env.PI_HARNESS_NETWORK;
delete process.env.PI_HARNESS_TRUSTED_WORKERS;
const flags = [];
if (!manage) {
  flags.push("-e", path.join(import.meta.dirname, "goal.mjs"));
  if (mode === "--trusted" || mode === "--yolo") {
    const reviewed = mode === "--trusted";
    if (reviewed) {
      await import("./trusted.mjs");
      const guard = path.join(import.meta.dirname, "trusted.ts");
      fs.accessSync(guard, fs.constants.R_OK);
      flags.push("-e", guard);
    }
    process.env.PI_HARNESS_TRUSTED_WORKERS = reviewed ? "1" : "yolo";
    console.error(
      reviewed
        ? "Pi trusted mode: reviewed native tools for parent and new workers. No OS sandbox."
        : "WARNING: --yolo disables harness review and sandboxing for parent and new workers. Full Windows user access.",
    );
  } else {
    if (mode === "--network") process.env.PI_HARNESS_NETWORK = "1";
    flags.push(
      "--no-approve",
      "--no-builtin-tools",
      "--no-extensions",
      "-e",
      path.join(import.meta.dirname, "index.ts"),
      "-e",
      "builtin:mcp",
    );
    const notify = path.join(
      os.homedir(),
      ".pi/agent/extensions/pi-delegate-notify.ts",
    );
    if (fs.existsSync(notify)) flags.push("-e", notify);
  }
}
process.argv = [process.execPath, cli, ...flags, ...args];
await import("../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
