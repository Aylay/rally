// opening.ts — when the picks of a football match open, on the clock of the server.
import type { SeasonMatch } from "./liveAnswers";

const OPEN_FOR_MS = 60 * 60_000; // before the match

export const opensAtOf = ({ startAt }: Pick<SeasonMatch, "startAt">) => startAt - OPEN_FOR_MS;
