export interface TextToken {
  kind: 'text';
  start: number;
  end: number;
}

export interface TagToken {
  kind: 'tag';
  start: number;
  end: number;
  name: string;
  closing: boolean;
  selfClosing: boolean;
}

/** Comments, doctype, processing instructions and the raw content of script/style. */
export interface OtherToken {
  kind: 'other';
  start: number;
  end: number;
}

export type Token = TextToken | TagToken | OtherToken;

export const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const RAW_TEXT_ELEMENTS = new Set(['script', 'style']);

const isLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 12 || c === 13;

// Finds the end of a tag, skipping quoted attribute values so a ">" inside them is ignored.
function scanTagEnd(html: string, from: number): number {
  let quote = 0;
  let prev = 0;
  for (let j = from; j < html.length; j++) {
    const c = html.charCodeAt(j);
    if (quote) {
      if (c === quote) quote = 0;
    } else if ((c === 34 || c === 39) && prev === 61) {
      quote = c;
    } else if (c === 62) {
      return j + 1;
    }
    if (!isSpace(c)) prev = c;
  }
  const gt = html.indexOf('>', from);
  return gt === -1 ? html.length : gt + 1;
}

/**
 * Splits HTML into text, tag and "other" tokens. It's a scanner, not a parser:
 * it doesn't build a tree or fix broken markup, it just reports what's there
 * with exact source offsets.
 */
export function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  const n = html.length;
  let i = 0;
  let textStart = 0;

  const flush = (end: number) => {
    if (end > textStart) tokens.push({ kind: 'text', start: textStart, end });
  };

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    i = lt;
    const next = html.charCodeAt(i + 1);
    let end: number;

    if (html.startsWith('<!--', i)) {
      const close = html.indexOf('-->', i + 4);
      end = close === -1 ? n : close + 3;
      flush(i);
      tokens.push({ kind: 'other', start: i, end });
    } else if (next === 33 || next === 63) {
      // <!doctype ...>, <![CDATA[ ... ]]>, <?xml ...?>
      const gt = html.indexOf('>', i);
      end = gt === -1 ? n : gt + 1;
      flush(i);
      tokens.push({ kind: 'other', start: i, end });
    } else {
      const closing = next === 47;
      const nameStart = closing ? i + 2 : i + 1;
      if (!isLetter(html.charCodeAt(nameStart))) {
        // a literal "<" in text
        i++;
        continue;
      }
      end = scanTagEnd(html, nameStart);
      let nameEnd = nameStart;
      while (nameEnd < end) {
        const c = html.charCodeAt(nameEnd);
        if (isSpace(c) || c === 47 || c === 62) break;
        nameEnd++;
      }
      const name = html.slice(nameStart, nameEnd).toLowerCase();
      const selfClosing =
        !closing && (VOID_ELEMENTS.has(name) || html.charCodeAt(end - 2) === 47);
      flush(i);
      tokens.push({ kind: 'tag', start: i, end, name, closing, selfClosing });

      if (!closing && RAW_TEXT_ELEMENTS.has(name)) {
        const closeTag = new RegExp(`</${name}[\\s/>]`, 'ig');
        closeTag.lastIndex = end;
        const m = closeTag.exec(html);
        const rawEnd = m ? m.index : n;
        if (rawEnd > end) tokens.push({ kind: 'other', start: end, end: rawEnd });
        end = rawEnd;
      }
    }
    i = textStart = end;
  }

  flush(n);
  return tokens;
}

/**
 * Marks which tags have a partner within the token list. Text, "other" tokens
 * and self-closing tags always count as matched.
 */
export function matchTags(tokens: Token[]): boolean[] {
  const matched = tokens.map(() => true);
  const stack: number[] = [];
  tokens.forEach((t, i) => {
    if (t.kind !== 'tag' || t.selfClosing) return;
    if (!t.closing) {
      matched[i] = false;
      stack.push(i);
      return;
    }
    let k = stack.length - 1;
    while (k >= 0 && (tokens[stack[k]] as TagToken).name !== t.name) k--;
    if (k < 0) {
      matched[i] = false;
      return;
    }
    matched[stack[k]] = true;
    stack.length = k;
  });
  return matched;
}
