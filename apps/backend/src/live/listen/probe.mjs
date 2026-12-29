// The rules of the probe, without AWS. Each address is called once per probe, and never a second time.
import { callSource, checkContact, codeOf, fetchGames, within } from "../source.mjs";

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
  async function readCalendar(contact) {
    const calendar = await fetchGames({ fetch, url: calendarUrl, contact, limitMs: calendarLimitMs });
    return { ...calendar, games: calendar.games?.length ?? null };
  }

  async function listen(contact) {
    const result = { status: null, messages: 0, seconds: 0 };
    const startedAt = now();
    try {
      await within(listenMs, async (signal) => {
        const response = await callSource(fetch, testUrl, contact, signal);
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

    const { contact, reason } = await checkContact(readContact);
    if (reason) return refuse(reason);

    // One after the other. The second call is made even if the first one is refused: the two
    // addresses may not block the same visitors.
    const calendar = await readCalendar(contact);
    const test = await listen(contact);
    log("probe", { calendar, test });
    return { calendar, test };
  };
}
