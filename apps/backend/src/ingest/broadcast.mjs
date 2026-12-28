// Sends one message to the whole room. Departures belong to rally-ws: a dead connection is only skipped here.
// `send(operation, input)` performs the requests, `channel` reaches the connections.
import { readAll } from "../ws/store.mjs";

// Logs say what happened, never who: a connection is never named.
const logError = (reason, error) => console.error(JSON.stringify({ route: "ingest", reason, error: error?.name }));

/**
 * Returns the function that sends a message. It gives the number of connections that received it, or
 * null when the room could not be read. It never throws: the message would be sent, and counted, again.
 */
export function createBroadcast({ send, connectionsTable, channel }) {
  return async function broadcast(message) {
    let connections; // expired ones included: they answer 410
    try {
      connections = await readAll(send, "Scan", { TableName: connectionsTable, ConsistentRead: false });
    } catch (e) {
      logError("push-failed", e);
      return null;
    }
    const received = await Promise.all(connections.map(async ({ connectionId }) => {
      try {
        return await channel.send(connectionId, message);
      } catch (e) {
        logError("send-failed", e); // the other connections must still be served
        return false;
      }
    }));
    return received.filter(Boolean).length;
  };
}
