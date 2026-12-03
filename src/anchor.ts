import { wordSimilarity } from './diff';
import type { TextIndex } from './find';
import { expectInteger, expectObject, expectString, InvalidAnswerError, type ModelRunner } from './model';
import { ANCHOR_SCHEMA, ANCHOR_SYSTEM, anchorPrompt } from './prompts';
import { overlaps, type Range } from './segments';
import { normalizeText, plainText, type NormalizeOptions, type TextMap } from './text';

export interface Passage extends Range {
  text: string;
}

const WORD = /[\p{L}\p{N}]+/gu;
const CONTEXT_WORDS = 15;
const MIN_WINDOW_SCORE = 0.5;
/** How close the model's quote has to stay to the reviewer's quote. */
export const MIN_ANCHOR_SIMILARITY = 0.4;

/** The words of a document as numbers, so windows can be compared cheaply. */
interface WordList {
  ids: Int32Array;
  starts: number[];
  ends: number[];
  dictionary: Map<string, number>;
}

// Built once per text map and shared by every quote looked up in it.
const wordLists = new WeakMap<TextMap, WordList>();

function wordList(map: TextMap): WordList {
  let list = wordLists.get(map);
  if (list) return list;
  const dictionary = new Map<string, number>();
  const ids: number[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  for (const m of map.text.matchAll(WORD)) {
    const at = m.index ?? 0;
    let id = dictionary.get(m[0]);
    if (id === undefined) {
      id = dictionary.size;
      dictionary.set(m[0], id);
    }
    ids.push(id);
    starts.push(map.starts[at]);
    ends.push(map.ends[at + m[0].length - 1]);
  }
  list = { ids: Int32Array.from(ids), starts, ends, dictionary };
  wordLists.set(map, list);
  return list;
}

/**
 * Finds the passages whose words overlap most with `find`, using a sliding
 * window over the document. Linear in the size of the document.
 */
export function candidatePassages(
  html: string,
  map: TextMap,
  find: string,
  norm: NormalizeOptions,
  limit = 3,
): Passage[] {
  const needle = normalizeText(find, norm).match(WORD) ?? [];
  if (needle.length < 2) return [];
  const { ids, starts, ends, dictionary } = wordList(map);
  if (!ids.length) return [];

  // Only words that occur in the quote matter. Give each one a small slot
  // number; every other word maps to -1.
  const slotOf = new Int32Array(dictionary.size).fill(-1);
  const need: number[] = [];
  for (const w of needle) {
    const id = dictionary.get(w);
    if (id === undefined) continue;
    if (slotOf[id] === -1) {
      slotOf[id] = need.length;
      need.push(0);
    }
    need[slotOf[id]]++;
  }
  const have = new Int32Array(need.length);

  const size = Math.min(needle.length, ids.length);
  const windows = ids.length - size + 1;
  const matchedAt = new Int32Array(windows);
  let matched = 0;
  for (let i = 0; i < ids.length; i++) {
    const added = slotOf[ids[i]];
    if (added !== -1 && have[added]++ < need[added]) matched++;
    if (i >= size) {
      const removed = slotOf[ids[i - size]];
      if (removed !== -1 && --have[removed] < need[removed]) matched--;
    }
    if (i >= size - 1) matchedAt[i - size + 1] = matched;
  }

  // Take the best windows that don't overlap each other, earliest first on
  // ties. A few linear passes, since only `limit` windows are needed.
  const picked: number[] = [];
  while (picked.length < limit) {
    let best = -1;
    for (let at = 0; at < windows; at++) {
      if (best !== -1 && matchedAt[at] <= matchedAt[best]) continue;
      if (picked.some((p) => Math.abs(p - at) < size)) continue;
      best = at;
    }
    if (best === -1 || matchedAt[best] / needle.length < MIN_WINDOW_SCORE) break;
    picked.push(best);
  }

  return picked.map((at) => {
    const first = Math.max(0, at - CONTEXT_WORDS);
    const last = Math.min(ids.length - 1, at + size - 1 + CONTEXT_WORDS);
    return { start: starts[first], end: ends[last], text: plainText(html.slice(starts[first], ends[last])) };
  });
}

/**
 * Asks the model where a quote that wasn't found really is. The answer is only
 * used if the quote it returns exists in the document and is still close to
 * what the reviewer quoted. Returns matches inside the chosen passage first.
 */
export async function anchorQuote(
  runner: ModelRunner,
  html: string,
  map: TextMap,
  index: TextIndex,
  norm: NormalizeOptions,
  find: string,
  replace: string,
): Promise<{ quote: string; matches: Range[] } | null> {
  const passages = candidatePassages(html, map, find, norm);
  if (!passages.length) return null;

  const answer = await runner.ask(
    {
      task: 'anchor',
      system: ANCHOR_SYSTEM,
      prompt: anchorPrompt(find, replace, passages.map((p) => p.text)),
      schema: ANCHOR_SCHEMA,
      schemaName: 'redthread_anchor',
    },
    (raw) => {
      const o = expectObject(raw, 'answer');
      const passage = expectInteger(o.passage, 'passage');
      if (passage < -1 || passage >= passages.length) {
        throw new InvalidAnswerError(`passage should be between -1 and ${passages.length - 1}`);
      }
      return { passage, quote: expectString(o.quote, 'quote').trim() };
    },
  );

  if (answer.passage === -1 || !answer.quote) return null;
  if (wordSimilarity(answer.quote, find) < MIN_ANCHOR_SIMILARITY) {
    throw new Error('the located text is too different from the quote');
  }
  const matches = index.find(answer.quote);
  if (!matches.length) throw new Error('the located text is not in the document');
  const chosen = passages[answer.passage];
  const inside = matches.filter((m) => overlaps(m, chosen));
  return { quote: answer.quote, matches: [...inside, ...matches.filter((m) => !inside.includes(m))] };
}
