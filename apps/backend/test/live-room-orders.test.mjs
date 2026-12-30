// What happens when two events of the room come at the same time: every order of their requests is tried. A
// transaction is two steps, its start and its end, so that another write can meet it halfway. A retry comes once the
// transactions of the moment are over: it waits much longer than they last.
import { expect, test } from "vitest";
import { read } from "../src/ws/store.mjs";
import { createRoom } from "../src/live/ws/room.mjs";
import { createStore } from "../src/live/ws/store.mjs";
import { createTable } from "./live-table.mjs";
import { MATCH, ORIGIN, toItem, uuid, watchRoomLogs } from "./live-room-world.mjs";

const { reasons } = watchRoomLogs();
const NOW = 1_800_000_000_000;
const settle = async () => { for (let i = 0; i < 40; i++) await null; };

/** Runs events together, `[{ id, … }]`, in the order that `path` gives: at each step, which one of those that wait goes on. */
async function runOnce(connections, events, path) {
  const { items, room, begin } = createTable();
  items.set("2027 match#40308", toItem({ season: 2027, sk: "match#40308", follow: "followed", startAt: NOW }));
  for (const id of connections) {
    room.connections.set(`match#${MATCH} ${id}`, toItem({ pk: `match#${MATCH}`, sk: id, expiresAt: NOW }));
    room.connections.set(`connection#${id} match`, toItem({ pk: `connection#${id}`, sk: "match", matchId: MATCH, expiresAt: NOW }));
  }
  const waiting = []; // { event, isRetry, go }: what can go on
  let held = 0;       // transactions that have started
  const received = [];       // { id, …message }
  const answers = events.map((event, i) => {
    const step = (isRetry = false) => new Promise((go) => { waiting.push({ event: i, isRetry, go }); });
    const handle = createRoom({
      store: createStore({
        async send(operation, input) {
          await step();
          const end = begin(operation, input);
          if (operation !== "TransactWriteItems") return end();
          held += 1;
          await step();
          held -= 1;
          return end();
        },
        wait: () => step(true), draw: () => 0, matchesTable: "M", playsTable: "P", playersTable: "L", connectionsTable: "C", playersExpireAt: 1_822_521_600,
      }),
      now: () => NOW, wait: () => new Promise(() => {}),
      config: { allowedOrigins: [ORIGIN], maxConnections: 50, isLiveEnabled: true, isPreview: true },
    });
    return handle(
      { route: event.route, connectionId: event.id, body: JSON.stringify({ action: event.route, v: 1, name: event.name, token: event.token }) },
      async ({ ConnectionId, Data }) => {
        if (!room.connections.has(`match#${MATCH} ${ConnectionId}`)) throw Object.assign(new Error("x"), { name: "GoneException" });
        received.push({ id: ConnectionId, ...JSON.parse(Data) });
      },
    );
  });
  const choices = []; // at each step, how many could go on
  for (;;) {
    await settle();
    const ready = waiting.filter(({ isRetry }) => !isRetry || held === 0).sort((a, b) => a.event - b.event);
    if (ready.length === 0) break;
    const next = ready[path[choices.length] ?? 0];
    choices.push(ready.length);
    waiting.splice(waiting.indexOf(next), 1);
    next.go();
  }
  const statuses = (await Promise.all(answers)).map(({ statusCode }) => statusCode);
  const players = [...room.players.values()].map(read);
  return {
    choices, statuses, received,
    of: (id, type) => received.filter((message) => message.id === id && message.type === type),
    players: players.filter(({ sk }) => sk.startsWith("player#")), names: players.filter(({ sk }) => sk.startsWith("name#")),
    count: players.find(({ sk }) => sk === "count")?.players ?? 0,
    connections: [...room.connections.values()].map(read),
  };
}

/** Tries every order, and calls `check` on the result of each. Gives how many there are. */
async function tryAll(connections, events, check) {
  let path = [];
  let count = 0;
  for (;;) {
    const result = await runOnce(connections, events, path);
    const wrong = check(result);
    if (wrong || result.statuses.some((status) => status !== 200)) throw new Error(`${wrong ?? result.statuses} in the order ${path}: ${JSON.stringify(result.received)}`);
    // Whatever happens: no player without a place, and no place without a player.
    expect([result.count, result.names.map(({ playerId }) => playerId).sort()]).toEqual([result.players.length, result.players.map(({ sk }) => sk.slice(7)).sort()]);
    count += 1;
    // The next order: the last step where another event could have gone on.
    path = result.choices.map((_, i) => path[i] ?? 0);
    while (path.length > 0 && path.at(-1) + 1 >= result.choices[path.length - 1]) path.pop();
    if (path.length === 0) return count;
    path[path.length - 1] += 1;
  }
}

const join = (id, name, n) => ({ route: "join", id, name, token: uuid(n) });

test("two people ask for the same nickname: one of them gets it, in every order", async () => {
  const winners = new Set();
  const count = await tryAll(["a", "b"], [join("a", "Anna", 1), join("b", "anna", 2)], ({ of, count: players }) => {
    const joined = ["a", "b"].filter((id) => of(id, "joined").length === 1);
    winners.add(joined.join());
    const [loser] = ["a", "b"].filter((id) => !joined.includes(id));
    if (joined.length !== 1 || players !== 1) return `${joined.length} winners, ${players} players`;
    return of(loser, "name_taken").length === 1 && of(loser, "joined").length === 0 ? undefined : "the other one was not told";
  });
  expect([...winners].sort()).toEqual(["a", "b"]);
  expect(count).toBeGreaterThan(200);
}, 30_000);

test("the same person joins from two tabs: one place, both have it, and the room hears it once", async () => {
  const count = await tryAll(["a", "b"], [join("a", "Anna", 1), join("b", "Anna", 1)], ({ of, count: players, connections }) => {
    if (players !== 1) return `${players} players`;
    if (["a", "b"].some((id) => of(id, "joined").length !== 1 || of(id, "player_joined").length !== 1)) return "a tab was not told";
    if (["a", "b"].some((id) => of(id, "player_joined")[0].players !== 1)) return "wrong number";
    return connections.filter(({ playerId }) => playerId).length === 2 ? undefined : "a connection has no player";
  });
  expect(count).toBeGreaterThan(200);
  expect(reasons()).toEqual([]);
}, 30_000);

test("two people with their own nicknames: both have a place", async () => {
  await tryAll(["a", "b"], [join("a", "Anna", 1), join("b", "Ben", 2)], ({ of, count: players }) =>
    (players === 2 && ["a", "b"].every((id) => of(id, "joined").length === 1) ? undefined : `${players} players`));
}, 30_000);

test("one connection asks for two nicknames: one player, and one name", async () => {
  await tryAll(["a"], [join("a", "Anna", 1), join("a", "Ben", 1)], ({ of, count: players }) =>
    (players === 1 && of("a", "joined").length === 1 ? undefined : `${players} players`));
}, 30_000);

test("a connection closes during its join: nothing of it is left, and its place is whole or missing", async () => {
  const places = new Set();
  await tryAll(["a", "b"], [join("a", "Anna", 1), { route: "$disconnect", id: "a" }], ({ count: players, connections, of }) => {
    places.add(players);
    if (connections.some(({ pk, sk }) => pk === "connection#a" || sk === "a")) return "the connection is still there";
    return of("b", "player_joined").length === players ? undefined : "the room was not told";
  });
  expect([...places].sort()).toEqual([0, 1]);
}, 30_000);
