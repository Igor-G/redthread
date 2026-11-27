import { expectArray, expectInteger, expectObject, expectString, InvalidAnswerError, type ModelRunner } from './model';
import { PLACE_SCHEMA, PLACE_SYSTEM, placePrompt } from './prompts';
import { isSafeReplacement } from './segments';
import { plainText } from './text';

const squash = (s: string) =>
  s
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, '');

/**
 * Asks the model to spread `newText` over the editable pieces of a change.
 * Returns the new HTML per piece, or throws when the answer can't be trusted:
 * new tags, unbalanced tags, or text that doesn't add up to `newText`.
 */
export async function placeText(
  runner: ModelRunner,
  oldText: string,
  newText: string,
  pieces: string[],
): Promise<string[]> {
  return runner.ask(
    {
      task: 'place',
      system: PLACE_SYSTEM,
      prompt: placePrompt(oldText, newText, pieces),
      schema: PLACE_SCHEMA,
      schemaName: 'redthread_place',
    },
    (raw) => {
      const items = expectArray(expectObject(raw, 'answer').pieces, 'pieces');
      const out = [...pieces];
      const seen = new Set<number>();
      items.forEach((item, k) => {
        const o = expectObject(item, `pieces[${k}]`);
        const index = expectInteger(o.index, `pieces[${k}].index`);
        if (index < 0 || index >= pieces.length || seen.has(index)) {
          throw new InvalidAnswerError(`pieces[${k}].index is out of range or repeated`);
        }
        seen.add(index);
        const html = expectString(o.html, `pieces[${k}].html`);
        if (!isSafeReplacement(pieces[index], html)) {
          throw new InvalidAnswerError(`piece ${index} adds or breaks tags`);
        }
        out[index] = html;
      });
      if (squash(out.map(plainText).join(' ')) !== squash(newText)) {
        throw new InvalidAnswerError('the pieces do not add up to the new text');
      }
      return out;
    },
  );
}
