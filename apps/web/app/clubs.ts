// clubs.ts — the short names of the football clubs, for where a score leaves little room.
const SHORT_NAMES = new Map([
  ["Greater Western Sydney", "GWS"],
  ["Western Bulldogs", "Bulldogs"],
  ["North Melbourne", "Nth Melbourne"],
  ["Brisbane Lions", "Brisbane"],
  ["Port Adelaide", "Port"],
]);

/** The other clubs keep their name. */
export const shortNameOf = (club: string) => SHORT_NAMES.get(club) ?? club;
