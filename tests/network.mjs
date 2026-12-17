import { Runner, shell, request } from "../harness/runtime.mjs";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-net-"));
const r = new Runner(dir);
try {
  const cmd = shell(String.raw`$ErrorActionPreference='Stop'
node -v
python --version
python -m pip install --disable-pip-version-check --no-cache-dir --only-binary=:all: --no-deps --target .\vendor packaging==25.0
if ($LASTEXITCODE) { exit $LASTEXITCODE }
Get-ChildItem vendor\packaging\__init__.py | Select-Object Name`);
  const j = await r.start(cmd, { network: true, seconds: 65, input: "" });
  await j.done;
  console.log(j.result, j.output.slice(-1200));
  assert.equal(j.result.exitCode, 0);
  assert.ok(fs.existsSync(path.join(dir, "vendor/packaging/__init__.py")));
  assert.equal(request(dir, "node -v", 10).network.egress.default, "deny");
  process.env.PI_HARNESS_WORKER = "1";
  assert.equal(
    request(dir, "node -v", 10, false, [], true).network.egress.default,
    "deny",
  );
} finally {
  await r.close();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(r.state, { recursive: true, force: true });
}
