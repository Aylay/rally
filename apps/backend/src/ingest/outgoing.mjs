// What a page receives of the feed. The broadcast of rally-ingest and the answer to `watch` are both
// built here, from the fields of the table, so that the same message always has the same form.
const receivedOf = ({ body, receivedAt, count }) => ({ ...JSON.parse(body), receivedAt, count });

/** `items`: `{ body, receivedAt, count }`. `isSnapshot`: everything kept in the loop, or what a call just added. */
export const feedMessage = ({ cycleIndex, isSnapshot, items }) =>
  ({ type: "feed", cycleIndex, isSnapshot, messages: items.map(receivedOf) });
