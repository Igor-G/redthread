import { escapeHtml } from './entities';
import { normalizeOptions, TextIndex, type FindOptions } from './find';
import { findMarkers, resolveMarkers, wrapMarker, type MarkerNames } from './markers';
import {
  expandInline,
  isSafeReplacement,
  overlaps,
  splitSegments,
  type Range,
  type Segment,
} from './segments';
import { buildTextMap, normalizeText, plainText } from './text';
import { tokenize, type TagToken } from './tokenize';

export interface Edit {
  /** Written to the marker spans. Must be unique within one call. */
  id: string;
  /** Text to look for, as plain text. Tags and entities in the HTML don't need to match. */
  find: string;
  /** Plain text to put in its place. An empty string means delete. */
  replace: string;
  /**
   * Which occurrence to change, starting at 0. When left out, the first
   * occurrence not already taken by another edit is used.
   */
  occurrence?: number;
}

export interface SplitSegment {
  index: number;
  html: string;
  text: string;
}

export interface SplitRequest {
  edit: Edit;
  /** The whole matched HTML fragment. */
  html: string;
  /** The editable segments of the fragment, in order. */
  segments: SplitSegment[];
}

/**
 * Returns replacement HTML for each editable segment. `null` or `undefined`
 * keeps a segment as it is, an empty string deletes it.
 */
export type SplitReplacement = (
  request: SplitRequest,
) => Array<string | null | undefined> | Promise<Array<string | null | undefined>>;

export interface RedlineOptions extends FindOptions {
  markers?: MarkerNames;
}

export interface AsyncRedlineOptions extends RedlineOptions {
  /**
   * Called when a match crosses element boundaries and has more than one
   * editable segment. Use it to spread the replacement over the segments
   * (with a model, a diff, anything). Without it, every segment is struck
   * and the replacement is inserted after the first one.
   */
  splitReplacement?: SplitReplacement;
}

export type SkipReason = 'empty-find' | 'duplicate-id' | 'unchanged' | 'not-found' | 'overlap';

export interface AppliedEdit extends Range {
  id: string;
  /** Set when a custom splitter was called but its answer couldn't be used. */
  note?: 'split-rejected' | 'split-failed';
}

export interface SkippedEdit {
  id: string;
  reason: SkipReason;
}

export interface RedlineResult {
  html: string;
  applied: AppliedEdit[];
  skipped: SkippedEdit[];
}

interface Planned extends Range {
  edit: Edit;
  segments: Segment[];
}

type Part = { keep: true } | { keep: false; insert: string };

interface Resolved {
  plan: Planned;
  parts: Part[] | null;
  note?: AppliedEdit['note'];
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

function planEdits(html: string, edits: Edit[], options: RedlineOptions) {
  const norm = normalizeOptions(options);
  const tokens = tokenize(html);
  const index = new TextIndex(buildTextMap(html, tokens, norm), norm);
  const tagsByStart = new Map<number, TagToken>();
  const tagsByEnd = new Map<number, TagToken>();
  for (const t of tokens) {
    if (t.kind !== 'tag') continue;
    tagsByStart.set(t.start, t);
    tagsByEnd.set(t.end, t);
  }

  // Existing redlines are off limits.
  const taken: Range[] = findMarkers(html, options.markers).map(({ start, end }) => ({ start, end }));
  const seen = new Set<string>();
  const planned: Planned[] = [];
  const skipped: SkippedEdit[] = [];

  for (const edit of edits) {
    const skip = (reason: SkipReason) => skipped.push({ id: edit.id, reason });
    if (seen.has(edit.id)) {
      skip('duplicate-id');
      continue;
    }
    seen.add(edit.id);

    const find = edit.find ?? '';
    if (!normalizeText(find, norm)) {
      skip('empty-find');
      continue;
    }
    if (collapse(find) === collapse(edit.replace ?? '')) {
      skip('unchanged');
      continue;
    }

    const matches = index.find(find);
    const candidates =
      edit.occurrence === undefined
        ? matches
        : Number.isInteger(edit.occurrence) && edit.occurrence >= 0
          ? matches.slice(edit.occurrence, edit.occurrence + 1)
          : [];
    if (!candidates.length) {
      skip('not-found');
      continue;
    }

    const free = candidates.find((r) => !taken.some((t) => overlaps(r, t)));
    if (!free) {
      skip('overlap');
      continue;
    }

    let range = expandInline(html, free, tagsByStart, tagsByEnd);
    if (taken.some((t) => overlaps(range, t))) range = free;
    taken.push(range);
    planned.push({ ...range, edit, segments: splitSegments(html, range.start, range.end) });
  }

  return { planned, skipped };
}

function defaultParts(plan: Planned): Part[] {
  let first = true;
  return plan.segments.map((s): Part => {
    if (!s.editable) return { keep: true };
    if (first) {
      first = false;
      return { keep: false, insert: escapeHtml(plan.edit.replace ?? '') };
    }
    return { keep: false, insert: '' };
  });
}

async function resolveWithSplitter(
  html: string,
  plan: Planned,
  splitter: SplitReplacement,
): Promise<Resolved> {
  const editable = plan.segments.filter((s) => s.editable);
  if (editable.length < 2) return { plan, parts: defaultParts(plan) };

  const pieces = editable.map((s) => html.slice(s.start, s.end));
  let output: unknown;
  try {
    output = await splitter({
      edit: plan.edit,
      html: html.slice(plan.start, plan.end),
      segments: pieces.map((piece, index) => ({ index, html: piece, text: plainText(piece) })),
    });
  } catch {
    return { plan, parts: defaultParts(plan), note: 'split-failed' };
  }
  if (!Array.isArray(output)) return { plan, parts: defaultParts(plan), note: 'split-rejected' };

  const changes = new Map<Segment, Part>();
  for (let k = 0; k < editable.length; k++) {
    const value: unknown = output[k];
    if (value === null || value === undefined || value === pieces[k]) continue;
    if (typeof value !== 'string' || !isSafeReplacement(pieces[k], value)) {
      return { plan, parts: defaultParts(plan), note: 'split-rejected' };
    }
    changes.set(editable[k], { keep: false, insert: value });
  }
  if (!changes.size) return { plan, parts: null };
  return { plan, parts: plan.segments.map((s) => changes.get(s) ?? { keep: true }) };
}

function render(html: string, resolved: Resolved[], skipped: SkippedEdit[], options: RedlineOptions) {
  const markers = resolveMarkers(options.markers);
  const applied: AppliedEdit[] = [];
  const active: Resolved[] = [];

  for (const r of resolved) {
    if (!r.parts) {
      skipped.push({ id: r.plan.edit.id, reason: 'unchanged' });
      continue;
    }
    active.push(r);
    applied.push({
      id: r.plan.edit.id,
      start: r.plan.start,
      end: r.plan.end,
      ...(r.note ? { note: r.note } : {}),
    });
  }

  active.sort((a, b) => a.plan.start - b.plan.start);
  let out = '';
  let pos = 0;
  for (const { plan, parts } of active) {
    out += html.slice(pos, plan.start);
    plan.segments.forEach((s, i) => {
      const raw = html.slice(s.start, s.end);
      const part = (parts as Part[])[i];
      if (part.keep) {
        out += raw;
        return;
      }
      out += wrapMarker(markers.delete, plan.edit.id, raw);
      if (part.insert) out += wrapMarker(markers.insert, plan.edit.id, part.insert);
    });
    pos = plan.end;
  }
  out += html.slice(pos);

  return { html: out, applied, skipped };
}

/**
 * Applies edits to an HTML document as redline markup. Each change becomes a
 * deletion span around the original text followed by an insertion span with
 * the new text. The rest of the document is left byte for byte as it was.
 */
export function applyRedlinesSync(html: string, edits: Edit[], options: RedlineOptions = {}): RedlineResult {
  if ((options as AsyncRedlineOptions).splitReplacement) {
    throw new Error('splitReplacement needs the async applyRedlines()');
  }
  const { planned, skipped } = planEdits(html, edits, options);
  return render(
    html,
    planned.map((plan) => ({ plan, parts: defaultParts(plan) })),
    skipped,
    options,
  );
}

/** Same as `applyRedlinesSync`, with support for an async `splitReplacement`. */
export async function applyRedlines(
  html: string,
  edits: Edit[],
  options: AsyncRedlineOptions = {},
): Promise<RedlineResult> {
  const { planned, skipped } = planEdits(html, edits, options);
  const splitter = options.splitReplacement;
  const resolved = await Promise.all(
    planned.map((plan) =>
      splitter ? resolveWithSplitter(html, plan, splitter) : { plan, parts: defaultParts(plan) },
    ),
  );
  return render(html, resolved, skipped, options);
}
