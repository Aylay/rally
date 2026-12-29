// What rally-feed reads besides its lease. `send(operation, input)` performs the request.
import { read, text } from "../ws/store.mjs";

export const createAnchorStore = ({ send, stateTable, matchPk }) => ({
  /** The shared anchor, or undefined if it has not been seeded yet. */
  async getAnchor() {
    const { Item } = await send("GetItem", { TableName: stateTable, Key: { pk: text(matchPk) } });
    return read(Item);
  },
});
