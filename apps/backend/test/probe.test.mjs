// The probe of the live source, against a real HTTP server on this machine. No request leaves it.
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createProbe } from "../src/live/listen/probe.mjs";

const CONTACT = "probe@example.test";
const HEADER = `Rally live scores (rally.lucas-attali.me) - ${CONTACT}`;
const LIMIT_MS = 150;
const GAMES = JSON.stringify({ games: [{ id: 1 }, { id: 2 }, { id: 3 }] });

let logs, answers, calls, routes, server, origin;

beforeEach(async () => {
  [logs, answers, calls] = [[], [], []];
  for (const method of ["log", "info", "warn", "error", "debug"]) {
    vi.spyOn(console, method).mockImplementation((...args) => { logs.push(args.map(String).join(" ")); });
  }
  routes = {
    "/calendar": (response) => response.end(GAMES),
    "/test": (response) => response.end("data: a\n\ndata: b\n\n"),
  };
  server = createServer((request, response) => {
    calls.push({ url: request.url, agent: request.headers["user-agent"] });
    (routes[request.url] ?? (() => response.end()))(response, request);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

// After every test: the contact address is neither in the logs nor in what the Lambda returns or throws.
afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  for (const text of [...logs, ...answers]) expect(text).not.toMatch(/example\.test|probe@/);
});

async function run({ event = { probe: true }, ...options } = {}) {
  const probe = createProbe({
    readContact: async () => CONTACT, fetch, now: Date.now,
    calendarUrl: `${origin}/calendar`, testUrl: `${origin}/test`, calendarLimitMs: LIMIT_MS, listenMs: LIMIT_MS,
    ...options,
  });
  try {
    const answer = await probe(event);
    answers.push(JSON.stringify(answer));
    return answer;
  } catch (error) {
    answers.push(`${error.stack} ${JSON.stringify(error)}`);
    throw error;
  }
}

const logged = () => logs.map((line) => JSON.parse(line));
const urls = () => calls.map(({ url }) => url);
const OK_CALENDAR = { status: 200, games: 3 };
const OK_TEST = { status: 200, messages: 2, seconds: 0 };

/** A stream that sends these chunks one by one, then ends. */
const stream = (chunks, end = (response) => response.end()) => async (response) => {
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.flushHeaders();
  for (const chunk of chunks) {
    response.write(chunk);
    await sleep(5); // each chunk is received on its own
  }
  end(response);
};

describe("a normal answer", () => {
  test("calls each address once, in order, with the header, and counts", async () => {
    const answer = await run();
    expect(answer).toEqual({ calendar: OK_CALENDAR, test: OK_TEST });
    expect(calls).toEqual([{ url: "/calendar", agent: HEADER }, { url: "/test", agent: HEADER }]);
    expect(logged()).toEqual([{ route: "live-listen", reason: "probe", ...answer }]);
  });

  test("the second call waits for the end of the first one", async () => {
    let atEnd;
    routes["/calendar"] = async (response) => {
      response.write(GAMES.slice(0, 10));
      await sleep(40);
      atEnd = urls();
      response.end(GAMES.slice(10));
    };
    await run();
    expect(atEnd).toEqual(["/calendar"]);
    expect(urls()).toEqual(["/calendar", "/test"]);
  });

  test("an open stream is cut at the time limit, without an error", async () => {
    let isClosed = false;
    routes["/test"] = (response) => {
      response.on("close", () => { isClosed = true; });
      response.write("data: a\n\n");
    };
    expect((await run()).test).toEqual({ status: 200, messages: 1, seconds: 0 });
    await vi.waitFor(() => expect(isClosed).toBe(true));
    expect(urls()).toEqual(["/calendar", "/test"]);
  });

  test("the duration is measured, then rounded", async () => {
    const times = [1_000, 60_600];
    expect((await run({ now: () => times.shift() })).test.seconds).toBe(60);
  });

  test("the spaces around the contact are removed", async () => {
    await run({ readContact: async () => `  ${CONTACT} \n` });
    expect(calls.map(({ agent }) => agent)).toEqual([HEADER, HEADER]);
  });
});

describe("counting the messages", () => {
  const accent = Buffer.from("data: é\n\n");
  test.each([
    { label: "`retry:` alone", chunks: ["retry: 3000\n\n"], messages: 0 },
    { label: "comments", chunks: [": ping\n\n", ":data: x\n\n", ": ping\ndata: a\n\n"], messages: 1 },
    { label: "fields without data", chunks: ["event: a\nid: 1\n\n", "dataset: x\n\n"], messages: 0 },
    { label: "several data lines", chunks: ["event: a\ndata: 1\ndata: 2\n\n"], messages: 1 },
    { label: "empty data", chunks: ["data\n\n", "data:\n\n"], messages: 2 },
    { label: "several empty lines", chunks: ["data: a\n\n\n\n"], messages: 1 },
    { label: "a line cut in the middle", chunks: ["da", "ta: a", "bc\n", "\ndata: b\n\n"], messages: 2 },
    { label: "a character cut in the middle", chunks: [accent.subarray(0, 7), accent.subarray(7)], messages: 1 },
    { label: "\\r\\n", chunks: ["data: a\r\n\r\ndata: b\r\n\r\n"], messages: 2 },
    { label: "\\r\\n cut in two", chunks: ["data: a\r", "\n\r", "\ndata: b\r\n\r", "\n"], messages: 2 },
    { label: "a block without an end", chunks: ["data: a\n\ndata: b\n"], messages: 1 },
    { label: "nothing", chunks: [], messages: 0 },
  ])("$label", async ({ chunks, messages }) => {
    routes["/test"] = stream(chunks);
    expect((await run({ listenMs: 1_000 })).test).toEqual({ status: 200, messages, seconds: 0 });
  });
});

describe("a refusal", () => {
  test.each([401, 403, 429, 302])("%i is returned, after one call for each address", async (status) => {
    const refuse = (response) => {
      response.writeHead(status, { Location: `${origin}/elsewhere`, "Retry-After": "0" }).end(`data: a\n\n${CONTACT}`);
    };
    routes = { "/calendar": refuse, "/test": refuse };
    const answer = await run();
    expect(answer).toEqual({ calendar: { status, games: null }, test: { status, messages: 0, seconds: 0 } });
    expect(urls()).toEqual(["/calendar", "/test"]);
    expect(logged()).toEqual([{ route: "live-listen", reason: "probe", ...answer }]);
  });

  test("the body is not waited for", async () => {
    const refuse = (response) => { response.writeHead(403).write("never ends"); };
    routes = { "/calendar": refuse, "/test": refuse };
    expect(await run()).toEqual({ calendar: { status: 403, games: null }, test: { status: 403, messages: 0, seconds: 0 } });
  });
});

describe("an unreadable calendar", () => {
  test.each([
    { label: "an HTML page", body: `<html>${CONTACT}</html>`, error: "SyntaxError" },
    { label: "no list", body: '{"error":"x"}', error: "TypeError" },
    { label: "null", body: "null", error: "TypeError" },
  ])("$label", async ({ body, error }) => {
    routes["/calendar"] = (response) => response.end(body);
    expect(await run()).toEqual({ calendar: { status: 200, games: null, error }, test: OK_TEST });
    expect(urls()).toEqual(["/calendar", "/test"]);
  });
});

describe("a failure", () => {
  const silent = () => {};
  const cut = (response) => response.destroy();

  test("a silent calendar", async () => {
    routes["/calendar"] = silent;
    expect(await run()).toEqual({ calendar: { status: null, games: null, error: "TimeoutError" }, test: OK_TEST });
    expect(urls()).toEqual(["/calendar", "/test"]);
  });

  test("a calendar whose body never ends", async () => {
    routes["/calendar"] = (response) => response.write(GAMES.slice(0, 10));
    expect((await run()).calendar).toEqual({ status: 200, games: null, error: "TimeoutError" });
  });

  test("a silent stream", async () => {
    routes["/test"] = silent;
    expect(await run()).toEqual({
      calendar: OK_CALENDAR, test: { status: null, messages: 0, seconds: 0, error: "TimeoutError" },
    });
    expect(urls()).toEqual(["/calendar", "/test"]);
  });

  test("a stream that closes early is not opened again", async () => {
    routes["/test"] = stream(["data: a\n\n"]);
    expect((await run({ listenMs: 1_000 })).test).toEqual({ status: 200, messages: 1, seconds: 0 });
    await sleep(50);
    expect(urls()).toEqual(["/calendar", "/test"]);
  });

  test("a connection cut before the answer", async () => {
    routes = { "/calendar": cut, "/test": cut };
    expect(await run()).toEqual({
      calendar: { status: null, games: null, error: "UND_ERR_SOCKET" },
      test: { status: null, messages: 0, seconds: 0, error: "UND_ERR_SOCKET" },
    });
    expect(urls()).toEqual(["/calendar", "/test"]);
  });

  test("a connection cut during the answer", async () => {
    routes = { "/calendar": stream([GAMES.slice(0, 10)], cut), "/test": stream(["data: a\n\nda"], cut) };
    expect(await run({ calendarLimitMs: 1_000, listenMs: 1_000 })).toEqual({
      calendar: { status: 200, games: null, error: "UND_ERR_SOCKET" },
      test: { status: 200, messages: 1, seconds: 0, error: "UND_ERR_SOCKET" },
    });
    expect(urls()).toEqual(["/calendar", "/test"]);
  });

  test.each([
    { label: "its name", cause: undefined, error: "TypeError" },
    { label: "the code of its cause", cause: Object.assign(new Error(HEADER), { code: "ENOTFOUND" }), error: "ENOTFOUND" },
  ])("an error whose message contains the contact is only known by $label", async ({ cause, error }) => {
    const fake = vi.fn(async () => { throw new TypeError(`invalid header ${HEADER}`, { cause }); });
    expect(await run({ fetch: fake })).toEqual({
      calendar: { status: null, games: null, error }, test: { status: null, messages: 0, seconds: 0, error },
    });
    expect(fake.mock.calls.map(([url]) => url)).toEqual([`${origin}/calendar`, `${origin}/test`]);
  });
});

describe("the contact", () => {
  const notFound = async () => { throw Object.assign(new Error("x"), { name: "ParameterNotFound" }); };
  test.each([
    { label: "absent", readContact: notFound, reason: "contact-missing" },
    { label: "without a value", readContact: async () => undefined, reason: "contact-missing" },
    { label: "empty", readContact: async () => "", reason: "contact-missing" },
    { label: "blank", readContact: async () => " \n ", reason: "contact-missing" },
    ...[
      ["with a line break", "probe@example.test\nX-Other: 1"], ["with a space", "pro be@example.test"],
      ["with an accent", "probé@example.test"], ["without @", "probe.example.test"], ["with two @", "probe@@example.test"],
      ["without a name", "@example.test"], ["without a domain", "probe@"], ["with a control character", "probe@example.test\u007fx"],
    ].map(([label, value]) => ({ label, readContact: async () => value, reason: "contact-invalid" })),
  ])("$label: no call", async ({ readContact, reason }) => {
    const spy = vi.fn(fetch);
    expect(await run({ readContact, fetch: spy })).toEqual({ reason });
    expect(spy).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(logged()).toEqual([{ route: "live-listen", reason }]);
  });

  test("another error of AWS fails the probe, without a call", async () => {
    const denied = Object.assign(new Error("denied"), { name: "AccessDeniedException" });
    await expect(run({ readContact: async () => { throw denied; } })).rejects.toBe(denied);
    expect(calls).toEqual([]);
  });

  test("is read again for each probe", async () => {
    const readContact = vi.fn(async () => CONTACT);
    const probe = createProbe({
      readContact, fetch, now: Date.now, calendarUrl: `${origin}/calendar`, testUrl: `${origin}/test`,
      calendarLimitMs: LIMIT_MS, listenMs: LIMIT_MS,
    });
    answers.push(JSON.stringify([await probe({ probe: true }), await probe({ probe: true })]));
    expect(readContact).toHaveBeenCalledTimes(2);
  });
});

test.each([undefined, null, {}, { probe: "true" }, { probe: 1 }, { probe: false }, "probe"].map((event) => ({ event })))(
  "the event $event is unknown: nothing is read and nothing is called", async ({ event }) => {
    const readContact = vi.fn(async () => CONTACT);
    // `undefined` would take the default value of `run`.
    const probe = createProbe({ readContact, fetch, now: Date.now, calendarUrl: origin, testUrl: origin, calendarLimitMs: 1, listenMs: 1 });
    await expect(probe(event)).rejects.toThrow(/^unknown-event$/);
    expect(readContact).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(logs).toEqual([]);
  },
);
