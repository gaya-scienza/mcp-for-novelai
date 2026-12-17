import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// SSR reads a zustand store's initial state; select from the live state instead (as the other SSR tests do).
vi.mock('../store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store')>();
  const store = actual.useAppStore;
  const select = (selector: (state: ReturnType<typeof store.getState>) => unknown) => selector(store.getState());
  return { ...actual, useAppStore: Object.assign(select, store) };
});
// The UI kit's portal renders nothing on the server; render dialogs in place so their markup can be read.
vi.mock('../ui/Portal', () => ({ UiPortal: ({ children }: { children: unknown }) => children, uiPortalRoot: () => null }));

import { renderToStaticMarkup } from 'react-dom/server';
import { assetQueryClient, assetQueryKey } from '../asset-library/query';
import type { AssetDetail, AssetItem } from '../asset-library/types';
import { addInputReference, addLibraryImageReference, inputImageRequest, restoreInputSnapshot } from '../asset-library/reference-input';
import { useAppStore } from '../store';
import type { InputSnapshot } from '../types';
import { uiText } from '../ui/i18n';
import { collectPromptReview } from '../workspace/prompt-review';
import { inputOriginsOf } from '../workspace/input-origins';
import { pickCreativeState } from '../workspace/state';
import { imagePickerRequest } from '../canvas/LibraryPicker';
import { AddReferenceDialog, acceptReferenceFiles, createReference, referenceImageArg } from './AddReference';
import { ImageDetail } from './ImageDetail';
import { croppedSize, originLabel, referenceSlotLabel, sourceSlotLabel } from './input-labels';
import { mergeUses, ReferenceDetail, referenceUpdate, referenceUsesOptions, REFERENCE_USES_PAGE } from './ReferenceDetail';
import { referenceParamsOf, referenceParamsPatch, referenceSummary, snapshotPreciseType, withReferenceKind } from './reference-params';
import { draftOf, referenceDrafts } from './reference-draft';
import { ReferenceParamsFields } from './ReferenceParamsFields';

const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const setLanguage = (language: 'zh-CN' | 'en-US') => useAppStore.setState({ settings: { ...(useAppStore.getState().settings ?? {}), language } as never });
const tz = (key: Parameters<typeof uiText>[1], params?: Record<string, string | number>) => uiText('zh', key, params);
const te = (key: Parameters<typeof uiText>[1], params?: Record<string, string | number>) => uiText('en', key, params);

const outfit: AssetItem = { kind: 'reference_preset', id: 'mk3', revision: 3, name: 'MK III 钢铁勇士', archived: false, createdAt: '2026-11-20T09:00:00.000Z', updatedAt: '2026-11-20T09:00:00.000Z',
  payload: { id: 'mk3', name: 'MK III 钢铁勇士', group: '钢铁勇士', kind: 'precise', preciseType: 'costume', strength: 1.8, fidelity: 1, infoExtracted: 1, width: 832, height: 1216, filePath: '/refs/mk3.png', fileUrl: 'served://mk3', notes: '整套盔甲' },
  preview: { assetId: 'ref-asset', cacheKey: 'mk3:3', width: 832, height: 1216 } } as AssetItem;
const history = (snapshot?: InputSnapshot): AssetItem => ({ kind: 'history', id: 'h1', revision: 2, name: 'h1', archived: false, createdAt: '2026-11-21T09:00:00.000Z', updatedAt: '2026-11-21T09:00:00.000Z',
  payload: { id: 'h1', width: 832, height: 1216, model: 'nai-diffusion-5-full', params: { positivePrompt: 'knight' }, ...(snapshot ? { inputSnapshot: snapshot } : {}) } } as AssetItem);
const fact = { mimeType: 'image/png' as const, byteLength: 1024, sha256: 'a'.repeat(64) };
const snapshot: InputSnapshot = {
  version: 1, mode: 'i2i', settings: { mode: 'i2i', strength: 0.32, extraNoiseSeed: 0 },
  source: { ...fact, sha256: 'b'.repeat(64), width: 832, height: 1216, origin: { kind: 'file', name: 'crop.png' } },
  references: [
    { ...fact, width: 1000, height: 1400, request: { ...fact, width: 832, height: 1216 }, kind: 'precise', type: 'outfit', strength: 1.8, origin: { kind: 'reference_preset', id: 'mk3', revision: 3, name: 'MK III 钢铁勇士', group: '钢铁勇士' } },
    { ...fact, sha256: 'c'.repeat(64), width: 512, height: 512, kind: 'vibe', strength: 1, infoExtracted: 0.7, origin: { kind: 'canvas' } },
  ],
};

function api(overrides: Record<string, (args: Record<string, any>) => unknown> = {}) {
  const calls: Array<Record<string, any>> = [];
  return { calls, assetLibrary: vi.fn(async (args: Record<string, any>) => { calls.push(args); const handler = overrides[args.action]; if (handler) return handler(args); return {}; }) };
}

beforeEach(() => { useAppStore.setState({ ...useAppStore.getInitialState(), settings: { language: 'zh-CN' } as never }, true); });
afterEach(() => { vi.unstubAllGlobals(); assetQueryClient.clear(); });

describe('参考图 values: V5 Precise kinds with the outfit switch, strength 0–5', () => {
  it('reads, switches mode, writes the host patch and says it in one line', () => {
    expect(referenceParamsOf(outfit.payload)).toEqual({ kind: 'precise', preciseType: 'costume', strength: 1.8, fidelity: 1, infoExtracted: 1 });
    expect(referenceParamsOf({ kind: 'precise', preciseType: 'character', strength: 9 }).strength).toBe(5);
    expect(referenceParamsOf({ kind: 'vibe', strength: 3 }).strength).toBe(1);
    expect(withReferenceKind(referenceParamsOf(outfit.payload), 'vibe').strength).toBe(1);
    expect(referenceParamsPatch({ kind: 'precise', preciseType: 'character_mainoutfit', strength: 1.8000000000000003, fidelity: 1, infoExtracted: 1 }))
      .toEqual({ referenceKind: 'precise', preciseType: 'character_mainoutfit', strength: 1.8, fidelity: 1, infoExtracted: 1 });
    expect(referenceSummary(outfit.payload, tz)).toBe('精准参考 · 服装 · 强度 1.8 · 保真 1');
    expect(referenceSummary({ kind: 'precise', preciseType: 'character_mainoutfit', strength: 2.5, fidelity: 0.9 }, te)).toBe('Precise reference · Character · same outfit · strength 2.5 · fidelity 0.9');
    expect(referenceSummary({ kind: 'vibe', strength: 0.6, infoExtracted: 1 }, tz)).toBe('氛围参考 · 强度 0.6 · 信息 1');
  });
  it('maps a recorded slot type back to the canvas type', () => {
    expect(snapshotPreciseType({ type: 'outfit' })).toBe('costume');
    expect(snapshotPreciseType({ type: 'style' })).toBe('style');
    expect(snapshotPreciseType({ type: 'character', sameOutfit: true })).toBe('character_mainoutfit');
    expect(snapshotPreciseType({ type: 'character' })).toBe('character');
    expect(snapshotPreciseType({ type: 'character_style', sameOutfit: false })).toBe('character&style_anyoutfit');
    expect(snapshotPreciseType({ type: 'character_style' })).toBe('character&style');
  });
  it('edits the four kinds, the same-outfit switch where it applies, strength up to 5 in steps of 0.05', () => {
    const fields = (value: Parameters<typeof ReferenceParamsFields>[0]['value']) => renderToStaticMarkup(<ReferenceParamsFields value={value} onChange={() => undefined} />);
    const precise = fields({ kind: 'precise', preciseType: 'character', strength: 1.8, fidelity: 1, infoExtracted: 1 });
    for (const part of ['服装', '角色', '画风', '角色+画风', '保持同套服装', 'role="switch"', 'max="5"', 'step="0.05"', 'value="1.8"', '保真度']) expect(precise, part).toContain(part);
    expect(fields({ kind: 'precise', preciseType: 'costume', strength: 1, fidelity: 1, infoExtracted: 1 })).not.toContain('保持同套服装');
    const vibe = fields({ kind: 'vibe', preciseType: 'character', strength: 0.6, fidelity: 1, infoExtracted: 1 });
    expect(vibe).toContain('max="1"'); expect(vibe).toContain('信息提取'); expect(vibe).not.toContain('服装');
    setLanguage('en-US');
    expect(fields({ kind: 'precise', preciseType: 'character&style', strength: 4.95, fidelity: 1, infoExtracted: 1 }).match(CJK)).toBeNull();
  });
});

describe('the 参考图 drawer', () => {
  const detail: AssetDetail = { item: outfit, assets: [{ id: 'ref-asset', role: 'original', fileUrl: 'served://mk3', filePath: '/refs/mk3.png' }], links: [] };
  it('updates only what changed, with the revision it started from', () => {
    const draft = { name: 'MK III 钢铁勇士', group: '钢铁勇士', notes: '整套盔甲', params: referenceParamsOf(outfit.payload) };
    expect(referenceUpdate(outfit, draft).patch).toEqual({});
    const edited = referenceUpdate(outfit, { ...draft, group: ' 机甲 ', params: { ...draft.params, strength: 2.35 } });
    expect(edited).toEqual({ action: 'mutate', command: 'update', items: [{ kind: 'reference_preset', id: 'mk3', expectedRevision: 3 }], patch: { group: '机甲', referenceKind: 'precise', preciseType: 'costume', strength: 2.35, fidelity: 1, infoExtracted: 1 } });
  });
  it('retains a local draft across pages, then sends exactly the committed revision and parameter values', async () => {
    const saved = { ...outfit, revision: 4, payload: { ...outfit.payload, group: 'Armor', strength: 2.35 } };
    const library = api({ mutate: () => ({ items: [saved] }) });
    const session = referenceDrafts(library), before = draftOf(outfit);
    session.change(outfit, { ...before, group: 'Armor', params: { ...before.params, strength: 2.35 } });
    const other = { ...outfit, id: 'other' };
    session.change(other, { ...before, notes: 'unrelated' });
    expect(referenceDrafts(api()).store.getState().size).toBe(0);
    const reopened = referenceDrafts(library);
    expect(reopened.store.getState().get('mk3')?.draft.params.strength).toBe(2.35);
    const sent = await reopened.save(outfit, []);
    expect(sent).toBe(saved);
    expect(library.calls).toMatchObject([
      { action: 'create-collection', namespace: 'reference', name: 'Armor' },
      { action: 'mutate', items: [{ id: 'mk3', expectedRevision: 3 }], patch: { strength: 2.35, group: 'Armor' } },
    ]);
    expect(reopened.store.getState().get('mk3')).toBeUndefined();
    expect(reopened.store.getState().get('other')?.draft.notes).toBe('unrelated');
    expect(await reopened.save(sent, [])).toBe(sent);
    expect(library.calls).toHaveLength(2);
  });
  it('does not apply a refused save or replace a draft when another revision arrives', async () => {
    const library = api({ mutate: () => { throw new Error('revision conflict'); } });
    const session = referenceDrafts(library), next = { ...outfit, revision: 5 };
    session.change(outfit, { ...draftOf(outfit), notes: 'mine' });
    session.change(next, { ...draftOf(next), notes: 'still mine' });
    const apply = vi.fn();
    await expect(session.save(next, ['钢铁勇士']).then(apply)).rejects.toThrow('revision conflict');
    expect(apply).not.toHaveBeenCalled();
    expect(library.calls[0].items[0].expectedRevision).toBe(3);
    expect(session.store.getState().get(outfit.id)).toMatchObject({ saving: false, draft: { notes: 'still mine' } });
    session.discard(outfit.id);
    expect(session.store.getState().size).toBe(0);
  });
  it('shows the image, its values in place, 加到工作台参考栏 ▾ and the images made with it', () => {
    const library = api();
    assetQueryClient.setQueryData(referenceUsesOptions(library, 'mk3').queryKey, { pages: [{ items: [history()], total: 30, hasMore: true }], pageParams: [0] });
    const html = renderToStaticMarkup(<ReferenceDetail api={library} detail={detail} onAddToCanvas={() => undefined} canvasEntries={() => []} collectEntries={[]} collected={false} onDelete={() => undefined} onOpenHistory={() => undefined} />);
    for (const part of ['src="served://mk3"', '加到工作台参考栏', '浅衬', '深衬', '棋盘', '钢铁勇士', '832×1216', '精准参考 · 服装 · 强度 1.8 · 保真 1', 'value="MK III 钢铁勇士"', 'max="5"', '整套盔甲', '用过它的成图', '30 张', 'data-testid="reference-use-h1"', '加载更多']) expect(html, part).toContain(part);
  });
  it('reads its uses a fixed page at a time (the contract allows at most 100), merging pages by id', async () => {
    const library = api({ uses: args => ({ items: [], total: 0, hasMore: false, offset: args.offset }) });
    const options = referenceUsesOptions(library, 'mk3');
    await options.queryFn({ pageParam: 48 });
    expect(library.calls.at(-1)).toEqual({ action: 'uses', kind: 'reference_preset', id: 'mk3', includeArchived: false, offset: 48, limit: REFERENCE_USES_PAGE });
    const page = (ids: string[], hasMore = true) => ({ items: ids.map(id => ({ ...history(), id })), total: 100, hasMore });
    expect(options.getNextPageParam(page(['a', 'b']), [page(['x', 'y']), page(['a', 'b'])])).toBe(4);
    expect(options.getNextPageParam(page(['a'], false), [page(['a'], false)])).toBeUndefined();
    expect(mergeUses([page(['a', 'b']), page(['b', 'c'])]).map(item => item.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('添加参考图 / 存为参考图', () => {
  it('accepts PNG, JPEG and WebP up to 20 MiB, 20 at a time', () => {
    const file = (name: string, size = 10, type = 'image/png') => ({ name, size, type }) as File;
    const result = acceptReferenceFiles([file('a.png'), file('b.gif', 10, 'image/gif'), file('c.webp', 21 * 1024 * 1024, 'image/webp')], tz);
    expect(result.accepted.map(value => value.name)).toEqual(['a.png']);
    expect(result.refused).toEqual(['b.gif 不是 PNG、JPEG 或 WebP', 'c.webp 超过 20 MiB']);
    expect(acceptReferenceFiles(Array.from({ length: 21 }, (_, index) => file(`${index}.png`)), te).refused).toEqual(['Up to 20 images at a time']);
  });
  it('sends each source as the host’s create image: inline file, history image, a recorded input', async () => {
    const file = new File([Uint8Array.from(atob(PNG), char => char.charCodeAt(0))], 'knight.png', { type: 'image/png' });
    expect(await referenceImageArg({ kind: 'files', files: [file] }, file)).toEqual({ kind: 'inline', data: PNG, originalName: 'knight.png' });
    expect(await referenceImageArg({ kind: 'history', item: history(), assetId: 'orig-1' })).toEqual({ kind: 'history', id: 'h1', revision: 2, assetId: 'orig-1' });
    expect(await referenceImageArg({ kind: 'history_input', history: history(), slot: 'reference', index: 1, sha256: 'c'.repeat(64) })).toEqual({ kind: 'history_input', id: 'h1', revision: 2, slot: 'reference', index: 1, sha256: 'c'.repeat(64) });
    expect(await referenceImageArg({ kind: 'history_input', history: history(), slot: 'source', sha256: 'b'.repeat(64) })).toEqual({ kind: 'history_input', id: 'h1', revision: 2, slot: 'source', sha256: 'b'.repeat(64) });
    const library = api({ create: () => ({ item: outfit }) });
    await createReference(library, { kind: 'history_input', id: 'h1', revision: 2, slot: 'source', sha256: 'b'.repeat(64) }, { name: ' crop ', group: '钢铁勇士', params: referenceParamsOf(outfit.payload), notes: '' });
    expect(library.calls[0]).toEqual({ action: 'create', kind: 'reference_preset', image: { kind: 'history_input', id: 'h1', revision: 2, slot: 'source', sha256: 'b'.repeat(64) },
      patch: { name: 'crop', group: '钢铁勇士', referenceKind: 'precise', preciseType: 'costume', strength: 1.8, fidelity: 1, infoExtracted: 1 } });
  });
  it('asks for a name, a group and the values; Chinese and English', () => {
    const library = api();
    const html = renderToStaticMarkup(<AddReferenceDialog api={library} source={{ kind: 'history_input', history: history(), slot: 'reference', index: 1, sha256: 'c'.repeat(64), previewUrl: 'data:image/png;base64,AAAA', name: 'crop.png' }} onClose={() => undefined} />);
    for (const part of ['存为参考图', 'value="crop"', '分组', '参考模式', 'max="5"', '备注', 'src="data:image/png;base64,AAAA"']) expect(html, part).toContain(part);
    setLanguage('en-US');
    expect(renderToStaticMarkup(<AddReferenceDialog api={library} source={{ kind: 'history', item: history(), assetId: 'a' }} onClose={() => undefined} />).match(CJK)).toBeNull();
  });
});

describe('本次参考与底图 of a history image', () => {
  it('names each input: what it was used as, where it came from, the size it was sent at', () => {
    expect(sourceSlotLabel(tz, snapshot.settings, 'i2i')).toBe('底图 · 图生图 0.32');
    expect(referenceSlotLabel(tz, snapshot.references[0])).toBe('精准参考 · 服装 · 强度 1.8');
    expect(referenceSlotLabel(tz, snapshot.references[1])).toBe('氛围参考 · 强度 1 · 信息 0.7');
    expect(originLabel(tz, snapshot.references[0].origin)).toBe('参考图：MK III 钢铁勇士（钢铁勇士）');
    expect(originLabel(tz, snapshot.source!.origin)).toBe('本地文件：crop.png');
    expect(originLabel(te, { kind: 'history', id: 'h0', revision: 1, assetId: 'x' })).toBe('History image');
    expect(croppedSize(snapshot.references[0])).toBe('832×1216');
    expect(croppedSize(snapshot.references[1])).toBe('');
  });

  const render = (item: AssetItem, library = api()) => renderToStaticMarkup(<ImageDetail api={library} detail={{ item, assets: [{ id: 'orig', role: 'original', fileUrl: 'served://h1' }], links: [] }} batches={new Map()} projects={[]} collections={[]}
    tab="prompt" onTab={() => undefined} reuseEntries={[]} collectEntries={[]} collected={false} onOpenQueue={() => undefined} onOpenItem={() => undefined} />);
  it('puts a real title or source and time above file facts, preserving Seed 0 and the read-only action', () => {
    const item = history();
    item.name = 'output.png';
    Object.assign(item.payload, { filePath: '/gallery/output.png', actualSeed: 0 });
    const html = render(item);
    expect(html).toMatch(/<strong[^>]*>手动生成 · [^<]*\d\d:\d\d<\/strong>/);
    for (const part of ['output.png', 'NAI Diffusion V5 Full', 'Seed 0', '在工作台对照', '只读打开，手稿不变', 'ui-prompt-readout']) expect(html).toContain(part);
    expect(render({ ...item, name: 'output' })).toContain('>output</strong>');
  });
  it('renders every slot with its recorded thumbnail, origin and actions; a deleted 参考图 still shows and offers 存为参考图', () => {
    const library = api(), item = history(snapshot);
    const thumb = (slot: string, index: number | null) => assetQueryClient.setQueryData(assetQueryKey(library, 'input-image', 'h1', 2, slot, index, 'thumbnail'), { mimeType: 'image/png', data: `T${slot}${index}`, width: 1, height: 1, sha256: '', byteLength: 1 });
    thumb('source', null); thumb('reference', 0); thumb('reference', 1);
    assetQueryClient.setQueryData(assetQueryKey(library, 'detail', 'reference_preset', 'mk3', undefined), { item: outfit, assets: [], links: [] });
    const html = render(item, library);
    for (const part of ['本次参考与底图', '恢复本次输入（含参考图与底图）', '底图 · 图生图 0.32', '本地文件：crop.png', '精准参考 · 服装 · 强度 1.8', '参考图：MK III 钢铁勇士（钢铁勇士）',
      '1000×1400 → 发送时为 832×1216', '氛围参考 · 强度 1 · 信息 0.7', '工作台上的图', 'src="data:image/png;base64,Tsourcenull"', 'src="data:image/png;base64,Treference0"']) expect(html, part).toContain(part);
    const row = (id: string) => html.slice(html.indexOf(`data-testid="input-slot-${id}"`)).split('</li>')[0];
    // A file source and a canvas reference can become 参考图; the existing 参考图 opens instead.
    expect(row('source')).toContain('存为参考图'); expect(row('source')).not.toContain('查看原图');
    expect(row('reference0')).toContain('查看原图'); expect(row('reference0')).not.toContain('存为参考图');
    expect(row('reference1')).toContain('存为参考图');
    for (const id of ['source', 'reference0', 'reference1']) expect(row(id)).toContain('加到工作台');
    // The 参考图 was deleted since: said so, the recorded image still shows, and it can be saved again.
    assetQueryClient.clear();
    thumb('reference', 0);
    const query = assetQueryClient.getQueryCache().build(assetQueryClient, { queryKey: assetQueryKey(library, 'detail', 'reference_preset', 'mk3', undefined) });
    query.setState({ status: 'error', error: new Error('gone'), fetchStatus: 'idle' });
    const gone = render(item, library);
    const goneRow = gone.slice(gone.indexOf('data-testid="input-slot-reference0"')).split('</li>')[0];
    for (const part of ['原参考图已删除', '存为参考图', 'src="data:image/png;base64,Treference0"']) expect(goneRow, part).toContain(part);
    expect(goneRow).not.toContain('查看原图');
  });
  it('shows nothing for an image without recorded inputs, and no Chinese in English', () => {
    expect(render(history())).not.toContain('本次参考与底图');
    expect(render(history({ version: 1, mode: 't2i', settings: { mode: 't2i' }, references: [] }))).not.toContain('本次参考与底图');
    setLanguage('en-US');
    expect(render(history(snapshot))).toContain('References and source of this image');
  });

  it('加到工作台 puts a recorded reference back with the type, strength and origin it was used with', async () => {
    useAppStore.setState({ params: { ...useAppStore.getState().params, model: 'nai-diffusion-5-full' } });
    const library = api({ 'input-image': () => ({ mimeType: 'image/png', data: PNG, width: 1000, height: 1400, sha256: 'a'.repeat(64), byteLength: 1 }) });
    expect(await addInputReference(library, history(snapshot), snapshot.references[0], 0)).toBe('precise');
    expect(library.calls[0]).toEqual(inputImageRequest(history(snapshot), 'reference', 0, 'original'));
    expect(library.calls[0]).toEqual({ action: 'input-image', kind: 'history', id: 'h1', revision: 2, slot: 'reference', index: 0, variant: 'original' });
    const [added] = useAppStore.getState().preciseReferences;
    expect(added).toMatchObject({ type: 'costume', strength: 1.8, fidelity: 1, base64: PNG, srcWidth: 1000, srcHeight: 1400, origin: snapshot.references[0].origin });
  });
  it('恢复本次输入 replaces the canvas references (a Txt2Img image has no source to stage)', async () => {
    useAppStore.setState({ params: { ...useAppStore.getState().params, model: 'nai-diffusion-4-5-full' }, vibeImages: [{ id: 'old', base64: PNG, previewUrl: '', strength: 1, infoExtracted: 1 }] });
    const library = api({ 'input-image': () => ({ mimeType: 'image/png', data: PNG, width: 512, height: 512, sha256: '', byteLength: 1 }) });
    const t2i: InputSnapshot = { version: 1, mode: 't2i', settings: { mode: 't2i' }, references: snapshot.references };
    expect(await restoreInputSnapshot(library, history(t2i), t2i)).toEqual({ references: 2, source: false });
    const state = useAppStore.getState();
    expect(state.vibeImages.map(value => [value.strength, value.infoExtracted, value.origin])).toEqual([[1, 0.7, { kind: 'canvas' }]]);
    expect(state.preciseReferences.map(value => [value.type, value.strength, value.origin?.kind])).toEqual([['costume', 1.8, 'reference_preset']]);
  });
});

describe('参考图 and history images on the canvas keep their origin', () => {
  it('adds a 参考图 with its own values, or as the other mode, never touching the prompt', async () => {
    useAppStore.setState({ params: { ...useAppStore.getState().params, model: 'nai-diffusion-4-5-full', positivePrompt: 'keep me' } });
    vi.stubGlobal('window', { naiDesktop: { readReferencePreset: vi.fn(async () => ({ ok: true, base64: PNG, preset: { filePath: '/refs/mk3.png', fileUrl: 'served://mk3', width: 832, height: 1216 } })) } });
    expect(await addLibraryImageReference(api(), outfit)).toBe('precise');
    expect(await addLibraryImageReference(api(), outfit, 'vibe')).toBe('vibe');
    const state = useAppStore.getState(), origin = { kind: 'reference_preset', id: 'mk3', revision: 3, name: 'MK III 钢铁勇士', group: '钢铁勇士' };
    expect(state.preciseReferences[0]).toMatchObject({ type: 'costume', strength: 1.8, origin });
    expect(state.vibeImages[0]).toMatchObject({ strength: 1, infoExtracted: 1, origin });
    expect(state.params.positivePrompt).toBe('keep me');
  });
  it('sends origins beside the request, index for index, and never inside the authored review input', async () => {
    const origin = { kind: 'reference_preset' as const, id: 'mk3', revision: 3, name: 'MK', group: 'G' };
    expect(inputOriginsOf({ vibeImages: [{}], preciseReferences: [{ origin }, {}] }, { origin: { kind: 'file', name: 'a.png' } }))
      .toEqual({ source: { kind: 'file', name: 'a.png' }, preciseReferences: [origin, null] });
    expect(inputOriginsOf({ vibeImages: [{}], preciseReferences: [] }, null)).toBeUndefined();
    expect(inputOriginsOf({ preciseReferences: [{ origin }] }, null, false)).toBeUndefined();
    useAppStore.setState({ preciseReferences: [{ id: 'p', base64: PNG, previewUrl: '', type: 'costume', strength: 1.8, fidelity: 1, origin }], vibeImages: [] });
    const review = await collectPromptReview(pickCreativeState(useAppStore.getState()), 't2i', async () => ({ mimeType: 'image/png', data: PNG }));
    expect(review.inputOrigins).toEqual({ preciseReferences: [origin] });
    expect(JSON.stringify(review.authored)).not.toContain('reference_preset');
  });
  it('the canvas picker lists 参考图 of one group or history images', () => {
    expect(imagePickerRequest('references', ' mk ', '钢铁勇士')).toEqual({ action: 'ui-list', kinds: ['reference_preset'], query: 'mk', archived: 'exclude', sortBy: 'createdAt', sortDirection: 'desc', group: '钢铁勇士' });
    expect(imagePickerRequest('references', '', null)).not.toHaveProperty('group');
    expect(imagePickerRequest('history', '', '钢铁勇士')).toMatchObject({ kinds: ['history'] });
  });
});
