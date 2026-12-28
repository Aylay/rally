// Reads the messages of the clients. A message that is not valid gives null, and is ignored.
const MAX_BODY_BYTES = 512;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The message as an object, or null if it is too long or is not a JSON object. */
function parseBody(body) {
  if (typeof body !== "string" || Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) return null;
  try {
    const message = JSON.parse(body);
    return message !== null && typeof message === "object" ? message : null;
  } catch {
    return null;
  }
}

/** `{ name, token }`. Clients without `v` have no token. */
export function parseJoin(body) {
  const message = parseBody(body);
  if (typeof message?.name !== "string") return null;
  if (!Object.hasOwn(message, "v")) return { name: message.name, token: null };
  if (message.v !== 2 || typeof message.token !== "string" || !UUID.test(message.token)) return null;
  return { name: message.name, token: message.token };
}

/** `{ predictionId, choice, cycleIndex }`, whose values are still to be judged. */
export function parsePick(body) {
  const { predictionId, choice, cycleIndex } = parseBody(body) ?? {};
  if (typeof predictionId !== "string" || typeof choice !== "string" || !Number.isInteger(cycleIndex)) return null;
  return { predictionId, choice, cycleIndex };
}

/** `{ cycleIndex }`: the prediction of the campaign was on screen in this loop. */
export function parseSeen(body) {
  const { cycleIndex } = parseBody(body) ?? {};
  return Number.isInteger(cycleIndex) ? { cycleIndex } : null;
}

/** `{ cycleIndex, isActive }`: a page shows this loop, and whether its visitor is active. */
export function parseWatch(body) {
  const { cycleIndex, isActive } = parseBody(body) ?? {};
  return Number.isInteger(cycleIndex) && typeof isActive === "boolean" ? { cycleIndex, isActive } : null;
}
