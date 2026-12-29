// The rules of the probe, without AWS. Each address is called once per probe, and never a second time.
// The contact address only goes to the source: an error is known by its code or its name, because its
// message may contain the header.

// Visible ASCII characters, without a space, around a single "@". Anything else is refused before `fetch`.
const CONTACT = /^[!-?A-~]+@[!-?A-~]+$/;

const codeOf = (error) => error.cause?.code ?? error.name;

/** Runs a task with a time limit. Whatever the outcome, the connection is closed at the end. */
async function within(limitMs, task) {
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

/** Counts the messages of a Server-Sent Events stream, whose chunks may be cut anywhere. */
function createCounter(onMessage) {
  const decoder = new TextDecoder();
  let rest = "";
  let hasData = false;
  return (chunk) => {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop();
    for (const line of lines.map((text) => text.replace(/\r$/, ""))) {
      if (line === "") {
        if (hasData) onMessage();
        hasData = false;
      } else if (line === "data" || line.startsWith("data:")) hasData = true;
    }
  };
}

export function createProbe({ readContact, fetch, now, calendarUrl, testUrl, calendarLimitMs, listenMs }) {
  // A redirection is not followed: the contact address would go to another server.
  const call = (url, contact, signal) => fetch(url, {
    headers: { "User-Agent": `Rally live scores (rally.lucas-attali.me) - ${contact}` }, redirect: "manual", signal,
  });

  async function readCalendar(contact) {
    const result = { status: null, games: null };
    try {
      await within(calendarLimitMs, async (signal) => {
        const response = await call(calendarUrl, contact, signal);
        result.status = response.status;
        if (!response.ok) return;
        const { games } = await response.json();
        if (!Array.isArray(games)) throw new TypeError("no list of games");
        result.games = games.length;
      });
    } catch (error) {
      result.error = codeOf(error);
    }
    return result;
  }

  async function listen(contact) {
    const result = { status: null, messages: 0, seconds: 0 };
    const startedAt = now();
    try {
      await within(listenMs, async (signal) => {
        const response = await call(testUrl, contact, signal);
        result.status = response.status;
        if (!response.ok || !response.body) return;
        const count = createCounter(() => { result.messages += 1; });
        for await (const chunk of response.body) count(chunk);
      });
    } catch (error) {
      // The time limit is the normal end of a stream that has answered.
      if (error.name !== "TimeoutError" || result.status === null) result.error = codeOf(error);
    }
    result.seconds = Math.round((now() - startedAt) / 1000);
    return result;
  }

  const log = (reason, fields) => console.log(JSON.stringify({ route: "live-listen", reason, ...fields }));
  const refuse = (reason) => {
    log(reason);
    return { reason };
  };

  return async function probe(event) {
    if (event?.probe !== true) throw new Error("unknown-event");

    let contact;
    try {
      contact = (await readContact())?.trim();
    } catch (error) {
      if (error.name !== "ParameterNotFound") throw error;
    }
    if (!contact) return refuse("contact-missing");
    if (!CONTACT.test(contact)) return refuse("contact-invalid");

    // One after the other. The second call is made even if the first one is refused: the two
    // addresses may not block the same visitors.
    const calendar = await readCalendar(contact);
    const test = await listen(contact);
    log("probe", { calendar, test });
    return { calendar, test };
  };
}
