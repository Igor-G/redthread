import { describe, expect, it } from 'vitest';
import { applyRedlinesSync, listRedlines } from '../src';

const del = (id: string, inner: string) => `<span data-redline-del="${id}">${inner}</span>`;
const ins = (id: string, inner: string) => `<span data-redline-ins="${id}">${inner}</span>`;

describe('word level changes', () => {
  it('marks only the words that change', () => {
    const { html, applied } = applyRedlinesSync('<p>Payment is due in 30 days.</p>', [
      { id: '1', find: 'Payment is due in 30 days.', replace: 'Payment is due within 15 days.' },
    ]);
    expect(html).toBe(`<p>Payment is due ${del('1', 'in 30')}${ins('1', 'within 15')} days.</p>`);
    expect(applied).toEqual([
      { id: '1', start: 3, end: 29, matched: 'Payment is due in 30 days.', changes: 1 },
    ]);
  });

  it('handles insertions, replacements and deletions in one sentence', () => {
    const { html } = applyRedlinesSync(
      '<p>The <b>Buyer</b> shall pay the price within thirty (30) days of the invoice date.</p>',
      [
        {
          id: 'p',
          find: 'The Buyer shall pay the price within thirty (30) days of the invoice date.',
          replace: 'The Buyer shall pay the undisputed price within fifteen (15) days of receipt of the invoice.',
        },
      ],
    );
    expect(html).toBe(
      `<p>The <b>Buyer</b> shall pay the ${ins('p', 'undisputed ')}price within ` +
        `${del('p', 'thirty')}${ins('p', 'fifteen')} (${del('p', '30')}${ins('p', '15')}) days of ` +
        `${ins('p', 'receipt of ')}the invoice${del('p', ' date')}.</p>`,
    );
  });

  it('keeps the formatting of a changed word', () => {
    const { html } = applyRedlinesSync('<p>The <b>Seller</b> may terminate.</p>', [
      { id: 's', find: 'The Seller may terminate.', replace: 'The Supplier may terminate.' },
    ]);
    expect(html).toBe(`<p>The <b>${del('s', 'Seller')}${ins('s', 'Supplier')}</b> may terminate.</p>`);
  });

  it('adds text at the end of a sentence', () => {
    const { html } = applyRedlinesSync('<p>The Seller may terminate.</p>', [
      { id: 'a', find: 'The Seller may terminate.', replace: 'The Seller may terminate at any time.' },
    ]);
    expect(html).toBe(`<p>The Seller may terminate${ins('a', ' at any time')}.</p>`);
  });

  it('removes words', () => {
    const { html } = applyRedlinesSync('<p>Fees are final, without exception.</p>', [
      { id: 'd', find: 'Fees are final, without exception.', replace: 'Fees are final.' },
    ]);
    expect(html).toBe(`<p>Fees are final${del('d', ', without exception')}.</p>`);
    expect(listRedlines(html)).toEqual([{ id: 'd', deleted: ', without exception', inserted: '' }]);
  });

  it('shows heavy rewrites as one change', () => {
    const { html, applied } = applyRedlinesSync('<p>Seller may end it.</p>', [
      { id: 'r', find: 'Seller may end it.', replace: 'Either party may terminate this Agreement.' },
    ]);
    expect(html).toBe(
      `<p>${del('r', 'Seller may end it.')}${ins('r', 'Either party may terminate this Agreement.')}</p>`,
    );
    expect(applied[0].changes).toBe(1);
  });

  it('respects rewriteThreshold', () => {
    const { applied } = applyRedlinesSync(
      '<p>Seller may end it.</p>',
      [{ id: 'r', find: 'Seller may end it.', replace: 'Either party may terminate this Agreement.' }],
      { rewriteThreshold: 1 },
    );
    expect(applied[0].changes).toBeGreaterThan(1);
  });

  it('does not mark quote style differences as changes', () => {
    const { html } = applyRedlinesSync('<p>Buyer\u2019s premises</p>', [
      { id: 'q', find: "Buyer's premises", replace: "Buyer's main premises" },
    ]);
    expect(html).toBe(`<p>Buyer\u2019s ${ins('q', 'main ')}premises</p>`);
  });

  it('skips edits where only whitespace differs', () => {
    const { skipped } = applyRedlinesSync('<p>The  Seller\nmay terminate.</p>', [
      { id: 'w', find: 'The Seller may terminate.', replace: 'The Seller  may terminate. ' },
    ]);
    expect(skipped).toEqual([{ id: 'w', reason: 'unchanged' }]);
  });
});

describe('sentence granularity', () => {
  const opts = { granularity: 'sentence' as const };

  it('wraps the whole match', () => {
    const { html } = applyRedlinesSync(
      '<p>Payment is due in 30 days.</p>',
      [{ id: '1', find: 'in 30 days', replace: 'within 15 days' }],
      opts,
    );
    expect(html).toBe(`<p>Payment is due ${del('1', 'in 30 days')}${ins('1', 'within 15 days')}.</p>`);
  });

  it('keeps inline formatting inside the deletion', () => {
    const { html } = applyRedlinesSync(
      '<p>The <b>Buyer</b> shall pay</p>',
      [{ id: 'a', find: 'Buyer shall pay', replace: 'Customer pays' }],
      opts,
    );
    expect(html).toBe(`<p>The ${del('a', '<b>Buyer</b> shall pay')}${ins('a', 'Customer pays')}</p>`);
  });

  it('splits around block boundaries and inserts after the first piece', () => {
    const { html } = applyRedlinesSync(
      '<p>The Buyer</p><p>shall pay</p>',
      [{ id: 'x', find: 'Buyer shall pay', replace: 'Customer pays' }],
      opts,
    );
    expect(html).toBe(
      `<p>The ${del('x', 'Buyer')}${ins('x', 'Customer pays')}</p><p>${del('x', 'shall pay')}</p>`,
    );
  });
});

describe('safety and bookkeeping', () => {
  it('escapes the replacement text', () => {
    const { html } = applyRedlinesSync('<p>Price: TBD</p>', [
      { id: 'p', find: 'Price: TBD', replace: 'Price: <img src=x onerror=alert(1)> & more' },
    ]);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; more');
    expect(html).not.toContain('<img');
  });

  it('keeps dollar signs in the replacement literal', () => {
    const { html } = applyRedlinesSync('<p>Fee: TBD</p>', [
      { id: 'f', find: 'Fee: TBD', replace: "Fee: $100, $$ and $' and $&" },
    ]);
    expect(html).toContain('$100, $$ and $&#39; and $&amp;');
  });

  it('leaves the rest of the document untouched', () => {
    const source =
      '<html><head><style>p{color:red}</style></head><body>\n  <p class="x">A &amp; B</p>\n</body></html>';
    const { html } = applyRedlinesSync(source, [{ id: '1', find: 'A & B', replace: 'A & C' }]);
    expect(html.replace(del('1', 'B') + ins('1', 'C'), 'B')).toBe(source);
  });

  it('reports what it could not apply', () => {
    const { skipped } = applyRedlinesSync('<p>alpha beta</p>', [
      { id: '1', find: 'missing', replace: 'x' },
      { id: '2', find: '  ', replace: 'x' },
      { id: '3', find: 'alpha', replace: 'alpha' },
      { id: '4', find: 'alpha beta', replace: 'gamma' },
      { id: '4', find: 'beta', replace: 'delta' },
      { id: '5', find: 'beta', replace: 'delta' },
    ]);
    expect(skipped).toEqual([
      { id: '1', reason: 'not-found' },
      { id: '2', reason: 'empty-find' },
      { id: '3', reason: 'unchanged' },
      { id: '4', reason: 'duplicate-id' },
      { id: '5', reason: 'overlap' },
    ]);
  });

  it('generates ids when they are left out', () => {
    const { applied } = applyRedlinesSync('<p>one two</p>', [
      { find: 'one', replace: '1' },
      { find: 'two', replace: '2' },
    ]);
    expect(applied.map((a) => a.id)).toEqual(['rt1', 'rt2']);
  });

  it('gives repeated text to the next free occurrence', () => {
    const { html } = applyRedlinesSync('<p>the Party, the Party</p>', [
      { id: '1', find: 'the Party', replace: 'the Seller' },
      { id: '2', find: 'the Party', replace: 'the Buyer' },
    ]);
    expect(html).toBe(
      `<p>the ${del('1', 'Party')}${ins('1', 'Seller')}, the ${del('2', 'Party')}${ins('2', 'Buyer')}</p>`,
    );
  });

  it('honours an explicit occurrence', () => {
    const { html, skipped } = applyRedlinesSync('<p>a x a</p>', [
      { id: '1', find: 'a', replace: 'b', occurrence: 1 },
      { id: '2', find: 'a', replace: 'b', occurrence: 5 },
    ]);
    expect(html).toBe(`<p>a x ${del('1', 'a')}${ins('1', 'b')}</p>`);
    expect(skipped).toEqual([{ id: '2', reason: 'not-found' }]);
  });

  it('does not touch existing redlines', () => {
    const first = applyRedlinesSync('<p>net 30 days</p>', [{ id: '1', find: '30 days', replace: '15 days' }]);
    const second = applyRedlinesSync(first.html, [{ id: '2', find: 'net 30', replace: 'net 60' }]);
    expect(second.html).toBe(first.html);
    expect(second.skipped).toEqual([{ id: '2', reason: 'overlap' }]);
  });

  it('supports custom marker attributes', () => {
    const { html } = applyRedlinesSync('<p>old</p>', [{ id: 'q', find: 'old', replace: 'new' }], {
      markers: { delete: 'data-problematic-text-id', insert: 'data-replacement-text-id' },
    });
    expect(html).toBe(
      '<p><span data-problematic-text-id="q">old</span><span data-replacement-text-id="q">new</span></p>',
    );
  });

  it('escapes ids', () => {
    const { html } = applyRedlinesSync('<p>old</p>', [{ id: '"><b>', find: 'old', replace: 'new' }]);
    expect(html).toContain('data-redline-del="&quot;&gt;&lt;b&gt;"');
  });

  it('refuses a model', () => {
    expect(() => applyRedlinesSync('<p>x</p>', [], { model: () => ({}) } as never)).toThrow(/async/);
  });
});
