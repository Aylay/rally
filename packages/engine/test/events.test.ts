import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { SEED_EVENTS } from "../src/index";

describe("match data", () => {
  test("has 73 events, numbered from 1 to 73 in order", () => {
    expect(SEED_EVENTS.map((e) => e.sequence)).toEqual(Array.from({ length: 73 }, (_, i) => i + 1));
  });

  test("has not been modified", () => {
    const hash = createHash("sha256").update(JSON.stringify(SEED_EVENTS)).digest("hex");
    expect(hash).toBe("44422f37483a4d58adf552215779a48e41b669e78e944e6fafd1774f6568c0ba");
  });

  test("has the expected number of events of each type", () => {
    const counts: Record<string, number> = {};
    for (const e of SEED_EVENTS) counts[e.type] = (counts[e.type] ?? 0) + 1;
    expect(counts).toEqual({
      game_start: 1,
      period_start: 4,
      shot_2pts: 37,
      shot_3pts: 13,
      free_throw: 13,
      period_end: 4,
      game_end: 1,
    });
  });
});
