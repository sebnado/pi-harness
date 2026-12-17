// Invoked only when the user runs Pi's self-update command.
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const version = process.argv[1];
if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version))
  throw Error("Unexpected Pi release version");
const args = [
  "install",
  "--global=false",
  "--ignore-scripts",
  "--save-exact",
  "--no-audit",
  "--no-fund",
  "@earendil-works/pi-coding-agent@" + version,
];
const result = spawnSync(
  process.env.ComSpec || "cmd.exe",
  ["/d", "/c", "npm.cmd", ...args],
  { cwd: root, stdio: "inherit", windowsHide: true },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
if (!process.exitCode)
  console.log(
    "Updated shared Pi in " +
      root +
      ". Restart clients and run npm.cmd test. Review package.json and package-lock.json before committing the version change.",
  );
