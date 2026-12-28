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

// Limits a right to the item of the lease: the anchor is in the same table.
const ONLY_LEASE = { "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["feed#fra_aus_2019"] } };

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
      FeedTable: "AWS::DynamoDB::Table",
      IngestFunction: "AWS::Serverless::Function",
      FeedFunction: "AWS::Serverless::Function",
      WatchRoute: "AWS::ApiGatewayV2::Route",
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
  { id: "SeenRoute", key: "seen" }, { id: "WatchRoute", key: "watch" },
])("$id sends $key to the WebSocket function", ({ id, key }) => {
  expect(template.Resources[id].Properties).toEqual({
    ApiId: { Ref: "WebSocketApi" }, RouteKey: key, Target: { "Fn::Sub": "integrations/${WsIntegration}" },
  });
});

describe("capacity", () => {
  // Every table counts, with its indexes, including the tables added later.
  const tables = [production, preview].flatMap(({ resources }) =>
    Object.entries(resources).filter(([, { Type }]) => /DynamoDB|SimpleTable/.test(Type)).map(([id, { Properties }]) => ({ id, ...Properties })));
  // The only table on demand, by name: another one would fail here.
  const provisioned = tables.filter(({ id }) => id !== "FeedTable");

  test("is provisioned for every table, except RallyFeed", () => {
    expect(provisioned).toHaveLength(tables.length - 2); // one in each stack
    expect(provisioned.map((table) => table.BillingMode)).toEqual(provisioned.map(() => "PROVISIONED"));
  });

  test("is on demand for RallyFeed, with a ceiling", () => {
    for (const { resources } of [production, preview]) {
      const { BillingMode, OnDemandThroughput, ProvisionedThroughput } = resources.FeedTable.Properties;
      expect({ BillingMode, OnDemandThroughput, ProvisionedThroughput }).toEqual({
        BillingMode: "PAY_PER_REQUEST",
        OnDemandThroughput: { MaxReadRequestUnits: 100, MaxWriteRequestUnits: 50 },
        ProvisionedThroughput: undefined,
      });
    }
  });

  test.each(["ReadCapacityUnits", "WriteCapacityUnits"])("both stacks together stay within 25 %s", (unit) => {
    const units = provisioned.flatMap((table) => [table, ...(table.GlobalSecondaryIndexes ?? [])])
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
    expect(DependsOn).toEqual(["ConnectRoute", "JoinRoute", "PickRoute", "SyncRoute", "SeenRoute", "WatchRoute"]);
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
        watch: { ThrottlingRateLimit: 10, ThrottlingBurstLimit: 50 },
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
    const { Policies, FunctionName, ...properties } = template.Resources.StatsFunction.Properties;
    expect(properties).toEqual({
      CodeUri: "dist/stats/",
      Handler: "index.handler",
      ReservedConcurrentExecutions: 10,
      Environment: { Variables: { TABLE_NAME: { Ref: "StatsTable" } } },
      FunctionUrlConfig: { AuthType: "NONE", Cors: { AllowOrigins: { Ref: "AllowedOrigins" }, AllowMethods: ["GET"] } },
    });
    expect(template.Outputs.StatsUrl.Value).toEqual({ "Fn::GetAtt": "StatsFunctionUrl.FunctionUrl" });
  });

  // The two public addresses: calls in a loop on one of them cannot take the place of the game.
  test("only the two public functions have a reserved concurrency, in both stacks", () => {
    for (const { resources } of [production, preview]) {
      const having = (name) => Object.entries(resources).filter(([, { Properties }]) => Properties[name] !== undefined);
      expect(having("ReservedConcurrentExecutions").map(([id, { Properties }]) => [id, Properties.ReservedConcurrentExecutions]))
        .toEqual([["StateFunction", 10], ["StatsFunction", 10]]);
      expect(having("FunctionUrlConfig").map(([id]) => id)).toEqual(["StateFunction", "StatsFunction"]);
    }
    expect(template.Globals.Function).not.toHaveProperty("ReservedConcurrentExecutions");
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
      { ...allow(["dynamodb:UpdateItem"], { "Fn::GetAtt": "RallyStateTable.Arn" }), Condition: ONLY_LEASE },
      allow(["lambda:InvokeFunction"], { "Fn::GetAtt": "FeedFunction.Arn" }),
      allow(["dynamodb:Query"], { "Fn::GetAtt": "FeedTable.Arn" }),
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
      LEASE_PK: "feed#fra_aus_2019",
      FEED_FUNCTION: { Ref: "FeedFunction" },
      FEED_TABLE: { Ref: "FeedTable" },
      FEED_ENABLED: { Ref: "FeedEnabled" },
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

describe("simulated feed", () => {
  const { FeedTable, IngestFunction } = template.Resources;

  test("its names carry the suffix of the stack", () => {
    const names = ({ resources: r }) => [r.FeedTable.Properties.TableName, r.IngestFunction.Properties.FunctionName];
    expect(names(production)).toEqual(["RallyFeed", "rally-ingest"]);
    expect(names(preview)).toEqual(["RallyFeed-preview", "rally-ingest-preview"]);
  });

  test("FeedTable has an item per loop and per message, which expires", () => {
    const { KeySchema, AttributeDefinitions, TimeToLiveSpecification } = FeedTable.Properties;
    expect(KeySchema).toEqual([{ AttributeName: "cycleIndex", KeyType: "HASH" }, { AttributeName: "id", KeyType: "RANGE" }]);
    expect(AttributeDefinitions).toEqual([
      { AttributeName: "cycleIndex", AttributeType: "N" }, { AttributeName: "id", AttributeType: "S" },
    ]);
    expect(TimeToLiveSpecification).toEqual({ AttributeName: "expiresAt", Enabled: true });
  });

  test("IngestFunction only reads the anchor, updates the feed, reads the room and sends to it", () => {
    expect(statements(production, "IngestFunction")).toEqual([[
      { Effect: "Allow", Action: ["dynamodb:GetItem"], Resource: { "Fn::GetAtt": "RallyStateTable.Arn" } },
      { Effect: "Allow", Action: ["dynamodb:UpdateItem"], Resource: { "Fn::GetAtt": "FeedTable.Arn" } },
      { Effect: "Allow", Action: ["dynamodb:Scan"], Resource: { "Fn::GetAtt": "ConnectionsTable.Arn" } },
      {
        Effect: "Allow", Action: ["execute-api:ManageConnections"],
        Resource: { "Fn::Sub": "arn:aws:execute-api:${AWS::Region}:${AWS::AccountId}:${WebSocketApi}/prod/POST/@connections/*" },
      },
    ]]);
  });

  // Every property is listed: a public URL or an event would fail here.
  test("IngestFunction has its configuration, no public URL and no event", () => {
    const { Policies, ...properties } = IngestFunction.Properties;
    expect(properties).toEqual({
      FunctionName: { "Fn::Sub": "rally-ingest${Suffix}" },
      CodeUri: "dist/ingest/",
      Handler: "index.handler",
      MemorySize: 256,
      Environment: {
        Variables: {
          FEED_TABLE: { Ref: "FeedTable" },
          STATE_TABLE: { Ref: "RallyStateTable" },
          CONNECTIONS_TABLE: { Ref: "ConnectionsTable" },
          API_ENDPOINT: { "Fn::Sub": "https://${WebSocketApi}.execute-api.${AWS::Region}.amazonaws.com/prod" },
          MATCH_PK: template.Resources.RollFunction.Properties.Environment.Variables.MATCH_PK,
          FEED_ENABLED: { Ref: "FeedEnabled" },
        },
      },
    });
    // Nothing else in the template opens it either, except to the function that sends the feed.
    const { IngestFunction: _own, FeedFunction: _sender, ...others } = template.Resources;
    expect(JSON.stringify([others, template.Outputs, template.Globals])).not.toContain("IngestFunction");
    expect(template.Globals.Function).not.toHaveProperty("FunctionUrlConfig");
  });

  test("FeedFunction reads the anchor, updates its lease only, and calls IngestFunction", () => {
    expect(statements(production, "FeedFunction")).toEqual([[
      { Effect: "Allow", Action: ["dynamodb:GetItem"], Resource: { "Fn::GetAtt": "RallyStateTable.Arn" } },
      { Effect: "Allow", Action: ["dynamodb:UpdateItem"], Resource: { "Fn::GetAtt": "RallyStateTable.Arn" }, Condition: ONLY_LEASE },
      { Effect: "Allow", Action: ["lambda:InvokeFunction"], Resource: { "Fn::GetAtt": "IngestFunction.Arn" } },
    ]]);
  });

  // Every property is listed: a public URL or an event would fail here.
  test("FeedFunction has its configuration, no public URL and no event", () => {
    const { Policies, ...properties } = template.Resources.FeedFunction.Properties;
    expect(properties).toEqual({
      FunctionName: { "Fn::Sub": "rally-feed${Suffix}" },
      CodeUri: "dist/feed/",
      Handler: "index.handler",
      MemorySize: 256,
      Timeout: 870,
      EventInvokeConfig: { MaximumRetryAttempts: 0, MaximumEventAgeInSeconds: 60 },
      Environment: {
        Variables: {
          STATE_TABLE: { Ref: "RallyStateTable" },
          MATCH_PK: "match#fra_aus_2019",
          LEASE_PK: "feed#fra_aus_2019",
          INGEST_FUNCTION: { Ref: "IngestFunction" },
        },
      },
    });
    const names = [production, preview].map(({ resources }) => resources.FeedFunction.Properties.FunctionName);
    expect(names).toEqual(["rally-feed", "rally-feed-preview"]);
    // Nothing else in the template opens it either, except to the function that starts it.
    const { FeedFunction: _own, WsFunction: _starter, ...others } = template.Resources;
    expect(JSON.stringify([others, template.Outputs, template.Globals])).not.toContain("FeedFunction");
  });

  test("the lease and the anchor are two items, the same ones for every function", () => {
    const variables = (id) => template.Resources[id].Properties.Environment.Variables;
    const [leasePk] = ONLY_LEASE["ForAllValues:StringEquals"]["dynamodb:LeadingKeys"];
    for (const id of ["WsFunction", "FeedFunction"]) {
      expect(variables(id).LEASE_PK).toBe(leasePk);
      expect(variables(id).MATCH_PK).toBe(variables("RollFunction").MATCH_PK);
      expect(variables(id).MATCH_PK).not.toBe(leasePk);
    }
  });

  test("the switch is also given to the function that starts the feed", () => {
    const given = ({ resources }) => resources.WsFunction.Properties.Environment.Variables.FEED_ENABLED;
    expect([given(production), given(preview)]).toEqual(["false", "true"]);
  });

  test("is off in production and on in preview, for both functions", () => {
    expect(template.Parameters.FeedEnabled).toMatchObject({ Type: "String", Default: "false", AllowedValues: ["true", "false"] });
    const given = ({ resources }) => ["StateFunction", "IngestFunction"]
      .map((id) => resources[id].Properties.Environment.Variables.FEED_ENABLED);
    expect(given(production)).toEqual(["false", "false"]);
    expect(given(preview)).toEqual(["true", "true"]);
  });
});
