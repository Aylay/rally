// One listener, or two: the start, the relay, what is written and when it stops. The source says what the test says.
import { describe, expect, test } from "vitest";
import { FOOTBALL_QUESTIONS } from "../../../packages/engine/src/index.ts";
import { HOUR, MINUTE, watchLiveLogs } from "./live-world.mjs";
import { FOUR_ZEROS, ID, START, clockLabel, createListenWorld, totalsOf } from "./listen-world.mjs";

const { logged } = watchLiveLogs();
const SECOND = 1_000;
const reasons = (reason) => logged().filter((line) => line.reason === reason);
const whys = () => reasons("stopped").map(({ why }) => why);

const clock = (world, quarter, seconds) => world.say("timestr", { timestr: clockLabel(quarter, seconds) });
const score = (world, totals, quarter, seconds, type = "goal") =>
  world.say("score", { type, side: "hteam", timestr: clockLabel(quarter, seconds), score: totals });
const after = (world, ms) => world.run(world.now + ms);
const at = (quarter, seconds) => ({ quarter, clock: seconds });

/** A listener that holds the lease, at the start of the match. */
async function startListening(options) {
  const world = createListenWorld({ now: START, ...options });
  const listener = world.launch();
  await after(world, 2 * SECOND);
  return { world, listener };
}
/** The next `count` writes of the match have this outcome. */
const spoil = (world, outcome, count = 1) => {
  world.onRequest = (operation, input) => {
    const isSave = operation === "TransactWriteItems" || input.ExpressionAttributeValues?.[":rev"];
    return isSave && count-- > 0 ? outcome : undefined;
  };
};

describe("the start", () => {
  test("takes the lease, reads the match and calls the right address", async () => {
    const { world, listener } = await startListening();
    expect(world.opened.map(({ url }) => url)).toEqual([`https://source.test/events/${ID}`]);
    const { runId, launchId, runSince, runUntil, opens } = world.live();
    expect(runId).toBe(launchId);
    expect(runUntil - runSince).toBe(45 * SECOND);
    expect(opens).toBe(1);
    clock(world, 1, 12);
    await after(world, SECOND);
    expect(world.live()).toMatchObject({ phase: "playing", sourceAt: START + 2 * SECOND, clockAt: START + 2 * SECOND, phaseAt: START + 2 * SECOND });
    expect(JSON.parse(world.live().state)).not.toHaveProperty("plays");
    expect(listener.isDone).toBe(false);
    expect(logged()[0]).toEqual({ route: "live-listen", reason: "listening", matchId: "2027-40308", isRelay: false });
  });

  test("the same call delivered twice: the second one stops there", async () => {
    const world = createListenWorld({ now: START });
    const first = world.launch("launch-a");
    const second = world.listen(first.launch);
    await after(world, 5 * SECOND);
    expect([first.isDone, second.isDone]).toEqual([false, true]);
    const third = world.listen(first.launch); // later, during the listening
    await after(world, 5 * SECOND);
    expect([first.isDone, third.isDone]).toEqual([false, true]);
    expect(whys()).toEqual(["duplicate", "duplicate"]);
    expect(world.opened.length).toBe(1);
  });

  test("a lost answer when it starts is not taken for a duplicate", async () => {
    const world = createListenWorld({ now: START });
    const lost = ["lost", "lost", "lost"];
    world.onRequest = (operation, input) => (input.UpdateExpression?.includes("#runId") || input.UpdateExpression?.includes("#launchId") ? lost.pop() : undefined);
    const listener = world.launch();
    await after(world, 30 * SECOND);
    expect(listener.isDone).toBe(false);
    expect(world.live().runId).toBeDefined();
  });

  test("it gives up after a minute without the table", async () => {
    const world = createListenWorld({ now: START });
    world.onRequest = () => "fail";
    const listener = world.launch();
    await after(world, 62 * SECOND);
    expect(listener.isDone).toBe(true);
    expect(whys()).toEqual(["start-failed"]);
    expect(world.opened).toEqual([]);
  });

  test("when it is off, it reads, calls and writes nothing", async () => {
    const world = createListenWorld({ now: START, isLiveEnabled: false });
    let count = 0;
    world.onRequest = () => { count += 1; };
    world.launch();
    await after(world, MINUTE);
    expect([count, world.opened.length, whys()]).toEqual([0, 0, ["off"]]);
  });

  const missing = async () => { throw Object.assign(new Error("x"), { name: "ParameterNotFound" }); };
  const denied = async () => { throw Object.assign(new Error("guard@example.test"), { name: "AccessDeniedException" }); };
  test.each([[missing, "contact-missing"], [async () => "guard example.test", "contact-invalid"], [denied, "contact-failed"]])(
    "without a contact, the source is not called: %#", async (readContact, why) => {
      const world = createListenWorld({ now: START, readContact });
      world.launch();
      await after(world, 10 * SECOND);
      expect([world.opened, whys(), world.live().runId]).toEqual([[], [why], undefined]);
    },
  );
});

describe("the relay", () => {
  test("the opening message is older than what is written: no point is removed", async () => {
    let lagMs = 0;
    const { world, listener } = await startListening({ lag: () => lagMs });
    clock(world, 1, 60);
    await after(world, 20 * SECOND);
    lagMs = 2 * SECOND;
    const next = world.launch();
    await after(world, SECOND); // connected, but its first message is on its way
    score(world, totalsOf(1, 0), 1, 81);
    await after(world, 5 * SECOND);
    score(world, totalsOf(1, 1), 1, 86, "behind");
    await after(world, 20 * SECOND);
    expect([listener.isDone, next.isDone, whys()]).toEqual([true, false, ["replaced"]]);
    expect(world.plays().map(({ n, kind, from, to }) => [n, kind, from, to])).toEqual([[1, "goal", at(1, 81), at(1, 81)], [2, "behind", at(1, 86), at(1, 86)]]);
    expect(world.state().correctedAt).toBeNull();
    expect(world.maxConnections).toBe(2);
  });

  test("waits 3 seconds after the opening before it takes the lease", async () => {
    const { world } = await startListening();
    const { runId } = world.live();
    await after(world, 10 * SECOND);
    world.launch();
    await world.run(world.now + 10 * SECOND, () => world.opened.length === 2);
    await after(world, 3 * SECOND);
    expect(world.live().runId).toBe(runId); // the connection itself takes at least 50 ms
    await after(world, 600);
    expect(world.live().runId).not.toBe(runId);
  });

  test.each(["unreachable", "silent", 500, 302, 403])("an opening that fails leaves the lease where it is: %s", async (outcome) => {
    const { world, listener } = await startListening();
    const { runId } = world.live();
    world.onOpen = () => outcome;
    const next = world.launch();
    await after(world, 20 * SECOND);
    expect([listener.isDone, next.isDone, whys()]).toEqual([false, true, [outcome === 403 ? "refused" : "open-failed"]]);
    expect(world.live().runId).toBe(runId);
    score(world, totalsOf(1, 0), 1, 30);
    await after(world, SECOND);
    expect(world.plays().length).toBe(1);
  });

  test("an old listener that writes after the relay is refused, and stops", async () => {
    const { world, listener } = await startListening();
    clock(world, 1, 60);
    await after(world, SECOND);
    world.launch();
    await after(world, 4 * SECOND);
    const count = world.refused.length;
    score(world, totalsOf(1, 0), 1, 70); // both hear it, and both write
    await after(world, SECOND);
    expect(world.refused.slice(count).map((write) => write.listener)).toEqual([listener]);
    expect([listener.isDone, whys()]).toEqual([true, ["replaced"]]);
    expect(world.plays().length).toBe(1);
    expect(world.faults).toEqual([]);
  });

  test("a relay does not take over a match that has just ended", async () => {
    const { world, listener } = await startListening();
    world.say("game", { ...FOUR_ZEROS, complete: 100, timestr: "Full Time" });
    await after(world, 2 * MINUTE - 2 * SECOND);
    const next = world.launch();
    await after(world, 10 * SECOND);
    expect([listener.isDone, next.isDone]).toEqual([true, true]);
    expect(whys()).toEqual(["ended", "replaced"]);
    expect(world.live().endedAt).toBeDefined();
  });
});

describe("after a silence", () => {
  test("a point scored while nobody listened is between the last known second and the return", async () => {
    const { world } = await startListening();
    score(world, totalsOf(1, 0), 1, 60);
    await after(world, SECOND);
    world.connections()[0].close();
    clock(world, 1, 61);
    score(world, totalsOf(1, 1), 1, 62, "behind");
    await after(world, 5 * SECOND);
    clock(world, 1, 70);
    score(world, totalsOf(2, 1), 1, 75);
    await after(world, SECOND);
    expect(world.plays().map(({ kind, from, to }) => [kind, from, to])).toEqual([
      ["goal", at(1, 60), at(1, 60)], ["behind", at(1, 60), at(1, 62)], ["goal", at(1, 75), at(1, 75)],
    ]);
  });

  test("two connections before the lease is taken: what was lost between them stays unknown", async () => {
    const { world, listener } = await startListening();
    clock(world, 1, 30);
    await after(world, 20 * SECOND);
    world.kill(listener);
    world.onRequest = (operation, input, { launch }) => (launch && input.UpdateExpression?.includes("#runId = ") && world.now < START + 40 * SECOND ? "fail" : undefined);
    world.launch(); // the lease has not run out: it waits, and cannot take it at first
    await after(world, 2 * SECOND);
    score(world, totalsOf(1, 0), 1, 50); // heard
    world.connections()[0].close();
    score(world, totalsOf(1, 1), 1, 52, "behind"); // lost
    await after(world, 4 * SECOND);
    score(world, totalsOf(2, 1), 1, 60); // heard
    await after(world, 20 * SECOND);
    expect(world.plays().map(({ kind, from, to }) => [kind, from, to])).toEqual([
      ["goal", at(1, 50), at(1, 50)], ["behind", at(1, 50), at(1, 52)], ["goal", at(1, 60), at(1, 60)],
    ]);
  });
});

describe("the writes", () => {
  test("at once for a point, else every 15 seconds", async () => {
    const { world } = await startListening();
    clock(world, 1, 10); // the phase changes
    await after(world, 100);
    const { length } = world.writes;
    const from = world.now;
    clock(world, 1, 20);
    await after(world, 10 * SECOND);
    expect(world.writes.length).toBe(length);
    score(world, totalsOf(1, 0), 1, 30);
    await after(world, 100);
    expect(world.writes.length).toBe(length + 1);
    await after(world, 45 * SECOND);
    const times = world.writes.slice(length).map((write) => Math.round((write.at - from) / SECOND));
    expect(times).toEqual([10, 25, 40, 55]);
    expect(world.live().runUntil - world.now).toBeGreaterThan(30 * SECOND);
  });

  test("two points while the table fails are both written", async () => {
    const { world } = await startListening();
    clock(world, 1, 10);
    await after(world, SECOND);
    spoil(world, "fail", 3);
    score(world, totalsOf(1, 0), 1, 20);
    await after(world, 500);
    score(world, totalsOf(1, 1), 1, 21, "behind");
    await after(world, 700);
    expect(world.plays()).toEqual([]);
    await after(world, 5 * SECOND);
    expect(world.plays().map(({ n, kind }) => [n, kind])).toEqual([[1, "goal"], [2, "behind"]]);
    expect(reasons("table-failed").length).toBe(3);
  });

  test.each(["lost", "late"])("a write whose answer is %s changes nothing to the match", async (outcome) => {
    const { world, listener } = await startListening();
    clock(world, 1, 10);
    await after(world, SECOND);
    spoil(world, outcome);
    score(world, totalsOf(1, 0), 1, 20);
    await after(world, 2 * SECOND);
    score(world, totalsOf(0, 1), 1, 20, "behind"); // the goal was a behind
    score(world, totalsOf(1, 1), 1, 24);
    await after(world, 40 * SECOND);
    expect(listener.isDone).toBe(false);
    expect(world.plays().map(({ n, kind }) => [n, kind])).toEqual([[1, "behind"], [2, "goal"]]);
    expect(world.state().totals.home).toEqual({ goal: 1, behind: 1 });
    expect(world.refused.length).toBe(outcome === "late" ? 1 : 0); // the old write comes after a newer one
    expect(world.faults).toEqual([]);
  });

  test("a renewal whose answer is lost is not taken for a lost lease", async () => {
    const { world, listener } = await startListening();
    clock(world, 1, 10);
    await after(world, SECOND);
    spoil(world, "lost", 2);
    await after(world, 40 * SECOND);
    expect([listener.isDone, world.live().runUntil > world.now]).toEqual([false, true]);
  });

  test("a point removed is removed from the table", async () => {
    const { world } = await startListening();
    score(world, totalsOf(1, 0), 1, 20);
    await after(world, SECOND);
    score(world, totalsOf(0, 0), 1, 25);
    await after(world, SECOND);
    expect(world.plays()).toEqual([]);
    expect(world.state()).toMatchObject({ nextN: 2, totals: { home: { goal: 0, behind: 0 } } });
  });

  test("a message that changes more than 99 points is refused, 99 are accepted", async () => {
    const { world } = await startListening();
    score(world, totalsOf(100, 0), 1, 20);
    await after(world, SECOND);
    expect([world.plays().length, reasons("note").map(({ note }) => note)]).toEqual([0, ["inconsistent-total"]]);
    score(world, totalsOf(50, 49), 1, 30);
    await after(world, SECOND);
    expect(world.plays().length).toBe(99);
    expect(world.plays()[0]).toMatchObject({ from: at(1, 0), to: at(1, 30) }); // something was missed before
  });
});

describe("the messages", () => {
  test("another match, an unreadable message and an event of no use are left out", async () => {
    const { world } = await startListening();
    const send = (event, text) => world.connections()[0].send(`event: ${event}\ndata: ${text}\n\n`);
    const goal = { type: "goal", side: "hteam", timestr: "Q1 01:00", score: totalsOf(1, 0) };
    send("score", JSON.stringify({ ...goal, gameid: 1 }));
    send("game", JSON.stringify({ ...totalsOf(1, 0), id: 1, complete: 5, timestr: "Q1 01:00" }));
    for (const text of ["{", "null", "3", "[]", "<html>"]) send("score", text);
    send("winner", JSON.stringify({ gameid: ID, winner: "Home" }));
    await after(world, 20 * SECOND);
    expect([world.live().phase, world.plays()]).toEqual(["before", []]);
    expect(reasons("failed")).toEqual([]);
    send("score", JSON.stringify({ ...goal, gameid: String(ID) }));
    await after(world, SECOND);
    expect(world.plays().length).toBe(1);
  });

  test("each label that is not a clock is logged once, cut, and never with the contact", async () => {
    const { world } = await startListening();
    for (const timestr of ["Q1 01:00", "Quarter Time", "Quarter Time", "x".repeat(60), " ", 12, null, `sorry ${"y".repeat(30)} guard@example.test`]) {
      world.say("timestr", { timestr });
    }
    await after(world, SECOND);
    expect(reasons("label").map(({ label }) => label)).toEqual(["Quarter Time", "x".repeat(40)]);
    expect(reasons("note").map(({ note }) => note)).toEqual(["unknown-label", "unknown-label"]);
  });
});

describe("closing the predictions", () => {
  const isClosed = (world, id) => Object.hasOwn(world.closed(), id);

  test("at 8:00 by a message, with the total before it", async () => {
    const { world } = await startListening();
    clock(world, 1, 470);
    await after(world, SECOND);
    expect(Object.keys(world.closed()).sort()).toEqual(["q1_first", "q1_goals", "q1_win"]);
    score(world, totalsOf(1, 0), 1, 480);
    await after(world, 100);
    expect(world.closed().q1_w10).toEqual({ home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } });
  });

  test("at 8:00 without a message, even after the connection is lost", async () => {
    const { world } = await startListening();
    score(world, totalsOf(1, 0), 1, 470);
    world.onOpen = () => 500;
    world.connections()[0].close();
    await after(world, 9 * SECOND);
    expect(isClosed(world, "q1_w10")).toBe(false);
    await after(world, 2.2 * SECOND);
    expect(world.closed().q1_w10).toEqual({ home: { goal: 1, behind: 0 }, away: { goal: 0, behind: 0 } });
    clock(world, 1, 475); // the clock goes back: it stays closed
    world.onOpen = undefined;
    await after(world, 10 * SECOND);
    expect(isClosed(world, "q1_w10")).toBe(true);
  });

  test("by the time that has passed since a previous listener", async () => {
    const { world, listener } = await startListening();
    clock(world, 1, 440);
    await after(world, SECOND);
    world.kill(listener);
    world.onOpen = () => 500;
    await after(world, 50 * SECOND);
    world.launch();
    await after(world, 3 * SECOND);
    expect(isClosed(world, "q1_w10")).toBe(true);
  });

  test("not by the time during a break", async () => {
    const { world } = await startListening();
    clock(world, 1, 1_700);
    clock(world, 2, 5);
    world.say("timestr", { timestr: "Half Time" });
    await after(world, 100);
    const count = Object.keys(world.closed()).length;
    await after(world, 30 * MINUTE);
    expect(Object.keys(world.closed()).length).toBe(count);
  });

  describe.each([[0, 0], [60_000, 60_000]])("QuarterCloseLeadMs at %i", (quarterCloseLeadMs, leadMs) => {
    const OPENING = (quarter) => [`q${quarter}_first`, `q${quarter}_goals`, `q${quarter}_win`];
    test("before the match", async () => {
      const world = createListenWorld({ now: START - 5 * MINUTE, quarterCloseLeadMs });
      world.launch();
      await world.run(START - MINUTE - SECOND);
      expect(world.closed()).toEqual({});
      await world.run(START - MINUTE + 2 * SECOND);
      expect(Object.keys(world.closed()).sort()).toEqual(leadMs ? OPENING(1) : []);
      await world.run(START + 5 * MINUTE);
      expect(Object.keys(world.closed()).sort()).toEqual(leadMs ? OPENING(1) : []);
    });

    test.each([["Quarter Time", 1, 6], ["Half Time", 2, 20], ["3/4 Time", 3, 6]])("%s", async (label, quarter, minutes) => {
      const { world } = await startListening({ quarterCloseLeadMs });
      clock(world, quarter, 1_700);
      world.say("timestr", { timestr: label });
      const brokeAt = world.now;
      const isOpen = () => OPENING(quarter + 1).every((id) => !isClosed(world, id));
      // One listener lasts 14 minutes: the guard would start the next one.
      if (minutes > 10) {
        await after(world, 11 * MINUTE);
        world.launch();
      }
      await world.run(brokeAt + minutes * MINUTE - MINUTE - SECOND);
      expect(isOpen()).toBe(true);
      await world.run(brokeAt + minutes * MINUTE - MINUTE + 2 * SECOND);
      expect(isOpen()).toBe(leadMs === 0);
      expect(isClosed(world, "match")).toBe(leadMs > 0 && quarter === 3);
      clock(world, quarter + 1, 1);
      await after(world, SECOND);
      expect(isOpen()).toBe(false);
    });
  });
});

describe("the connection", () => {
  test("29 seconds of silence are nothing, 30 close it", async () => {
    const { world } = await startListening();
    clock(world, 1, 10);
    const heardAt = world.now;
    world.connections()[0].isMute = true;
    await world.run(heardAt + 29 * SECOND);
    expect(world.connections().length).toBe(1);
    world.connections()[0].isMute = false;
    clock(world, 1, 39);
    world.connections()[0].isMute = true;
    await world.run(heardAt + 59 * SECOND - 1);
    expect([world.connections().length, world.opened.length]).toEqual([1, 1]);
    await world.run(heardAt + 59 * SECOND);
    expect(world.connections().length).toBe(0);
    await world.run(heardAt + 62 * SECOND);
    expect(world.opened.length).toBe(2);
    expect(reasons("connection-lost")).toMatchObject([{ status: 200, error: "TimeoutError" }]);
  });

  test("a comment alone keeps it open", async () => {
    const { world } = await startListening();
    await after(world, 10 * MINUTE);
    expect(world.opened.length).toBe(1);
  });

  test.each([403, 404, 429])("%i stops everything for 10 minutes", async (status) => {
    const world = createListenWorld();
    world.onOpen = () => status;
    world.startGuards();
    await world.run(START - 1);
    expect([world.opened.length, whys()]).toEqual([1, ["refused"]]);
    expect(world.live().blockedUntil - world.opened[0].at).toBeGreaterThanOrEqual(10 * MINUTE);
    world.onOpen = undefined;
    await world.run(START + 3 * MINUTE);
    expect(world.opened.length).toBe(2);
    expect(world.opened[1].at - world.opened[0].at).toBeGreaterThanOrEqual(10 * MINUTE);
  });

  test("a refusal in the middle of a match gives the lease back, after a last write", async () => {
    const { world, listener } = await startListening();
    score(world, totalsOf(1, 0), 1, 20);
    world.onOpen = () => 429;
    world.connections()[0].close();
    await after(world, 5 * SECOND);
    expect(listener.isDone).toBe(true);
    expect(world.live().runUntil).toBe(0);
    expect(world.plays().length).toBe(1);
  });

  const gaps = (opened) => opened.slice(1).map(({ at: time }, i) => Math.round((time - opened[i].at) / SECOND));
  test.each([500, 302, 204, "unreachable"])("%s is a failure: 2, 4, 8, 15, 30, then 60 seconds", async (outcome) => {
    const world = createListenWorld({ now: START });
    world.onOpen = () => outcome;
    world.launch();
    await after(world, 4 * MINUTE);
    expect(gaps(world.opened).map((gap, i) => gap - [2, 4, 8, 15, 30, 60, 60][i])).toEqual(gaps(world.opened).map(() => expect.toSatisfy((late) => late === 0 || late === 1)));
    expect(world.opened.length).toBe(8);
  });

  test("the source has 15 seconds to answer", async () => {
    const world = createListenWorld({ now: START });
    world.onOpen = () => "silent";
    world.launch();
    await after(world, 40 * SECOND);
    expect(gaps(world.opened)).toEqual([17, 19]);
  });

  test("the delay only starts again at 2 seconds after a connection of one minute", async () => {
    const { world } = await startListening();
    const closeAfter = async (ms) => {
      await after(world, ms);
      world.connections()[0].close();
      const closedAt = world.now;
      const count = world.opened.length;
      await world.run(world.now + MINUTE, () => world.opened.length > count);
      const delay = Math.round((world.opened.at(-1).at - closedAt) / SECOND);
      await after(world, SECOND);
      return delay;
    };
    expect([await closeAfter(SECOND), await closeAfter(50 * SECOND), await closeAfter(SECOND), await closeAfter(61 * SECOND), await closeAfter(SECOND)]).toEqual([2, 4, 8, 2, 4]);
  });

  test("closed right after each opening: 120 openings for the match, not one more", async () => {
    const world = createListenWorld();
    world.startGuards();
    const close = () => {
      for (const connection of world.connections()) connection.close();
      world.at(world.now + 100, close);
    };
    close();
    await world.run(START + 5 * HOUR);
    expect([world.opened.length, world.live().opens]).toEqual([120, 120]);
    expect(whys().at(-1)).toBe("too-many-openings");
    expect(world.maxConnections).toBeLessThanOrEqual(2);
    expect(world.faults).toEqual([]);
  });
});

describe("the end", () => {
  const finish = (world, totals) => world.say("game", { ...totals, complete: 100, timestr: "Full Time" });

  test("a correction in the 2 minutes after the confirmation counts, then it is over", async () => {
    const { world, listener } = await startListening();
    score(world, totalsOf(1, 0), 4, 1_700);
    finish(world, totalsOf(1, 0));
    const from = world.now;
    await after(world, 110 * SECOND);
    expect([world.state().isConfirmed, world.live().endedAt]).toEqual([true, undefined]);
    finish(world, totalsOf(0, 1));
    await after(world, 5 * SECOND);
    expect(listener.isDone).toBe(false);
    await after(world, 7 * SECOND);
    expect([listener.isDone, whys()]).toEqual([true, ["ended"]]);
    expect(world.live().endedAt - from).toBeLessThan(2 * MINUTE + 2 * SECOND);
    expect(world.live().runUntil).toBe(0);
    expect(world.plays().map(({ kind }) => kind)).toEqual(["behind"]);
  });

  test("without a confirmation, 10 minutes after the end", async () => {
    const { world, listener } = await startListening();
    clock(world, 4, 1_700);
    world.say("timestr", { timestr: "Full Time" });
    await after(world, 10 * MINUTE - SECOND);
    expect(listener.isDone).toBe(false);
    await after(world, 3 * SECOND);
    expect([listener.isDone, whys(), world.state().isConfirmed]).toEqual([true, ["ended"], false]);
    expect(world.live().endedAt).toBeDefined();
  });

  test("a listener started after the end reads the result, then ends", async () => {
    const world = createListenWorld({
      now: START + 3 * HOUR, messages: [{ at: HOUR, event: "game", data: { ...totalsOf(9, 4, 8, 3), complete: 100, timestr: "Full Time" } }],
    });
    world.launch();
    await after(world, 3 * MINUTE);
    expect(whys()).toEqual(["ended"]);
    expect(world.state()).toMatchObject({ phase: "full", isConfirmed: true, totals: { home: { goal: 9, behind: 4 }, away: { goal: 8, behind: 3 } } });
    expect(Object.keys(world.closed()).length).toBe(FOOTBALL_QUESTIONS.length);
  });

  test("a listener started long after an end without confirmation still hears it", async () => {
    const { world, listener } = await startListening();
    clock(world, 4, 1_700);
    world.say("timestr", { timestr: "Full Time" });
    await after(world, SECOND);
    world.kill(listener);
    finish(world, totalsOf(0, 0));
    await after(world, 15 * MINUTE);
    world.launch();
    await after(world, 3 * MINUTE);
    expect([whys(), world.state().isConfirmed]).toEqual([["ended"], true]);
  });

  test("after 14 minutes without a relay, it writes what is left and gives the lease back", async () => {
    const { world, listener } = await startListening();
    clock(world, 1, 10);
    await world.run(START + 14 * MINUTE - SECOND);
    expect(listener.isDone).toBe(false);
    spoil(world, "fail", 2);
    await after(world, 5 * SECOND);
    expect([listener.isDone, whys()]).toEqual([true, ["time"]]);
    expect(world.live()).toMatchObject({ runUntil: 0, opens: 1 });
    expect(world.live().endedAt).toBeUndefined();
    expect(world.faults).toEqual([]);
  });

  test("a table that never answers again does not hold it beyond the limit of the Lambda", async () => {
    const { world, listener } = await startListening();
    clock(world, 1, 10);
    await world.run(START + 13 * MINUTE);
    world.onRequest = () => "fail";
    await after(world, 3 * MINUTE);
    expect(listener.isDone).toBe(true);
    expect(listener.endedAt - START).toBeLessThan(865 * SECOND);
  });

  test("the last line counts the messages, the writes and the openings", async () => {
    const { world } = await startListening();
    clock(world, 1, 10);
    await world.run(START + 15 * MINUTE);
    expect(logged().at(-1)).toEqual({
      route: "live-listen", reason: "stopped", matchId: "2027-40308", why: "time", messages: 2, writes: world.writes.length, opens: 1, sent: 0, failed: 0,
    });
  });
});

test("30 minutes without a message before the match, then it starts", async () => {
  const world = createListenWorld();
  world.isTalking = false; // no `game` when a connection opens
  world.startGuards();
  await world.run(START + 20 * MINUTE);
  expect([world.live().phase, world.plays(), world.live().runUntil > world.now]).toEqual(["before", [], true]);
  world.isTalking = true;
  clock(world, 1, 9);
  await after(world, SECOND);
  score(world, totalsOf(1, 0), 1, 21);
  await after(world, SECOND);
  expect(world.live().phase).toBe("playing");
  expect(world.plays().length).toBe(1);
  expect(world.maxConnections).toBe(2);
  expect(world.faults).toEqual([]);
});
