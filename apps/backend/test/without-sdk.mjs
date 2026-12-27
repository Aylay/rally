// A script that loads a Lambda without the AWS SDK. Its argument is the URL of the module.
// Runs in its own Node process. The AWS SDK is not installed here: every name that the bundle
// imports from it becomes an empty class.
export const importWithoutSdk = `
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
