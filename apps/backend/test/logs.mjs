// Checks every log and every message, after every test of a file: they never tell who.
import { afterEach, beforeEach, expect, vi } from "vitest";
import { allMessages, secrets } from "./world.mjs";

const ROUTES = ["$connect", "$disconnect", "join", "pick", "sync", "seen", "watch"];
const REASONS = [
  "origin", "full", "malformed", "length", "charset", "reserved", "unknown-connection", "already-joined", "taken",
  "closed-during-join", "replaced", "anchor-missing", "anchor-stale", "send-failed", "failed", "stats-failed",
  "not_joined", "wrong_cycle", "unknown_prediction", "unknown_choice", "not_open", "locked", "rate_limited",
  "feed-start-failed",
];

export function watchLogs() {
  let logs;
  beforeEach(() => {
    logs = [];
    for (const method of ["log", "info", "warn", "error", "debug"]) {
      vi.spyOn(console, method).mockImplementation((...args) => { logs.push(args.map(String).join(" ")); });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const line of logs) {
      // Only known fields with known values: a nickname or a choice has no place to appear.
      const { route, reason, error, ...others } = JSON.parse(line);
      expect(others).toEqual({});
      expect(ROUTES).toContain(route);
      expect(REASONS).toContain(reason);
      expect([undefined, "LimitExceededException", "TestError"]).toContain(error);
      for (const secret of [...secrets.tokens, ...secrets.playerIds]) expect(line).not.toContain(secret);
      for (const name of secrets.names) if (name.length > 2) expect(line.toLowerCase()).not.toContain(name.toLowerCase());
    }
    for (const message of allMessages) {
      expect(message).not.toContain("playerId");
      for (const secret of [...secrets.tokens, ...secrets.playerIds]) expect(message).not.toContain(secret);
    }
  });

  return { logged: () => logs.map((line) => JSON.parse(line)) };
}
