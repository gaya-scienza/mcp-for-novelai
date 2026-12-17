import { afterEach, describe, expect, it, vi } from 'vitest';
// SSR reads a zustand store's initial state; select from the live state instead (as the other SSR tests do).
vi.mock('../store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store')>();
  const store = actual.useAppStore;
  const select = (selector: (state: ReturnType<typeof store.getState>) => unknown) => selector(store.getState());
  return { ...actual, useAppStore: Object.assign(select, store) };
});

import { renderToStaticMarkup } from 'react-dom/server';
import { assetQueryClient, assetQueryKey } from '../asset-library/query';
import type { AssetItem } from '../asset-library/types';
import { useAppStore } from '../store';
import { uiText } from '../ui/i18n';
import { createCaptureFixture } from './capture-fixture';
import { Sidebar } from './Sidebar';
import { LibraryPage } from './LibraryPage';
import { consumeLibraryIntent, openInLibrary, useLibraryIntent } from './intent';
import { useShellRoute } from '../shell/route';
import { VirtualGrid } from './VirtualGrid';
import type { LayoutSection } from './grid-layout';
import { SelectionBar } from './SelectionBar';
import { ImpactList, impactLines } from './dialogs';
import { TrashView } from './TrashView';
import { batchIndex, dayGroups, imageAspect, itemKey, membershipIndex, type BatchIndex, type MembershipIndex } from './model';
import { summarizeDeleteReceipt } from './impacts';

afterEach(() => assetQueryClient.clear());
const now = new Date();
const setLanguage = (language: 'zh-CN' | 'en-US') => useAppStore.setState({ settings: { ...(useAppStore.getState().settings ?? {}), language } as never });
const list = async (api: ReturnType<typeof createCaptureFixture>['api'], args: Record<string, unknown>) => (await api.assetLibrary({ action: 'list', limit: 100, ...args })).items as AssetItem[];
/** The virtual grid as the page renders it, laid out for a 1200×4000 view (server rendering has no window to measure). */
function grid(api: ReturnType<typeof createCaptureFixture>['api'], options: { images?: AssetItem[]; cards?: AssetItem[]; selected?: Set<string>; selecting?: boolean; memberships?: MembershipIndex; batches?: BatchIndex; tray?: boolean; lang?: 'zh' | 'en' }) {
  const images = options.images ?? [], cards = options.cards ?? [];
  const sections: LayoutSection[] = [];
  if (images.length) sections.push({ type: 'days', headings: true, groups: dayGroups(images, options.lang ?? 'zh', now).map(group => ({ key: group.key, label: group.label, count: group.items.length, items: group.items.map(item => ({ key: itemKey(item), aspect: imageAspect(item) })) })) });
  if (cards.length) sections.push({ type: 'cards', items: cards.map(item => ({ key: itemKey(item), estimate: () => 180 })) });
  return renderToStaticMarkup(<VirtualGrid api={api} scrollRef={{ current: null }} sections={sections} items={[...images, ...cards]} rowHeight={212} listKey="test" initialSize={{ width: 1200, height: 4000 }}
    selected={options.selected ?? new Set()} selecting={options.selecting ?? false} activeKey={null} memberships={options.memberships ?? new Map()} batches={options.batches ?? new Map()}
    onOpen={() => undefined} onSelect={() => undefined} collectEntries={() => []} onAddToTray={options.tray ? () => undefined : undefined} />);
}

describe('library views on the sample data (SSR)', () => {
  it('starts in All works without a directory, and keeps material categories and trash on their own page', () => {
    setLanguage('zh-CN');
    const { api } = createCaptureFixture('zh', now);
    const gallery = renderToStaticMarkup(<LibraryPage api={api} active monitor={null} />);
    for (const text of ['全部作品', 'gallery-title', '搜索作品', 'gallery-filters', 'library-view']) expect(gallery).toContain(text);
    expect(gallery).not.toContain('lib-side');
    expect(gallery).toContain('gallery-directory');
    expect(gallery).toContain('aria-expanded="false"');
    expect(gallery).toContain('Ctrl+K');
    const materials = renderToStaticMarkup(<LibraryPage materials api={api} active monitor={null} />);
    for (const text of ['参考图', '标签', '组合', '心得', '预设', '画师收藏', '收藏夹', '最近删除', '搜索素材', 'aria-current="page"', 'reference-add']) expect(materials).toContain(text);
    expect(materials).not.toMatch(/全部作品|gallery-title|gallery-filters/);
  });

  it('folds work-only folders under a real gallery count and keeps a visible management entry in either directory', () => {
    setLanguage('zh-CN');
    const props = {
      counts: { references: 334, tags: 515, presets: 5, artists: 9, combos: 8, notes: 5, trash: 3, history: 0 },
      workCounts: { farm: 29, armor: 2 }, collections: [{ id: 'farm', name: '牧场' }, { id: 'armor', name: 'iron-warriors-mk3-hazard-front-02' }],
      onView() {}, onNewCollection() {}, collectionMenu: () => [],
    };
    const materials = renderToStaticMarkup(<Sidebar {...props} view={{ type: 'category', category: 'references' }} memberCounts={{ farm: 0, armor: 3 }} />);
    expect(materials).toContain('<details');
    expect(materials.split('<details')[0]).not.toContain('牧场');
    expect(materials.split('<details')[1]).toContain('作品 29');
    expect(materials).toContain('lib-middle-name');
    expect(materials).toContain('front-02</bdi>');
    const gallery = renderToStaticMarkup(<Sidebar {...props} view={{ type: 'category', category: 'history' }} memberCounts={props.workCounts}
      gallery={{ projects: [{ id: 'p', name: '项目 A' }], projectMenu: () => [], onNewProject() {}, inert: false }} />);
    expect(gallery).not.toContain('<details');
    for (const label of ['全部作品', '最近删除', '新建项目', '新建收藏夹', '管理「项目 A」', '管理「牧场」', '>29<']) expect(gallery).toContain(label);
  });

  it('only the target space may consume a jump; a stale or repeated jump cannot steal the next one', () => {
    openInLibrary({ view: { type: 'trash' } });
    expect(useShellRoute.getState().page).toBe('materials');
    const stale = useLibraryIntent.getState().intent!;
    openInLibrary({ open: { kind: 'style_preset', id: 'p' }, query: 'test' });
    const materials = useLibraryIntent.getState().intent!;
    expect(materials).toMatchObject({ view: { type: 'category', category: 'presets' }, query: 'test' });
    expect(consumeLibraryIntent(stale, true)).toBe(false);
    expect(consumeLibraryIntent(materials, false)).toBe(false);
    expect(consumeLibraryIntent(materials, true)).toBe(true);
    expect(consumeLibraryIntent(materials, true)).toBe(false);
    for (let i = 0; i < 2; i++) {
      openInLibrary({ open: { kind: 'history', id: 'h' } });
      expect(useShellRoute.getState().page).toBe('library');
      expect(consumeLibraryIntent(useLibraryIntent.getState().intent!, false)).toBe(true);
    }
  });

  it('the image grid keeps provenance in the title, never dots; selection shows a checkbox, not a book corner', async () => {
    setLanguage('en-US');
    const fixture = createCaptureFixture('en', now);
    const items = await list(fixture.api, { kinds: ['history'] });
    const members = await list(fixture.api, { collectionId: 'user:c2', kinds: ['history'] });
    const html = grid(fixture.api, { images: items, lang: 'en', selected: new Set([`history:${items[0].id}`]), selecting: true, memberships: membershipIndex([{ collectionId: 'user:c2', items: members }]), batches: batchIndex(fixture.batches) });
    expect(html).toContain('Today');
    expect(html).not.toContain('lib-tile-src');
    expect(html).not.toContain('ui-kado');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('From Claude Code');
    expect(html).toContain('lib-tile-fav');
    expect(html).toContain('is-sel');
    expect(html.match(/data-testid="tile-/g)?.length).toBeGreaterThan(30);
  });

  it('cards show tags with use and post count, presets with their kind; tags and combos offer the tray', async () => {
    setLanguage('zh-CN');
    const fixture = createCaptureFixture('zh', now);
    const tags = await list(fixture.api, { kinds: ['tag'] });
    const html = grid(fixture.api, { cards: tags, tray: true });
    expect(html).toContain('smile');
    expect(html).toContain('1,640,122 帖');
    expect(html).toContain('全图');
    expect(html).toContain(uiText('zh', 'tile.addToTray'));
    const presets = await list(fixture.api, { kinds: ['style_preset', 'positive_preset', 'prompt_chunk', 'reference_preset'] });
    const presetHtml = grid(fixture.api, { cards: presets });
    for (const text of ['Style', '正文', '片段', '参考', '氛围参考']) expect(presetHtml).toContain(text);
    expect(presetHtml).not.toContain(uiText('zh', 'tile.addToTray'));
  });

  it('the selection bar and the delete confirmation read the host preview (sizes, shared files, collections, recipes, covers)', async () => {
    setLanguage('zh-CN');
    const fixture = createCaptureFixture('zh', now);
    const bar = renderToStaticMarkup(<SelectionBar count={6} allSelected={false} onAll={() => undefined} collectEntries={[]} projectEntries={[]} onExport={() => undefined} archived={false} onArchive={() => undefined} onDelete={() => undefined} onDone={() => undefined} />);
    for (const text of ['已选 6 项', '全选', '加入收藏夹', '移到项目', '导出', '归档', '删除', '完成']) expect(bar).toContain(text);
    const items = await list(fixture.api, { kinds: ['history'] });
    const selected = items.filter(item => ['h1', 'h2', 'h3', 'h5', 'h6', 'h7'].includes(item.id));
    const receipt = await fixture.api.assetLibrary({ action: 'mutate', command: 'delete', preview: true, items: selected.map(item => ({ kind: item.kind, id: item.id, expectedRevision: item.revision })) });
    const t = (key: Parameters<typeof uiText>[1], params?: Record<string, string | number>) => uiText('zh', key, params);
    const lines = impactLines(summarizeDeleteReceipt(receipt), t, 'zh', 'items').map(line => line.text);
    expect(lines[0]).toMatch(/^移走 5 个文件（共 1\d\.\d MB）$/);
    expect(lines).toContain('1 个文件也被其它条目使用，会留在原处');
    expect(lines).toContain('从收藏夹「夏日企划」「封面候选」中移除');
    expect(lines).toContain('2 份配方用它们当源图，之后入队会提示「来源不存在」');
    expect(lines).toContain('标签「cafe interior」的封面会被清空');
    const html = renderToStaticMarkup(<ImpactList title={t('del.impact')} lines={impactLines(summarizeDeleteReceipt(receipt), t, 'zh', 'items')} />);
    expect(html).toContain('is-warn');
    const archived = impactLines(summarizeDeleteReceipt(await fixture.api.assetLibrary({ action: 'mutate', command: 'delete-archived', preview: true })), t, 'zh', 'archived').map(line => line.text);
    expect(archived[0]).toBe('历史成图 7 · 标签 3 · Style 预设 2');
  });

  it('Recently deleted lists who deleted, when, days left (warning at 7 or fewer) and the impact', async () => {
    setLanguage('en-US');
    const fixture = createCaptureFixture('en', now);
    const page = await fixture.api.assetLibrary({ action: 'recently-deleted', offset: 0, limit: 100 });
    assetQueryClient.setQueryData(assetQueryKey(fixture.api, 'ui-trash'), { pages: [page], pageParams: [0] });
    const html = renderToStaticMarkup(<TrashView api={fixture.api} now={now.getTime()} />);
    for (const text of ['Recently deleted', 'You · ', 'Claude Code · ', 'Pi · ', '30 days left', '2 days left', 'Left 2 collections', 'Source of 1 recipe', '17 members (items kept)', 'Restore', 'Delete forever', 'Empty Recently deleted…']) expect(html).toContain(text);
    expect(html).toContain('lib-left is-warn');
    expect(html).not.toContain('ui-progress');
    expect(html).toContain('lib-toolbar lib-trash-head');
    expect(html).toContain('lib-trash-ico"><span class="lib-thumb');
    expect(html).toMatch(/8 items · \d+\.\d MB/);
  });
});
