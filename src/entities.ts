const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  ensp: '\u2002',
  emsp: '\u2003',
  thinsp: '\u2009',
  zwnj: '\u200c',
  zwj: '\u200d',
  shy: '\u00ad',
  lsquo: '\u2018',
  rsquo: '\u2019',
  sbquo: '\u201a',
  ldquo: '\u201c',
  rdquo: '\u201d',
  bdquo: '\u201e',
  laquo: '\u00ab',
  raquo: '\u00bb',
  ndash: '\u2013',
  mdash: '\u2014',
  minus: '\u2212',
  hellip: '\u2026',
  bull: '\u2022',
  middot: '\u00b7',
  sect: '\u00a7',
  para: '\u00b6',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  deg: '\u00b0',
  plusmn: '\u00b1',
  times: '\u00d7',
  divide: '\u00f7',
  euro: '\u20ac',
  pound: '\u00a3',
  yen: '\u00a5',
  cent: '\u00a2',
};

const NUMERIC = /^#(?:[xX]([0-9a-fA-F]{1,6})|([0-9]{1,7}))$/;

/**
 * Reads one character, or one entity, starting at `i` and stopping before `end`.
 * Unknown entities are returned as the literal "&".
 */
export function readChar(html: string, i: number, end: number): { value: string; next: number } {
  if (html.charCodeAt(i) === 38) {
    const semi = html.indexOf(';', i + 1);
    if (semi !== -1 && semi < end && semi - i <= 32) {
      const body = html.slice(i + 1, semi);
      let value: string | undefined;
      const num = NUMERIC.exec(body);
      if (num) {
        const code = num[1] ? parseInt(num[1], 16) : parseInt(num[2], 10);
        if (code > 0 && code <= 0x10ffff) value = String.fromCodePoint(code);
      } else {
        value = NAMED[body];
      }
      if (value !== undefined) return { value, next: semi + 1 };
    }
  }
  const cp = html.codePointAt(i) ?? 0;
  const len = cp > 0xffff ? 2 : 1;
  return { value: html.slice(i, i + len), next: i + len };
}

export function decodeEntities(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const { value, next } = readChar(text, i, text.length);
    out += value;
    i = next;
  }
  return out;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
