// Rally — WebSocket: live presence, unique nicknames and relay of picks.
// A SINGLE Lambda for every route (switch on routeKey). The server only carries what
// cannot be derived (presence and picks). Each client derives the rest.
import {
  DynamoDBClient, PutItemCommand, UpdateItemCommand, DeleteItemCommand,
  GetItemCommand, ScanCommand,
} from "@aws-sdk/client-dynamodb";
import {
  ApiGatewayManagementApiClient, PostToConnectionCommand,
} from "@aws-sdk/client-apigatewaymanagementapi";

const ddb = new DynamoDBClient({});
const CONN = process.env.CONNECTIONS_TABLE;
const NAMES = process.env.NAMES_TABLE;

export const handler = async (event) => {
  const { routeKey, connectionId, domainName, stage } = event.requestContext;
  // The management endpoint is built from the event: an env variable would create a circular dependency.
  const api = new ApiGatewayManagementApiClient({ endpoint: `https://${domainName}/${stage}` });
  try {
    switch (routeKey) {
      case "$connect":    return await onConnect(connectionId);
      case "join":        return await onJoin(api, connectionId, event.body);
      case "pick":        return await onPick(api, connectionId, event.body);
      case "$disconnect": return await onDisconnect(api, connectionId);
      default:            return { statusCode: 200 };
    }
  } catch (e) {
    console.error(routeKey, e);
    return { statusCode: 500 };
  }
};

// $connect: record the socket (no nickname yet).
async function onConnect(id) {
  await ddb.send(new PutItemCommand({
    TableName: CONN,
    Item: { connectionId: { S: id }, joinedAt: { N: String(Date.now()) } },
  }));
  return { statusCode: 200 };
}

// join: reserve the nickname ATOMICALLY → attach it → broadcast the roster.
async function onJoin(api, id, body) {
  let name;
  try { name = JSON.parse(body)?.name?.trim(); } catch { name = null; }
  if (!name) { await send(api, id, { type: "error", message: "name-required" }); return { statusCode: 200 }; }

  // Handles the race: two people entering the same nickname in the same millisecond.
  try {
    await ddb.send(new PutItemCommand({
      TableName: NAMES,
      Item: { name: { S: name }, connectionId: { S: id } },
      ConditionExpression: "attribute_not_exists(#n)",
      ExpressionAttributeNames: { "#n": "name" },
    }));
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") {
      await send(api, id, { type: "name_taken", name });   // the client asks for another nickname
      return { statusCode: 200 };
    }
    throw e;
  }

  await ddb.send(new UpdateItemCommand({
    TableName: CONN,
    Key: { connectionId: { S: id } },
    UpdateExpression: "SET #n = :n",
    ExpressionAttributeNames: { "#n": "name" },
    ExpressionAttributeValues: { ":n": { S: name } },
  }));

  await broadcastRoster(api);
  return { statusCode: 200 };
}

// pick: pure RELAY. The server scores nothing, it only distributes what cannot be derived
// (who picked what). The nickname is ATTACHED BY THE SERVER (read from the table, never
// taken from the message) → nobody can pick as someone else.
// No nickname (no join) → the pick is ignored.
async function onPick(api, id, body) {
  let msg;
  try { msg = JSON.parse(body); } catch { return { statusCode: 200 }; }
  const { predictionId, choice, cycleIndex } = msg ?? {};
  if (typeof predictionId !== "string" || typeof choice !== "string" || typeof cycleIndex !== "number") {
    return { statusCode: 200 }; // malformed → ignored silently
  }

  const { Item } = await ddb.send(new GetItemCommand({ TableName: CONN, Key: { connectionId: { S: id } } }));
  const name = Item?.name?.S;
  if (!name) return { statusCode: 200 }; // not joined → no pick

  await broadcast(api, { type: "pick", name, predictionId, choice, cycleIndex });
  return { statusCode: 200 };
}

// $disconnect: release the nickname and the connection, then broadcast the roster.
async function onDisconnect(api, id) {
  const { Item } = await ddb.send(new GetItemCommand({ TableName: CONN, Key: { connectionId: { S: id } } }));
  const name = Item?.name?.S;
  if (name) await ddb.send(new DeleteItemCommand({ TableName: NAMES, Key: { name: { S: name } } }));
  await ddb.send(new DeleteItemCommand({ TableName: CONN, Key: { connectionId: { S: id } } }));
  await broadcastRoster(api);
  return { statusCode: 200 };
}

// --- helpers ---

// Roster = the connections that have a nickname. Small scale → a Scan is enough.
async function broadcastRoster(api) {
  const { Items = [] } = await ddb.send(new ScanCommand({ TableName: CONN }));
  const players = Items.filter((i) => i.name?.S).map((i) => i.name.S);
  const msg = { type: "roster", players, count: players.length };
  await Promise.all(Items.map((i) => send(api, i.connectionId.S, msg)));
}

// Sends a message to EVERY connection, including those that have not joined:
// a spectator can watch the leaderboard move without taking part.
async function broadcast(api, msg) {
  const { Items = [] } = await ddb.send(new ScanCommand({ TableName: CONN }));
  await Promise.all(Items.map((i) => send(api, i.connectionId.S, msg)));
}

async function send(api, id, obj) {
  try {
    await api.send(new PostToConnectionCommand({ ConnectionId: id, Data: JSON.stringify(obj) }));
  } catch (e) {
    // 410 Gone = dead connection: delete it.
    if (e.name === "GoneException" || e.$metadata?.httpStatusCode === 410) {
      await ddb.send(new DeleteItemCommand({ TableName: CONN, Key: { connectionId: { S: id } } })).catch(() => {});
    } else {
      console.error("send", id, e.name);
    }
  }
}
