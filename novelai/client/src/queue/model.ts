import { batchSourceOf, isBatchTerminal, type BatchItem, type BatchJob, type BatchMode, type BatchStatus } from '../workspace/batch-types';
import { queueProgress } from '../workspace/queue-monitor';
import type { CaptureRequest } from '../shell/capture';
import type { IconName } from '../ui';
import type { UiStringKey } from '../ui/strings';

/**
 * Read model of the queue page (step 4b2, prototype 17–19): pure functions over the host's batches. Presentation only;
 * nothing here calls the host or decides what the host does.
 */

/** What the host adds to a recipe batch (electron/queue-recipe-service.ts decorate); every field optional. */
export interface QueueBatchOutput { historyGroup?: string; historyGroupId?: string; historyGroupName?: string; fileNamePrefix?: string }
export type QueueBatch = BatchJob & { output?: QueueBatchOutput; recipePlanHash?: string };

export type QueueGroup = 'active' | 'waiting' | 'ended';
export type QueueFilter = 'all' | 'open' | 'ended';
/** Ended batches shown before 显示更多, and how many more each click shows; unfinished batches are always shown. */
export const QUEUE_ENDED_WINDOW = 10;

const ACTIVE: readonly BatchStatus[] = ['running', 'pausing', 'cancelling'];
export function batchGroup(status: BatchStatus): QueueGroup {
  if (ACTIVE.includes(status)) return 'active';
  return isBatchTerminal(status) ? 'ended' : 'waiting';
}

const time = (value: string | null | undefined) => { const ms = value ? Date.parse(value) : NaN; return Number.isFinite(ms) ? ms : 0; };

export interface QueueSection { group: QueueGroup; batches: QueueBatch[] }
export interface QueueListModel { sections: QueueSection[]; hiddenEnded: number }
/**
 * The list: 进行中 / 等待中 in queue order (oldest first, the next to start on top), 已结束 newest first, only the most
 * recent `endedLimit` of those. Host order (newest first) breaks ties.
 */
export function queueList(batches: readonly QueueBatch[], filter: QueueFilter, endedLimit: number = QUEUE_ENDED_WINDOW): QueueListModel {
  const by: Record<QueueGroup, QueueBatch[]> = { active: [], waiting: [], ended: [] };
  batches.forEach(batch => by[batchGroup(batch.status)].push(batch));
  const oldestFirst = (list: QueueBatch[]) => list.map((batch, index) => ({ batch, index })).sort((a, b) => time(a.batch.createdAt) - time(b.batch.createdAt) || b.index - a.index).map(entry => entry.batch);
  const newestFirst = (list: QueueBatch[]) => list.map((batch, index) => ({ batch, index })).sort((a, b) => time(b.batch.finishedAt ?? b.batch.updatedAt) - time(a.batch.finishedAt ?? a.batch.updatedAt) || a.index - b.index).map(entry => entry.batch);
  const ended = newestFirst(by.ended);
  const shownEnded = ended.slice(0, Math.max(0, endedLimit));
  const sections: QueueSection[] = [];
  if (filter !== 'ended') {
    if (by.active.length) sections.push({ group: 'active', batches: oldestFirst(by.active) });
    if (by.waiting.length) sections.push({ group: 'waiting', batches: oldestFirst(by.waiting) });
  }
  if (filter !== 'open' && shownEnded.length) sections.push({ group: 'ended', batches: shownEnded });
  return { sections, hiddenEnded: filter === 'open' ? 0 : ended.length - shownEnded.length };
}

/** Whether a batch belongs under a filter (by its group; the ended window doesn't matter). */
export function batchInFilter(batch: Pick<QueueBatch, 'status'>, filter: QueueFilter): boolean {
  if (filter === 'all') return true;
  return (batchGroup(batch.status) === 'ended') === (filter === 'ended');
}
/**
 * The batch selected when nothing (or something gone) is: the first card of the filtered list, i.e. the running one,
 * else the oldest unfinished, else the newest ended; null when the filter has nothing.
 */
export function defaultBatchId(batches: readonly QueueBatch[], filter: QueueFilter = 'all'): string | null {
  const list = queueList(batches, filter, 1);
  return list.sections[0]?.batches[0]?.batchId ?? null;
}
/**
 * The selection kept while its batch is still listed under the filter, else the filter's first card (or none). The page
 * pins whatever it shows (the default included, review rework 4b2 P1): under 全部 a batch that ends stays shown as
 * ended; the detail moves only when the shown batch is gone or the filter no longer holds it (the right side follows
 * the left).
 */
export function selectedBatchId(batches: readonly QueueBatch[], wanted: string | null, filter: QueueFilter = 'all'): string | null {
  const kept = wanted ? batches.find(batch => batch.batchId === wanted) : undefined;
  return kept && batchInFilter(kept, filter) ? kept.batchId : defaultBatchId(batches, filter);
}

/**
 * Where a jump to one batch lands (openQueueBatch): the filter kept when it holds the batch (else 全部), and an ended
 * window wide enough to list its card. null while the list doesn't have the batch.
 */
export function queueJump(batches: readonly QueueBatch[], batchId: string, filter: QueueFilter, endedLimit: number): { filter: QueueFilter; endedLimit: number } | null {
  const target = batches.find(batch => batch.batchId === batchId);
  if (!target) return null;
  const nextFilter = batchInFilter(target, filter) ? filter : 'all';
  if (batchGroup(target.status) !== 'ended') return { filter: nextFilter, endedLimit };
  const ended = queueList(batches, 'ended', Number.MAX_SAFE_INTEGER).sections[0]?.batches ?? [];
  const position = ended.findIndex(batch => batch.batchId === batchId);
  const needed = Math.ceil((position + 1) / QUEUE_ENDED_WINDOW) * QUEUE_ENDED_WINDOW;
  return { filter: nextFilter, endedLimit: Math.max(endedLimit, needed) };
}

/**
 * Runs of consecutive cards with the same title within one list section: 'start' / 'mid' / 'end' for a card in a run
 * of two or more, null for a card on its own. A run gets a second line that tells its batches apart (count, prompt or
 * mode), and ended runs a thin connector.
 */
export type RunPlace = 'start' | 'mid' | 'end' | null;
export function titleRuns<T>(batches: readonly T[], titleOf: (batch: T) => string): RunPlace[] {
  const titles = batches.map(titleOf);
  return titles.map((title, index) => {
    const prev = index > 0 && titles[index - 1] === title, next = index < titles.length - 1 && titles[index + 1] === title;
    return prev && next ? 'mid' : prev ? 'end' : next ? 'start' : null;
  });
}

/**
 * The batch to offer as 「下一个进行中的批次」 while the shown one has ended (or is not running): the running one, else
 * the next unfinished one in queue order; null when the shown batch is that batch or nothing is unfinished.
 */
export function nextActiveBatch(batches: readonly QueueBatch[], shownId: string | null): QueueBatch | null {
  const shown = batches.find(batch => batch.batchId === shownId);
  if (shown && batchGroup(shown.status) === 'active') return null;
  const next = queueList(batches, 'open').sections[0]?.batches[0] ?? null;
  return next && next.batchId !== shownId ? next : null;
}

/** What decides a detail's buttons: its status, whether a cancel is requested, and the buttons offered. */
export const actionStateKey = (batch: Pick<BatchJob, 'status' | 'cancelRequested'>, actions: readonly string[]) => `${batch.status}|${batch.cancelRequested ? 1 : 0}|${actions.join(',')}`;
/** The actions that ask first: only cancel (it may stop a charged image). Resume is plain, like pause: the queue never
 * pauses a batch by itself any more, so resuming lifts nothing but the user's own pause. */
export const QUEUE_ACTIONS_CONFIRMED: readonly string[] = ['cancel'];
/** Buttons stay off this long after the batch's state (or its buttons) changed, so a click aimed at the old button
 * never lands on the new one (review rework 4b2 P1). */
export const ACTION_SETTLE_MS = 600;

/** Capture runs (capture-fixture.ts BATCHES): the batch each queue scene shows. */
export const CAPTURE_SELECTION: Partial<Record<CaptureRequest['page'], string>> = {
  queue: 'b1', 'shell-queue': 'b1', 'queue-partial': 'b7', 'queue-unknown': 'b7', 'queue-blocked': 'b5', 'queue-failed': 'b8',
};

const isToday = (value: string | null | undefined, now: Date) => {
  const ms = time(value);
  if (!ms) return false;
  const date = new Date(ms);
  return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
};
/**
 * The list header: batches generating, batches waiting, and images finished today. Items carry no time of their own,
 * so "today" is the day the batch last changed (finishedAt, else updatedAt).
 */
export function queueStats(batches: readonly QueueBatch[], now: Date = new Date()) {
  let running = 0, waiting = 0, doneToday = 0;
  for (const batch of batches) {
    const group = batchGroup(batch.status);
    if (group === 'active') running++;
    else if (group === 'waiting') waiting++;
    if (isToday(batch.finishedAt ?? batch.updatedAt, now)) doneToday += batch.items.filter(item => item.status === 'succeeded').length;
  }
  return { running, waiting, doneToday };
}

// ── Labels ─────────────────────────────────────────────────────────────────
export const STATUS_TEXT: Record<BatchStatus, UiStringKey> = {
  queued: 'q.s.queued', running: 'q.s.running', pausing: 'q.s.pausing', paused: 'q.s.paused', cancelling: 'q.s.cancelling',
  succeeded: 'q.s.succeeded', partial: 'q.s.partial', cancelled: 'q.s.cancelled', blocked: 'q.s.blocked',
};
export type StatusTone = 'neutral' | 'agent' | 'ok' | 'warn' | 'danger';
export const STATUS_TONE: Record<BatchStatus, StatusTone> = {
  queued: 'neutral', running: 'agent', pausing: 'warn', paused: 'warn', cancelling: 'warn', succeeded: 'ok', partial: 'warn', cancelled: 'neutral', blocked: 'danger',
};
export const MODE_TEXT: Record<BatchMode, UiStringKey> = { t2i: 'mode.t2i', i2i: 'mode.i2i', inpaint: 'mode.inpaint', enhance: 'mode.enhance', upscale: 'mode.upscale', director: 'mode.director' };
export const MODE_ICON: Record<BatchMode, IconName> = { t2i: 'sparkle', i2i: 'image', inpaint: 'brush', enhance: 'wand', upscale: 'expand', director: 'palette' };
const modeText = (mode: string): UiStringKey => Object.hasOwn(MODE_TEXT, mode) ? MODE_TEXT[mode as BatchMode] : 'mode.t2i';
export const modeLabelKey = modeText;
export const modeIcon = (mode: string): IconName => Object.hasOwn(MODE_ICON, mode) ? MODE_ICON[mode as BatchMode] : 'image';

const plain = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : '';
/** The batch's project (history group) as the host named it, or ''. */
export const batchProject = (batch: QueueBatch) => plain(batch.output?.historyGroupName) || plain(batch.output?.historyGroup);
/** The raw history group id of the batch's project, or ''. */
export const batchProjectId = (batch: QueueBatch) => plain(batch.output?.historyGroupId);
/** Same visual reference in the queue and proof picker; selections always use the full id. */
export const batchCode = (batchId: string) => batchId.slice(-6);
/**
 * The card and detail title: the project; without one, 手动 for a manual batch, else "<mode>批次" (an agent enqueue
 * without historyGroup).
 */
export function batchTitle(batch: QueueBatch, t: (key: UiStringKey, params?: Record<string, string | number>) => string): string {
  const project = batchProject(batch);
  if (project) return project;
  if (batchSourceOf(batch).kind === 'manual') return t('c.manual');
  return t('q.t.mode', { mode: t(modeText(batch.mode)) });
}

// ── Progress and flags ─────────────────────────────────────────────────────
const STARTED: ReadonlyArray<BatchItem['status']> = ['submitting', 'running'];
const NOT_STARTED: ReadonlyArray<BatchItem['status']> = ['pending'];
export function batchCounts(batch: QueueBatch) {
  const progress = queueProgress(batch);
  const inFlight = batch.items.filter(item => STARTED.includes(item.status)).length;
  const pending = batch.items.filter(item => NOT_STARTED.includes(item.status)).length;
  return { ...progress, inFlight, pending, ended: progress.succeeded + progress.failed + progress.unknown + progress.cancelled + progress.skipped };
}
export type BatchFlag = 'unknown' | 'failed';
/** The small marks beside a batch title: unknown results, failures. */
export function batchFlags(batch: QueueBatch): BatchFlag[] {
  const counts = batchCounts(batch), flags: BatchFlag[] = [];
  if (counts.unknown > 0) flags.push('unknown');
  if (counts.failed > 0) flags.push('failed');
  return flags;
}
// ── Notes ──────────────────────────────────────────────────────────────────
export type NoteKind = 'pause' | 'paused' | 'queued' | 'cancelling' | 'error' | 'unknown' | 'failed';
export type NoteTone = 'neutral' | 'warn' | 'danger';
export interface BatchNote { kind: NoteKind; tone: NoteTone; testId?: string; code?: string; count?: number; item?: BatchItem; error?: BatchJob['error'] }
/**
 * The notes of a batch detail, in order: what the state means and what to do next. The host's own batch reason is
 * shown through hostErrorText with its code; a failed or unknown image never pauses or stops anything else, so it
 * only shows in the unknown/failed notes.
 */
export function batchNotes(batch: QueueBatch): BatchNote[] {
  const notes: BatchNote[] = [];
  const counts = batchCounts(batch);
  if (batch.status === 'pausing') notes.push({ kind: 'pause', tone: 'warn' });
  else if (batch.status === 'cancelling' || (batch.cancelRequested && !isBatchTerminal(batch.status))) notes.push({ kind: 'cancelling', tone: 'warn' });
  else if (batch.status === 'queued') notes.push({ kind: 'queued', tone: 'neutral' });
  else if (batch.status === 'paused' && !batch.error) notes.push({ kind: 'paused', tone: 'warn' });
  // Only a legacy blocked batch stopped because of its reason; any other (partial included) went on regardless.
  if (batch.error) notes.push({ kind: 'error', tone: batch.status === 'blocked' ? 'danger' : 'warn', testId: `queue-error-${batch.batchId}`, code: plain(batch.error.code) || undefined, error: batch.error });
  if (counts.unknown > 0) notes.push({ kind: 'unknown', tone: 'warn', testId: `queue-unknown-${batch.batchId}`, count: counts.unknown, item: batch.items.find(item => item.status === 'unknown') });
  if (counts.failed > 0) {
    const item = batch.items.find(item => item.status === 'failed');
    notes.push({ kind: 'failed', tone: 'danger', testId: `queue-failed-${batch.batchId}`, count: counts.failed, item, code: plain(item?.error?.code) || undefined });
  }
  return notes;
}

// ── Cancel confirmation ────────────────────────────────────────────────────
/** What cancelling skips (not-yet-started images) and whether an image is being generated (and may be charged). */
export function cancelImpact(batch: QueueBatch) {
  const counts = batchCounts(batch);
  return { pending: counts.pending, inFlight: counts.inFlight > 0 || (batch.activeIndex !== null && batch.status !== 'paused' && batch.status !== 'queued') };
}

// ── Time left ──────────────────────────────────────────────────────────────
/**
 * Moments (ms) at which this window saw the batch's finished count go up by exactly one, so each gap is one image.
 * The first reading is only a baseline: the time before it is unknown.
 */
export interface CompletionTrack { ended: number; at: number[] }
export function trackCompletion(previous: CompletionTrack | undefined, ended: number, now: number): CompletionTrack {
  if (!previous || ended < previous.ended) return { ended, at: [] };
  if (ended === previous.ended) return previous;
  // More than one image ended between two readings: the gap no longer measures one image, start over from here.
  if (ended - previous.ended > 1) return { ended, at: [now] };
  return { ended, at: [...previous.at, now].slice(-20) };
}
/** Minimum gaps observed before a time left is shown. */
export const ETA_MIN_GAPS = 2;
/**
 * Minutes left for a running batch, from the mean gap between images this window saw finish; null when it can't be
 * estimated reliably (not running, fewer than ETA_MIN_GAPS gaps, nothing left). 0 means under a minute.
 */
export function etaMinutes(batch: QueueBatch, track: CompletionTrack | undefined): number | null {
  if (batch.status !== 'running' || batch.cancelRequested || !track || track.at.length < ETA_MIN_GAPS + 1) return null;
  const counts = batchCounts(batch);
  const left = counts.pending + counts.inFlight;
  if (left <= 0) return null;
  const gaps: number[] = [];
  for (let index = 1; index < track.at.length; index++) gaps.push(track.at[index] - track.at[index - 1]);
  const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
  if (!Number.isFinite(mean) || mean <= 0) return null;
  const minutes = (mean * left) / 60_000;
  return minutes < 1 ? 0 : Math.round(minutes);
}

// ── Images ─────────────────────────────────────────────────────────────────
/** The batch index and results sheet must agree on the first usable output. */
export function itemHistoryIds(item: BatchItem) {
  return item.status === 'succeeded' && Array.isArray(item.results)
    ? item.results.flatMap(result => typeof result?.id === 'string' && result.id.trim() ? [result.id] : []) : [];
}
export function finishedImages(batch: QueueBatch, limit = Infinity): string[] {
  const ids: string[] = [];
  for (const item of batch.items) {
    ids.push(...itemHistoryIds(item));
    if (ids.length >= limit) return ids.slice(0, limit);
  }
  return ids;
}

/** Width / height of a finished image, or null when the host gave none. */
const ratioOf = (width: unknown, height: unknown) => typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0 ? width / height : null;
/** NovelAI's portrait default (832 × 1216): the shape of a cell whose image doesn't exist yet. */
export const DEFAULT_RATIO = 832 / 1216;

export type ItemTile =
  | { kind: 'image'; item: BatchItem; historyId: string; /** '' for the first output, '.2' … for more */ suffix: string; width: number | null; height: number | null; ratio: number }
  | { kind: 'state'; item: BatchItem; ratio: number };
/** Items that are not worth a cell each: not started, cancelled, or never generated; told as one count. */
export type RestStatus = 'pending' | 'cancelled' | 'skipped';
export interface ItemRest { status: RestStatus; count: number; first: number; last: number }
export type ItemDensity = 'l' | 'm' | 's' | 'xs';
export interface ItemLayout { tiles: ItemTile[]; rest: ItemRest[]; ratio: number; hero: boolean; density: ItemDensity }
const REST: readonly BatchItem['status'][] = ['pending', 'cancelled', 'skipped'];

/**
 * How a batch's results are laid out (no fixed plate): each output is a tile in its true shape, the running, failed
 * and unknown images keep their own tile (in the batch's usual shape), and the images not started, cancelled or never
 * generated collapse to one count each (a batch may hold up to 999). A single finished image with nothing else to show
 * is the hero (large, beside its parameters); otherwise the tiles fill justified rows whose height shrinks with the
 * number of tiles.
 */
export function itemLayout(batch: QueueBatch): ItemLayout {
  const tiles: ItemTile[] = [];
  const rest = new Map<RestStatus, ItemRest>();
  const ratios: number[] = [];
  for (const item of batch.items) {
    if (item.status === 'succeeded' && Array.isArray(item.results)) {
      for (const result of item.results) {
        const ratio = ratioOf(result?.width, result?.height);
        if (ratio) ratios.push(ratio);
      }
    }
  }
  ratios.sort((a, b) => a - b);
  const usual = ratios.length ? ratios[Math.floor(ratios.length / 2)] : DEFAULT_RATIO;
  for (const item of batch.items) {
    if (REST.includes(item.status)) {
      const status = item.status as RestStatus, n = item.index + 1;
      const entry = rest.get(status);
      if (entry) { entry.count++; entry.first = Math.min(entry.first, n); entry.last = Math.max(entry.last, n); }
      else rest.set(status, { status, count: 1, first: n, last: n });
      continue;
    }
    const results = item.status === 'succeeded' && Array.isArray(item.results) ? item.results.filter(result => typeof result?.id === 'string' && result.id.trim()) : [];
    if (!results.length) { tiles.push({ kind: 'state', item, ratio: usual }); continue; }
    results.forEach((result, i) => {
      const width = typeof result.width === 'number' && result.width > 0 ? result.width : null;
      const height = typeof result.height === 'number' && result.height > 0 ? result.height : null;
      tiles.push({ kind: 'image', item, historyId: result.id, suffix: i ? `.${i + 1}` : '', width, height, ratio: ratioOf(width, height) ?? usual });
    });
  }
  const order: RestStatus[] = ['pending', 'cancelled', 'skipped'];
  const n = tiles.length;
  return {
    tiles, rest: order.flatMap(status => rest.get(status) ?? []), ratio: usual,
    hero: n === 1 && tiles[0].kind === 'image',
    density: n <= 2 ? 'l' : n <= 6 ? 'm' : n <= 24 ? 's' : 'xs',
  };
}

/** How long one image took (its own start and end), in seconds; null when the record doesn't say. */
export function itemSeconds(item: Pick<BatchItem, 'startedAt' | 'finishedAt'>): number | null {
  const start = item.startedAt ? Date.parse(item.startedAt) : NaN, end = item.finishedAt ? Date.parse(item.finishedAt) : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return Math.round((end - start) / 1000);
}

/** A failure's reason cut to its first sentence and `max` characters, for a cell (the full text goes in its title). */
export function briefReason(text: string, max = 44): string {
  const value = text.replace(/\s+/g, ' ').trim();
  if (!value) return '';
  const cut = value.search(/[\u3002\uff1b;\uff01!\uff1f?]|\.\s/);
  const first = (cut > 0 ? value.slice(0, cut) : value).trim();
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
}

const BOILERPLATE = /^(masterpiece|best quality|amazing quality|great quality|good quality|normal quality|high quality|very aesthetic|aesthetic|absurdres|highres|incredibly absurdres|ultra[- ]detailed|very detailed|detailed|solo|no text|location|year \d{4}|\d{4}s?)$/i;
/** The first tags of a prompt, without weights, brackets and quality boilerplate. */
export function promptTags(prompt: unknown, limit: number): string[] {
  if (typeof prompt !== 'string') return [];
  const tags: string[] = [];
  for (const raw of prompt.split(/[,\n|]/)) {
    const tag = raw.replace(/-?\d+(\.\d+)?::/g, '').replace(/::/g, '').replace(/[{}[\]()]/g, '').replace(/\s+/g, ' ').trim();
    if (!tag || BOILERPLATE.test(tag) || tags.includes(tag)) continue;
    tags.push(tag);
    if (tags.length >= limit) break;
  }
  return tags;
}
/**
 * A short digest of what a batch drew, from one of its images (a history item's payload): the first core tags of the
 * positive prompt, then the first style tag (an artist first), e.g. 「cafe interior, window light · artist:foo」; '' when
 * the image has no prompt.
 */
export function promptDigest(payload: unknown): string {
  const params = payload && typeof payload === 'object' ? (payload as { params?: Record<string, unknown> }).params : undefined;
  if (!params || typeof params !== 'object') return '';
  const core = promptTags(params.positivePrompt ?? params.basePrompt, 3);
  const styleTags = promptTags(params.stylePrompt, 6);
  const style = styleTags.find(tag => /^artist:/i.test(tag)) ?? styleTags[0];
  return [core.join(', '), style ?? ''].filter(Boolean).join(' · ');
}

export const ITEM_TEXT: Record<BatchItem['status'], UiStringKey> = {
  pending: 'q.item.pending', submitting: 'q.item.submitting', running: 'q.item.running', succeeded: 'q.s.succeeded',
  failed: 'q.item.failed', unknown: 'q.item.unknown', cancelled: 'q.item.cancelled', skipped: 'q.item.skipped',
};

/** Shortens a long id for display (the copy button copies it whole). */
export function shortId(value: string, head = 10, tail = 6): string {
  return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;
}
/** The rows of the technical details' item list as tab-separated text (index, jobId, seed). */
export function itemsTsv(batch: QueueBatch): string {
  return batch.items.map(item => [item.index + 1, item.jobId ?? '', item.actualSeed ?? item.plannedSeed ?? ''].join('\t')).join('\n');
}
