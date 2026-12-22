// Bundles the WebSocket Lambda into dist/ws/, the folder that template.yaml deploys.
// Paths are relative to this file, so the script runs from any folder.
import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));

await rm(at("dist"), { recursive: true, force: true });
await build({
  absWorkingDir: at("."),
  entryPoints: [at("src/ws/index.mjs")],
  outfile: at("dist/ws/index.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node24",
  external: ["@aws-sdk/*"], // provided by the Lambda runtime
  logLevel: "warning",
});
await copyFile(at("src/ws/package.json"), at("dist/ws/package.json")); // "type": "module"
