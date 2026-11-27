import { describe, expect, it, vi } from 'vitest';
import { redline, reviewDocument, type Model } from '../src';
import { chunkText, documentText } from '../src/review';

const doc =
  '<h1>Supply Agreement</h1>' +
  '<p>The Supplier shall deliver the Goods within ten (10) days.</p>' +
  '<p>The Customer shall pay all invoices.</p>';

describe('reviewDocument', () => {
  it('sends the document text and instructions, and returns edits with ids', async () => {
    const model = vi.fn<Model>((req) => {
      expect(req.task).toBe('review');
      expect(req.schemaName).toBe('redthread_review');
      expect(req.prompt).toContain('We represent the Customer.');
      expect(req.prompt).toContain('Supply Agreement\nThe Supplier shall deliver');
      return {
        edits: [
          {
            find: 'The Customer shall pay all invoices.',
            replace: 'The Customer shall pay all undisputed invoices within thirty (30) days.',
            reason: 'Adds a payment term and protects against disputed charges.',
            severity: 'high',
          },
        ],
      };
    });
    const { edits, errors } = await reviewDocument(doc, { model, instructions: 'We represent the Customer.' });
    expect(errors).toEqual([]);
    expect(edits).toEqual([
      {
        id: 'r1',
        find: 'The Customer shall pay all invoices.',
        replace: 'The Customer shall pay all undisputed invoices within thirty (30) days.',
        reason: 'Adds a payment term and protects against disputed charges.',
        severity: 'high',
      },
    ]);
  });

  it('reviews long documents in parts and drops duplicates', async () => {
    const long = Array.from({ length: 40 }, (_, i) => `<p>Clause ${i}: the parties agree to item ${i}.</p>`).join('');
    const edit = { find: 'Clause 1: the parties agree to item 1.', replace: 'x', reason: 'r', severity: 'low' };
    const model = vi.fn<Model>(() => ({ edits: [edit] }));
    const { edits } = await reviewDocument(long, { model, maxChunkChars: 500 });
    expect(model.mock.calls.length).toBeGreaterThan(1);
    expect(model.mock.calls[0][0].prompt).toMatch(/part 1 of \d+/);
    expect(edits).toHaveLength(1);
  });

  it('retries when the severity is invalid', async () => {
    let calls = 0;
    const model: Model = () => {
      calls++;
      return { edits: [{ find: 'a', replace: 'b', reason: 'c', severity: calls === 1 ? 'urgent' : 'medium' }] };
    };
    const { edits } = await reviewDocument(doc, { model });
    expect(calls).toBe(2);
    expect(edits[0].severity).toBe('medium');
  });

  it('reports failures without throwing', async () => {
    const model: Model = () => {
      throw new Error('quota exceeded');
    };
    const { edits, errors } = await reviewDocument(doc, { model });
    expect(edits).toEqual([]);
    expect(errors).toEqual([{ task: 'review', message: 'quota exceeded' }]);
  });
});

describe('redline', () => {
  it('reviews and applies in one call', async () => {
    const model: Model = () => ({
      edits: [
        {
          find: 'The Supplier shall deliver the Goods within ten (10) days.',
          replace: 'The Supplier shall deliver the Goods within five (5) business days.',
          reason: 'Shorter delivery window.',
          severity: 'medium',
        },
      ],
    });
    const result = await redline(doc, { model });
    expect(result.edits).toHaveLength(1);
    expect(result.applied).toHaveLength(1);
    expect(result.html).toContain(
      '<span data-redline-del="r1">ten</span><span data-redline-ins="r1">five</span> ' +
        '(<span data-redline-del="r1">10</span><span data-redline-ins="r1">5</span>) ' +
        '<span data-redline-ins="r1">business </span>days.',
    );
  });
});

describe('text helpers', () => {
  it('puts each block on its own line', () => {
    expect(documentText('<ul><li>One &amp; two</li><li>Three</li></ul><p>Four<br>Five</p>')).toBe(
      'One & two\nThree\nFour\nFive',
    );
  });

  it('chunks by line', () => {
    expect(chunkText('aaaa\nbbbb\ncccc', 9)).toEqual(['aaaa\nbbbb', 'cccc']);
  });
});
