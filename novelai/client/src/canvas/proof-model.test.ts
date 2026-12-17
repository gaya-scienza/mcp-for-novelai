import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssetDetail, AssetItem } from '../asset-library/types';
import { batch, item } from '../queue/test-batch';
import { useShellRoute } from '../shell/route';
import { useAppStore } from '../store';
import { consumeProofIntent, openProofInCanvas, useProofIntent } from './proof-intent';
import { adjacentProof, advanceProofFeed, arrangeProofs, pinProof, proofOriginal, proofResults, proofRows, RECENT, selectProof, type FixedImage } from './proof-model';

const tile = (id: string, payload = {}, createdAt = '2026-03-05T09:00:00Z') => ({ kind: 'history', id, name: `Image ${id}`, revision: 7,
  createdAt, payload: { id, width: 896, height: 1152, ...payload }, preview: { assetId: 'thumbnail', role: 'preview', cacheKey: id } }) as AssetItem;
const live = (id: string, index: number) => ({ id, index, actualSeed: 0, width: 512, height: 768, model: 'm' });
const manual = tile('m');
const agent = tile('a', { generationOrigin: { mode: 't2i' }, queueOrigin: { batchId: 'b', itemIndex: 2 } }, '2026-01-05T10:00:00Z');
const old = batch('b', 'succeeded', [item(0, 'succeeded', { results: [live('deleted', 0)] }), item(2, 'succeeded', { results: [live('a', 0)] })]);
const next = batch('new', 'running', [item(1, 'succeeded', { results: [live('x', 0), live('y', 1), live('  ', 2), live('x', 3)] }), item(0, 'failed', { results: [live('bad', 0)] })]);
const ids = (rows: { id: string }[]) => rows.map(row => row.id);
const fixed: FixedImage = { id: 'a', fileUrl: 'local://a', name: 'A', width: 512, height: 768, fromProof: true };

afterEach(() => { vi.restoreAllMocks(); });

describe('proof shelf across days and queue notifications', () => {
  it('includes every successful nonempty output once and respects the compact library and selected source', () => {
    const results = proofResults([next, old]);
    expect([...results.keys()]).toEqual(['x', 'y', 'deleted', 'a']);
    const items = [manual, agent];
    const { waiting } = advanceProofFeed(null, results, items);
    expect(waiting.size).toBe(0);
    const rows = proofRows(items, results, waiting, RECENT);
    expect(ids(rows)).toEqual(['m', 'a']);
    expect(rows[1]).toMatchObject({ item: agent, index: 2, agent: true, client: 'Claude Code', batchId: 'b', width: 896, height: 1152, createdAt: agent.createdAt });
    expect(ids(proofRows(items, results, waiting, { kind: 'recent', source: 'manual' }))).toEqual(['m']);
    expect(ids(proofRows(items, results, waiting, { kind: 'recent', source: 'agent' }))).toEqual(['a']);
    expect(ids(proofRows(items, results, waiting, { kind: 'batch', batchId: 'new' }))).toEqual(['x', 'y']);
    expect(ids(proofRows(items, new Map(), waiting, { kind: 'batch', batchId: 'b' }))).toEqual(['a']);
  });
  it('only bridges post-baseline successes, hydrates in place, and does not resurrect a removed image', () => {
    const results = proofResults([next, old]);
    const baseline = advanceProofFeed(null, proofResults([old]), [agent]);
    const arrival = advanceProofFeed(baseline, results, [agent]);
    const incoming = proofRows([agent], results, arrival.waiting, RECENT);
    expect(ids(incoming)).toEqual(['x', 'y', 'a']);
    const hydrated = advanceProofFeed(arrival, results, [tile('x'), tile('y'), agent]);
    const later = advanceProofFeed(hydrated, results, [tile('x'), agent]);
    expect(ids(proofRows([tile('x'), agent], results, later.waiting, RECENT))).toEqual(['x', 'a']);
    const fromLibrary = advanceProofFeed(baseline, proofResults([old]), [tile('x'), agent]);
    expect([...advanceProofFeed(fromLibrary, results, [tile('x'), agent]).waiting]).toEqual(['y']);
  });
  it('keeps a frozen tail across the page boundary and never counts a hydrated slot twice', () => {
    const results = proofResults([next]);
    const initial = arrangeProofs(null, proofRows([manual, agent], results, new Set(), RECENT), false);
    const fresh = proofRows([manual], results, new Set(['x']), RECENT);
    const frozen = arrangeProofs(initial, fresh, true);
    expect(frozen.order).toBe(initial.order);
    expect(frozen.rows.get('a')?.item).toBe(agent);
    expect([...frozen.pendingNew]).toEqual(['x']);
    const hydrated = proofRows([tile('x'), manual], results, new Set(), RECENT);
    expect([...arrangeProofs(frozen, hydrated, false).pendingNew]).toEqual(['x']);
    expect(arrangeProofs(null, hydrated, true).order).toEqual(['x', 'm']);
    expect(arrangeProofs(initial, hydrated, false).order).toEqual(['x', 'm']);
  });
});

describe('read-only proof navigation', () => {
  it('preserves the original canvas snapshot, skips pinned A both ways, and never writes to the app store', () => {
    const changed = vi.fn();
    const stop = useAppStore.subscribe(changed);
    const order = ['a', 'b', 'c'];
    const canvas = { ...fixed, id: 'canvas', fromProof: false };
    const single = selectProof({ kind: 'idle' }, 'a', canvas);
    expect(selectProof(single, 'b', null)).toMatchObject({ kind: 'single', anchor: canvas, bId: 'b' });
    const pair = pinProof(single, fixed, order);
    expect(pair).toMatchObject({ kind: 'pair', a: fixed, bId: 'b' });
    expect(selectProof(pair, 'c', null)).toMatchObject({ a: fixed, bId: 'c' });
    expect(selectProof(pair, 'a', null)).toBe(pair);
    expect(adjacentProof(order, 'b', -1, 'a')).toBe('c');
    expect(adjacentProof(order, 'c', 1, 'a')).toBe('b');
    expect(adjacentProof(['a', 'b'], 'b', 1, 'a')).toBeNull();
    expect(adjacentProof([], 'b', -1)).toBeNull();
    stop();
    expect(changed).not.toHaveBeenCalled();
  });
  it('can pin the only B on an empty canvas before the next one arrives', () => {
    const first = selectProof({ kind: 'idle' }, 'a', null);
    const pinned = pinProof(first, fixed, ['a']);
    expect(pinned).toMatchObject({ kind: 'single', anchor: fixed });
    expect(selectProof(pinned, 'b', null)).toMatchObject({ kind: 'pair', a: fixed, bId: 'b' });
  });
  it('requires a matching registered original, not the list preview, payload path or any other asset', () => {
    const detail: AssetDetail = { item: agent, assets: [{ role: 'preview', id: 'preview', fileUrl: 'thumbnail' }], links: [] };
    expect(proofOriginal(detail, 'a')).toBeNull();
    detail.assets.push({ role: 'original', fileUrl: 'original' });
    expect(proofOriginal(detail, 'a')?.handoff).toBeNull();
    detail.assets[1].id = 'asset';
    expect(proofOriginal(detail, 'a')).toMatchObject({ image: { fileUrl: 'original' }, handoff: { historyId: 'a', historyRevision: 7, assetId: 'asset' } });
    expect(proofOriginal(detail, 'b')).toBeNull();
    expect(proofOriginal({ ...detail, item: { ...agent, archived: true } }, 'a')).toBeNull();
  });
  it('consumes only the matching request, including two jumps to the same result', () => {
    const route = useShellRoute.getState();
    const jump = () => { openProofInCanvas({ batchId: 'b', historyId: 'a' }); return useProofIntent.getState().intent!.seq; };
    const first = jump(), second = jump();
    expect(useShellRoute.getState().page).toBe('canvas');
    expect(consumeProofIntent(first)).toBe(false);
    expect(consumeProofIntent(second)).toBe(true);
    expect(consumeProofIntent(second)).toBe(false);
    expect(useProofIntent.getState().intent).toBeNull();
    useShellRoute.setState(route);
  });
});
