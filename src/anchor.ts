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
  const words = [...map.text.matchAll(WORD)].map((m) => ({
    text: m[0],
    start: map.starts[m.index ?? 0],
    end: map.ends[(m.index ?? 0) + m[0].length - 1],
  }));
  if (!words.length) return [];

  const need = new Map<string, number>();
  for (const w of needle) need.set(w, (need.get(w) ?? 0) + 1);
  const have = new Map<string, number>();
  let matched = 0;
  const add = (w: string) => {
    const h = have.get(w) ?? 0;
    if (h < (need.get(w) ?? 0)) matched++;
    have.set(w, h + 1);
  };
  const remove = (w: string) => {
    const h = (have.get(w) ?? 0) - 1;
    have.set(w, h);
    if (h < (need.get(w) ?? 0)) matched--;
  };

  const size = Math.min(needle.length, words.length);
  const scores: Array<{ at: number; score: number }> = [];
  for (let i = 0; i < words.length; i++) {
    add(words[i].text);
    if (i >= size) remove(words[i - size].text);
    if (i >= size - 1) scores.push({ at: i - size + 1, score: matched / needle.length });
  }

  scores.sort((x, y) => y.score - x.score || x.at - y.at);
  const picked: number[] = [];
  for (const s of scores) {
    if (s.score < MIN_WINDOW_SCORE || picked.length >= limit) break;
    if (picked.some((p) => Math.abs(p - s.at) < size)) continue;
    picked.push(s.at);
  }

  return picked.map((at) => {
    const first = words[Math.max(0, at - CONTEXT_WORDS)];
    const last = words[Math.min(words.length - 1, at + size - 1 + CONTEXT_WORDS)];
    return { start: first.start, end: last.end, text: plainText(html.slice(first.start, last.end)) };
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
