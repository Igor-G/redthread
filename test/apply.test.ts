import { describe, expect, it, vi } from 'vitest';
import { applyRedlines, applyRedlinesSync, listRedlines, type SplitRequest } from '../src';

const del = (id: string, inner: string) => `<span data-redline-del="${id}">${inner}</span>`;
const ins = (id: string, inner: string) => `<span data-redline-ins="${id}">${inner}</span>`;

describe('applyRedlinesSync', () => {
  it('wraps a plain match', () => {
    const { html, applied, skipped } = applyRedlinesSync('<p>Payment is due in 30 days.</p>', [
      { id: '1', find: 'in 30 days', replace: 'within 15 days' },
    ]);
    expect(html).toBe(`<p>Payment is due ${del('1', 'in 30 days')}${ins('1', 'within 15 days')}.</p>`);
    expect(applied).toEqual([{ id: '1', start: 18, end: 28 }]);
    expect(skipped).toEqual([]);
  });

  it('keeps inline formatting inside the deletion', () => {
    const { html } = applyRedlinesSync('<p>The <b>Buyer</b> shall pay</p>', [
      { id: 'a', find: 'Buyer shall pay', replace: 'Customer pays' },
    ]);
    expect(html).toBe(`<p>The ${del('a', '<b>Buyer</b> shall pay')}${ins('a', 'Customer pays')}</p>`);
  });

  it('splits around block boundaries and inserts after the first piece', () => {
    const { html } = applyRedlinesSync('<p>The Buyer</p><p>shall pay</p>', [
      { id: 'x', find: 'Buyer shall pay', replace: 'Customer pays' },
    ]);
    expect(html).toBe(
      `<p>The ${del('x', 'Buyer')}${ins('x', 'Customer pays')}</p><p>${del('x', 'shall pay')}</p>`,
    );
  });

  it('marks deletions without an insertion span', () => {
    const { html } = applyRedlinesSync('<p>Fees are final, without exception.</p>', [
      { id: 'd', find: ', without exception', replace: '' },
    ]);
    expect(html).toBe(`<p>Fees are final${del('d', ', without exception')}.</p>`);
    expect(listRedlines(html)).toEqual([{ id: 'd', deleted: ', without exception', inserted: '' }]);
  });

  it('escapes the replacement text', () => {
    const { html } = applyRedlinesSync('<p>Price: TBD</p>', [
      { id: 'p', find: 'TBD', replace: '<img src=x onerror=alert(1)> & more' },
    ]);
    expect(html).toContain(ins('p', '&lt;img src=x onerror=alert(1)&gt; &amp; more'));
    expect(html).not.toContain('<img');
  });

  it('keeps dollar signs in the replacement literal', () => {
    const { html } = applyRedlinesSync('<p>Fee: TBD</p>', [
      { id: 'f', find: 'TBD', replace: "$100, $$ and $' and $&" },
    ]);
    expect(html).toContain(ins('f', '$100, $$ and $&#39; and $&amp;'));
  });

  it('leaves the rest of the document untouched', () => {
    const source = '<html><head><style>p{color:red}</style></head><body>\n  <p class="x">A &amp; B</p>\n</body></html>';
    const { html } = applyRedlinesSync(source, [{ id: '1', find: 'B', replace: 'C' }]);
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

  it('gives repeated text to the next free occurrence', () => {
    const { html } = applyRedlinesSync('<p>the Party, the Party</p>', [
      { id: '1', find: 'the Party', replace: 'Seller' },
      { id: '2', find: 'the Party', replace: 'Buyer' },
    ]);
    expect(html).toBe(
      `<p>${del('1', 'the Party')}${ins('1', 'Seller')}, ${del('2', 'the Party')}${ins('2', 'Buyer')}</p>`,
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

  it('refuses a splitter', () => {
    expect(() =>
      applyRedlinesSync('<p>x</p>', [], { splitReplacement: () => [] } as never),
    ).toThrow(/async/);
  });
});

describe('applyRedlines with splitReplacement', () => {
  const source = '<p>The <i>Seller</i> shall</p><p>deliver goods</p>';
  const edit = { id: 's', find: 'Seller shall deliver goods', replace: 'Vendor shall ship goods' };

  it('uses the splitter output per segment', async () => {
    const splitter = vi.fn((req: SplitRequest) => {
      expect(req.segments.map((s) => s.text)).toEqual(['Seller shall', 'deliver goods']);
      return ['<i>Vendor</i> shall', 'ship goods'];
    });
    const { html, applied } = await applyRedlines(source, [edit], { splitReplacement: splitter });
    expect(splitter).toHaveBeenCalledOnce();
    expect(applied[0].note).toBeUndefined();
    expect(html).toBe(
      `<p>The ${del('s', '<i>Seller</i> shall')}${ins('s', '<i>Vendor</i> shall')}</p>` +
        `<p>${del('s', 'deliver goods')}${ins('s', 'ship goods')}</p>`,
    );
  });

  it('keeps segments the splitter leaves out', async () => {
    const { html } = await applyRedlines(source, [edit], {
      splitReplacement: () => ['<i>Vendor</i> shall'],
    });
    expect(html).toContain('<p>deliver goods</p>');
  });

  it('skips the edit when the splitter changes nothing', async () => {
    const { html, skipped } = await applyRedlines(source, [edit], { splitReplacement: () => [null, null] });
    expect(html).toBe(source);
    expect(skipped).toEqual([{ id: 's', reason: 'unchanged' }]);
  });

  it('falls back when the splitter adds new tags', async () => {
    const { html, applied } = await applyRedlines(source, [edit], {
      splitReplacement: () => ['<img src=x onerror=alert(1)>', 'ship goods'],
    });
    expect(applied[0].note).toBe('split-rejected');
    expect(html).not.toContain('<img');
    expect(html).toContain(ins('s', 'Vendor shall ship goods'));
  });

  it('falls back when the splitter throws', async () => {
    const { applied, html } = await applyRedlines(source, [edit], {
      splitReplacement: async () => {
        throw new Error('model timeout');
      },
    });
    expect(applied[0].note).toBe('split-failed');
    expect(html).toContain(ins('s', 'Vendor shall ship goods'));
  });

  it('does not call the splitter for single segment matches', async () => {
    const splitter = vi.fn(() => []);
    await applyRedlines('<p>old text</p>', [{ id: '1', find: 'old', replace: 'new' }], {
      splitReplacement: splitter,
    });
    expect(splitter).not.toHaveBeenCalled();
  });

  it('runs splitter calls in parallel', async () => {
    let running = 0;
    let peak = 0;
    const doc = '<p>a</p><p>b</p><p>c</p><p>d</p>';
    await applyRedlines(
      doc,
      [
        { id: '1', find: 'a b', replace: 'x' },
        { id: '2', find: 'c d', replace: 'y' },
      ],
      {
        splitReplacement: async () => {
          running++;
          peak = Math.max(peak, running);
          await new Promise((r) => setTimeout(r, 20));
          running--;
          return ['x', ''];
        },
      },
    );
    expect(peak).toBe(2);
  });
});
