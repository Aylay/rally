// Checks dist/ws/, produced by `pnpm backend:build`.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, test } from "vitest";

const dist = new URL("../dist/ws/", import.meta.url);
const bundle = new URL("index.mjs", dist);

// Runs in its own Node process. The AWS SDK is not installed here: every name that the bundle
// imports from it becomes an empty class.
const importWithoutSdk = `
  import { readFileSync } from "node:fs";
  import { registerHooks } from "node:module";
  const bundle = process.argv[1];
  const imports = readFileSync(new URL(bundle), "utf8").matchAll(/import\\s*\\{([^}]*)\\}\\s*from\\s*"(@aws-sdk\\/[^"]+)"/g);
  const names = {};
  for (const [, list, module] of imports) {
    names[module] ??= new Set();
    for (const item of list.split(",")) names[module].add(item.trim().split(/\\s+as\\s+/)[0]);
  }
  registerHooks({
    resolve(specifier, context, next) {
      if (!specifier.startsWith("@aws-sdk/")) return next(specifier, context);
      const source = [...(names[specifier] ?? [])].filter(Boolean).map((name) => "export class " + name + " {}").join("\\n");
      return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true };
    },
  });
  const { handler, ...others } = await import(bundle);
  console.log(JSON.stringify({ handler: typeof handler, others: Object.keys(others) }));
`;

describe("WebSocket bundle", () => {
  test("is a single module, with its package.json", () => {
    expect(readdirSync(dist).sort()).toEqual(["index.mjs", "package.json"]);
    expect(JSON.parse(readFileSync(new URL("package.json", dist), "utf8")).type).toBe("module");
  });

  test("can be imported and exposes the handler", () => {
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", importWithoutSdk, bundle.href], { encoding: "utf8" });
    expect(JSON.parse(output)).toEqual({ handler: "function", others: [] });
  });

  test("only imports the AWS SDK and Node modules", async () => {
    const { metafile } = await build({
      entryPoints: [fileURLToPath(bundle)], bundle: true, external: ["*"], format: "esm", write: false, metafile: true, logLevel: "silent",
    });
    const paths = Object.values(metafile.inputs).flatMap((input) => input.imports.map((i) => i.path));
    expect(paths).toContain("@aws-sdk/client-dynamodb");
    expect(paths.filter((path) => !/^(@aws-sdk\/|node:)/.test(path))).toEqual([]);
  });
});
