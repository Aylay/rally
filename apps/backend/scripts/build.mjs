// Bundles the Lambdas into dist/<name>/, the folders that template.yaml and live/template.yaml deploy.
// Paths are relative to this file, so the script runs from any folder.
import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));

await rm(at("dist"), { recursive: true, force: true });
for (const name of ["ws", "stats", "ingest", "feed", "live/listen", "live/guard", "live/read", "live/ws"]) {
  await build({
    absWorkingDir: at("."),
    entryPoints: [at(`src/${name}/index.mjs`)],
    outfile: at(`dist/${name}/index.mjs`),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    external: ["@aws-sdk/*"], // provided by the Lambda runtime
    logLevel: "warning",
  });
  await copyFile(at(`src/${name}/package.json`), at(`dist/${name}/package.json`)); // "type": "module"
}
