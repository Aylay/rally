// Reads the messages of the pages. A message that is not valid gives null, and is ignored.
const MAX_BODY_BYTES = 512;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The message as an object, or null if it is too long, is not a JSON object or is not for this route. */
function parseBody(body, action) {
  if (typeof body !== "string" || Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) return null;
  try {
    const message = JSON.parse(body);
    return message?.action === action ? message : null;
  } catch {
    return null;
  }
}

export function parseJoin(body) {
  const { v, name, token } = parseBody(body, "join") ?? {};
  return v === 1 && typeof name === "string" && typeof token === "string" && UUID.test(token) ? { name, token } : null;
}

/** `{ questionId, choice }`, whose values are still to be judged. */
export function parsePick(body) {
  const { questionId, choice } = parseBody(body, "pick") ?? {};
  return typeof questionId === "string" && typeof choice === "string" ? { questionId, choice } : null;
}

export const parseSync = (body) => (parseBody(body, "sync") ? {} : null);
