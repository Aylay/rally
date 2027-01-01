// paths.ts — the addresses of the pages. They are for plain links, which load the page again: the game
// reads the saved player once, when it loads. With the router, a player would come back without a nickname.
export const HOME_PATH = "/";
export const GAME_PATH = "/basketball/replay";
export const CAMPAIGN_PATH = "/campaign";
export const FOOTBALL_PATH = "/australian-football";

/** The page of a football match. */
export const matchPathOf = (slug: string) => `${FOOTBALL_PATH}/${slug}`;
