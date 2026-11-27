import { normalizeChar } from './text';

export interface WordToken {
  text: string;
  /** Offsets into the text the token came from. */
  start: number;
  end: number;
  space: boolean;
  word: boolean;
}

const TOKEN = /\s+|[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu;
const HAS_WORD = /[\p{L}\p{N}]/u;

export function tokenizeWords(text: string): WordToken[] {
  const out: WordToken[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const t = m[0];
    const start = m.index ?? 0;
    const space = /^\s/.test(t);
    out.push({ text: t, start, end: start + t.length, space, word: !space && HAS_WORD.test(t) });
  }
  return out;
}

const KEY_OPTIONS = { ignoreCase: false, foldPunctuation: true };

/** Comparison key: whitespace is all the same, curly quotes equal straight ones. */
export function tokenKey(t: WordToken): string {
  if (t.space) return ' ';
  let key = '';
  for (const ch of t.text) key += normalizeChar(ch, KEY_OPTIONS);
  return key;
}

/** A change between token ranges `a[a0, a1)` and `b[b0, b1)`. */
export interface Hunk {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

const MAX_CELLS = 4_000_000;

/** Longest common subsequence diff. Returns null when the input is too large. */
export function diffHunks(a: string[], b: string[]): Hunk[] | null {
  const n = a.length;
  const m = b.length;
  if ((n + 1) * (m + 1) > MAX_CELLS) return null;
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] =
        a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }

  const hunks: Hunk[] = [];
  let current: Hunk | null = null;
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      if (current) hunks.push(current);
      current = null;
      i++;
      j++;
      continue;
    }
    if (!current) current = { a0: i, a1: i, b0: j, b1: j };
    // Prefer deleting first so a replacement reads "old new".
    if (j >= m || (i < n && dp[(i + 1) * w + j] >= dp[i * w + j + 1])) {
      i++;
      current.a1 = i;
    } else {
      j++;
      current.b1 = j;
    }
  }
  if (current) hunks.push(current);
  return hunks;
}

/**
 * Joins hunks that are only separated by whitespace, so "~~in 30~~ within 15"
 * doesn't turn into two changes, and drops changes that only touch whitespace.
 */
export function tidyHunks(hunks: Hunk[], a: WordToken[], b: WordToken[]): Hunk[] {
  const merged: Hunk[] = [];
  for (const h of hunks) {
    const prev = merged[merged.length - 1];
    if (prev && a.slice(prev.a1, h.a0).every((t) => t.space)) {
      prev.a1 = h.a1;
      prev.b1 = h.b1;
    } else {
      merged.push({ ...h });
    }
  }
  return merged.filter(
    (h) => a.slice(h.a0, h.a1).some((t) => !t.space) || b.slice(h.b0, h.b1).some((t) => !t.space),
  );
}

/** Share of the original words that a set of hunks touches. */
export function changedShare(hunks: Hunk[], a: WordToken[]): number {
  const words = a.filter((t) => t.word).length;
  if (!words) return 1;
  let changed = 0;
  for (const h of hunks) changed += a.slice(h.a0, h.a1).filter((t) => t.word).length;
  return changed / words;
}

/** Overlap of two texts' words, from 0 to 1, relative to the longer one. */
export function wordSimilarity(x: string, y: string): number {
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const a = words(x);
  const b = words(y);
  if (!a.length || !b.length) return 0;
  const counts = new Map<string, number>();
  for (const w of a) counts.set(w, (counts.get(w) ?? 0) + 1);
  let common = 0;
  for (const w of b) {
    const c = counts.get(w) ?? 0;
    if (c > 0) {
      common++;
      counts.set(w, c - 1);
    }
  }
  return common / Math.max(a.length, b.length);
}
