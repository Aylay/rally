import { describe, expect, test } from "vitest";
import { SEED_EVENTS, applyEvent, blankState, deriveState } from "../src/index";

const sum = (tally: Record<string, number>) => Object.values(tally).reduce((a, b) => a + b, 0);

describe("match state", () => {
  test.each([
    { sequence: 16, period: 1, fra: 11, aus: 16 },
    { sequence: 31, period: 2, fra: 21, aus: 30 },
    { sequence: 52, period: 3, fra: 42, aus: 46 },
    { sequence: 72, period: 4, fra: 67, aus: 59 },
  ])("quarter $period ends at $fra-$aus, at sequence $sequence", ({ sequence, period, fra, aus }) => {
    const state = deriveState(SEED_EVENTS, sequence);
    expect(SEED_EVENTS.find((e) => e.sequence === sequence)?.type).toBe("period_end");
    expect(state.period).toBe(period);
    expect(state.scoreByTeam).toEqual({ team_fra: fra, team_aus: aus });
  });

  test("the match ends at 67-59", () => {
    expect(deriveState(SEED_EVENTS).scoreByTeam).toEqual({ team_fra: 67, team_aus: 59 });
  });

  test.each([
    { sequence: 0, status: "scheduled" },
    { sequence: 72, status: "playing" },
    { sequence: 73, status: "finished" },
  ])("status is $status at sequence $sequence", ({ sequence, status }) => {
    expect(deriveState(SEED_EVENTS, sequence).status).toBe(status);
  });

  test("gives the top scorers their final points", () => {
    expect(deriveState(SEED_EVENTS).pointsByPlayer).toMatchObject({
      player_decolo: 19,
      player_ingles: 17,
      player_fournier: 16,
      player_mills: 15,
    });
  });

  test("player points add up to both team scores", () => {
    const state = deriveState(SEED_EVENTS);
    expect(sum(state.pointsByPlayer)).toBe(sum(state.scoreByTeam));
  });

  test("does not depend on the order of the events, and leaves the input untouched", () => {
    const reversed = [...SEED_EVENTS].reverse();
    const interleaved = [...SEED_EVENTS.filter((_, i) => i % 2 === 1), ...SEED_EVENTS.filter((_, i) => i % 2 === 0)];
    for (const shuffled of [reversed, interleaved]) {
      const before = structuredClone(shuffled);
      for (const sequence of [0, 16, 31, 52, 72, 73]) {
        expect(deriveState(shuffled, sequence)).toEqual(deriveState(SEED_EVENTS, sequence));
      }
      expect(shuffled).toEqual(before);
    }
  });

  test("applying events one by one matches deriveState at every sequence", () => {
    const state = blankState(SEED_EVENTS[0].matchId);
    expect(state).toEqual(deriveState(SEED_EVENTS, 0));
    for (const e of SEED_EVENTS) {
      applyEvent(state, e);
      expect(state).toEqual(deriveState(SEED_EVENTS, e.sequence));
    }
  });
});
