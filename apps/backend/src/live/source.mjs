// How Rally calls the source of the live scores, without AWS. Each function here calls it once, never a second time.
// The contact address only goes to the source: an error is known by its code or its name, because its
// message may contain the header.

// Visible ASCII characters, without a space, around a single "@". Anything else is refused before `fetch`.
const CONTACT = /^[!-?A-~]+@[!-?A-~]+$/;

export const codeOf = (error) => error.cause?.code ?? error.name;

/** Gives the contact address, or the reason why the source cannot be called. */
export async function checkContact(readContact) {
  let contact;
  try {
    contact = (await readContact())?.trim();
  } catch (error) {
    if (error.name !== "ParameterNotFound") throw error;
  }
  if (!contact) return { reason: "contact-missing" };
  if (!CONTACT.test(contact)) return { reason: "contact-invalid" };
  return { contact };
}

/** Runs a task with a time limit. Whatever the outcome, the connection is closed at the end. */
export async function within(limitMs, task) {
  const controller = new AbortController();
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DOMException("time limit", "TimeoutError")), limitMs);
  });
  try {
    return await Promise.race([task(controller.signal), limit]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

// A redirection is not followed: the contact address would go to another server.
export const callSource = (fetch, url, contact, signal) => fetch(url, {
  headers: { "User-Agent": `Rally live scores (rally.lucas-attali.me) - ${contact}` }, redirect: "manual", signal,
});

/** Reads the list of games. `games` is null when it could not be read, with `error` unless the status tells why. */
export async function fetchGames({ fetch, url, contact, limitMs }) {
  const result = { status: null, games: null };
  try {
    await within(limitMs, async (signal) => {
      const response = await callSource(fetch, url, contact, signal);
      result.status = response.status;
      if (!response.ok) return;
      const { games } = await response.json();
      if (!Array.isArray(games)) throw new TypeError("no list of games");
      result.games = games;
    });
  } catch (error) {
    result.error = codeOf(error);
  }
  return result;
}
