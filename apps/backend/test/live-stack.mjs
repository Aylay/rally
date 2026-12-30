// The stack of the live scores as it will be deployed, from live/template.yaml.
import { YAMLSeq, parse } from "yaml";
import { intrinsic, read } from "./stacks.mjs";

/** A tag whose value is a list. */
function listOf(tag, key) {
  class List extends YAMLSeq {
    toJSON(...args) { return { [key]: super.toJSON(...args) }; }
  }
  return { tag, collection: "seq", nodeClass: List };
}

export const template = parse(read("live/template.yaml"), {
  customTags: [intrinsic("!Ref", "Ref"), intrinsic("!Sub", "Fn::Sub"), intrinsic("!GetAtt", "Fn::GetAtt"),
    listOf("!Equals", "Fn::Equals"), listOf("!Not", "Fn::Not"), listOf("!If", "Fn::If"), listOf("!Join", "Fn::Join")],
});
