import { describe, expect, it, vi } from 'vitest';
import { applyRedlines, type Model, type ModelRequest } from '../src';

const del = (id: string, inner: string) => `<span data-redline-del="${id}">${inner}</span>`;
const ins = (id: string, inner: string) => `<span data-redline-ins="${id}">${inner}</span>`;

/** A fake model that answers per task. */
function fakeModel(answers: Partial<Record<ModelRequest['task'], (req: ModelRequest) => unknown>>) {
  return vi.fn<Model>((req) => {
    const answer = answers[req.task];
    if (!answer) throw new Error(`unexpected task ${req.task}`);
    return answer(req);
  });
}

const contract =
  '<p>1. The Supplier shall deliver the Goods to the Customer within ten (10) business days.</p>' +
  '<p>2. Either party may terminate this Agreement with thirty (30) days written notice.</p>';

describe('anchor', () => {
  // The reviewer paraphrased the sentence, so an exact search fails.
  const edit = {
    id: 'a',
    find: 'Supplier must deliver Goods to Customer in 10 business days.',
    replace: 'The Supplier shall deliver the Goods to the Customer within five (5) business days.',
  };

  it('locates paraphrased quotes with the model', async () => {
    const model = fakeModel({
      anchor: (req) => {
        expect(req.prompt).toContain('within ten (10) business days');
        return {
          passage: 0,
          quote: 'The Supplier shall deliver the Goods to the Customer within ten (10) business days.',
        };
      },
    });
    const { html, applied, errors } = await applyRedlines(contract, [edit], { model });
    expect(errors).toEqual([]);
    expect(applied[0]).toMatchObject({ id: 'a', anchored: true });
    expect(html).toContain(`within ${del('a', 'ten')}${ins('a', 'five')} (${del('a', '10')}${ins('a', '5')})`);
  });

  it('accepts answers as JSON text, with or without code fences', async () => {
    const quote = 'The Supplier shall deliver the Goods to the Customer within ten (10) business days.';
    const model = fakeModel({ anchor: () => '```json\n' + JSON.stringify({ passage: 0, quote }) + '\n```' });
    const { applied } = await applyRedlines(contract, [edit], { model });
    expect(applied[0].anchored).toBe(true);
  });

  it('rejects quotes that are not in the document', async () => {
    const model = fakeModel({
      anchor: () => ({
        passage: 0,
        quote: 'The Supplier shall deliver the Goods to the Customer within 10 business days.',
      }),
    });
    const { applied, skipped, errors } = await applyRedlines(contract, [edit], { model });
    expect(applied).toEqual([]);
    expect(skipped).toEqual([{ id: 'a', reason: 'not-found' }]);
    expect(errors).toEqual([{ task: 'anchor', id: 'a', message: 'the located text is not in the document' }]);
  });

  it('rejects quotes that drift too far from what the reviewer quoted', async () => {
    const model = fakeModel({
      anchor: () => ({
        passage: 0,
        quote: 'Either party may terminate this Agreement with thirty (30) days written notice.',
      }),
    });
    const { applied, errors } = await applyRedlines(contract, [edit], { model });
    expect(applied).toEqual([]);
    expect(errors[0].message).toMatch(/too different/);
  });

  it('accepts a "not found" answer', async () => {
    const model = fakeModel({ anchor: () => ({ passage: -1, quote: '' }) });
    const { skipped, errors } = await applyRedlines(contract, [edit], { model });
    expect(skipped).toEqual([{ id: 'a', reason: 'not-found' }]);
    expect(errors).toEqual([]);
  });

  it('does not call the model when nothing in the document is close', async () => {
    const model = fakeModel({});
    const { skipped } = await applyRedlines(
      contract,
      [{ id: 'z', find: 'Governing law is Delaware.', replace: 'Governing law is New York.' }],
      { model },
    );
    expect(model).not.toHaveBeenCalled();
    expect(skipped).toEqual([{ id: 'z', reason: 'not-found' }]);
  });

  it('does not call the model for exact matches', async () => {
    const model = fakeModel({});
    await applyRedlines(
      contract,
      [{ id: 'e', find: 'within ten (10) business days', replace: 'within five (5) business days' }],
      { model },
    );
    expect(model).not.toHaveBeenCalled();
  });

  it('retries once on an invalid answer, with the reason', async () => {
    const quote = 'The Supplier shall deliver the Goods to the Customer within ten (10) business days.';
    let calls = 0;
    const model = fakeModel({
      anchor: (req) => {
        calls++;
        if (calls === 1) return 'not json';
        expect(req.prompt).toContain('could not be used (the answer is not valid JSON)');
        return { passage: 0, quote };
      },
    });
    const { applied } = await applyRedlines(contract, [edit], { model });
    expect(calls).toBe(2);
    expect(applied[0].anchored).toBe(true);
  });

  it('records model errors and carries on', async () => {
    const model = fakeModel({
      anchor: () => {
        throw new Error('rate limited');
      },
    });
    const { errors, skipped } = await applyRedlines(contract, [edit], { model });
    expect(errors).toEqual([{ task: 'anchor', id: 'a', message: 'rate limited' }]);
    expect(skipped).toEqual([{ id: 'a', reason: 'not-found' }]);
  });
});

describe('place', () => {
  // "Seller shall" spans a bold and a plain piece once the paragraph break splits it.
  const doc = '<p>The <b>Seller</b> shall</p><p>deliver goods</p>';
  const edit = {
    id: 's',
    find: 'The Seller shall deliver goods',
    replace: 'The Vendor will ship goods',
  };

  it('spreads new text across formatted pieces', async () => {
    const model = fakeModel({
      place: (req) => {
        expect(req.schemaName).toBe('redthread_place');
        return {
          pieces: [
            { index: 0, html: 'The <b>Vendor</b> will' },
            { index: 1, html: 'ship goods' },
          ],
        };
      },
    });
    const { html, applied, errors } = await applyRedlines(doc, [edit], { model, granularity: 'sentence' });
    expect(errors).toEqual([]);
    expect(applied[0].fallback).toBeUndefined();
    expect(html).toBe(
      `<p>${del('s', 'The <b>Seller</b> shall')}${ins('s', 'The <b>Vendor</b> will')}</p>` +
        `<p>${del('s', 'deliver goods')}${ins('s', 'ship goods')}</p>`,
    );
  });

  it('falls back when the model adds tags', async () => {
    const model = fakeModel({
      place: () => ({ pieces: [{ index: 0, html: '<img src=x onerror=alert(1)> will' }, { index: 1, html: 'ship' }] }),
    });
    const { html, applied, errors } = await applyRedlines(doc, [edit], { model, granularity: 'sentence', retries: 0 });
    expect(applied[0].fallback).toBe(true);
    expect(errors[0]).toMatchObject({ task: 'place', id: 's' });
    expect(html).not.toContain('<img');
  });

  it('falls back when the pieces do not add up to the new text', async () => {
    const model = fakeModel({
      place: () => ({
        pieces: [
          { index: 0, html: 'The <b>Vendor</b> will' },
          { index: 1, html: 'ship all goods' },
        ],
      }),
    });
    const { applied, errors } = await applyRedlines(doc, [edit], { model, granularity: 'sentence', retries: 0 });
    expect(applied[0].fallback).toBe(true);
    expect(errors[0].message).toMatch(/add up/);
  });

  it('starts placing exact matches without waiting for the anchors', async () => {
    const events: string[] = [];
    const model = fakeModel({
      anchor: async () => {
        await new Promise((r) => setTimeout(r, 30));
        events.push('anchor answered');
        return { passage: -1, quote: '' };
      },
      place: () => {
        events.push('place asked');
        return {
          pieces: [
            { index: 0, html: 'The <b>Vendor</b> will' },
            { index: 1, html: 'ship goods' },
          ],
        };
      },
    });
    const { applied, skipped } = await applyRedlines(
      `${doc}<p>Either party may terminate this Agreement with thirty days notice.</p>`,
      [
        { id: 'm', find: 'Either party can end the Agreement with thirty days notice.', replace: 'x' },
        edit,
      ],
      { model, granularity: 'sentence' },
    );
    expect(events).toEqual(['place asked', 'anchor answered']);
    expect(applied.map((a) => a.id)).toEqual(['s']);
    expect(skipped).toEqual([{ id: 'm', reason: 'not-found' }]);
  });

  it('is not called for changes inside one piece', async () => {
    const model = fakeModel({});
    await applyRedlines('<p>The Seller may terminate.</p>', [
      { id: '1', find: 'The Seller may terminate.', replace: 'The Supplier may terminate.' },
    ], { model });
    expect(model).not.toHaveBeenCalled();
  });
});

describe('concurrency', () => {
  it('limits model calls in flight', async () => {
    let running = 0;
    let peak = 0;
    const paragraphs = Array.from({ length: 6 }, (_, i) => `<p>Clause ${i} says the vendor ships goods quickly.</p>`);
    const edits = paragraphs.map((_, i) => ({
      id: `e${i}`,
      find: `Clause ${i} says vendor ship goods fast.`,
      replace: `Clause ${i} says the vendor ships goods promptly.`,
    }));
    const model: Model = async (req) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 10));
      running--;
      const i = /Clause (\d)/.exec(req.prompt)?.[1];
      return { passage: 0, quote: `Clause ${i} says the vendor ships goods quickly.` };
    };
    const { applied } = await applyRedlines(paragraphs.join(''), edits, { model, concurrency: 2 });
    expect(peak).toBe(2);
    expect(applied).toHaveLength(6);
  });
});

describe('performance', () => {
  const paragraphs = [
    'The Seller shall deliver the Products to the Buyer at the place of delivery specified in the Order.',
    'The Buyer shall pay the price within thirty days of the date of the invoice issued by the Seller.',
    'Either Party may terminate this Agreement upon written notice to the other Party if the other Party breaches.',
  ];
  let html = '';
  for (let i = 0; html.length < 1_000_000; i++) {
    html += `<p><span class="s${i}">${paragraphs[i % 3]}</span></p>`;
  }

  it('looks up many misquotes in a 1 MB document quickly', async () => {
    const edits = Array.from({ length: 30 }, (_, i) => ({
      id: `m${i}`,
      find: `The Buyer must pay the price in thirty days from the invoice date ${i}.`,
      replace: 'x',
    }));
    const model = fakeModel({ anchor: () => ({ passage: -1, quote: '' }) });
    const t = Date.now();
    const { skipped } = await applyRedlines(html, edits, { model });
    expect(Date.now() - t).toBeLessThan(1500);
    expect(model).toHaveBeenCalledTimes(30);
    expect(skipped).toHaveLength(30);
  });
});
