import { afterEach, describe, expect, it, vi } from 'vitest';
// SSR reads a zustand store's initial state; select from the live state instead (as the other SSR tests do).
vi.mock('../store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store')>();
  const store = actual.useAppStore;
  const select = (selector: (state: ReturnType<typeof store.getState>) => unknown) => selector(store.getState());
  return { ...actual, useAppStore: Object.assign(select, store) };
});
// The tray's toasts are read from the calls (their undo is run by hand).
vi.mock('../ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ui')>();
  return { ...actual, showToast: vi.fn(() => 'toast') };
});

import { renderToStaticMarkup } from 'react-dom/server';
import { assetQueryClient } from '../asset-library/query';
import type { AssetDetail, AssetItem } from '../asset-library/types';
import { useAppStore } from '../store';
import { showToast } from '../ui';
import { uiText } from '../ui/i18n';
import type { MaterialComponent } from '../workspace/material-library-types';
import { Card } from './CardGrid';
import { ComboTray, clearTray, type TrayUpdate } from './ComboTray';
import { MaterialDetail } from './MaterialDetail';
import { cardExcerpt, comboPrompt, hasCover } from './present';

// Wave 2 material cards, drawer and tray: compact entries without a cover, no unknown post counts, one combo text on
// the card and in the drawer, a check box (not the corner mark) for a selection, and a tray that folds and clears with
// an undo that keeps what was added since.
afterEach(() => { assetQueryClient.clear(); useAppStore.setState({ settings: null as never, charCaptions: [] }); vi.mocked(showToast).mockClear(); });
const t = (key: Parameters<typeof uiText>[1], params?: Record<string, string | number>) => uiText('zh', key, params);
const setLanguage = (language: 'zh-CN' | 'en-US') => useAppStore.setState({ settings: { language } as never });
const api = { assetLibrary: vi.fn(async () => ({})), materialLibrary: vi.fn(async () => ({})), materialSamples: vi.fn(async () => ({})) };
const item = (patch: Omit<Partial<AssetItem>, 'payload'> & Pick<AssetItem, 'kind'> & { payload?: Record<string, unknown> }): AssetItem => ({ id: 'x', revision: 1, name: 'X', archived: false, payload: {}, ...patch } as AssetItem);
const tag = (patch: Omit<Partial<AssetItem>, 'payload' | 'kind'> = {}, tagPatch: Record<string, unknown> = {}) => item({ kind: 'tag', id: 't1', name: '猫耳', payload: { tag: { text: 'cat_ears', source: 'danbooru', category: null, target: 'character', ...tagPatch } }, ...patch });
const preview = { assetId: 'a1', cacheKey: 'k1' } as AssetItem['preview'];
const card = (value: AssetItem, state: { selected?: boolean; selecting?: boolean; active?: boolean } = {}) =>
  renderToStaticMarkup(<Card api={api} item={value} index={0} t={t} selected={!!state.selected} selecting={!!state.selecting} active={!!state.active} onOpen={() => undefined} onSelect={() => undefined} onAddToTray={() => undefined} />);
const detail = (value: AssetItem): AssetDetail => ({ item: value, assets: [], links: [] });
const drawer = (value: AssetItem) => renderToStaticMarkup(<MaterialDetail api={api} detail={detail(value)} onDelete={() => undefined} editing={false} onEditing={() => undefined} onAddToTray={() => undefined} />);
const textOf = (html: string) => html.replace(/<[^>]+>/g, '');
const member = (text: string, weight = 1, patch: Partial<MaterialComponent> = {}): MaterialComponent => ({ text, weight, source: 'english', category: null, target: 'base', ...patch });

describe('the combo text, read the same on the card and in the drawer', () => {
  it('writes weight 1 as the text, other weights as weight::text:: without a stray space, and never throws', () => {
    expect(comboPrompt([member('smile'), member('night', 1.2), member('rain', 0.85), member('kaze', 1, { source: 'danbooru', category: 'artist' })])).toBe('smile, 1.2::night::, 0.85::rain::, artist:kaze');
    // A colon of the text would run into the ::, so only there a space keeps them apart.
    expect(comboPrompt([member(':d', 1.1), member('ratio 16:', 2)])).toBe('1.1:: :d::, 2::ratio 16: ::');
    expect(comboPrompt([member('wide', 1.23456)])).toBe('1.235::wide::');
    expect(comboPrompt([member('bad', 11), member('', 2)])).toBe('11::bad::');
    expect(comboPrompt(undefined)).toBe('');
    const combo = item({ kind: 'combo', payload: { components: [member('smile'), member('night', 1.2)] } });
    expect(cardExcerpt(combo, t).text).toBe(comboPrompt(combo.payload.components));
    expect(textOf(drawer(combo))).toContain('smile, 1.2::night::');
    expect(drawer(combo)).toContain('ui-prompt-readout');
  });
});

describe('a tag or artist pick without a cover image', () => {
  it('is a compact entry on the card: no grey cover frame, its use, its text, and no unknown post count', () => {
    const html = card(tag());
    expect(hasCover(tag())).toBe(false);
    expect(html).not.toContain('lib-card-cv');
    expect(html).toContain('is-entry');
    for (const part of ['猫耳', '角色', 'cat_ears']) expect(textOf(html), part).toContain(part);
    expect(html).not.toContain(t('tag.postsUnknown'));
    expect(cardExcerpt(tag(), t).meta).toBe('');
    expect(cardExcerpt(tag({}, { evidence: { postCount: 1234 } }), t).meta).toBe(t('tag.posts', { n: 1234 }));
    // With a real preview it has its cover.
    expect(card(tag({ preview }))).toContain('lib-card-cv');
    expect(card(item({ kind: 'artist_favorite', payload: { prompt: 'artist:kaze', artists: [{ name: 'artist:kaze', weight: 1 }] } }))).not.toContain('lib-card-cv');
  });
  it('has no empty cover box in the drawer, and the Danbooru facts leave an unknown post count out', () => {
    setLanguage('zh-CN');
    const unknown = drawer(tag({}, { evidence: { resolution: 'canonical', postCount: null, deprecated: false, canonicalName: 'cat_ears' } }));
    expect(unknown).not.toContain('lib-dr-cover');
    expect(unknown).not.toContain(t('tag.postsUnknown'));
    expect(textOf(unknown)).toContain(t('tag.facts.active'));
    expect(textOf(drawer(tag({}, { evidence: { resolution: 'canonical', postCount: 42, deprecated: false, canonicalName: 'cat_ears' } })))).toContain(t('tag.facts.posts', { n: 42 }));
    expect(drawer(item({ kind: 'artist_favorite', payload: { prompt: 'artist:kaze', artists: [{ name: 'artist:kaze', weight: 1 }] } }))).not.toContain('lib-dr-cover');
    expect(drawer(tag({ preview }))).toContain('lib-dr-cover');
  });
});

describe('text cards: selection and the note in the drawer', () => {
  it('a selected card shows its check box, not the corner mark; the open card has the corner mark', () => {
    const note = item({ kind: 'note', id: 'n1', name: '光影', payload: { notes: '逆光时先压暗背景。' } });
    const selected = card(note, { selected: true, selecting: true });
    expect(selected).toContain('is-sel'); expect(selected).toContain('aria-checked="true"');
    expect(selected).not.toContain('ui-kado');
    expect(card(note, { active: true })).toContain('ui-kado');
    // A text card's check box is the plain one (the overlay one is for pictures).
    expect(selected).toContain('ui-check--plain');
  });
  it('reads a note as prose and a preset or combo as a PromptReadout', () => {
    setLanguage('zh-CN');
    const note = drawer(item({ kind: 'note', payload: { notes: '逆光时先压暗背景。', group: '光影' } }));
    expect(note).toContain('lib-notes is-note');
    // The note comes before its group.
    expect(note.indexOf('lib-notes')).toBeLessThan(note.indexOf('光影'));
    expect(drawer(item({ kind: 'positive_preset', payload: { prompt: 'masterpiece, 1.2::soft light::' } }))).toContain('ui-prompt-readout');
  });
});

describe('the combo tray', () => {
  it('folds from its corner button and keeps 清空 as its own button', () => {
    setLanguage('zh-CN');
    const html = renderToStaticMarkup(<ComboTray api={api} members={[member('smile'), member('night', 1.2)]} onChange={() => undefined} onApplied={() => undefined} />);
    expect(html).toMatch(/aria-label="收起组合台"[^>]*aria-expanded="true"|aria-expanded="true"[^>]*aria-label="收起组合台"/);
    expect(html).toContain('data-testid="combo-tray-clear"');
    expect(html).not.toContain('lib-tray-close');
    setLanguage('en-US');
    const en = renderToStaticMarkup(<ComboTray api={api} members={[member('smile')]} onChange={() => undefined} onApplied={() => undefined} />);
    expect(en).toContain('Collapse the tray');
    expect(en.match(/[\u3400-\u9fff]/)).toBeNull();
  });
  it('clears with one undo that puts the members back in front of what was added since, and only once', () => {
    let tray: MaterialComponent[] = [member('smile'), member('night', 1.2)];
    const onChange = (next: TrayUpdate) => { tray = typeof next === 'function' ? next(tray) : next; };
    clearTray(tray, onChange, t);
    expect(tray).toEqual([]);
    const toast = vi.mocked(showToast).mock.calls[0][0];
    expect(toast.message).toBe(t('tray.cleared', { n: 2 }));
    expect(toast.action?.label).toBe(t('cv.draft.undo'));
    // Added after the clear: kept by the undo.
    tray = [...tray, member('rain')];
    toast.action!.onClick();
    expect(tray.map(value => value.text)).toEqual(['smile', 'night', 'rain']);
    toast.action!.onClick();
    expect(tray.map(value => value.text)).toEqual(['smile', 'night', 'rain']);
    // An empty tray: nothing to clear, no toast.
    vi.mocked(showToast).mockClear();
    clearTray([], onChange, t);
    expect(showToast).not.toHaveBeenCalled();
  });
});
