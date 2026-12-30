// The connection to the source, against a real HTTP server on this machine. No request leaves it.
// The time goes 100 times faster: a limit of 30 seconds lasts 300 ms.
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createConnection } from "../src/live/listen/connection.mjs";
import { createSplitter } from "../src/live/sse.mjs";

const CONTACT = "listen@example.test";
const SPEED = 100;
let server, url, calls, answer, stopping, lost, received, heard, booked, openCount;

beforeEach(async () => {
  [calls, lost, received, heard, booked, openCount] = [[], [], [], [], 0, 0];
  stopping = new AbortController();
  server = createServer((request, response) => {
    calls.push({ url: request.url, agent: request.headers["user-agent"] });
    answer(response, calls.length);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${server.address().port}/events/1`;
});
afterEach(async () => {
  stopping.abort();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  expect(JSON.stringify([lost, received])).not.toMatch(/example\.test|listen@/);
});

const keepOpen = (reasonAfter = Infinity) => createConnection({
  fetch, url, contact: CONTACT, now: () => Date.now() * SPEED, signal: stopping.signal,
  wait: (ms, signal) => sleep(ms / SPEED, undefined, { signal }).catch(() => {}),
  onOpen() { openCount += 1; },
  onHeard(at) { heard.push(at); },
  onMessages(messages) { received.push(...messages); },
})({
  book: async () => (++booked > reasonAfter ? "enough" : undefined),
  onLost(failure) { lost.push(failure); },
});
const start = (response) => { response.writeHead(200, { "Content-Type": "text/event-stream" }); response.flushHeaders(); };

test("sends the contact, and gives the messages as they come", async () => {
  answer = (response) => { start(response); response.write("event: score\ndata: {\"a\":1}\n\n"); };
  const running = keepOpen();
  await vi.waitFor(() => expect(received).toEqual([{ event: "score", data: '{"a":1}' }]));
  expect(calls).toEqual([{ url: "/events/1", agent: `Rally live scores (rally.lucas-attali.me) - ${CONTACT}` }]);
  expect(openCount).toBe(1);
  stopping.abort();
  expect(await running).toEqual({});
});

test("tells each sign of the source: its answer, then every chunk, even a comment alone or half a line", async () => {
  let send;
  answer = (response) => { start(response); send = (text) => response.write(text); };
  const running = keepOpen();
  await vi.waitFor(() => expect([openCount, heard.length]).toEqual([1, 1]));
  for (const [i, text] of [": \n", ":", " x\n\n", "data: 1\n\n"].entries()) {
    send(text);
    await vi.waitFor(() => expect(heard.length).toBe(i + 2));
  }
  expect(received.length).toBe(1);
  expect(heard.toSorted((a, b) => a - b)).toEqual(heard);
  stopping.abort();
  await running;
});

test("a refusal is not a sign of the source", async () => {
  answer = (response) => { response.writeHead(500); response.end("x"); };
  const running = keepOpen(1);
  await running;
  expect([lost.length, heard]).toEqual([1, []]);
});

test("the source sees the connection close when the listener stops", async () => {
  let isClosed = false;
  answer = (response) => { response.on("close", () => { isClosed = true; }); start(response); };
  const running = keepOpen();
  await vi.waitFor(() => expect(openCount).toBe(1));
  stopping.abort();
  await running;
  await vi.waitFor(() => expect(isClosed).toBe(true));
  expect(lost).toEqual([]);
});

test.each([403, 404, 429])("%i: one call, whose body is not read", async (status) => {
  answer = (response) => { response.writeHead(status).write(`data: ${CONTACT}\n\n`); };
  expect(await keepOpen()).toEqual({ refused: status });
  expect([calls.length, received, lost]).toEqual([1, [], []]);
});

test.each([500, 302])("%i: a failure, and a redirection is not followed", async (status) => {
  answer = (response) => { response.writeHead(status, { Location: "/elsewhere" }).end("data: a\n\n"); };
  expect(await keepOpen(2)).toEqual({ reason: "enough" });
  expect(calls.map((call) => call.url)).toEqual(["/events/1", "/events/1"]);
  expect([received, lost]).toEqual([[], [{ status, error: undefined }, { status, error: undefined }]]);
});

test("a cut and a silence are followed by another opening", async () => {
  answer = (response, count) => {
    start(response);
    if (count === 1) return response.write("data: a\n\nda", () => response.destroy());
    response.write("data: b\n\n"); // then nothing: 300 ms
  };
  expect(await keepOpen(2)).toEqual({ reason: "enough" });
  expect(received.map(({ data }) => data)).toEqual(["a", "b"]);
  expect(lost).toEqual([{ status: 200, error: "UND_ERR_SOCKET" }, { status: 200, error: "TimeoutError" }]);
});

test("a source that is not there is known by its code", async () => {
  answer = (response) => response.destroy();
  await keepOpen(1);
  expect(lost).toEqual([{ status: null, error: "UND_ERR_SOCKET" }]);
});

test("a defect of the reader is not taken for a failure of the source", async () => {
  answer = (response) => { start(response); response.write("data: a\n\n"); };
  const defect = new Error("defect");
  await expect(createConnection({
    fetch, url, contact: CONTACT, now: Date.now, signal: stopping.signal, onOpen() {}, onHeard() {},
    onMessages() { throw defect; },
    wait: (ms, signal) => sleep(ms, undefined, { signal }).catch(() => {}),
  })({ book: async () => undefined, onLost() {} })).rejects.toBe(defect);
});

describe("cutting the stream into messages", () => {
  const text = ": ping\nevent: score\ndata: {\"team\":\"é\"}\n\nretry: 5\n\nevent:timestr\r\ndata:a\r\ndata: b:c\r\n\r\nevent: lost\n\ndata\n\n";
  const messages = [{ event: "score", data: '{"team":"é"}' }, { event: "timestr", data: "a\nb:c" }, { event: "message", data: "" }];
  test("wherever it is cut", () => {
    const bytes = new TextEncoder().encode(text);
    for (let i = 0; i <= bytes.length; i++) {
      for (const j of [i, i + 1, bytes.length]) {
        const found = [];
        const split = createSplitter((message) => found.push(message));
        for (const chunk of [bytes.subarray(0, i), bytes.subarray(i, j), bytes.subarray(j)]) split(chunk);
        expect(found).toEqual(messages);
      }
    }
  });
});
