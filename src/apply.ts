import { anchorQuote } from './anchor';
import { changedShare, diffHunks, tidyHunks, tokenizeWords, tokenKey, type Hunk } from './diff';
import { escapeHtml } from './entities';
import { normalizeOptions, TextIndex, type FindOptions } from './find';
import { findMarkers, resolveMarkers, wrapMarker, type MarkerNames } from './markers';
import { createRunner, type ModelFailure, type ModelOptions, type ModelRunner } from './model';
import { placeText } from './place';
import { expandInline, overlaps, splitSegments, type Range, type Segment } from './segments';
import { buildTextMap, normalizeText, plainText, type NormalizeOptions, type TextMap } from './text';
import { tokenize, type TagToken } from './tokenize';

export interface Edit {
  /** Written to the marker spans. Generated when left out. Must be unique within one call. */
  id?: string;
  /** Text to look for, as plain text. Usually a full sentence from the document. */
  find: string;
  /** The new version of that text, as plain text. An empty string means delete. */
  replace: string;
  /**
   * Which occurrence to change, starting at 0. When left out, the first
   * occurrence not already taken by another edit is used.
   */
  occurrence?: number;
}

export interface RedlineOptions extends FindOptions {
  markers?: MarkerNames;
  /**
   * `word` (default) marks only the words that change, like Word's track
   * changes. `sentence` strikes the whole matched text and inserts the new one.
   */
  granularity?: 'word' | 'sentence';
  /**
   * With `word`, an edit that changes more than this share of the words is
   * shown as one rewrite, since a long run of tiny changes is hard to read.
   * Default 0.6.
   */
  rewriteThreshold?: number;
}

export interface AsyncRedlineOptions extends RedlineOptions, ModelOptions {}

export type SkipReason = 'empty-find' | 'duplicate-id' | 'unchanged' | 'not-found' | 'overlap';

export interface AppliedEdit extends Range {
  id: string;
  /** Plain text of what was matched in the document. */
  matched: string;
  /** Number of separate changes the edit was shown as. */
  changes: number;
  /** The text was located by the model because the quote didn't match exactly. */
  anchored?: true;
  /** The model was asked to place formatting but its answer couldn't be used. */
  fallback?: true;
}

export interface SkippedEdit {
  id: string;
  reason: SkipReason;
}

interface Skip extends SkippedEdit {
  order: number;
}

export interface RedlineResult {
  html: string;
  applied: AppliedEdit[];
  skipped: SkippedEdit[];
  /** Model calls that failed. The affected edits fell back to the deterministic path. */
  errors: ModelFailure[];
}

interface Context {
  html: string;
  norm: NormalizeOptions;
  map: TextMap;
  display: TextMap;
  index: TextIndex;
  tagsByStart: Map<number, TagToken>;
  tagsByEnd: Map<number, TagToken>;
  markers: Required<MarkerNames>;
  granularity: 'word' | 'sentence';
  threshold: number;
  expand: boolean;
  taken: Range[];
}

interface Planned extends Range {
  order: number;
  id: string;
  edit: Edit;
  anchored: boolean;
  fallback: boolean;
}

type Part = { keep: true } | { keep: false; insert: string };

interface ReplaceOp {
  kind: 'replace';
  plan: Planned;
  raw: Range;
  range: Range;
  oldText: string;
  newText: string;
  segments: Segment[];
  parts: Part[];
}

interface InsertOp {
  kind: 'insert';
  plan: Planned;
  at: number;
  newText: string;
}

type Op = ReplaceOp | InsertOp;

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

function createContext(html: string, options: RedlineOptions, usesModel: boolean): Context {
  const norm = normalizeOptions(options);
  const tokens = tokenize(html);
  const map = buildTextMap(html, tokens, norm);
  const tagsByStart = new Map<number, TagToken>();
  const tagsByEnd = new Map<number, TagToken>();
  for (const t of tokens) {
    if (t.kind !== 'tag') continue;
    tagsByStart.set(t.start, t);
    tagsByEnd.set(t.end, t);
  }
  return {
    html,
    norm,
    map,
    display: buildTextMap(html, tokens, { ignoreCase: false, foldPunctuation: false }),
    index: new TextIndex(map, norm),
    tagsByStart,
    tagsByEnd,
    markers: resolveMarkers(options.markers),
    granularity: options.granularity ?? 'word',
    threshold: options.rewriteThreshold ?? 0.6,
    // With a model, formatting is placed by the model, so ranges stay tight.
    expand: !usesModel,
    // Existing redlines are off limits.
    taken: findMarkers(html, options.markers).map(({ start, end }) => ({ start, end })),
  };
}

function claim(ctx: Context, matches: Range[], occurrence?: number): Range | SkipReason {
  const candidates =
    occurrence === undefined
      ? matches
      : Number.isInteger(occurrence) && occurrence >= 0
        ? matches.slice(occurrence, occurrence + 1)
        : [];
  if (!candidates.length) return 'not-found';
  const free = candidates.find((r) => !ctx.taken.some((t) => overlaps(r, t)));
  if (!free) return 'overlap';
  ctx.taken.push(free);
  return free;
}

function locate(ctx: Context, edits: Edit[]) {
  const seen = new Set<string>();
  const planned: Planned[] = [];
  const missing: Array<{ order: number; id: string; edit: Edit }> = [];
  const skipped: Skip[] = [];

  edits.forEach((edit, order) => {
    const id = edit.id ?? `rt${order + 1}`;
    const skip = (reason: SkipReason) => skipped.push({ order, id, reason });
    if (seen.has(id)) return skip('duplicate-id');
    seen.add(id);
    const find = edit.find ?? '';
    if (!normalizeText(find, ctx.norm)) return skip('empty-find');
    if (collapse(find) === collapse(edit.replace ?? '')) return skip('unchanged');

    const result = claim(ctx, ctx.index.find(find), edit.occurrence);
    if (result === 'not-found' && edit.occurrence === undefined) {
      missing.push({ order, id, edit });
    } else if (typeof result === 'string') {
      skip(result);
    } else {
      planned.push({ ...result, order, id, edit, anchored: false, fallback: false });
    }
  });

  return { planned, missing, skipped };
}

/** Index of the first entry in `starts` at or after `pos`. */
function lowerBound(starts: number[], pos: number): number {
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function buildOps(ctx: Context, plan: Planned): Op[] {
  const { display } = ctx;
  const k0 = lowerBound(display.starts, plan.start);
  const k1 = lowerBound(display.starts, plan.end);
  const text = display.text.slice(k0, k1);
  const src = (from: number, to: number): Range => ({
    start: display.starts[k0 + from],
    end: display.ends[k0 + to - 1],
  });

  const replacement = plan.edit.replace ?? '';
  const a = tokenizeWords(text);
  const b = tokenizeWords(replacement);
  const whole: Hunk = { a0: 0, a1: a.length, b0: 0, b1: b.length };

  let hunks: Hunk[];
  if (ctx.granularity === 'sentence') {
    hunks = [whole];
  } else {
    const raw = diffHunks(a.map(tokenKey), b.map(tokenKey));
    hunks = raw ? tidyHunks(raw, a, b) : [whole];
    if (raw && hunks.length && changedShare(hunks, a) > ctx.threshold) hunks = [whole];
  }

  return hunks.map((h): Op => {
    const joined = b
      .slice(h.b0, h.b1)
      .map((t) => t.text)
      .join('')
      .replace(/\s+/g, ' ');
    // A whole rewrite replaces trimmed text, so trim the new text too. Partial
    // changes keep their spaces, they separate the new words from the old ones.
    const newText = h === whole ? joined.trim() : joined.trim() ? joined : '';
    if (h.a1 > h.a0) {
      const raw = src(a[h.a0].start, a[h.a1 - 1].end);
      const range = ctx.expand ? expandInline(ctx.html, raw, ctx.tagsByStart, ctx.tagsByEnd) : raw;
      return {
        kind: 'replace',
        plan,
        raw,
        range,
        oldText: text.slice(a[h.a0].start, a[h.a1 - 1].end),
        newText,
        segments: [],
        parts: [],
      };
    }
    // A pure insertion goes right before the next original token, so it picks
    // up that token's formatting. At the very end it goes after the last one.
    const at =
      h.a0 < a.length ? display.starts[k0 + a[h.a0].start] : display.ends[k0 + a[a.length - 1].end - 1];
    return { kind: 'insert', plan, at, newText };
  });
}

const opStart = (op: Op) => (op.kind === 'replace' ? op.range.start : op.at);

// Expanding over adjacent tags can make neighbouring changes collide. When that
// happens, those changes go back to their exact text ranges.
function resolveCollisions(ops: Op[]) {
  const replaces = ops.filter((o): o is ReplaceOp => o.kind === 'replace');
  for (const op of replaces) {
    const clash = ops.some((other) => {
      if (other === op) return false;
      if (other.kind === 'insert') return other.at > op.range.start && other.at < op.range.end;
      return overlaps(op.range, other.range);
    });
    if (clash) op.range = op.raw;
  }
}

function defaultParts(segments: Segment[], newText: string): Part[] {
  let first = true;
  return segments.map((s): Part => {
    if (!s.editable) return { keep: true };
    if (first) {
      first = false;
      return { keep: false, insert: escapeHtml(newText) };
    }
    return { keep: false, insert: '' };
  });
}

async function placeWithModel(ctx: Context, runner: ModelRunner, op: ReplaceOp) {
  const editable = op.segments.filter((s) => s.editable);
  if (editable.length < 2) return;
  const pieces = editable.map((s) => ctx.html.slice(s.start, s.end));
  try {
    const placed = await placeText(runner, op.oldText, op.newText, pieces);
    const bySegment = new Map(editable.map((s, i) => [s, placed[i]]));
    op.parts = op.segments.map((s): Part => {
      const html = bySegment.get(s);
      if (html === undefined) return { keep: true };
      if (html === ctx.html.slice(s.start, s.end)) return { keep: true };
      return { keep: false, insert: html };
    });
  } catch (e) {
    runner.fail('place', e, op.plan.id);
    op.plan.fallback = true;
  }
}

function render(ctx: Context, ops: Op[]): string {
  const { html, markers } = ctx;
  const sorted = [...ops].sort((x, y) => opStart(x) - opStart(y) || (x.kind === 'insert' ? -1 : 1));
  let out = '';
  let pos = 0;
  for (const op of sorted) {
    if (op.kind === 'insert') {
      out += html.slice(pos, op.at) + wrapMarker(markers.insert, op.plan.id, escapeHtml(op.newText));
      pos = op.at;
      continue;
    }
    out += html.slice(pos, op.range.start);
    op.segments.forEach((s, i) => {
      const raw = html.slice(s.start, s.end);
      const part = op.parts[i];
      if (part.keep) {
        out += raw;
        return;
      }
      out += wrapMarker(markers.delete, op.plan.id, raw);
      if (part.insert) out += wrapMarker(markers.insert, op.plan.id, part.insert);
    });
    pos = op.range.end;
  }
  return out + html.slice(pos);
}

function prepareOps(ctx: Context, planned: Planned[], skipped: Skip[]) {
  const ops: Op[] = [];
  const active: Planned[] = [];
  for (const plan of planned) {
    const own = buildOps(ctx, plan);
    if (!own.length) {
      skipped.push({ order: plan.order, id: plan.id, reason: 'unchanged' });
      continue;
    }
    active.push(plan);
    ops.push(...own);
  }
  resolveCollisions(ops);
  for (const op of ops) {
    if (op.kind !== 'replace') continue;
    op.segments = splitSegments(ctx.html, op.range.start, op.range.end);
    op.parts = defaultParts(op.segments, op.newText);
  }
  return { ops, active };
}

function finish(ctx: Context, ops: Op[], active: Planned[], skips: Skip[], errors: ModelFailure[]): RedlineResult {
  const counts = new Map<Planned, number>();
  for (const op of ops) counts.set(op.plan, (counts.get(op.plan) ?? 0) + 1);
  const applied = [...active]
    .sort((x, y) => x.order - y.order)
    .map(
      (p): AppliedEdit => ({
        id: p.id,
        start: p.start,
        end: p.end,
        matched: plainText(ctx.html.slice(p.start, p.end)),
        changes: counts.get(p) ?? 0,
        ...(p.anchored ? { anchored: true as const } : {}),
        ...(p.fallback ? { fallback: true as const } : {}),
      }),
    );
  const skipped = [...skips].sort((x, y) => x.order - y.order).map(({ id, reason }) => ({ id, reason }));
  return { html: render(ctx, ops), applied, skipped, errors };
}

/**
 * Applies edits to an HTML document as tracked changes, without a model.
 * Only the words that change are marked, and everything outside the changes
 * stays byte for byte as it was.
 */
export function applyRedlinesSync(html: string, edits: Edit[], options: RedlineOptions = {}): RedlineResult {
  if ((options as AsyncRedlineOptions).model) {
    throw new Error('A model needs the async applyRedlines()');
  }
  const ctx = createContext(html, options, false);
  const { planned, missing, skipped } = locate(ctx, edits);
  for (const m of missing) skipped.push({ order: m.order, id: m.id, reason: 'not-found' });
  const { ops, active } = prepareOps(ctx, planned, skipped);
  return finish(ctx, ops, active, skipped, []);
}

/**
 * Applies edits to an HTML document as tracked changes. With a `model`, quotes
 * that don't match the document exactly are located by the model, and changes
 * that cross formatting are placed by it. Every model answer is checked before
 * use; when one can't be used the edit falls back to the deterministic path.
 */
export async function applyRedlines(
  html: string,
  edits: Edit[],
  options: AsyncRedlineOptions = {},
): Promise<RedlineResult> {
  const { model } = options;
  const ctx = createContext(html, options, Boolean(model));
  const { planned, missing, skipped } = locate(ctx, edits);

  if (!model) {
    for (const m of missing) skipped.push({ order: m.order, id: m.id, reason: 'not-found' });
    const { ops, active } = prepareOps(ctx, planned, skipped);
    return finish(ctx, ops, active, skipped, []);
  }

  const runner = createRunner(model, options);
  const place = (ops: Op[]) =>
    Promise.all(ops.map((op) => (op.kind === 'replace' ? placeWithModel(ctx, runner, op) : undefined)));

  // Anchor calls are queued first, since edits located by them still need a
  // place call afterwards.
  const anchoring = Promise.all(
    missing.map(async (m) => {
      try {
        return await anchorQuote(runner, html, ctx.map, ctx.index, ctx.norm, m.edit.find, m.edit.replace ?? '');
      } catch (e) {
        runner.fail('anchor', e, m.id);
        return null;
      }
    }),
  );

  // Edits that matched exactly don't wait for the anchors. With a model, ranges
  // are never expanded, so they can't collide with edits located later.
  const direct = prepareOps(ctx, planned, skipped);
  const placing = place(direct.ops);

  const anchors = await anchoring;
  const located: Planned[] = [];
  missing.forEach((m, k) => {
    const found = anchors[k];
    const result = found ? claim(ctx, found.matches) : 'not-found';
    if (typeof result === 'string') {
      skipped.push({ order: m.order, id: m.id, reason: result });
      return;
    }
    located.push({ ...result, order: m.order, id: m.id, edit: m.edit, anchored: true, fallback: false });
  });
  const later = prepareOps(ctx, located, skipped);
  await Promise.all([placing, place(later.ops)]);

  return finish(ctx, [...direct.ops, ...later.ops], [...direct.active, ...later.active], skipped, runner.failures);
}
