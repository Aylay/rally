// The stack of the live scores as it will be deployed, from live/template.yaml.
import { parse } from "yaml";
import { intrinsic, read } from "./stacks.mjs";

export const template = parse(read("live/template.yaml"), {
  customTags: [intrinsic("!Ref", "Ref"), intrinsic("!Sub", "Fn::Sub"), intrinsic("!GetAtt", "Fn::GetAtt")],
});
