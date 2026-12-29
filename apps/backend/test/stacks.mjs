// Reads the two stacks as they will be deployed: template.yaml, with its defaults for
// production and with the parameters of samconfig.toml for preview.
import { readFileSync } from "node:fs";
import { YAMLSeq, parse } from "yaml";

export const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

export const intrinsic = (tag, key) => ({ tag, resolve: (value) => ({ [key]: value }) });
class Join extends YAMLSeq {
  toJSON(...args) { return { "Fn::Join": super.toJSON(...args) }; }
}
const join = { tag: "!Join", collection: "seq", nodeClass: Join };
export const template = parse(read("template.yaml"), {
  customTags: [intrinsic("!Ref", "Ref"), intrinsic("!Sub", "Fn::Sub"), intrinsic("!GetAtt", "Fn::GetAtt"), join],
});

const deploySection = (environment) =>
  read("samconfig.toml").split(/^(?=\[)/m).find((s) => s.startsWith(`[${environment}.deploy.parameters]`)) ?? "";

/** A text setting of the deploy section of an environment, in samconfig.toml. */
export const deploySetting = (environment, name) =>
  new RegExp(`^${name} = "(.*)"$`, "m").exec(deploySection(environment))?.[1];

/** The `Name=value` strings of parameter_overrides, in the preview section of samconfig.toml. */
function readPreviewOverrides() {
  const list = /^parameter_overrides = \[\n((?: {2}"[^"\n]*",\n)+)\]$/m.exec(deploySection("preview"))?.[1];
  if (!list) throw new Error("parameter_overrides not found in the preview section");
  return Object.fromEntries([...list.matchAll(/"([^"=]+)=([^"]*)"/g)].map(([, name, value]) => [name, value]));
}
export const previewOverrides = readPreviewOverrides();

function buildStack(overrides) {
  const parameters = Object.fromEntries(Object.entries(template.Parameters).map(([name, { Type, Default }]) => {
    const value = overrides[name] ?? Default;
    return [name, Type === "Number" ? Number(value) : Type === "CommaDelimitedList" ? value.split(",") : value];
  }));
  // Replaces the parameters by their values. References to resources are left as they are.
  const resolve = (node) => {
    if (Array.isArray(node)) return node.map(resolve);
    if (node === null || typeof node !== "object") return node;
    if (Object.hasOwn(parameters, node.Ref)) return parameters[node.Ref];
    if (typeof node["Fn::Sub"] === "string") {
      const text = node["Fn::Sub"].replace(/\$\{(\w+)\}/g, (match, name) => (Object.hasOwn(parameters, name) ? parameters[name] : match));
      return text.includes("${") ? { "Fn::Sub": text } : text;
    }
    if (node["Fn::Join"]) {
      const [separator, list] = resolve(node["Fn::Join"]);
      return list.join(separator);
    }
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, resolve(value)]));
  };
  return { parameters, resources: resolve(template.Resources) };
}

export const production = buildStack({});
export const preview = buildStack(previewOverrides);
