import { createRequire } from "node:module";
export default function (pi: any) {
  const { install } = createRequire(__filename)("./trusted.mjs");
  install(pi, process.env.PI_HARNESS_WORKER === "1");
}
