import { BLOCK_ELEMENTS, plainText } from './text';
import { matchTags, tokenize, type TagToken } from './tokenize';

export interface Range {
  start: number;
  end: number;
}

export interface Segment extends Range {
  /** Editable segments hold visible text and only balanced inline tags. */
  editable: boolean;
}

const INLINE_ELEMENTS = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'cite',
  'code',
  'data',
  'del',
  'dfn',
  'em',
  'font',
  'i',
  'ins',
  'kbd',
  'mark',
  'q',
  's',
  'samp',
  'small',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'time',
  'u',
  'var',
]);

export const overlaps = (a: Range, b: Range) => a.start < b.end && b.start < a.end;

function unmatchedNames(fragment: string) {
  const tokens = tokenize(fragment);
  const matched = matchTags(tokens);
  const opening = new Set<string>();
  const closing = new Set<string>();
  tokens.forEach((t, i) => {
    if (t.kind === 'tag' && !matched[i]) (t.closing ? closing : opening).add(t.name);
  });
  return { opening, closing };
}

/**
 * Grows a match over inline tags that sit right at its edges when that closes
 * a dangling tag. `<b>Buyer</b> shall` is nicer to wrap whole than to split.
 */
export function expandInline(
  html: string,
  range: Range,
  tagsByStart: Map<number, TagToken>,
  tagsByEnd: Map<number, TagToken>,
): Range {
  let { start, end } = range;
  for (let guard = 0; guard < 32; guard++) {
    const dangling = unmatchedNames(html.slice(start, end));
    const before = tagsByEnd.get(start);
    const after = tagsByStart.get(end);
    let changed = false;
    if (
      before &&
      !before.closing &&
      !before.selfClosing &&
      INLINE_ELEMENTS.has(before.name) &&
      dangling.closing.has(before.name)
    ) {
      start = before.start;
      changed = true;
    }
    if (after && after.closing && INLINE_ELEMENTS.has(after.name) && dangling.opening.has(after.name)) {
      end = after.end;
      changed = true;
    }
    if (!changed) break;
  }
  return { start, end };
}

/**
 * Cuts a matched range into pieces that can be wrapped in a span without
 * breaking the document: dangling tags and block-level tags stay as they are,
 * everything between them is editable.
 */
export function splitSegments(html: string, start: number, end: number): Segment[] {
  const fragment = html.slice(start, end);
  const tokens = tokenize(fragment);
  const matched = matchTags(tokens);
  const segments: Segment[] = [];
  let runStart = 0;

  tokens.forEach((t, i) => {
    if (t.kind !== 'tag') return;
    if (matched[i] && !BLOCK_ELEMENTS.has(t.name)) return;
    if (t.start > runStart) segments.push({ start: start + runStart, end: start + t.start, editable: true });
    segments.push({ start: start + t.start, end: start + t.end, editable: false });
    runStart = t.end;
  });
  if (runStart < fragment.length) segments.push({ start: start + runStart, end, editable: true });

  for (const s of segments) {
    if (s.editable && !plainText(html.slice(s.start, s.end))) s.editable = false;
  }
  return segments;
}

/**
 * Checks HTML returned for a segment by a custom splitter. It may only use tags
 * that already appear in the original segment, and they must be balanced.
 */
export function isSafeReplacement(original: string, replacement: string): boolean {
  const allowed = new Set<string>();
  for (const t of tokenize(original)) {
    if (t.kind === 'tag') allowed.add(t.closing ? `</${t.name}>` : original.slice(t.start, t.end));
  }
  const stack: string[] = [];
  for (const t of tokenize(replacement)) {
    if (t.kind === 'other') return false;
    if (t.kind !== 'tag') continue;
    const key = t.closing ? `</${t.name}>` : replacement.slice(t.start, t.end);
    if (!allowed.has(key)) return false;
    if (t.selfClosing) continue;
    if (!t.closing) stack.push(t.name);
    else if (stack.pop() !== t.name) return false;
  }
  return stack.length === 0;
}
