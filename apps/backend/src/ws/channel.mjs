// Sends messages to connections. `post(input)` performs the request, so that it can be tested
// without AWS.
export const createChannel = (post) => ({
  /** Resolves to false when the connection is dead (410 Gone). Any other error is thrown. */
  async send(connectionId, message) {
    try {
      await post({ ConnectionId: connectionId, Data: JSON.stringify(message) });
      return true;
    } catch (e) {
      if (e.name === "GoneException" || e.$metadata?.httpStatusCode === 410) return false;
      throw e;
    }
  },
});
