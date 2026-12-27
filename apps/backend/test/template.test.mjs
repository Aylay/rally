import { describe, expect, test } from "vitest";
import { deploySetting, preview, previewOverrides, production, template } from "./stacks.mjs";

const names = ({ resources: r }) => ({
  stateTable: r.RallyStateTable.Properties.TableName,
  connectionsTable: r.ConnectionsTable.Properties.TableName,
  namesTable: r.NamesTable.Properties.TableName,
  picksTable: r.PicksTable.Properties.TableName,
  statsTable: r.StatsTable.Properties.TableName,
  stateFunction: r.StateFunction.Properties.FunctionName,
  rollFunction: r.RollFunction.Properties.FunctionName,
  statsFunction: r.StatsFunction.Properties.FunctionName,
  wsFunction: r.WsFunction.Properties.FunctionName,
  wsApi: r.WebSocketApi.Properties.Name,
  rule: r.RollFunction.Properties.Events.Guardian.Properties.Name,
});

const statements = (stack, id) => stack.resources[id].Properties.Policies.map((policy) => policy.Statement);

describe("names", () => {
  test("are those of today in production", () => {
    expect(names(production)).toEqual({
      stateTable: "RallyState",
      connectionsTable: "RallyConnections",
      namesTable: "RallyNames",
      picksTable: "RallyPicks",
      statsTable: "RallyStats",
      stateFunction: "rally-state",
      rollFunction: "rally-roll",
      statsFunction: "rally-stats",
      wsFunction: "rally-ws",
      wsApi: "rally-ws",
      rule: "rally-guardian",
    });
  });

  test("all carry the suffix in preview", () => {
    expect(names(preview)).toEqual({
      stateTable: "RallyState-preview",
      connectionsTable: "RallyConnections-preview",
      namesTable: "RallyNames-preview",
      picksTable: "RallyPicks-preview",
      statsTable: "RallyStats-preview",
      stateFunction: "rally-state-preview",
      rollFunction: "rally-roll-preview",
      statsFunction: "rally-stats-preview",
      wsFunction: "rally-ws-preview",
      wsApi: "rally-ws-preview",
      rule: "rally-guardian-preview",
    });
  });
});

describe("parameters", () => {
  // Deploying the preview parameters to the production stack would replace its tables.
  test("each environment deploys its own stack", () => {
    expect(["stack_name", "s3_prefix"].map((name) => deploySetting("default", name))).toEqual(["rally-backend", "rally-backend"]);
    expect(["stack_name", "s3_prefix"].map((name) => deploySetting("preview", name)))
      .toEqual(["rally-backend-preview", "rally-backend-preview"]);
  });

  test("the preview stack only overrides existing parameters, with other values than the defaults", () => {
    for (const [name, value] of Object.entries(previewOverrides)) {
      expect(template.Parameters, name).toHaveProperty(name);
      expect(value, name).not.toBe(String(template.Parameters[name].Default));
    }
  });

  test("the suffix is empty, or a hyphen followed by lowercase letters and digits", () => {
    const pattern = new RegExp(template.Parameters.Suffix.AllowedPattern);
    for (const suffix of ["", "-preview", "-pr12"]) expect(suffix).toMatch(pattern);
    for (const suffix of ["-", "preview", "-Preview", "-pre_view", "-pre-view"]) expect(suffix).not.toMatch(pattern);
  });
});

// Changing a logical id, a type or a key would make CloudFormation create the resource again,
// and lose the anchor.
describe("resources that must not be recreated", () => {
  test("keep their logical id and their type", () => {
    expect(Object.fromEntries(Object.entries(template.Resources).map(([id, { Type }]) => [id, Type]))).toEqual({
      RallyStateTable: "AWS::DynamoDB::Table",
      RollFunction: "AWS::Serverless::Function",
      StateFunction: "AWS::Serverless::Function",
      ConnectionsTable: "AWS::DynamoDB::Table",
      NamesTable: "AWS::DynamoDB::Table",
      PicksTable: "AWS::DynamoDB::Table",
      StatsTable: "AWS::DynamoDB::Table",
      StatsFunction: "AWS::Serverless::Function",
      WsFunction: "AWS::Serverless::Function",
      WebSocketApi: "AWS::ApiGatewayV2::Api",
      WsIntegration: "AWS::ApiGatewayV2::Integration",
      ConnectRoute: "AWS::ApiGatewayV2::Route",
      DisconnectRoute: "AWS::ApiGatewayV2::Route",
      JoinRoute: "AWS::ApiGatewayV2::Route",
      PickRoute: "AWS::ApiGatewayV2::Route",
      SyncRoute: "AWS::ApiGatewayV2::Route",
      SeenRoute: "AWS::ApiGatewayV2::Route",
      WsStage: "AWS::ApiGatewayV2::Stage",
      WsInvokePermission: "AWS::Lambda::Permission",
    });
  });

  test.each([
    { id: "RallyStateTable", key: "pk" },
    { id: "ConnectionsTable", key: "connectionId" },
    { id: "NamesTable", key: "name" },
  ])("$id keeps its key", ({ id, key }) => {
    const { KeySchema, AttributeDefinitions } = template.Resources[id].Properties;
    expect(KeySchema).toEqual([{ AttributeName: key, KeyType: "HASH" }]);
    expect(AttributeDefinitions).toEqual([{ AttributeName: key, AttributeType: "S" }]);
  });
});

test("PicksTable has an item per loop and per player", () => {
  const { KeySchema, AttributeDefinitions } = template.Resources.PicksTable.Properties;
  expect(KeySchema).toEqual([
    { AttributeName: "cycleIndex", KeyType: "HASH" }, { AttributeName: "playerId", KeyType: "RANGE" },
  ]);
  expect(AttributeDefinitions).toEqual([
    { AttributeName: "cycleIndex", AttributeType: "N" }, { AttributeName: "playerId", AttributeType: "S" },
  ]);
});

test("StatsTable has an item per campaign and per day, which never expires", () => {
  const { KeySchema, AttributeDefinitions, TimeToLiveSpecification } = template.Resources.StatsTable.Properties;
  expect(KeySchema).toEqual([
    { AttributeName: "campaignId", KeyType: "HASH" }, { AttributeName: "day", KeyType: "RANGE" },
  ]);
  expect(AttributeDefinitions).toEqual([
    { AttributeName: "campaignId", AttributeType: "S" }, { AttributeName: "day", AttributeType: "S" },
  ]);
  expect(TimeToLiveSpecification).toBeUndefined();
});

test.each([
  { id: "ConnectRoute", key: "$connect" }, { id: "DisconnectRoute", key: "$disconnect" },
  { id: "JoinRoute", key: "join" }, { id: "PickRoute", key: "pick" }, { id: "SyncRoute", key: "sync" },
  { id: "SeenRoute", key: "seen" },
])("$id sends $key to the WebSocket function", ({ id, key }) => {
  expect(template.Resources[id].Properties).toEqual({
    ApiId: { Ref: "WebSocketApi" }, RouteKey: key, Target: { "Fn::Sub": "integrations/${WsIntegration}" },
  });
});

describe("capacity", () => {
  // Every table counts, with its indexes, including the tables added later.
  const tables = [production, preview].flatMap(({ resources }) =>
    Object.values(resources).filter(({ Type }) => /DynamoDB|SimpleTable/.test(Type)).map(({ Properties }) => Properties));

  test("is provisioned for every table", () => {
    expect(tables.map((table) => table.BillingMode)).toEqual(tables.map(() => "PROVISIONED"));
  });

  test.each(["ReadCapacityUnits", "WriteCapacityUnits"])("both stacks together stay within 25 %s", (unit) => {
    const units = tables.flatMap((table) => [table, ...(table.GlobalSecondaryIndexes ?? [])])
      .map((owner) => owner.ProvisionedThroughput[unit]);
    for (const value of units) expect(value).toBeGreaterThanOrEqual(1);
    expect(units.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(25);
  });

  const capacities = ({ resources }) => ["RallyStateTable", "ConnectionsTable", "NamesTable", "PicksTable", "StatsTable"].map((id) => {
    const { ReadCapacityUnits, WriteCapacityUnits } = resources[id].Properties.ProvisionedThroughput;
    return [ReadCapacityUnits, WriteCapacityUnits];
  });

  test("is shared between the tables as planned", () => {
    expect(capacities(production)).toEqual([[1, 1], [5, 3], [1, 3], [10, 4], [1, 1]]);
    expect(capacities(preview)).toEqual([[1, 1], [2, 1], [1, 1], [2, 2], [1, 1]]);
    const total = [...capacities(production), ...capacities(preview)].reduce(([r, w], [read, write]) => [r + read, w + write]);
    expect(total).toEqual([25, 18]);
  });
});

describe("WebSocket limits", () => {
  test("both stacks accept 50 connections, and the maximum can be 0", () => {
    expect(template.Parameters.MaxConnections).toMatchObject({ Type: "Number", Default: 50, MinValue: 0 });
    expect([production, preview].map(({ parameters }) => parameters.MaxConnections)).toEqual([50, 50]);
  });

  test("the routes are throttled, once they exist", () => {
    const { DependsOn, Properties } = template.Resources.WsStage;
    expect(DependsOn).toEqual(["ConnectRoute", "JoinRoute", "PickRoute", "SyncRoute", "SeenRoute"]);
    expect(Properties).toEqual({
      ApiId: { Ref: "WebSocketApi" },
      StageName: "prod",
      AutoDeploy: true,
      RouteSettings: {
        $connect: { ThrottlingRateLimit: 2, ThrottlingBurstLimit: 20 },
        join: { ThrottlingRateLimit: 2, ThrottlingBurstLimit: 20 },
        pick: { ThrottlingRateLimit: 10, ThrottlingBurstLimit: 50 },
        sync: { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 100 },
        seen: { ThrottlingRateLimit: 10, ThrottlingBurstLimit: 50 },
      },
    });
  });

  test.each(["ConnectionsTable", "NamesTable", "PicksTable"])("%s forgets its expired items", (id) => {
    expect(template.Resources[id].Properties.TimeToLiveSpecification).toEqual({ AttributeName: "expiresAt", Enabled: true });
  });
});

describe("allowed origins", () => {
  const origins = (stack) => stack.resources.StateFunction.Properties.FunctionUrlConfig.Cors.AllowOrigins;

  test("come from the parameter", () => {
    expect(origins({ resources: template.Resources })).toEqual({ Ref: "AllowedOrigins" });
  });

  test("are given to the WebSocket function, separated by commas", () => {
    const given = (stack) => stack.resources.WsFunction.Properties.Environment.Variables.ALLOWED_ORIGINS;
    expect(given(production)).toBe("https://rally.lucas-attali.me");
    expect(given(preview)).toBe(
      "https://preview.rally.lucas-attali.me,https://staging.rally.lucas-attali.me,http://localhost:3210,http://localhost:3211",
    );
  });

  test("are only the site in production", () => {
    expect(origins(production)).toEqual(["https://rally.lucas-attali.me"]);
  });

  test("are the preview sites and the local ports in preview", () => {
    expect(origins(preview)).toEqual([
      "https://preview.rally.lucas-attali.me",
      "https://staging.rally.lucas-attali.me",
      "http://localhost:3210",
      "http://localhost:3211",
    ]);
  });
});

describe("functions", () => {
  test.each([
    { id: "StateFunction", actions: ["dynamodb:GetItem"] },
    { id: "RollFunction", actions: ["dynamodb:GetItem", "dynamodb:PutItem"] },
  ])("$id only has $actions, on the anchor table", ({ id, actions }) => {
    expect(statements(production, id)).toEqual([
      [{ Effect: "Allow", Action: actions, Resource: { "Fn::GetAtt": "RallyStateTable.Arn" } }],
    ]);
  });

  test("StatsFunction is public, and only reads the counters", () => {
    expect(statements(production, "StatsFunction")).toEqual([
      [{ Effect: "Allow", Action: ["dynamodb:Query"], Resource: { "Fn::GetAtt": "StatsTable.Arn" } }],
    ]);
    const { CodeUri, Handler, Environment, FunctionUrlConfig } = template.Resources.StatsFunction.Properties;
    expect({ CodeUri, Handler, Environment, FunctionUrlConfig }).toEqual({
      CodeUri: "dist/stats/",
      Handler: "index.handler",
      Environment: { Variables: { TABLE_NAME: { Ref: "StatsTable" } } },
      FunctionUrlConfig: { AuthType: "NONE", Cors: { AllowOrigins: { Ref: "AllowedOrigins" }, AllowMethods: ["GET"] } },
    });
    expect(template.Outputs.StatsUrl.Value).toEqual({ "Fn::GetAtt": "StatsFunctionUrl.FunctionUrl" });
  });

  test("all run on nodejs24.x", () => {
    const functions = Object.entries(template.Resources).filter(([, { Type }]) => /Function$/.test(Type));
    expect(functions.length).toBeGreaterThan(0);
    for (const [id, { Properties }] of functions) {
      expect(Properties.Runtime ?? template.Globals.Function.Runtime, id).toBe("nodejs24.x");
    }
  });

  test("the WebSocket function only has the rights it uses, one resource at a time", () => {
    const allow = (Action, Resource) => ({ Effect: "Allow", Action, Resource });
    expect(statements(production, "WsFunction")).toEqual([[
      allow(["dynamodb:GetItem"], { "Fn::GetAtt": "RallyStateTable.Arn" }),
      allow(
        ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Scan"],
        { "Fn::GetAtt": "ConnectionsTable.Arn" },
      ),
      allow(["dynamodb:UpdateItem"], { "Fn::GetAtt": "NamesTable.Arn" }),
      allow(["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:Query"], { "Fn::GetAtt": "PicksTable.Arn" }),
      allow(["dynamodb:UpdateItem"], { "Fn::GetAtt": "StatsTable.Arn" }),
      allow(["execute-api:ManageConnections"], {
        "Fn::Sub": "arn:aws:execute-api:${AWS::Region}:${AWS::AccountId}:${WebSocketApi}/prod/POST/@connections/*",
      }),
    ]]);
  });

  test("the WebSocket function has 256 MB and its configuration", () => {
    const { MemorySize, Environment } = template.Resources.WsFunction.Properties;
    expect(MemorySize).toBe(256);
    expect(Environment.Variables).toEqual({
      CONNECTIONS_TABLE: { Ref: "ConnectionsTable" },
      NAMES_TABLE: { Ref: "NamesTable" },
      PICKS_TABLE: { Ref: "PicksTable" },
      STATE_TABLE: { Ref: "RallyStateTable" },
      STATS_TABLE: { Ref: "StatsTable" },
      MATCH_PK: "match#fra_aus_2019",
      ALLOWED_ORIGINS: { "Fn::Join": [",", { Ref: "AllowedOrigins" }] },
      MAX_CONNECTIONS: { Ref: "MaxConnections" },
    });
    // The three functions must read the same anchor.
    for (const id of ["RollFunction", "StateFunction"]) {
      expect(template.Resources[id].Properties.Environment.Variables.MATCH_PK).toBe("match#fra_aus_2019");
    }
  });

  test("the WebSocket function is deployed from its bundle", () => {
    expect(template.Resources.WsFunction.Properties).toMatchObject({ CodeUri: "dist/ws/", Handler: "index.handler" });
  });
});
