/** What redthread is asking the model to do. */
export type ModelTask = 'review' | 'anchor' | 'place';

export type JsonSchema = Record<string, unknown>;

export interface ModelRequest {
  /** Lets you route tasks to different models, e.g. a cheaper one for `anchor` and `place`. */
  task: ModelTask;
  system: string;
  prompt: string;
  /**
   * JSON Schema the answer must match. It's written to work with strict
   * structured output modes, so you can pass it straight to your provider.
   */
  schema: JsonSchema;
  /** A short name for the schema, for APIs that require one. */
  schemaName: string;
  signal?: AbortSignal;
}

/**
 * Your model. Call any LLM you like and return its answer, either as the raw
 * text (JSON, code fences are fine) or as an already parsed object.
 */
export type Model = (request: ModelRequest) => unknown | Promise<unknown>;

export interface ModelOptions {
  model?: Model;
  /** How many model calls may run at the same time. Default 4. */
  concurrency?: number;
  /** Extra attempts when an answer can't be parsed or doesn't match the schema. Default 1. */
  retries?: number;
  signal?: AbortSignal;
}

export interface ModelFailure {
  task: ModelTask;
  /** The edit the call was made for, when there is one. */
  id?: string;
  message: string;
}

export class InvalidAnswerError extends Error {}

export function parseAnswer(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  let text = raw.trim();
  const fenced = /^```[a-zA-Z]*\s*([\s\S]*?)\s*```$/.exec(text);
  if (fenced) text = fenced[1];
  try {
    return JSON.parse(text);
  } catch {
    const first = text.indexOf('{');
    const last = text.lastIndexOf('}');
    if (first !== -1 && last > first) {
      try {
        return JSON.parse(text.slice(first, last + 1));
      } catch {
        // fall through
      }
    }
    throw new InvalidAnswerError('the answer is not valid JSON');
  }
}

function limiter(max: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(fn: () => T | Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface ModelRunner {
  /** Asks the model and validates the answer, retrying on invalid answers. */
  ask<T>(request: Omit<ModelRequest, 'signal'>, validate: (answer: unknown) => T): Promise<T>;
  failures: ModelFailure[];
  fail(task: ModelTask, error: unknown, id?: string): void;
}

export function createRunner(model: Model, options: ModelOptions = {}): ModelRunner {
  const limit = limiter(Math.max(1, options.concurrency ?? 4));
  const retries = Math.max(0, options.retries ?? 1);
  const failures: ModelFailure[] = [];

  return {
    failures,
    fail(task, error, id) {
      failures.push({ task, ...(id !== undefined ? { id } : {}), message: errorMessage(error) });
    },
    async ask(request, validate) {
      let prompt = request.prompt;
      let lastError: unknown;
      for (let attempt = 0; attempt <= retries; attempt++) {
        options.signal?.throwIfAborted();
        const raw = await limit(() => model({ ...request, prompt, signal: options.signal }));
        try {
          return validate(parseAnswer(raw));
        } catch (e) {
          if (!(e instanceof InvalidAnswerError)) throw e;
          lastError = e;
          prompt =
            `${request.prompt}\n\nYour previous answer could not be used (${e.message}). ` +
            'Answer again with only JSON that matches the schema.';
        }
      }
      throw lastError;
    },
  };
}

// Small helpers for checking answers without pulling in a schema library.

export function expectObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InvalidAnswerError(`${path} should be an object`);
  }
  return value as Record<string, unknown>;
}

export function expectArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new InvalidAnswerError(`${path} should be an array`);
  return value;
}

export function expectString(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new InvalidAnswerError(`${path} should be a string`);
  return value;
}

export function expectInteger(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new InvalidAnswerError(`${path} should be an integer`);
  }
  return value;
}
