# redthread

Apply plain text edits to an HTML document as tracked changes, without breaking the markup.

You have an HTML document and a list of changes like "replace `in 30 days` with `within 15 days`". The text you're looking for is plain text, but in the HTML it's split up by `<span>`s, `<b>`s, entities and paragraph breaks. redthread finds it anyway and wraps it in deletion and insertion markers, so you can show the changes, accept or reject them, or export them as `<del>`/`<ins>` for Word.

It was built for contract review, where a model returns quoted clauses and suggested rewrites, but it doesn't care where the edits come from.

- No runtime dependencies
- Works on HTML strings, so no DOM needed (Node, Deno, browsers, workers)
- Never rewrites the document: everything outside the changed ranges stays byte for byte the same
- Linear time matching, no regex backtracking on long documents

## Install

```sh
npm install redthread
```

## Usage

```ts
import { applyRedlinesSync } from 'redthread';

const doc = '<p>The <b>Buyer</b> shall pay within 30&nbsp;days.</p>';

const { html, applied, skipped } = applyRedlinesSync(doc, [
  { id: 'c1', find: 'Buyer shall pay', replace: 'Customer pays' },
  { id: 'c2', find: 'within 30 days', replace: 'within 15 days' },
]);
```

`html` is now:

```html
<p>The <span data-redline-del="c1"><b>Buyer</b> shall pay</span><span data-redline-ins="c1">Customer pays</span>
<span data-redline-del="c2">within 30&nbsp;days</span><span data-redline-ins="c2">within 15 days</span>.</p>
```

(line break added for readability)

`applied` lists the edits that made it in, with their position in the original HTML. `skipped` lists the ones that didn't, and why:

| reason | meaning |
| --- | --- |
| `not-found` | the text isn't in the document |
| `overlap` | another edit, or an existing redline, already covers that text |
| `unchanged` | `find` and `replace` are the same |
| `empty-find` | nothing to look for |
| `duplicate-id` | an earlier edit already used this id |

Style the markers however you like:

```css
[data-redline-del] { color: #b91c1c; text-decoration: line-through; }
[data-redline-ins] { color: #15803d; text-decoration: underline; }
```

## How matching works

The search runs on the visible text of the document, not on the HTML source:

- tags are ignored, and block tags (`<p>`, `<li>`, `<br>`, `<td>`...) count as a space
- entities are decoded (`&amp;`, `&nbsp;`, `&#8217;`...)
- whitespace is collapsed
- case is ignored (`ignoreCase: false` to turn it off)
- curly quotes, dashes and `...` match their ASCII forms (`foldPunctuation: false` to turn it off)
- if nothing is found, it tries once more ignoring spaces, for documents where inline tags glue words together

When the same text appears more than once, each edit takes the first occurrence that isn't already used by another edit. Pass `occurrence` (0 based) to pick one yourself.

Comments, `<script>` and `<style>` contents and attribute values are never matched.

## Keeping the HTML valid

A match can start in one element and end in another. Wrapping it in a single `<span>` would break the document, so redthread cuts the match at block tags and at tags that open or close outside of it. Each piece gets its own deletion span. By default the whole replacement goes right after the first piece:

```html
<!-- find "Buyer shall pay" in <p>The Buyer</p><p>shall pay</p> -->
<p>The <span data-redline-del="x">Buyer</span><span data-redline-ins="x">Customer pays</span></p>
<p><span data-redline-del="x">shall pay</span></p>
```

### Custom splitting

If you'd rather spread the replacement across the pieces, pass `splitReplacement` to the async `applyRedlines`. It's only called for matches with more than one piece, and the calls run in parallel.

```ts
import { applyRedlines } from 'redthread';

const result = await applyRedlines(doc, edits, {
  async splitReplacement({ edit, html, segments }) {
    // segments: [{ index, html, text }, ...]
    // return one entry per segment:
    //   a string to replace it (HTML, may be '' to delete it)
    //   null or undefined to keep it as is
    return askYourModel(edit, html, segments);
  },
});
```

Whatever it returns is checked before use. A segment's replacement may only contain tags that already appear in that segment, and they have to be balanced. If the check fails or the function throws, the edit falls back to the default behaviour and gets a `note` (`split-rejected` or `split-failed`) in `applied`. This keeps a model from slipping new elements into the document.

## Reviewing changes

```ts
import { acceptRedlines, rejectRedlines, listRedlines, toInsDel } from 'redthread';

acceptRedlines(html);                  // keep the new text
rejectRedlines(html);                  // back to the original
acceptRedlines(html, { ids: ['c2'] }); // just one change

listRedlines(html);
// [{ id: 'c1', deleted: 'Buyer shall pay', inserted: 'Customer pays' }, ...]

toInsDel(html, { attributes: { cite: 'Jane Doe', datetime: new Date().toISOString() } });
// <del cite="Jane Doe" ...>...</del><ins cite="Jane Doe" ...>...</ins>
```

`toInsDel` output can go straight into HTML to DOCX converters that turn `<ins>` and `<del>` into Word tracked changes.

## Options

| option | default | |
| --- | --- | --- |
| `ignoreCase` | `true` | case insensitive matching |
| `foldPunctuation` | `true` | match curly quotes and dashes with plain ones |
| `markers` | `{ delete: 'data-redline-del', insert: 'data-redline-ins' }` | attribute names for the marker spans |
| `splitReplacement` | none | async only, see above |

`markers` is accepted by every function, so you can keep the attribute names your app already uses.

`findText(html, text, options)` is exported too, if you only need the matching. It returns `{ start, end, html }` for every occurrence.

## Limitations

- It's a scanner, not a full HTML parser. It handles real world markup well, but it won't fix broken HTML.
- Matching is exact on the normalized text. If the text you pass has been paraphrased, it won't be found, and it shows up in `skipped` as `not-found`.
- The default split puts the whole replacement in one place. For smarter placement, use `splitReplacement`.

## License

MIT
