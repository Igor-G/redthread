# redthread

AI-powered redlining for HTML documents. Your LLM reviews the document, redthread turns its suggestions into clean, Word-style tracked changes.

LLM reviews work in sentences: "change this sentence to that one". Lawyers and editors expect something else, a redline where only the words that actually changed are struck and inserted, with the document's formatting intact. redthread closes that gap. Plug in any model (OpenAI, Anthropic, Gemini, a local Llama, anything you can call from JavaScript) and get:

- **AI review**: the model reads the document, guided by your instructions or playbook, and proposes sentence level edits with a reason and severity
- **AI anchoring**: when the model misquotes a sentence (it happens a lot), redthread finds candidate passages and has the model point at the real text, then verifies it
- **AI formatting**: when a change crosses bold, italics or links, the model decides where each new word goes, so formatting survives the edit
- **Word level diffs**: `within thirty (30) days` becomes within ~~thirty~~ fifteen (~~30~~ 15) days, not a struck sentence followed by a new one
- **Guardrails on every answer**: model output is checked before it touches your document. It can't add tags, invent text that isn't in the document, or quietly drop words. Anything that fails a check falls back to the deterministic engine and is reported.

The engine underneath has no runtime dependencies, works on plain HTML strings (Node, Deno, browsers, workers), never rewrites the parts of the document it doesn't change, and runs without a model too.

## What it's for

redthread is for products where a machine, usually an LLM, reviews a document and a person needs to see and decide on the result as tracked changes:

- **Contract review and negotiation**: run a playbook ("we represent the buyer, cap liability, net 30 payment terms") over an incoming contract and hand the lawyer a redline instead of a list of comments
- **CLM and legal ops platforms**: produce changes that export to Word as real tracked changes (`toInsDel`), so the other side sees a normal redline
- **Policy, compliance and editorial review**: house style, regulatory wording, plain language rewrites, anything where the reviewer proposes new wording sentence by sentence
- **Existing LLM review pipelines**: if your system already produces "find this sentence, replace with that one" suggestions, `applyRedlines` turns them into a redline without changing your prompts
- **Human in the loop**: every change carries an id, so your UI can accept or reject changes one at a time

It works on HTML. For Word files, convert DOCX to HTML first (for example with mammoth) and back with an HTML to DOCX converter. It isn't meant for comparing two finished versions of a document: if you already have both versions, a plain diff library does that job without a model.

## Why an LLM?

Turning a review into a redline looks like string replacement. In practice three parts of it need a model, and the rest must not have one.

**Deciding what to change takes judgment.** Spotting a one-sided indemnity, a vague deadline or a clause that breaks your playbook isn't something rules or regular expressions can do. That's the review step, and it's where the model earns its place.

**Models don't quote reliably.** Ask an LLM to quote a sentence and it will often paraphrase it, fix a typo, change the quotes, or drop a word. Exact matching then fails and the suggestion is lost without anyone noticing. redthread first searches deterministically, and only when that fails asks the model to point at the real text among a few close candidates. It then checks the answer exists in the document.

**Formatting needs to be understood, not copied.** When "The **Seller** shall" becomes "The **Vendor** will", which new word should be bold? When a change crosses a link or a paragraph break, where does each new word go? A diff can't tell, because it doesn't know which new words correspond to which old ones. A model can, and redthread checks that its answer only reuses tags that were already there.

Everything else is deterministic on purpose: finding text, diffing words, splicing HTML and validating model answers must be exact and repeatable. The model makes the judgment calls, the code does the bookkeeping.

## Which model?

Small, fast models work well with redthread.

- **Anchoring and formatting** are small, narrow tasks: a few passages or HTML pieces in, a short structured answer out, and the code checks it. Fast models such as Claude Haiku, Gemini Flash, GPT mini models or a local 7B to 8B model do these well, cheaply and with low latency.
- **Reviewing** depends on what you ask for. Small models handle routine checks well: typos, inconsistent defined terms, missing dates and amounts, house style. Nuanced legal judgment, like weighing liability caps against a playbook, benefits from a larger model.
- **Mixing is easy**: requests carry a `task` field, so you can send `review` to a larger model and everything else to a small one (see [Different models for different tasks](#different-models-for-different-tasks)).

Because every answer is checked before use, a mistake from a small model costs you a fallback to the deterministic path, never a broken document.

## Install

From npm:

```sh
npm install redthread
```

Straight from GitHub, no npm release needed. The package builds itself on install:

```sh
npm install github:Igor-G/redthread
# pin a tag, branch or commit
npm install github:Igor-G/redthread#<tag-or-commit>
```

The same works with `pnpm add github:Igor-G/redthread` and `yarn add redthread@github:Igor-G/redthread`.

For offline or private setups, build a tarball once and install it anywhere:

```sh
git clone https://github.com/Igor-G/redthread.git
cd redthread && npm install && npm pack   # creates redthread-<version>.tgz
npm install /path/to/redthread-<version>.tgz
```

## Quick start

```ts
import { redline, acceptRedlines } from 'redthread';

const result = await redline(contractHtml, {
  model, // see "Connect your model" below
  instructions: 'We represent the Customer. Push back on one-sided liability and payment terms.',
});

result.html;    // the document with tracked changes
result.edits;   // what the model proposed: { id, find, replace, reason, severity }
result.applied; // edits that made it into the document
result.skipped; // edits that didn't, with a reason
result.errors;  // model calls that failed (the run still completes)

acceptRedlines(result.html); // the document with all changes accepted
```

A change looks like this in the output:

```html
<p>The Customer shall pay all <span data-redline-ins="r1">undisputed </span>invoices within
<span data-redline-del="r1">sixty</span><span data-redline-ins="r1">thirty</span> days.</p>
```

Style it however you like:

```css
[data-redline-del] { color: #b91c1c; text-decoration: line-through; }
[data-redline-ins] { color: #15803d; text-decoration: underline; }
```

## Connect your model

A model is a function. redthread hands it a request, and you send that to whichever LLM you use:

```ts
type Model = (request: {
  task: 'review' | 'anchor' | 'place';
  system: string;     // system prompt
  prompt: string;     // user prompt
  schema: object;     // JSON Schema for the answer, compatible with strict structured outputs
  schemaName: string; // for APIs that want a name for the schema
  signal?: AbortSignal;
}) => Promise<string | object>;
```

Return the model's text (JSON, code fences are fine) or an already parsed object. That's the whole contract, so any provider, SDK, gateway or local model works.

### Anthropic

```ts
import Anthropic from '@anthropic-ai/sdk';
import type { Model } from 'redthread';

const client = new Anthropic();

const model: Model = async ({ system, prompt, schema }) => {
  const res = await client.beta.messages.create({
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system,
    messages: [{ role: 'user', content: prompt }],
    output_config: { format: { type: 'json_schema', schema } },
  });
  if (res.stop_reason === 'refusal') throw new Error('The model declined the request');
  for (const block of res.content) if (block.type === 'text') return block.text;
  return '';
};
```

### OpenAI

```ts
import OpenAI from 'openai';
import type { Model } from 'redthread';

const openai = new OpenAI();

const model: Model = async ({ system, prompt, schema, schemaName }) => {
  const res = await openai.chat.completions.create({
    model: process.env.OPENAI_MODEL!,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: prompt },
    ],
    response_format: { type: 'json_schema', json_schema: { name: schemaName, schema, strict: true } },
  });
  return res.choices[0].message.content ?? '';
};
```

### Ollama (local)

```ts
import type { Model } from 'redthread';

const model: Model = async ({ system, prompt, schema, signal }) => {
  const res = await fetch('http://localhost:11434/api/chat', {
    method: 'POST',
    signal,
    body: JSON.stringify({
      model: 'llama3.1',
      stream: false,
      format: schema,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
  });
  return (await res.json()).message.content;
};
```

### Different models for different tasks

`review` needs the most judgment. `anchor` and `place` are small, focused calls, so a fast, cheap model usually does fine:

```ts
const model: Model = (req) => (req.task === 'review' ? strongModel(req) : fastModel(req));
```

Since it's just a function, logging, caching, retries and cost tracking are a wrapper away:

```ts
const logged: Model = async (req) => {
  const started = Date.now();
  const answer = await model(req);
  console.log(req.task, `${Date.now() - started}ms`);
  return answer;
};
```

## Bring your own review

Already have edits from another model, a rules engine or a human reviewer? Skip the review step:

```ts
import { applyRedlines } from 'redthread';

const { html } = await applyRedlines(documentHtml, [
  {
    id: 'c1',
    find: 'The Supplier shall deliver the Goods within ten (10) days.',
    replace: 'The Supplier shall deliver the Goods within five (5) business days.',
  },
], { model });
```

The model is optional here. With it, misquoted sentences get anchored and changes across formatting get placed. Without it, everything else still works:

```ts
import { applyRedlinesSync } from 'redthread';

const { html } = applyRedlinesSync(documentHtml, edits);
```

## How it works

1. **Review** (`reviewDocument`, model). The document's text is split into parts of about 12,000 characters, reviewed in parallel. The prompt asks for edits that quote a full sentence verbatim and rewrite it while keeping unchanged words identical, which is exactly what a word level diff needs.
2. **Match** (deterministic). Each quoted sentence is searched in the visible text of the HTML: tags, entities, whitespace, letter case and curly quotes don't get in the way. The search is linear, so large documents are fine.
3. **Anchor** (model, only for quotes that weren't found). A sliding word-overlap search picks the closest passages and the model says which one the quote meant, copying the exact text. The answer is used only if that text really exists in the document and still resembles the original quote, so a model can't stretch an edit over text the reviewer never mentioned.
4. **Diff** (deterministic). The old and new sentence are compared word by word. Changes separated only by spaces are merged, and an edit that changes most of the sentence (`rewriteThreshold`, default 60%) is shown as one rewrite, which reads better than a dozen tiny changes.
5. **Place** (model, only when a change crosses formatting or element boundaries). The model spreads the new text over the formatted pieces. Its HTML may only use tags already present in each piece, must be balanced, and must add up to the new text, or it's discarded.
6. **Render** (deterministic). Changes are spliced into the original HTML. Nothing outside them is touched.

Model calls run in parallel up to `concurrency` (default 4), and an answer that doesn't parse or match the schema is retried once with the reason. If a call still fails, the edit falls back to the deterministic path and the failure shows up in `errors`. A run never throws because of a model.

## Reviewing changes

```ts
import { acceptRedlines, rejectRedlines, listRedlines, toInsDel } from 'redthread';

acceptRedlines(html);                  // keep the new text
rejectRedlines(html);                  // back to the original
acceptRedlines(html, { ids: ['r2'] }); // one edit only

listRedlines(html);
// [{ id: 'r1', deleted: 'sixty', inserted: 'undisputed thirty' }, ...]

toInsDel(html, { attributes: { cite: 'Jane Doe', datetime: new Date().toISOString() } });
// <del cite="Jane Doe" ...>sixty</del><ins cite="Jane Doe" ...>thirty</ins>
```

`toInsDel` output can go straight into HTML to DOCX converters that turn `<ins>` and `<del>` into Word tracked changes.

## Options

| option | default | |
| --- | --- | --- |
| `model` | none | your model function |
| `instructions` | general clarity and risk review | what the reviewer should look for (`redline`, `reviewDocument`) |
| `maxChunkChars` | `12000` | size of the parts a long document is reviewed in |
| `granularity` | `'word'` | `'word'` marks changed words, `'sentence'` strikes the whole matched text |
| `rewriteThreshold` | `0.6` | share of changed words above which an edit is shown as one rewrite |
| `concurrency` | `4` | model calls in flight |
| `retries` | `1` | extra attempts for answers that don't parse or match the schema |
| `signal` | none | `AbortSignal` to cancel model calls |
| `ignoreCase` | `true` | case insensitive matching |
| `foldPunctuation` | `true` | match curly quotes and dashes with plain ones |
| `markers` | `{ delete: 'data-redline-del', insert: 'data-redline-ins' }` | attribute names for the marker spans |

## Results

`applied` entries have the edit `id`, its `start` and `end` in the original HTML, the `matched` text, the number of `changes` it was shown as, and flags for `anchored` (located by the model) and `fallback` (the model's formatting was rejected).

`skipped` entries have an `id` and one of these reasons:

| reason | meaning |
| --- | --- |
| `not-found` | the text isn't in the document, even after anchoring |
| `overlap` | another edit, or an existing redline, already covers that text |
| `unchanged` | the replacement says the same thing |
| `empty-find` | nothing to look for |
| `duplicate-id` | an earlier edit already used this id |

## Limitations

- The review is only as good as the model and your instructions. redthread makes sure what the model suggests lands in the right place and doesn't break the document. It doesn't judge whether the advice is right.
- Anchoring needs a passage that shares at least half of the quote's words. Quotes that are completely made up are reported as `not-found`.
- It reads HTML with a scanner, not a full parser. It handles real world markup well, but it won't repair broken HTML.

## License

MIT
