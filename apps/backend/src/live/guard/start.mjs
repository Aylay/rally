// Starts a made-up match, on the preview only. It has its own season, so that it never meets the real calendar.
import { finalStateOf, messagesOf, readCommand } from "../made-up.mjs";
import { matchIdOf } from "../matches.mjs";

const SLUG = "2000-01-01-test-home-v-test-away"; // always the same: it leads to the last match started

/** `store` and `launchDue`: those of the season of the made-up matches. */
export function createStart({ isPreview, isLiveEnabled, store, season, launchDue, now, log }) {
  return async function start(event) {
    if (!isPreview) throw new Error("not-preview");
    if (!isLiveEnabled) throw new Error("off");
    const command = readCommand(event);
    if (!command) throw new Error("invalid-command");

    const { delay, ...script } = command;
    const id = now();
    const startAt = id + Math.round(delay * 1000);
    const endsAt = startAt + messagesOf(script).at(-1).at / script.speed; // the source confirms the score
    const expected = finalStateOf(script).totals;
    const match = {
      id, round: 1, roundName: "Test Round", home: "Test Home", away: "Test Away", venue: "Test Ground",
      startAt, localTime: new Date(startAt).toISOString().slice(0, 16), slug: SLUG, follow: "followed",
    };

    // The agenda comes last: a guard that reads it finds everything else.
    const { ok } = await store.writeScript(id, script);
    if (!ok) throw new Error("already-started"); // another match has the same identifier
    await store.writeMatch(match);
    await store.writeSlug(match);
    // The match before this one leaves the list, but its score may still have to be read again.
    const agenda = await store.getAgenda();
    const settling = [];
    for (const entry of [...agenda?.settling ?? [], ...agenda?.watch ?? []]) {
      if (!(await store.getLive(entry.id))?.frozenAt) settling.push(entry);
    }
    const watch = [{ id, startAt }];
    await store.writeAgenda({ watch, settling });
    const matchId = matchIdOf(season, id);
    log("made-up", { matchId, ...script });
    await launchDue(watch);
    const expectedLate = script.late && { ...expected, home: { ...expected.home, goal: expected.home.goal + 1 } };
    return {
      matchId, slug: SLUG, startAt: new Date(startAt).toISOString(), endsAt: new Date(endsAt).toISOString(), expected,
      ...(expectedLate && { expectedLate }), // once the score was read again
    };
  };
}
