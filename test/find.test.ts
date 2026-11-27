import { describe, expect, it } from 'vitest';
import { findText } from '../src';

describe('findText', () => {
  it('finds text split by inline tags', () => {
    const html = '<p>The <b>Buyer</b> shall pay</p>';
    expect(findText(html, 'Buyer shall pay').map((m) => m.html)).toEqual(['Buyer</b> shall pay']);
  });

  it('decodes entities in the document', () => {
    expect(findText('<p>Smith &amp; Co</p>', 'Smith & Co')[0].html).toBe('Smith &amp; Co');
    expect(findText('<p>Smith&nbsp;shall pay</p>', 'Smith shall pay')[0].html).toBe(
      'Smith&nbsp;shall pay',
    );
    expect(findText('<p>Buyer&#8217;s site</p>', "Buyer's site")).toHaveLength(1);
  });

  it('treats curly quotes and dashes like plain ones', () => {
    expect(findText('<p>Buyer\u2019s premises</p>', "Buyer's premises")).toHaveLength(1);
    expect(findText('<p>pages 1\u20133</p>', 'pages 1-3')).toHaveLength(1);
    expect(findText('<p>pages 1\u20133</p>', 'pages 1-3', { foldPunctuation: false })).toHaveLength(0);
  });

  it('ignores case unless told not to', () => {
    expect(findText('<p>THE BUYER</p>', 'the buyer')).toHaveLength(1);
    expect(findText('<p>THE BUYER</p>', 'the buyer', { ignoreCase: false })).toHaveLength(0);
  });

  it('matches across paragraphs and line breaks', () => {
    const html = '<p>The Buyer</p>\n<p>shall pay</p>';
    expect(findText(html, 'Buyer shall pay')[0].html).toBe('Buyer</p>\n<p>shall pay');
    expect(findText('<p>one<br>two</p>', 'one two')).toHaveLength(1);
  });

  it('collapses whitespace on both sides', () => {
    expect(findText('<p>shall\n   pay</p>', 'shall  pay')).toHaveLength(1);
  });

  it('falls back to ignoring spaces when tags glue words together', () => {
    const html = '<span>Buyer</span><span>shall</span>';
    expect(findText(html, 'Buyer shall')[0].html).toBe('Buyer</span><span>shall');
  });

  it('returns every occurrence', () => {
    const html = '<p>the Party and the Party</p>';
    expect(findText(html, 'the party').map((m) => m.start)).toEqual([3, 17]);
  });

  it('skips comments, scripts and attribute values', () => {
    const html = '<!-- Buyer --><script>var x = "Buyer"</script><p title="Buyer > Seller">Seller</p>';
    expect(findText(html, 'Buyer')).toHaveLength(0);
    expect(findText(html, 'Seller')).toHaveLength(1);
  });

  it('returns nothing for blank input', () => {
    expect(findText('<p>text</p>', '   ')).toEqual([]);
  });
});

describe('performance', () => {
  // Words that repeat a lot in contracts. The old regex approach took minutes
  // on near misses like these.
  const paragraphs = [
    'The Seller shall deliver the Products to the Buyer at the place of delivery specified in the Order.',
    'The Buyer shall pay the price within thirty days of the date of the invoice issued by the Seller.',
    'Either Party may terminate this Agreement upon written notice to the other Party if the other Party breaches.',
  ];
  let html = '';
  for (let i = 0; html.length < 1_000_000; i++) {
    html += `<p><span class="s${i}">${paragraphs[i % 3]}</span></p>`;
  }

  it('handles near misses in a 1 MB document quickly', () => {
    const t = Date.now();
    for (const text of [
      'the other Party if the other Party breaches the warranty',
      'the Seller the Buyer the Order the date the invoice the place xyz',
      'the the the the the xyz',
    ]) {
      expect(findText(html, text)).toEqual([]);
    }
    expect(Date.now() - t).toBeLessThan(3000);
  });
});
