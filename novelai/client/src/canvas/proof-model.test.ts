import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssetDetail, AssetItem } from '../asset-library/types';
import { batch, item } from '../queue/test-batch';
import { useShellRoute } from '../shell/route';
import { useAppStore } from '../store';
import { consumeProofIntent, openProofInCanvas, useProofIntent } from './proof-intent';
import { adjacentProof, advanceProofFeed, arrangeProofs, machineName, pinProof, proofTurn, proofOriginal, proofResults, proofRows, RECENT, selectProof, withAnchors, type FixedImage, type ProofRow } from './proof-model';
import { draftRecipe, historyRecipe, recipeDiff, recipeSummary } from './proof-recipe';
import type { GenerateParams, HistoryItem } from '../types';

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

const day = (n: number) => `2026-03-${String(n).padStart(2, '0')}T09:00:00Z`;
const slot = (id: string, n: number): ProofRow => ({ id, agent: false, createdAt: day(n), width: 832, height: 1216 });

describe('paging and anchors on a held shelf', () => {
  it('does not strand the reader on an anchor when the first list page arrives after its original', () => {
    const old = slot('old', 1);
    const first = arrangeProofs(null, [old], true);
    const held = arrangeProofs(first, [slot('a', 20), slot('b', 19), old], true, new Set(['old']));
    expect(held.order).toEqual(['a', 'b', 'old']);
    expect(held.pendingNew.size).toBe(0);
    expect(adjacentProof(held.order, 'old', -1)).toBe('b');
  });

  it('extends the tail with the next page instead of holding it back as new, while real arrivals still wait', () => {
    const first = arrangeProofs(null, [slot('d', 20), slot('c', 19)], false);
    // The reader scrolled to the end (held). The next page arrives together with a new proof at the head.
    const fresh = [slot('new', 28), slot('d', 20), slot('c', 19), slot('b', 12), slot('a', 11)];
    const paged = arrangeProofs(first, fresh, true);
    expect(paged.order).toEqual(['d', 'c', 'b', 'a']);
    expect([...paged.pendingNew]).toEqual(['new']);
    // A tie with the frozen tail belongs to the page, not the head.
    expect(arrangeProofs(first, [...fresh.slice(1, 3), slot('tie', 19)], true).order).toEqual(['d', 'c', 'tie']);
    // A pending arrival stays pending, even once the reader lets go; only the explicit merge (a fresh arrangement) takes it.
    expect([...arrangeProofs(paged, fresh, true).pendingNew]).toEqual(['new']);
    expect(arrangeProofs(paged, fresh, false).order).toEqual(['d', 'c', 'b', 'a']);
    expect(arrangeProofs(null, fresh, true).order).toEqual(['new', 'd', 'c', 'b', 'a']);
  });

  it('places a long page iteratively, without moving a frozen slot', () => {
    const first = arrangeProofs(null, [slot('head', 28)], false);
    const page = Array.from({ length: 5000 }, (_, index) => ({ ...slot(`p${index}`, 1), createdAt: `2026-01-01T00:00:${String(index).padStart(5, '0')}` })).reverse();
    const order = arrangeProofs(first, [slot('head', 28), ...page], true).order;
    expect(order[0]).toBe('head');
    expect(order).toHaveLength(5001);
    expect(order.at(-1)).toBe('p0');
  });

  it('gives a print opened from outside the page a slot at its time, so the arrows return to it', () => {
    const rows = [slot('d', 20), slot('c', 19), slot('b', 12)];
    expect(withAnchors(rows, [slot('mid', 15)]).map(row => row.id)).toEqual(['d', 'c', 'mid', 'b']);
    expect(withAnchors(rows, [slot('old', 1), { ...slot('unknown', 0), createdAt: '' }]).map(row => row.id)).toEqual(['d', 'c', 'b', 'old', 'unknown']);
    expect(withAnchors(rows, [slot('c', 19)])).toEqual(rows);
    const held = arrangeProofs(arrangeProofs(null, rows, false), withAnchors(rows, [slot('mid', 15)]), true, new Set(['mid']));
    expect(held.order).toEqual(['d', 'c', 'mid', 'b']);
    expect(held.pendingNew.size).toBe(0);
    expect(adjacentProof(held.order, 'mid', 1)).toBe('b');
    expect(adjacentProof(held.order, 'b', -1)).toBe('mid');
  });

  it('measures the frozen tail from listed slots only, so an old anchor does not hold back the next page', () => {
    const anchors = new Set(['old']);
    const page = [slot('d', 20), slot('c', 19)];
    const held = arrangeProofs(null, withAnchors(page, [slot('old', 1)]), false, anchors);
    expect(held.order).toEqual(['d', 'c', 'old']);
    // The next page (newer than the anchor, older than the listed tail) slots in before the anchor; older rows after it.
    const next = withAnchors([...page, slot('b', 12), slot('a', 11), slot('older', 0)], [slot('old', 1)]);
    const paged = arrangeProofs(held, [slot('new', 28), ...next], true, anchors);
    expect(paged.order).toEqual(['d', 'c', 'b', 'a', 'old', 'older']);
    expect([...paged.pendingNew]).toEqual(['new']);
  });

  it('waits for the next page at the listed end, but turns at once from an anchor outside the page', () => {
    const order = ['d', 'c', 'b', 'old'];
    expect(proofTurn(order, 'b', 1, { more: true, outside: false })).toEqual({ next: 'old', load: true });
    expect(proofTurn(['d', 'c', 'b'], 'b', 1, { more: true, outside: false })).toEqual({ next: null, load: true });
    expect(proofTurn(['d', 'c', 'b'], 'b', 1, { more: false, outside: false })).toEqual({ next: 'd', load: false });
    // From an anchor past 16k unloaded prints: no page requests, and the arrows wrap instead of stalling.
    expect(proofTurn(order, 'old', 1, { more: true, outside: true })).toEqual({ next: 'd', load: false });
    expect(proofTurn(order, 'old', -1, { more: true, outside: true })).toEqual({ next: 'b', load: false });
    expect(proofTurn(order, 'd', -1, { more: true, outside: false })).toEqual({ next: 'old', load: false });
    const long = Array.from({ length: 20 }, (_, index) => `p${index}`);
    expect(proofTurn(long, 'p2', 1, { more: true, outside: false })).toEqual({ next: 'p3', load: false });
    expect(proofTurn(long, 'p14', 1, { more: true, outside: false }).load).toBe(true);
    expect(proofTurn(['a', 'b'], 'b', 1, { more: false, outside: false, skip: 'a' }).next).toBeNull();
  });

  it('recognizes only the output template as a machine name', () => {
    expect(machineName('act3_2026-12-16_01_nai-diffusion-5-full-2')).toEqual({ date: '2026-12-16' });
    expect(machineName('2026-12-16_07_nai-diffusion-4-5-curated')).toEqual({ date: '2026-12-16' });
    expect(machineName('2026-12-16_153012_03_nai-diffusion-3')).toEqual({ date: '2026-12-16' });
    expect(machineName('红围巾_2026-12-16_01_nai-diffusion-5-full')).toEqual({ date: '2026-12-16' });
    for (const name of ['Red scarf', 'act3 2026-12-16 nai-diffusion-5-full', '2026-12-16_morning', 'nai-diffusion-5-full']) expect(machineName(name)).toBeNull();
  });
});

describe('recipe comparison', () => {
  const params = { model: 'nai-diffusion-4-5-full', positivePrompt: '1girl, red scarf, snow', stylePrompt: 'watercolor', negativePrompt: 'lowres',
    width: 832, height: 1216, steps: 28, cfgScale: 5, cfgRescale: 0, sampler: 'k_euler_ancestral', noiseSchedule: 'karras', seed: 7, seedMode: 'fixed',
    ucPreset: 0, qualityPreset: 'standard', qualityToggle: true, variety: false, smea: false, transparentBackground: false } as unknown as GenerateParams;
  const saved = (over: Partial<GenerateParams>, extra: Partial<HistoryItem> = {}) => historyRecipe({ id: 'h', params: { ...params, ...over }, actualSeed: 7, model: params.model,
    characterSnapshot: { version: 1, captions: [{ prompt: 'girl', useCoords: false, x: .5, y: .5 }] }, ...extra } as HistoryItem)!;

  it('lists changed fields in reading order and names at most four', () => {
    const a = saved({});
    const b = saved({ positivePrompt: '1girl, blue scarf, snow', stylePrompt: 'ink', steps: 30 }, { actualSeed: 9, characterSnapshot: { version: 1, captions: [{ prompt: 'boy', useCoords: false, x: .5, y: .5 }] } });
    const changes = recipeDiff(a, b);
    expect(changes.map(change => change.field)).toEqual(['positive', 'style', 'characters', 'seed', 'steps']);
    expect(changes[0]).toMatchObject({ kind: 'text', before: '1girl, red scarf, snow', after: '1girl, blue scarf, snow' });
    expect(changes[3]).toMatchObject({ kind: 'seed', before: { seed: 7, seedMode: 'fixed' }, after: { seed: 9, seedMode: 'fixed' } });
    expect(recipeSummary(changes, field => field)).toBe('positive · style · characters · seed …');
    expect(recipeDiff(a, saved({}))).toEqual([]);
  });

  it('compares against the manuscript, where a random seed is a difference, and skips what an older image never recorded', () => {
    const manuscript = draftRecipe({ ...params, seedMode: 'random', width: 1024, height: 1024 }, [{ id: 'c', prompt: 'girl', negativePrompt: '', useCoords: false, x: .5, y: .5 }]);
    const fields = recipeDiff(manuscript, saved({})).map(change => change.field);
    expect(fields).toEqual(['seed', 'size']);
    const legacy = historyRecipe({ id: 'old', params: { positivePrompt: 'snow' }, actualSeed: 7, model: 'nai-diffusion-3' } as unknown as HistoryItem)!;
    expect(recipeDiff(legacy, saved({ positivePrompt: 'snow' })).map(change => change.field)).toEqual(['model']);
    expect(historyRecipe({ id: 'import' } as HistoryItem)).toBeNull();
    expect(recipeDiff(saved({ qualityToggle: false }), saved({})).map(change => change.field)).toEqual(['qualityPreset']);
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
