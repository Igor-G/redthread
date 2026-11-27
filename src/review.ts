import type { Edit } from './apply';
import { readChar } from './entities';
import {
  createRunner,
  expectArray,
  expectObject,
  expectString,
  InvalidAnswerError,
  type Model,
  type ModelFailure,
  type ModelOptions,
} from './model';
import { DEFAULT_REVIEW_INSTRUCTIONS, REVIEW_SCHEMA, REVIEW_SYSTEM, reviewPrompt, SEVERITIES } from './prompts';
import { BLOCK_ELEMENTS } from './text';
import { tokenize } from './tokenize';

export type Severity = (typeof SEVERITIES)[number];

export interface ReviewEdit extends Edit {
  id: string;
  reason: string;
  severity: Severity;
}

export interface ReviewOptions extends ModelOptions {
  model: Model;
  /**
   * What to look for: a playbook, house style, the party you represent, and so
   * on. Defaults to a general clarity and risk review.
   */
  instructions?: string;
  /** Documents longer than this are reviewed in parts. Default 12000 characters. */
  maxChunkChars?: number;
}

export interface ReviewResult {
  edits: ReviewEdit[];
  errors: ModelFailure[];
}

/** The visible text of a document, one line per block element. */
export function documentText(html: string): string {
  let out = '';
  for (const t of tokenize(html)) {
    if (t.kind === 'text') {
      let i = t.start;
      while (i < t.end) {
        const { value, next } = readChar(html, i, t.end);
        out += value;
        i = next;
      }
    } else if (t.kind === 'tag' && BLOCK_ELEMENTS.has(t.name)) {
      out += '\n';
    }
  }
  return out
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n[\s]*/g, '\n')
    .trim();
}

export function chunkText(text: string, max: number): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    if (current && current.length + line.length + 1 > max) {
      chunks.push(current);
      current = '';
    }
    current = current ? `${current}\n${line}` : line;
  }
  if (current) chunks.push(current);
  return chunks;
}

type Proposed = Omit<ReviewEdit, 'id'>;

function validateReview(raw: unknown): Proposed[] {
  const items = expectArray(expectObject(raw, 'answer').edits, 'edits');
  return items.map((item, k) => {
    const o = expectObject(item, `edits[${k}]`);
    const severity = expectString(o.severity, `edits[${k}].severity`) as Severity;
    if (!SEVERITIES.includes(severity)) {
      throw new InvalidAnswerError(`edits[${k}].severity should be one of ${SEVERITIES.join(', ')}`);
    }
    return {
      find: expectString(o.find, `edits[${k}].find`).trim(),
      replace: expectString(o.replace, `edits[${k}].replace`).trim(),
      reason: expectString(o.reason, `edits[${k}].reason`).trim(),
      severity,
    };
  });
}

/**
 * Has the model review a document and propose sentence level edits. Long
 * documents are split into parts that are reviewed in parallel. The edits can
 * go straight into `applyRedlines`.
 */
export async function reviewDocument(html: string, options: ReviewOptions): Promise<ReviewResult> {
  const runner = createRunner(options.model, options);
  const instructions = options.instructions?.trim() || DEFAULT_REVIEW_INSTRUCTIONS;
  const chunks = chunkText(documentText(html), Math.max(500, options.maxChunkChars ?? 12_000));

  const results = await Promise.all(
    chunks.map(async (chunk, i) => {
      try {
        return await runner.ask(
          {
            task: 'review',
            system: REVIEW_SYSTEM,
            prompt: reviewPrompt(instructions, chunk, i + 1, chunks.length),
            schema: REVIEW_SCHEMA,
            schemaName: 'redthread_review',
          },
          validateReview,
        );
      } catch (e) {
        runner.fail('review', e);
        return [];
      }
    }),
  );

  const seen = new Set<string>();
  const edits: ReviewEdit[] = [];
  for (const proposed of results.flat()) {
    if (!proposed.find) continue;
    const key = `${proposed.find}\u0000${proposed.replace}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edits.push({ id: `r${edits.length + 1}`, ...proposed });
  }
  return { edits, errors: runner.failures };
}
