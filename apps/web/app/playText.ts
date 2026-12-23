// playText.ts — how the description of a basket is displayed. The data of the match does not change.

/** The dash between the basketball player and the basket, with its spaces, is displayed as a comma. */
export const playTextOf = (description: string) => description.replaceAll(" \u2014 ", ", ");
