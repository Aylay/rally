// Reads the stack of the live scores as it will be deployed, from live/template.yaml and live/samconfig.toml.
import { readdirSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { template } from "./live-stack.mjs";
import { previewOverrides as basketballPreview, read, template as basketball } from "./stacks.mjs";

const samconfig = read("live/samconfig.toml");
const section = (environment) => samconfig.split(/^(?=\[)/m).find((s) => s.startsWith(`[${environment}.deploy.parameters]`));

const CONTACT_RIGHT = {
  Effect: "Allow",
  Action: ["ssm:GetParameter"],
  Resource: { "Fn::Sub": "arn:aws:ssm:${AWS::Region}:${AWS::AccountId}:parameter/rally/source-contact" },
};
const allow = (resource, ...actions) => ({ Effect: "Allow", Action: actions, Resource: { "Fn::GetAtt": `${resource}.Arn` } });
const NO_RETRY = { MaximumRetryAttempts: 0, MaximumEventAgeInSeconds: 60 };
const table = (name, [hash, hashType], [range, rangeType], others) => ({
  Type: "AWS::DynamoDB::Table",
  ...(others.isKept && { DeletionPolicy: "RetainExceptOnCreate", UpdateReplacePolicy: "Retain" }),
  Properties: {
    TableName: { "Fn::Sub": `${name}\${Suffix}` },
    BillingMode: "PAY_PER_REQUEST",
    OnDemandThroughput: { MaxReadRequestUnits: 100, MaxWriteRequestUnits: 50 },
    AttributeDefinitions: [{ AttributeName: hash, AttributeType: hashType }, { AttributeName: range, AttributeType: rangeType }],
    KeySchema: [{ AttributeName: hash, KeyType: "HASH" }, { AttributeName: range, KeyType: "RANGE" }],
    ...(!others.isKept && { TimeToLiveSpecification: { AttributeName: "expiresAt", Enabled: true } }),
  },
});
const tableRight = (resource, ...actions) => allow(resource, ...actions.map((action) => `dynamodb:${action}`));
const matchesRight = (...actions) => tableRight("MatchesTable", ...actions);

const IS_PREVIEW = { "Fn::If": ["IsPreview", "true", "false"] };

describe("live template", () => {
  // Everything is listed: another table, public URL, event or right would fail here.
  test("has three functions and five tables, with their configuration and their rights", () => {
    expect(template.Resources).toEqual({
      ListenFunction: {
        Type: "AWS::Serverless::Function",
        Properties: {
          FunctionName: { "Fn::Sub": "rally-live-listen${Suffix}" },
          CodeUri: "../dist/live/listen/",
          Handler: "index.handler",
          MemorySize: 256,
          Timeout: 870,
          EventInvokeConfig: NO_RETRY,
          Environment: { Variables: {
            CONTACT_PARAMETER: "/rally/source-contact", SEASON: "2027", MATCHES_TABLE: { Ref: "MatchesTable" }, PLAYS_TABLE: { Ref: "PlaysTable" },
            LIVE_ENABLED: { Ref: "LiveEnabled" }, QUARTER_CLOSE_LEAD_MS: { Ref: "QuarterCloseLeadMs" },
            IS_PREVIEW, RECORDINGS_TABLE: { Ref: "RecordingsTable" }, RECORDINGS_EXPIRE_AT: "1822521600",
          } },
          Policies: [{ Statement: [
            matchesRight("GetItem", "UpdateItem"), tableRight("PlaysTable", "Query", "PutItem", "DeleteItem"),
            tableRight("RecordingsTable", "PutItem", "Query"), CONTACT_RIGHT,
          ] }],
        },
      },
      MatchesTable: table("RallyMatches", ["season", "N"], ["sk", "S"], { isKept: true }),
      PlaysTable: table("RallyPlays", ["matchId", "S"], ["n", "N"], { isKept: true }),
      LivePlayersTable: table("RallyLivePlayers", ["matchId", "S"], ["sk", "S"], { isKept: false }),
      LiveConnectionsTable: table("RallyLiveConnections", ["pk", "S"], ["sk", "S"], { isKept: false }),
      RecordingsTable: table("RallyRecordings", ["runId", "S"], ["n", "N"], { isKept: false }),
      GuardFunction: {
        Type: "AWS::Serverless::Function",
        Properties: {
          FunctionName: { "Fn::Sub": "rally-live-guard${Suffix}" },
          CodeUri: "../dist/live/guard/",
          Handler: "index.handler",
          MemorySize: 256,
          Timeout: 60,
          EventInvokeConfig: NO_RETRY,
          Environment: { Variables: {
            MATCHES_TABLE: { Ref: "MatchesTable" }, CONTACT_PARAMETER: "/rally/source-contact", SEASON: "2027", LIVE_ENABLED: { Ref: "LiveEnabled" },
            LISTEN_FUNCTION: { Ref: "ListenFunction" }, IS_PREVIEW,
          } },
          Policies: [{ Statement: [
            matchesRight("GetItem", "Query", "PutItem", "UpdateItem"), CONTACT_RIGHT, allow("ListenFunction", "lambda:InvokeFunction"),
          ] }],
          Events: {
            EveryMinute: {
              Type: "ScheduleV2", // no role of ours: the one that SAM creates can only start this function
              Properties: {
                Name: { "Fn::Sub": "rally-live-guard${Suffix}" },
                Description: "Starts the guard of the football calendar.",
                ScheduleExpression: "rate(1 minute)",
                RetryPolicy: NO_RETRY,
              },
            },
          },
        },
      },
      ReadFunction: {
        Type: "AWS::Serverless::Function",
        Properties: {
          FunctionName: { "Fn::Sub": "rally-live-read${Suffix}" },
          CodeUri: "../dist/live/read/",
          Handler: "index.handler",
          MemorySize: 128,
          Timeout: 10,
          ReservedConcurrentExecutions: 10,
          Environment: { Variables: {
            MATCHES_TABLE: { Ref: "MatchesTable" }, PLAYS_TABLE: { Ref: "PlaysTable" }, SEASON: "2027", LIVE_ENABLED: { Ref: "LiveEnabled" }, IS_PREVIEW,
          } },
          Policies: [{ Statement: [matchesRight("GetItem", "Query"), tableRight("PlaysTable", "Query")] }],
          FunctionUrlConfig: { AuthType: "NONE", Cors: { AllowOrigins: { Ref: "AllowedOrigins" }, AllowMethods: ["GET"] } },
        },
      },
    });
    expect(template.Globals).toEqual({ Function: { Runtime: "nodejs24.x", Architectures: ["arm64"] } });
    expect(template.Outputs).toEqual({
      ListenFunctionName: { Value: { Ref: "ListenFunction" } },
      ReadUrl: { Description: "Public URL of the calendar", Value: { "Fn::GetAtt": "ReadFunctionUrl.FunctionUrl" } },
    });
  });

  test("only the guard can start a Lambda, and only the listener", () => {
    const rights = Object.entries(template.Resources).flatMap(([name, { Properties: { Policies = [] } }]) =>
      Policies.flatMap(({ Statement }) => Statement).flatMap(({ Action, Resource }) => Action.map((action) => ({ name, action, Resource }))));
    expect(rights.length).toBe(17);
    for (const { action } of rights) expect(action).toMatch(/^(dynamodb|ssm|lambda):[A-Za-z]+$/);
    expect(rights.filter(({ action }) => action.startsWith("lambda:"))).toEqual([
      { name: "GuardFunction", action: "lambda:InvokeFunction", Resource: { "Fn::GetAtt": "ListenFunction.Arn" } },
    ]);
  });

  test("has the suffix and the origins of the basketball backend, and a switch that is off by default", () => {
    expect(template.Parameters).toEqual({
      Suffix: basketball.Parameters.Suffix,
      AllowedOrigins: { ...basketball.Parameters.AllowedOrigins, Description: "Origins whose pages may read the calendar." },
      LiveEnabled: {
        Type: "String", Default: "false", AllowedValues: ["true", "false"],
        Description: "Whether the calendar is read and the matches are listened to. When off, only a probe calls the source.",
      },
      QuarterCloseLeadMs: { Type: "Number", Default: 0, MinValue: 0, Description: expect.any(String) },
    });
  });

  test("is a preview when it has a suffix: true for the preview stack, false for production", () => {
    expect(template.Conditions).toEqual({ IsPreview: { "Fn::Not": [{ "Fn::Equals": [{ Ref: "Suffix" }, ""] }] } });
    expect(template.Parameters.Suffix.Default).toBe("");
    expect(section("default")).not.toContain("Suffix");
    expect(section("preview")).toContain('"Suffix=-preview"');
    expect(Number(template.Resources.ListenFunction.Properties.Environment.Variables.RECORDINGS_EXPIRE_AT) * 1000).toBe(Date.parse("2027-10-03T00:00:00Z"));
  });

  test("names the functions with and without the suffix", () => {
    const suffixOf = (environment) => /^ {2}"Suffix=(.*)",$/m.exec(section(environment))?.[1] ?? template.Parameters.Suffix.Default;
    const names = (environment) => Object.values(template.Resources).map(({ Properties }) => Properties.FunctionName).filter(Boolean)
      .map((name) => name["Fn::Sub"].replace("${Suffix}", suffixOf(environment)));
    expect(names("default")).toEqual(["rally-live-listen", "rally-live-guard", "rally-live-read"]);
    expect(names("preview")).toEqual(["rally-live-listen-preview", "rally-live-guard-preview", "rally-live-read-preview"]);
  });
});

describe("live samconfig", () => {
  test("each environment deploys its own stack, apart from the basketball backend", () => {
    const setting = (environment, name) => new RegExp(`^${name} = "(.*)"$`, "m").exec(section(environment))?.[1];
    const names = (environment) => ["stack_name", "s3_prefix"].map((name) => setting(environment, name));
    expect(names("default")).toEqual(["rally-live", "rally-live"]);
    expect(names("preview")).toEqual(["rally-live-preview", "rally-live-preview"]);
  });

  test("the preview sets the suffix, the origins of the basketball preview, and turns the calendar on", () => {
    expect(section("default")).not.toContain("parameter_overrides");
    expect(section("preview")).toContain(
      `parameter_overrides = [\n  "Suffix=-preview",\n  "AllowedOrigins=${basketballPreview.AllowedOrigins}",\n  "LiveEnabled=true",\n]\n`,
    );
  });
});

test("no file of the stack contains an address", () => {
  const files = readdirSync(new URL("../live/", import.meta.url), { withFileTypes: true }).filter((entry) => entry.isFile());
  expect(files.map(({ name }) => name).sort()).toEqual(["samconfig.toml", "template.yaml"]);
  for (const { name } of files) expect(read(`live/${name}`), name).not.toContain("@");
});
