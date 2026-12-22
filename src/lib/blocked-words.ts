/**
 * Words Fitlog refuses in usernames, display names and comments (src/lib/content-filter.ts).
 *
 * Kept short on purpose: slurs and strong profanity only. Mild words ("damn", "hell", "ass") and words
 * with innocent meanings ("dick", "cock", "pussy", "balls") are allowed; reports handle the rest.
 * Matching is per word, never inside other words, so "Scunthorpe", "assassin" and "cocktail" pass.
 *
 * Add entries lowercase, without accents. The filter also undoes simple digit and symbol swaps
 * (sh1t, $hit), so don't add those variants.
 */

/** Blocked as whole words only. */
export const BLOCKED_WORDS: readonly string[] = [
  // Strong profanity
  "shit", "shits", "shitty", "shithead", "shitheads", "bullshit", "horseshit",
  "cunt", "cunts", "twat", "twats",
  "wanker", "wankers",
  "bitch", "bitches", "bitchy",
  "whore", "whores", "slut", "sluts", "slutty",
  "bastard", "bastards",
  "dickhead", "dickheads", "cocksucker", "cocksuckers",
  "kys", "fuk", "fuks", "fuking", "fukin", "fuker", "fukers",
  // Slurs
  "nigger", "niggers", "nigga", "niggas",
  "faggot", "faggots", "fag", "fags",
  "dyke", "dykes", "tranny", "trannies",
  "retard", "retards", "retarded",
  "spic", "spics", "chink", "chinks", "kike", "kikes", "gook", "gooks", "wetback", "wetbacks",
  "paki", "pakis", "coon", "coons", "raghead", "ragheads", "towelhead", "towelheads",
];

/** Blocked as the start of a word too ("fucking", "motherfucker"), because no ordinary word starts with them. */
export const BLOCKED_PREFIXES: readonly string[] = ["fuck", "fvck", "phuck", "motherfuck", "nigger", "faggot", "cunt"];

/** Blocked anywhere, even inside a word with no separators ("ilovefuckingcats"). Only stems that occur in no English word. */
export const BLOCKED_ANYWHERE: readonly string[] = ["fuck", "fvck", "phuck"];

/** Blocked as consecutive words. */
export const BLOCKED_PHRASES: readonly string[] = ["kill yourself", "kill urself", "go die"];
