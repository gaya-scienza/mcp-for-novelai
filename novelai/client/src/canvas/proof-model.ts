import type { AssetDetail, AssetItem } from '../asset-library/types';
import { batchFactOf, imageFacts } from '../library/image-facts';
import type { HistoryItem } from '../types';
import type { BatchJob } from '../workspace/batch-types';
import type { WorkspaceHandoff } from '../workspace/controller';

export type ProofSource = 'all' | 'manual' | 'agent';
export type ProofScope = { kind: 'recent'; source: ProofSource } | { kind: 'batch'; batchId: string };
export const RECENT: ProofScope = { kind: 'recent', source: 'all' };
export interface ProofRow {
  id: string;
  item?: AssetItem;
  batchId?: string;
  index?: number;
  agent: boolean;
  client?: string;
  createdAt: string;
  width: number;
  height: number;
}

/** All outputs count, not just the first image attached to a queue item. */
export function proofResults(batches: readonly BatchJob[]) {
  const results = new Map<string, ProofRow>();
  for (const batch of batches) {
    const { agent, label } = batchFactOf(batch);
    for (const item of batch.items) {
      if (item.status !== 'succeeded') continue;
      for (const result of item.results ?? []) {
        const id = result?.id;
        if (typeof id !== 'string' || !id.trim() || results.has(id)) continue;
        results.set(id, { id, agent, client: label, batchId: batch.batchId, index: item.index,
          createdAt: item.finishedAt ?? batch.updatedAt, width: result.width, height: result.height });
      }
    }
  }
  return results;
}

export type ProofFeed = { known: Set<string>; waiting: Set<string> };
/** Bridge only the short gap between a *new* success and its library notification. A retained job is not
 * evidence that its output is still in the library. Once indexed it cannot come back via the queue. */
export function advanceProofFeed(previous: ProofFeed | null, results: ReadonlyMap<string, ProofRow>, items: readonly AssetItem[]): ProofFeed {
  const known = new Set(results.keys());
  const waiting = new Set<string>();
  if (previous) for (const id of known) if (!previous.known.has(id) || previous.waiting.has(id)) waiting.add(id);
  for (const item of items) { known.add(item.id); waiting.delete(item.id); }
  return { known, waiting };
}

/** Library order is createdAt desc. Keep it (including ties) while filling batch and author facts from live jobs. */
export function proofRows(items: readonly AssetItem[], results: ReadonlyMap<string, ProofRow>, waiting: ReadonlySet<string>, scope: ProofScope): ProofRow[] {
  const rows = new Map<string, ProofRow>();
  for (const item of items) {
    if (item.kind !== 'history' || item.archived) continue;
    const { batchId, hasOrigin } = imageFacts(item), queued = results.get(item.id);
    rows.set(item.id, { id: item.id, item, batchId: batchId ?? queued?.batchId, index: item.payload.queueOrigin?.itemIndex ?? queued?.index,
      agent: hasOrigin || !!queued?.agent, client: queued?.client, createdAt: item.createdAt, width: item.payload.width, height: item.payload.height });
  }
  const unlisted: ProofRow[] = [];
  for (const [id, row] of results) {
    if (!rows.has(id) && (scope.kind === 'batch' ? row.batchId === scope.batchId : waiting.has(id))) unlisted.push(row);
  }
  if (scope.kind === 'batch') return [...rows.values(), ...unlisted].filter(row => row.batchId === scope.batchId)
    .sort((a, b) => (a.index ?? Infinity) - (b.index ?? Infinity));
  unlisted.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || (b.index ?? 0) - (a.index ?? 0));
  return [...unlisted, ...rows.values()].filter(row => scope.source === 'all' || row.agent === (scope.source === 'agent'));
}

export type ProofOrder = { order: string[]; rows: Map<string, ProofRow>; pendingNew: Set<string> };
/** Freeze slots, not their contents: an arriving thumbnail fills the same button. Keep even the last slot
 * when a full page of 200 slides out from under a reader. Explicit merge/scope change refreshes the page.
 * While frozen, only arrivals wait behind 新到: the next page (no newer than the frozen tail) extends the
 * tail, and an anchor opened from the gallery or queue takes its place in time; neither shifts a slot. */
export function arrangeProofs(previous: ProofOrder | null, fresh: readonly ProofRow[], hold: boolean, anchors: ReadonlySet<string> = new Set()): ProofOrder {
  const rows = new Map(fresh.map(row => [row.id, row]));
  if (!previous || !previous.order.length || (!hold && !previous.pendingNew.size)) return { order: [...rows.keys()], rows, pendingNew: new Set() };
  const known = new Set(previous.order);
  let tail = '';
  // The frozen tail is the last *listed* slot: an anchor from far outside the page would make the next page look new.
  for (const id of previous.order) { const at = anchors.has(id) ? '' : previous.rows.get(id)?.createdAt; if (at && (!tail || at < tail)) tail = at; }
  // A gallery jump can deliver its original before the first page. That page is not an arrival.
  if (!tail && previous.order.every(id => anchors.has(id))) return { order: [...rows.keys()], rows, pendingNew: new Set() };
  const pendingNew = new Set<string>();
  // Each accepted row follows its nearest predecessor in the fresh order that already has a slot.
  const after = new Map<string | null, string[]>();
  let last: string | null = null;
  for (const row of fresh) {
    if (known.has(row.id)) { last = row.id; continue; }
    if (anchors.has(row.id) || (tail && row.createdAt && row.createdAt <= tail && !previous.pendingNew.has(row.id))) {
      after.set(last, [...after.get(last) ?? [], row.id]);
      last = row.id;
    } else pendingNew.add(row.id);
  }
  for (const id of previous.order) if (!rows.has(id)) rows.set(id, previous.rows.get(id)!);
  if (!after.size) return { order: previous.order, rows, pendingNew };
  const order: string[] = [];
  const place = (key: string | null) => {
    const stack = [...after.get(key) ?? []].reverse();
    while (stack.length) { const id = stack.pop()!; order.push(id); stack.push(...[...after.get(id) ?? []].reverse()); }
  };
  place(null);
  for (const id of previous.order) { order.push(id); place(id); }
  return { order, rows, pendingNew };
}

/** A print opened by ID from outside the loaded page joins the sequence at its time (or at the end), so the arrows come back to it. */
export function withAnchors(rows: readonly ProofRow[], anchors: Iterable<ProofRow>): ProofRow[] {
  const out = [...rows];
  const present = new Set(out.map(row => row.id));
  for (const anchor of anchors) {
    if (present.has(anchor.id)) continue;
    present.add(anchor.id);
    const index = anchor.createdAt ? out.findIndex(row => !!row.createdAt && row.createdAt < anchor.createdAt) : -1;
    out.splice(index < 0 ? out.length : index, 0, anchor);
  }
  return out;
}

export type FixedImage = Readonly<{ id?: string; fileUrl: string; name: string; width: number; height: number; fromProof?: boolean }>;
export type OpenProof = { kind: 'single'; bId: string; anchor: FixedImage | null; seq: number } | { kind: 'pair'; a: FixedImage; bId: string; seq: number; solo?: 'A' | 'B' };
export type ProofState = { kind: 'idle' } | OpenProof;

export function selectProof(state: ProofState, bId: string, shown: FixedImage | null): OpenProof {
  if (state.kind === 'idle') return { kind: 'single', bId, anchor: shown, seq: 1 };
  if (state.kind === 'pair') {
    if (state.a.id === bId) return state;
    return { ...state, bId, seq: state.seq + 1, solo: state.solo && 'B' };
  }
  if (state.anchor?.fromProof && state.anchor.id === state.bId && state.bId !== bId) return { kind: 'pair', a: state.anchor, bId, seq: state.seq + 1 };
  return { ...state, bId, seq: state.seq + 1 };
}

export function adjacentProof(order: readonly string[], current: string, delta: 1 | -1, skip?: string): string | null {
  const index = order.indexOf(current);
  const start = index < 0 && delta === -1 ? 0 : index;
  for (let i = 1; i <= order.length; i++) {
    const id = order[(start + i * delta + order.length) % order.length];
    if (id !== skip && id !== current) return id;
  }
  return null;
}

/** The arrows over a paged shelf: near the listed end, ask for the next page; at the listed end, wait for it rather than
 * wrap past an unloaded tail. A print opened from outside the page is not that end: it turns (and wraps) at once. */
export function proofTurn(order: readonly string[], current: string, delta: 1 | -1, { more, outside, skip }: { more: boolean; outside: boolean; skip?: string }) {
  const index = order.indexOf(current);
  const ahead = more && delta === 1 && !outside && index >= 0;
  const load = ahead && index >= order.length - 6;
  if (ahead && index === order.length - 1) return { next: null, load };
  return { next: adjacentProof(order, current, delta, skip), load };
}

export function pinProof(state: OpenProof, image: FixedImage, order: readonly string[]): OpenProof {
  const bId = adjacentProof(order, state.bId, 1);
  return bId ? { kind: 'pair', a: image, bId, seq: state.seq + 1 } : { kind: 'single', anchor: image, bId: state.bId, seq: state.seq };
}

/** A thumbnail, a path in the payload or another kind of asset cannot stand in for the registered original. */
export function proofOriginal(detail: AssetDetail, historyId: string) {
  const { item, assets } = detail;
  if (item.kind !== 'history' || item.id !== historyId || item.archived) return null;
  const asset = assets.find(value => value.role === 'original');
  if (!asset?.fileUrl) return null;
  const history = item.payload as HistoryItem;
  const image: FixedImage = { id: item.id, name: item.name, fileUrl: asset.fileUrl, width: history.width, height: history.height, fromProof: true };
  const handoff: WorkspaceHandoff | null = asset.id?.trim() && Number.isSafeInteger(item.revision) && item.revision > 0
    ? { historyId: item.id, historyRevision: item.revision, assetId: asset.id } : null;
  return { image, handoff, history: { ...history, id: item.id, fileUrl: asset.fileUrl } };
}

/** The default output template, `{date}_{seq}_{model}` with an optional prefix, a time and a de-duplication suffix
 * (act3_2026-12-16_01_nai-diffusion-5-full-2). Such a name is a file name, not a title. */
const MACHINE_NAME = /(?:^|_)(\d{4}-\d{2}-\d{2})_(?:\d{6}_)?\d{1,4}_[a-z0-9.-]*(?:diffusion|director|upscale|augment)[a-z0-9.-]*$/i;
export function machineName(name: string): { date: string } | null {
  const match = MACHINE_NAME.exec(name.trim());
  return match ? { date: match[1] } : null;
}
