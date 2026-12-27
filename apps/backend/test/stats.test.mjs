import { describe, expect, test } from "vitest";
import { createStats } from "../src/stats/stats.mjs";
import { createWorld } from "./world.mjs";

const CAMPAIGN_ID = "cuppledown-halftime";
const HEADERS = { "content-type": "application/json", "cache-control": "public, max-age=60" };
const n = (value) => ({ N: String(value) });

/** The function on a clock set by the test. Its requests are answered in turn (an Error is thrown). */
function recorded(...results) {
  const world = { now: 1_000, requests: [] };
  world.get = createStats({
    statsTable: "T", campaignId: CAMPAIGN_ID, now: () => world.now,
    send: async (...request) => {
      world.requests.push(request);
      const result = results.shift();
      if (result instanceof Error) throw result;
      return result;
    },
  });
  return world;
}
const day = (value, views) => ({ campaignId: { S: CAMPAIGN_ID }, day: { S: value }, views: n(views) });

describe("rally-stats", () => {
  test("publishes the days in order, with 0 for a missing counter, and never the last loop", async () => {
    const { tables, send } = createWorld();
    const put = (item) => tables.Stats.set(`${item.campaignId.S} ${item.day.S}`, item);
    put({ campaignId: { S: CAMPAIGN_ID }, day: { S: "2027-01-08" }, players: n(3), entries: n(2), correct: n(1), lastLoop: n(700) });
    put({ campaignId: { S: "another" }, day: { S: "2027-01-07" }, views: n(9) });
    put({ campaignId: { S: CAMPAIGN_ID }, day: { S: "2027-01-07" }, views: n(4) });
    const response = await createStats({ send, now: () => 0, statsTable: "Stats", campaignId: CAMPAIGN_ID })();
    expect(response).toEqual({
      statusCode: 200,
      headers: HEADERS,
      body: '{"campaignId":"cuppledown-halftime","days":['
        + '{"day":"2027-01-07","views":4,"players":0,"entries":0,"correct":0},'
        + '{"day":"2027-01-08","views":0,"players":3,"entries":2,"correct":1}]}',
    });
  });

  test("publishes no day before the first one", async () => {
    const { get } = recorded({ Items: [] });
    expect(await get()).toEqual({ statusCode: 200, headers: HEADERS, body: '{"campaignId":"cuppledown-halftime","days":[]}' });
  });

  test("reads every page", async () => {
    const last = { campaignId: { S: CAMPAIGN_ID }, day: { S: "2027-01-07" } };
    const { get, requests } = recorded(
      { Items: [day("2027-01-07", 1)], LastEvaluatedKey: last }, { Items: [day("2027-01-08", 2)] },
    );
    expect(JSON.parse((await get()).body).days.map(({ day, views }) => [day, views])).toEqual([["2027-01-07", 1], ["2027-01-08", 2]]);
    const query = {
      TableName: "T", KeyConditionExpression: "campaignId = :campaignId",
      ExpressionAttributeValues: { ":campaignId": { S: "cuppledown-halftime" } },
    };
    expect(requests).toEqual([["Query", query], ["Query", { ...query, ExclusiveStartKey: last }]]);
  });

  test("keeps its answer for 60 seconds", async () => {
    const world = recorded({ Items: [day("2027-01-07", 1)] }, { Items: [day("2027-01-07", 2)] });
    const views = async () => JSON.parse((await world.get()).body).days[0].views;
    expect(await views()).toBe(1);
    world.now += 59_999;
    expect(await views()).toBe(1);
    expect(world.requests).toHaveLength(1);
    world.now += 1;
    expect(await views()).toBe(2);
    expect(world.requests).toHaveLength(2);
  });

  test("never keeps a failure, even on the second page", async () => {
    const failure = new Error("x");
    const world = recorded(failure, { Items: [day("2027-01-07", 1)], LastEvaluatedKey: {} }, failure, { Items: [day("2027-01-07", 5)] });
    await expect(world.get()).rejects.toBe(failure);
    await expect(world.get()).rejects.toBe(failure);
    expect(JSON.parse((await world.get()).body).days).toEqual([
      { day: "2027-01-07", views: 5, players: 0, entries: 0, correct: 0 },
    ]);
  });
});
