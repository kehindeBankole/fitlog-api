import { BLOCKED_ANYWHERE, BLOCKED_PHRASES, BLOCKED_PREFIXES, BLOCKED_WORDS } from "./blocked-words";

/**
 * Word filter for text other people see: usernames, display names and comments (App Review 1.2).
 * Words, not substrings: "Scunthorpe" and "class" pass. Catches simple disguises: case, accents,
 * digit and symbol swaps (sh1t, $hit), stretched letters (fuuuck), and separators inside a word
 * (f.u.c.k, f_u_c_k). The list lives in blocked-words.ts.
 */

const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s", "!": "i" };

const words = new Set(BLOCKED_WORDS);

/** Lowercase, strip accents, undo leet swaps, squeeze 3+ repeated letters to one. */
function normalise(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[013457@$!]/g, (ch) => LEET[ch]!)
    .replace(/([a-z])\1{2,}/g, "$1");
}

const tokens = (text: string) => text.split(/[^a-z]+/).filter(Boolean);

function wordBlocked(word: string): boolean {
  return words.has(word) || BLOCKED_PREFIXES.some((p) => word.startsWith(p)) || BLOCKED_ANYWHERE.some((s) => word.includes(s));
}

/** True when the text contains a blocked word or phrase. */
export function containsBlockedWords(text: string): boolean {
  const norm = normalise(text);
  const list = tokens(norm);
  if (list.some(wordBlocked)) return true;

  // Single letters split by separators ("f.u.c.k", "f u c k"): join runs of one-letter tokens.
  let run = "";
  for (const t of [...list, ""]) {
    if (t.length === 1) run += t;
    else {
      if (run.length > 2 && wordBlocked(run)) return true;
      run = "";
    }
  }

  const spaced = ` ${list.join(" ")} `;
  return BLOCKED_PHRASES.some((p) => spaced.includes(` ${p} `));
}

/** Handles are one word joined by "_" or ".": check the parts and the whole without separators. */
export function isAllowedHandle(handle: string): boolean {
  return !containsBlockedWords(handle) && !wordBlocked(normalise(handle).replace(/[^a-z]/g, ""));
}

export const HANDLE_NOT_ALLOWED = "That username isn't allowed. Try another.";
export const NAME_NOT_ALLOWED = "That name isn't allowed. Try another.";
export const COMMENT_NOT_ALLOWED = "Your comment has words that aren't allowed on Fitlog.";
