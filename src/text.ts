import { readChar } from './entities';
import { tokenize, type Token } from './tokenize';

export interface NormalizeOptions {
  ignoreCase: boolean;
  foldPunctuation: boolean;
}

export const BLOCK_ELEMENTS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'body',
  'br',
  'caption',
  'dd',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'html',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

// Invisible characters that shouldn't affect matching.
const REMOVED = new Set(['\u00ad', '\u200b', '\u200c', '\u200d', '\u2060', '\ufeff']);

// Typographic variants mapped to their plain ASCII form. Models (and people)
// often type a straight quote where the document has a curly one.
const FOLDED: Record<string, string> = {
  '\u2018': "'",
  '\u2019': "'",
  '\u201a': "'",
  '\u201b': "'",
  '\u2032': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u201e': '"',
  '\u201f': '"',
  '\u2033': '"',
  '\u00ab': '"',
  '\u00bb': '"',
  '\u2010': '-',
  '\u2011': '-',
  '\u2012': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2015': '-',
  '\u2212': '-',
  '\u2026': '...',
};

const SPACE = /\s/;

export function normalizeChar(ch: string, options: NormalizeOptions): string {
  if (REMOVED.has(ch)) return '';
  if (SPACE.test(ch)) return ' ';
  if (options.foldPunctuation) {
    const folded = FOLDED[ch];
    if (folded !== undefined) return folded;
  }
  if (options.ignoreCase) {
    const lower = ch.toLowerCase();
    if (lower.length === ch.length) return lower;
  }
  return ch;
}

/**
 * The normalized visible text of a document. `starts[k]` and `ends[k]` give the
 * source range in the HTML for the code unit at `text[k]`.
 */
export interface TextMap {
  text: string;
  starts: number[];
  ends: number[];
}

class TextBuilder {
  private parts: string[] = [];
  readonly starts: number[] = [];
  readonly ends: number[] = [];
  private lastSpace = true;

  constructor(private readonly options: NormalizeOptions) {}

  push(value: string, start: number, end: number) {
    for (const ch of value) {
      const norm = normalizeChar(ch, this.options);
      for (let k = 0; k < norm.length; k++) {
        const c = norm[k];
        if (c === ' ') {
          if (this.lastSpace) continue;
          this.lastSpace = true;
        } else {
          this.lastSpace = false;
        }
        this.parts.push(c);
        this.starts.push(start);
        this.ends.push(end);
      }
    }
  }

  text() {
    return this.parts.join('');
  }
}

export function buildTextMap(html: string, tokens: Token[], options: NormalizeOptions): TextMap {
  const b = new TextBuilder(options);
  for (const t of tokens) {
    if (t.kind === 'text') {
      let i = t.start;
      while (i < t.end) {
        const { value, next } = readChar(html, i, t.end);
        b.push(value, i, next);
        i = next;
      }
    } else if (t.kind === 'tag' && BLOCK_ELEMENTS.has(t.name)) {
      b.push(' ', t.start, t.end);
    }
  }
  return { text: b.text(), starts: b.starts, ends: b.ends };
}

export function normalizeText(text: string, options: NormalizeOptions): string {
  const b = new TextBuilder(options);
  b.push(text, 0, 0);
  return b.text().replace(/ $/, '');
}

/** A copy of the map with all spaces dropped, used as a looser second pass. */
export function withoutSpaces(map: TextMap): TextMap {
  const parts: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  for (let k = 0; k < map.text.length; k++) {
    if (map.text[k] === ' ') continue;
    parts.push(map.text[k]);
    starts.push(map.starts[k]);
    ends.push(map.ends[k]);
  }
  return { text: parts.join(''), starts, ends };
}

/** Visible text of an HTML snippet with whitespace collapsed. */
export function plainText(html: string): string {
  let out = '';
  for (const t of tokenize(html)) {
    if (t.kind === 'text') {
      let i = t.start;
      while (i < t.end) {
        const { value, next } = readChar(html, i, t.end);
        out += value;
        i = next;
      }
    } else if (t.kind === 'tag' && BLOCK_ELEMENTS.has(t.name)) {
      out += ' ';
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}
