// bots.ts — the CPU opponents, DETERMINISTIC. Same (loop, prediction, bot) → same pick
// on EVERY client, with no communication, so the bots never make two leaderboards differ.
export interface Bot { id: string; name: string; skill: number; }

export const BOTS: Bot[] = [
  { id: "cpu_chalk", name: "Chalk", skill: 0.85 }, // mostly follows the leading option at the lock
  { id: "cpu_flip",  name: "Flip",  skill: 0.55 }, // close to a coin flip
  { id: "cpu_rebel", name: "Rebel", skill: 0.30 }, // contrarian
];

// Deterministic PRNG (xmur3 hashes the seed → mulberry32 produces the floats).
// 32-bit integer operations only → reproducible on any JS engine.
function xmur3(str: string): () => number {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return h >>> 0;
  };
}
function mulberry32(a: number): () => number {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function makeRng(seed: string): () => number {
  return mulberry32(xmur3(seed)());
}

/**
 * A bot's pick, DERIVED (no Math.random). The tally at the lock gives a leading and a
 * trailing option, and the bot picks the leading one with a probability equal to its skill.
 * The randomness is seeded by (loop, prediction, bot) → identical everywhere, without
 * exchanging a byte.
 */
export function botPick(
  cycleIndex: number | string,
  predictionId: string,
  bot: Bot,
  options: string[],
  tallyAtLock: Record<string, number>,
): string {
  const rng = makeRng(`${cycleIndex}:${predictionId}:${bot.id}`);
  const ranked = [...options].sort((a, b) => (tallyAtLock[b] ?? 0) - (tallyAtLock[a] ?? 0));
  const fav = ranked[0];
  const und = ranked[ranked.length - 1];
  const noInfo = (tallyAtLock[fav] ?? 0) === (tallyAtLock[und] ?? 0); // nothing to choose on → seeded random pick
  if (noInfo) return options[Math.floor(rng() * options.length)];
  return rng() < bot.skill ? fav : und;
}