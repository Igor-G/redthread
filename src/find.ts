import type { Range } from './segments';
import { buildTextMap, normalizeText, withoutSpaces, type NormalizeOptions, type TextMap } from './text';
import { tokenize } from './tokenize';

export interface FindOptions {
  /** Match regardless of letter case. Default `true`. */
  ignoreCase?: boolean;
  /** Treat curly quotes, dashes and the ellipsis like their ASCII forms. Default `true`. */
  foldPunctuation?: boolean;
}

export interface TextMatch extends Range {
  /** The HTML between `start` and `end`. */
  html: string;
}

export function normalizeOptions(options: FindOptions = {}): NormalizeOptions {
  return {
    ignoreCase: options.ignoreCase ?? true,
    foldPunctuation: options.foldPunctuation ?? true,
  };
}

function scan(map: TextMap, needle: string): Range[] {
  const out: Range[] = [];
  if (!needle) return out;
  let idx = map.text.indexOf(needle);
  while (idx !== -1) {
    out.push({ start: map.starts[idx], end: map.ends[idx + needle.length - 1] });
    idx = map.text.indexOf(needle, idx + 1);
  }
  return out;
}

/**
 * Searches the visible text. Spaces matter on the first pass; if nothing is
 * found it tries again ignoring spaces, since inline tags can glue words
 * together in the source ("Buyer</span><span>shall").
 */
export class TextIndex {
  private spaceless?: TextMap;

  constructor(
    private readonly map: TextMap,
    private readonly options: NormalizeOptions,
  ) {}

  find(text: string): Range[] {
    const needle = normalizeText(text, this.options);
    if (!needle) return [];
    const exact = scan(this.map, needle);
    if (exact.length) return exact;
    this.spaceless ??= withoutSpaces(this.map);
    return scan(this.spaceless, needle.replace(/ /g, ''));
  }
}

/** Finds every place where `text` appears in the visible text of `html`. */
export function findText(html: string, text: string, options?: FindOptions): TextMatch[] {
  const norm = normalizeOptions(options);
  const index = new TextIndex(buildTextMap(html, tokenize(html), norm), norm);
  return index.find(text).map((r) => ({ ...r, html: html.slice(r.start, r.end) }));
}
