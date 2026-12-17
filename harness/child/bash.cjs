const { Bash } = require("just-bash");
const { ReadWriteFs } = require("just-bash");
async function run() {
  const bash = new Bash({
    fs: new ReadWriteFs({ root: process.cwd() }),
    cwd: "/",
  });
  const output = await bash.exec(
    Buffer.from(process.argv[2], "base64").toString(),
  );
  process.stdout.write(output.stdout);
  process.stderr.write(output.stderr);
  process.exitCode = output.exitCode;
}
run().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
