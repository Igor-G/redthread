import { describe, expect, it } from 'vitest';
import {
  acceptRedlines,
  applyRedlinesSync,
  findMarkers,
  listRedlines,
  rejectRedlines,
  toInsDel,
} from '../src';

const source = '<p>The <b>Buyer</b> shall pay</p><p>within 30 days.</p>';
const { html } = applyRedlinesSync(source, [
  { id: '1', find: 'Buyer shall pay', replace: 'Customer pays' },
  { id: '2', find: '30 days', replace: '15 days' },
]);

describe('review helpers', () => {
  it('accepts all changes', () => {
    expect(acceptRedlines(html)).toBe('<p>The Customer pays</p><p>within 15 days.</p>');
  });

  it('rejects all changes', () => {
    expect(rejectRedlines(html)).toBe(source);
  });

  it('accepts selected ids only', () => {
    expect(rejectRedlines(acceptRedlines(html, { ids: ['2'] }))).toBe(
      '<p>The <b>Buyer</b> shall pay</p><p>within 15 days.</p>',
    );
  });

  it('lists redlines', () => {
    expect(listRedlines(html)).toEqual([
      { id: '1', deleted: 'Buyer shall pay', inserted: 'Customer pays' },
      { id: '2', deleted: '30 days', inserted: '15 days' },
    ]);
  });

  it('converts to ins and del', () => {
    expect(toInsDel(html, { ids: ['2'], attributes: { cite: 'Jane "J" Doe' } })).toContain(
      '<del cite="Jane &quot;J&quot; Doe">30 days</del><ins cite="Jane &quot;J&quot; Doe">15 days</ins>',
    );
  });

  it('handles nested spans inside a marker', () => {
    const nested = '<p><span data-redline-del="n">a <span class="x">b</span> c</span> tail</p>';
    expect(findMarkers(nested)).toHaveLength(1);
    expect(acceptRedlines(nested)).toBe('<p> tail</p>');
    expect(rejectRedlines(nested)).toBe('<p>a <span class="x">b</span> c tail</p>');
  });

  it('reads single quoted and unquoted marker ids', () => {
    const doc = "<span data-redline-del='a'>x</span><span data-redline-ins=b>y</span>";
    expect(findMarkers(doc).map((m) => [m.id, m.type])).toEqual([
      ['a', 'delete'],
      ['b', 'insert'],
    ]);
  });

  it('ignores unclosed markers', () => {
    const broken = '<p><span data-redline-del="z">never closed</p>';
    expect(acceptRedlines(broken)).toBe(broken);
  });
});
