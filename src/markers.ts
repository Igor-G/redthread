import { decodeEntities, escapeHtml } from './entities';
import { tokenize } from './tokenize';

/** Attribute names used to mark deleted and inserted text. */
export interface MarkerNames {
  delete?: string;
  insert?: string;
}

export const DEFAULT_MARKERS: Required<MarkerNames> = {
  delete: 'data-redline-del',
  insert: 'data-redline-ins',
};

export function resolveMarkers(markers?: MarkerNames): Required<MarkerNames> {
  return { ...DEFAULT_MARKERS, ...markers };
}

export function wrapMarker(attribute: string, id: string, inner: string): string {
  return `<span ${attribute}="${escapeHtml(id)}">${inner}</span>`;
}

export interface Marker {
  id: string;
  type: 'delete' | 'insert';
  /** Start of the opening `<span>`. */
  start: number;
  /** End of the closing `</span>`. */
  end: number;
  innerStart: number;
  innerEnd: number;
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function attributeReader(name: string) {
  const re = new RegExp(
    `\\s${escapeRegExp(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`,
    'i',
  );
  return (tag: string): string | undefined => {
    const m = re.exec(tag);
    if (!m) return undefined;
    return decodeEntities(m[1] ?? m[2] ?? m[3] ?? '');
  };
}

/** Lists the redline spans in a document, in document order. */
export function findMarkers(html: string, markers?: MarkerNames): Marker[] {
  const names = resolveMarkers(markers);
  const readDelete = attributeReader(names.delete);
  const readInsert = attributeReader(names.insert);
  const tokens = tokenize(html);
  const found: Marker[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind !== 'tag' || t.name !== 'span' || t.closing || t.selfClosing) continue;
    const tag = html.slice(t.start, t.end);
    const deleteId = readDelete(tag);
    const insertId = deleteId === undefined ? readInsert(tag) : undefined;
    if (deleteId === undefined && insertId === undefined) continue;

    let depth = 1;
    let j = i + 1;
    for (; j < tokens.length; j++) {
      const u = tokens[j];
      if (u.kind !== 'tag' || u.name !== 'span' || u.selfClosing) continue;
      depth += u.closing ? -1 : 1;
      if (depth === 0) break;
    }
    if (j >= tokens.length) continue; // never closed, leave it alone

    const close = tokens[j];
    found.push({
      id: (deleteId ?? insertId) as string,
      type: deleteId !== undefined ? 'delete' : 'insert',
      start: t.start,
      end: close.end,
      innerStart: t.end,
      innerEnd: close.start,
    });
    i = j;
  }

  return found;
}
