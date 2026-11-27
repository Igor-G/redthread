import { escapeHtml } from './entities';
import { findMarkers, type Marker, type MarkerNames } from './markers';
import { plainText } from './text';

export interface ChangeOptions {
  /** Only touch these ids. All redlines when left out. */
  ids?: string[];
  markers?: MarkerNames;
}

export interface RedlineEntry {
  id: string;
  deleted: string;
  inserted: string;
}

function rewrite(
  html: string,
  options: ChangeOptions,
  fn: (marker: Marker, inner: string) => string,
): string {
  const ids = options.ids ? new Set(options.ids) : null;
  let out = '';
  let pos = 0;
  for (const m of findMarkers(html, options.markers)) {
    if (ids && !ids.has(m.id)) continue;
    out += html.slice(pos, m.start) + fn(m, html.slice(m.innerStart, m.innerEnd));
    pos = m.end;
  }
  return out + html.slice(pos);
}

/** Keeps the inserted text and drops the deleted text. */
export function acceptRedlines(html: string, options: ChangeOptions = {}): string {
  return rewrite(html, options, (m, inner) => (m.type === 'insert' ? inner : ''));
}

/** Keeps the original text and drops the inserted text. */
export function rejectRedlines(html: string, options: ChangeOptions = {}): string {
  return rewrite(html, options, (m, inner) => (m.type === 'delete' ? inner : ''));
}

export interface InsDelOptions extends ChangeOptions {
  /** Extra attributes for the `<ins>`/`<del>` tags, for example `{ cite: 'Jane', datetime: '...' }`. */
  attributes?: Record<string, string>;
}

/**
 * Turns redline spans into `<del>` and `<ins>` elements, which most HTML to
 * Word converters read as tracked changes.
 */
export function toInsDel(html: string, options: InsDelOptions = {}): string {
  const attrs = Object.entries(options.attributes ?? {})
    .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
    .join('');
  return rewrite(html, options, (m, inner) => {
    const tag = m.type === 'delete' ? 'del' : 'ins';
    return `<${tag}${attrs}>${inner}</${tag}>`;
  });
}

/** Lists the redlines in a document, grouped by id, with their plain text. */
export function listRedlines(html: string, options: Pick<ChangeOptions, 'markers'> = {}): RedlineEntry[] {
  const byId = new Map<string, { deleted: string[]; inserted: string[] }>();
  for (const m of findMarkers(html, options.markers)) {
    let entry = byId.get(m.id);
    if (!entry) {
      entry = { deleted: [], inserted: [] };
      byId.set(m.id, entry);
    }
    (m.type === 'delete' ? entry.deleted : entry.inserted).push(
      plainText(html.slice(m.innerStart, m.innerEnd)),
    );
  }
  return [...byId].map(([id, e]) => ({
    id,
    deleted: e.deleted.join(' ').trim(),
    inserted: e.inserted.join(' ').trim(),
  }));
}
