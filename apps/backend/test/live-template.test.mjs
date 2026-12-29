// Reads the stack of the live scores as it will be deployed, from live/template.yaml and live/samconfig.toml.
import { readdirSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { intrinsic, read, template as basketball } from "./stacks.mjs";

const template = parse(read("live/template.yaml"), { customTags: [intrinsic("!Ref", "Ref"), intrinsic("!Sub", "Fn::Sub")] });
const samconfig = read("live/samconfig.toml");
const section = (environment) => samconfig.split(/^(?=\[)/m).find((s) => s.startsWith(`[${environment}.deploy.parameters]`));

describe("live template", () => {
  // Everything is listed: a table, a public URL, an event or another right would fail here.
  test("has a single function, with its configuration, no public URL and no event", () => {
    expect(template.Resources).toEqual({
      ListenFunction: {
        Type: "AWS::Serverless::Function",
        Properties: {
          FunctionName: { "Fn::Sub": "rally-live-listen${Suffix}" },
          CodeUri: "../dist/live/listen/",
          Handler: "index.handler",
          MemorySize: 256,
          Timeout: 90,
          EventInvokeConfig: { MaximumRetryAttempts: 0, MaximumEventAgeInSeconds: 60 },
          Environment: { Variables: { CONTACT_PARAMETER: "/rally/source-contact", SEASON: "2027" } },
          Policies: [{
            Statement: [{
              Effect: "Allow",
              Action: ["ssm:GetParameter"],
              Resource: { "Fn::Sub": "arn:aws:ssm:${AWS::Region}:${AWS::AccountId}:parameter/rally/source-contact" },
            }],
          }],
        },
      },
    });
    expect(template.Globals).toEqual({ Function: { Runtime: "nodejs24.x", Architectures: ["arm64"] } });
    expect(template.Outputs).toEqual({ ListenFunctionName: { Value: { Ref: "ListenFunction" } } });
  });

  test("only has the suffix as a parameter, the same as the basketball backend", () => {
    expect(template.Parameters).toEqual({ Suffix: basketball.Parameters.Suffix });
  });

  test("names the function with and without the suffix", () => {
    const suffixOf = (environment) => /^ {2}"Suffix=(.*)",$/m.exec(section(environment))?.[1] ?? template.Parameters.Suffix.Default;
    const name = (environment) =>
      template.Resources.ListenFunction.Properties.FunctionName["Fn::Sub"].replace("${Suffix}", suffixOf(environment));
    expect(["default", "preview"].map(name)).toEqual(["rally-live-listen", "rally-live-listen-preview"]);
  });
});

describe("live samconfig", () => {
  test("each environment deploys its own stack, apart from the basketball backend", () => {
    const setting = (environment, name) => new RegExp(`^${name} = "(.*)"$`, "m").exec(section(environment))?.[1];
    const names = (environment) => ["stack_name", "s3_prefix"].map((name) => setting(environment, name));
    expect(names("default")).toEqual(["rally-live", "rally-live"]);
    expect(names("preview")).toEqual(["rally-live-preview", "rally-live-preview"]);
  });

  test("the preview only sets the suffix", () => {
    expect(section("default")).not.toContain("parameter_overrides");
    expect(section("preview")).toContain('parameter_overrides = [\n  "Suffix=-preview",\n]\n');
  });
});

test("no file of the stack contains an address", () => {
  const files = readdirSync(new URL("../live/", import.meta.url), { withFileTypes: true }).filter((entry) => entry.isFile());
  expect(files.map(({ name }) => name).sort()).toEqual(["samconfig.toml", "template.yaml"]);
  for (const { name } of files) expect(read(`live/${name}`), name).not.toContain("@");
});
