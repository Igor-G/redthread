import { applyRedlines, type AsyncRedlineOptions, type RedlineResult } from './apply';
import { reviewDocument, type ReviewEdit, type ReviewOptions } from './review';

export interface RedlineDocumentOptions extends Omit<AsyncRedlineOptions, 'model'>, ReviewOptions {}

export interface RedlineDocumentResult extends RedlineResult {
  /** Everything the model proposed, including edits that couldn't be applied. */
  edits: ReviewEdit[];
}

/**
 * Reviews a document with your model and returns it with the proposed changes
 * marked up as tracked changes.
 */
export async function redline(html: string, options: RedlineDocumentOptions): Promise<RedlineDocumentResult> {
  const review = await reviewDocument(html, options);
  const result = await applyRedlines(html, review.edits, options);
  return { ...result, edits: review.edits, errors: [...review.errors, ...result.errors] };
}
