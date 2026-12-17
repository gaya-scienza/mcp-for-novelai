import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { assetQueryClient, assetQueryKey } from '../asset-library/query';
import { createCaptureFixture } from './capture-fixture';
import { imageAspect, itemKey, rowDate } from './model';
import { gridElements, ROW_HEIGHTS, VirtualGrid } from './VirtualGrid';
import { anchorAt, anchorTop, blocksIn, cardColumns, DAY_GAP, firstRowAt, HEADING_HEIGHT, layoutGrid, REFERENCE_FOOT, revealTop, TILE_GAP, type LayoutSection } from './grid-layout';

const tiles = (prefix: string, aspects: number[]) => aspects.map((aspect, index) => ({ key: `${prefix}${index}`, aspect }));
const days = (groups: Array<[string, number[]]>): LayoutSection => ({ type: 'days', headings: true, groups: groups.map(([key, aspects]) => ({ key, label: key, count: aspects.length, items: tiles(`${key}-`, aspects) })) });

const p = 832 / 1216, l = 1216 / 832, w = 1344 / 768;
const album = [l, p, p, 1, p, l, p, 1, p, l, w, 1, p, l, p, 1, p, w, p, 1, p, w, p, 1];
const gallery = (aspects: number[], width = 1296, height = 760, byDay = false) => layoutGrid([
  days([['today', aspects.slice(0, 4)], ['older', aspects.slice(4)]]),
], width, ROW_HEIGHTS.m, undefined, { gallery: true, height, byDay });

describe('gallery', () => {
  it('centres a sparse album as two rows, or restores the original day groups', () => {
    const five = album.slice(0, 5), layout = gallery(five);
    expect(layout.blocks).toMatchObject([{ kind: 'tiles', start: 0, end: 2 }, { kind: 'tiles', start: 2, end: 5 }]);
    expect(layout.height).toBeGreaterThan(700);
    expect(layout.keys).toEqual(['today-0', 'today-1', 'today-2', 'today-3', 'older-0']);
    expect(layout.blockOf.get('older-0')).toBe(1);
    const split = gallery(five, 1296, 760, true);
    const first = DAY_GAP + HEADING_HEIGHT, second = first + 260 + DAY_GAP;
    expect(split.blocks).toMatchObject([
      { kind: 'day', top: DAY_GAP, label: 'today', count: 4 }, { kind: 'tiles', top: first, end: 4 },
      { kind: 'day', top: second, label: 'older', count: 1 }, { kind: 'tiles', top: second + HEADING_HEIGHT, start: 4, end: 5, widths: [p * 260] },
    ]);
    expect(split.keys).toEqual(layout.keys);
    expect(split.blockOf.get('older-0')).toBe(3);
    expect(firstRowAt(split, second)?.start).toBe(4);
  });

  it('chooses the larger in-order format for three to five images and reports a day range', () => {
    for (const aspects of [[p, p, p], [l, l, l], [1, 1, 1, 1], [p, l, 1, w, w]]) {
      const layout = gallery(aspects);
      expect(layout.blocks.length).toBe(aspects.length === 3 && aspects[0] === p ? 1 : 2);
      expect(layout.blocks[0].top).toBeCloseTo(760 - layout.height);
      for (const row of layout.blocks) {
        if (row.kind !== 'tiles') throw new Error(row.kind);
        expect(row.imageHeight).toBeGreaterThan(260);
        expect(row.xs[0]).toBeGreaterThan(0);
        expect(row.xs[0]).toBeCloseTo(1296 - row.xs.at(-1)! - row.widths.at(-1)!);
        row.widths.forEach((width, i) => expect(width / row.imageHeight).toBeCloseTo(aspects[row.start + i]));
      }
    }
    const now = new Date(2026, 4, 3, 20), first = new Date(2026, 4, 3, 15).toISOString();
    expect(rowDate(first, new Date(2026, 4, 3, 8).toISOString(), 'en', now)).toBe('Today');
    expect(rowDate(first, new Date(2026, 4, 2, 21).toISOString(), 'zh', now)).toBe('今天 – 昨天');
  });

  it.each([1296, 1008])('justifies mixed ratios at %i px, with no stretching, cropping or accumulated gap error', width => {
    const layout = gallery(album, width);
    let top = 0;
    for (const row of layout.blocks) {
      if (row.kind !== 'tiles') throw new Error(row.kind);
      expect(row.top).toBeCloseTo(top);
      expect(row.height).toBeGreaterThan(230);
      expect(row.height).toBeLessThan(280);
      let left = 0;
      row.widths.forEach((w, i) => {
        expect(row.xs[i]).toBeCloseTo(left);
        expect(w / row.height).toBeCloseTo(album[row.start + i]);
        left += w + 10;
      });
      if (row.end < album.length || width === 1296) expect(left - 10).toBeCloseTo(width);
      else expect(left - 10).toBeLessThan(width); // short last row stays on the left
      top += row.height + TILE_GAP;
    }
    expect(layout.height).toBeCloseTo(top - 10);
  });

  it('centres one or two images within both viewport constraints, even at extreme ratios', () => {
    for (const aspects of [[p], [l, p], [w, w], [12], [.05, .05]]) {
      const { blocks, height } = gallery(aspects, 1008, 570);
      const [row] = blocks;
      expect(blocks).toHaveLength(1);
      if (row.kind !== 'tiles') throw new Error(row.kind);
      expect(row.height).toBeGreaterThan(aspects[0] > 4 ? 0 : 260);
      expect(row.top).toBeGreaterThan(0);
      expect(row.top).toBeCloseTo(570 - height);
      expect(row.xs[0]).toBeGreaterThan(0);
      expect(row.xs[0]).toBeCloseTo(1008 - row.xs.at(-1)! - row.widths.at(-1)!);
      row.widths.forEach((w, i) => expect(w / row.height).toBeCloseTo(aspects[i]));
    }
  });

  it('reports the first visible item, stable within the row and across the gap before the next', () => {
    const layout = gallery(album), bottom = layout.blocks[0].height;
    expect([-1, 0, bottom - 0.1, bottom, bottom + 5, bottom + 10].map(top => firstRowAt(layout, top)?.start)).toEqual([0, 0, 0, 5, 5, 5]);
    expect(firstRowAt(layout, layout.height)).toBeNull();
  });
});

describe('layout', () => {
  it('reserves a single reference foot per mixed row and tracks it through day and card boundaries', () => {
    const sections: LayoutSection[] = [days([['a', [1, 1, 1]], ['b', [1, 1, 1]]]), { type: 'cards', items: [{ key: 'c', estimate: () => 180 }] }];
    const view = (byDay: boolean, caption: boolean) => layoutGrid(sections, 800, 260, undefined, {
      height: 600, gallery: true, byDay, hasCaption: i => caption && (i === 1 || i === 2),
    });
    for (const byDay of [false, true]) {
      const before = view(byDay, false), layout = view(byDay, true);
      const [first, second] = layout.blocks.filter(row => row.kind === 'tiles');
      expect(first).toMatchObject({ imageHeight: 260, height: 260 + REFERENCE_FOOT, widths: [260, 260, 260] });
      expect(second).toMatchObject({ imageHeight: 260, height: 260 });
      expect(second.top - first.top - first.height).toBe(byDay ? DAY_GAP + HEADING_HEIGHT : TILE_GAP);
      expect(layout.height - before.height).toBe(REFERENCE_FOOT);
      const cardTop = before.blocks.at(-1)!.top;
      expect(anchorTop(layout, anchorAt(before, cardTop)!)).toBe(cardTop + REFERENCE_FOOT);
    }
  });

  it('cards: columns of at least 190 px, the lead cell first, estimates until measured', () => {
    expect(cardColumns(1000)).toBe(5); // 5·190 + 4·12 = 998, as auto-fill minmax(190px, 1fr)
    expect(cardColumns(997)).toBe(4);
    expect(cardColumns(100)).toBe(1);
    const items = Array.from({ length: 9 }, (_, index) => ({ key: `c${index}`, estimate: (width: number) => width * 0.75 + 66 }));
    const layout = layoutGrid([{ type: 'cards', items, lead: 240 }], 900, 200);
    const rows = layout.blocks.filter(block => block.kind === 'cards');
    expect(rows.map(block => block.kind === 'cards' && [block.start, block.end, block.lead, block.columns])).toEqual([[0, 3, true, 4], [3, 7, false, 4], [7, 9, false, 4]]);
    expect(rows[0].height).toBe(240);
    const index = layoutGrid([{ type: 'cards', items, index: true }], 900, 200);
    expect(index.blocks).toHaveLength(9);
    expect(index.blocks.every(block => block.kind === 'cards' && block.columns === 1)).toBe(true);
    expect(rows[1].height).toBe(Math.ceil(((900 - 36) / 4) * 0.75 + 66));
    const measured = new Map([[(rows[1] as { measureKey: string }).measureKey, 400]]);
    expect(layoutGrid([{ type: 'cards', items, lead: 240 }], 900, 200, measured).blocks[1].height).toBe(400);
  });

  it('finds the rows in a range by binary search', () => {
    const layout = layoutGrid([days([['d', Array.from({ length: 400 }, () => 1)]])], 1000, 200);
    const [from, to] = blocksIn(layout, 5000, 5800);
    expect(layout.blocks[from].top + layout.blocks[from].height).toBeGreaterThan(5000);
    expect(layout.blocks[from - 1].top + layout.blocks[from - 1].height).toBeLessThanOrEqual(5000);
    expect(layout.blocks[to - 1].top).toBeLessThan(5800);
    expect(layout.blocks[to]?.top ?? Infinity).toBeGreaterThanOrEqual(5800);
    // However long the list, a view renders the same few rows.
    expect(to - from).toBeLessThan(6);
  });
});

describe('virtual grid', () => {
  it('puts the reference caption below its picture and leaves the neighbouring gallery image uncaptioned', async () => {
    const { api } = createCaptureFixture('zh', new Date());
    const items = await Promise.all(['history', 'reference_preset'].map(async kind => (await api.assetLibrary({ action: 'list', kinds: [kind], limit: 1 })).items[0]));
    const html = renderToStaticMarkup(createElement(VirtualGrid, {
      api, scrollRef: { current: null }, items, rowHeight: 260, listKey: 'mixed', initialSize: { width: 530, height: 760 },
      sections: [{ type: 'days', headings: false, groups: [{ key: 'mixed', label: '', count: 2, items: items.map(item => ({ key: itemKey(item), aspect: 1 })) }] }],
      selected: new Set<string>(), selecting: false, activeKey: null, memberships: new Map([[itemKey(items[0]), ['saved']]]), batches: new Map(),
      onOpen: () => {}, onSelect: () => {}, collectEntries: () => [],
    }));
    expect(html.match(/class="lib-tile-picture" style="height:260px"/g)).toHaveLength(2);
    expect(html.match(/class="lib-tile-caption"/g)).toHaveLength(1);
    expect(html).toContain('is-reference');
    expect(html.replace(/<[^>]+>/g, '')).toContain(items[1].name);
    expect(html).toContain(`height:${DAY_GAP + 260 + REFERENCE_FOOT}px`);
    expect(html).toMatch(/lib-tile-fav[^>]*><button[^>]*aria-haspopup="menu"/);
  });

  it('uses the full image for a selected plate, but only a thumbnail and heading when grouped', async () => {
    const { api } = createCaptureFixture('zh', new Date());
    const detail = await api.assetLibrary({ action: 'ui-read', kind: 'history', id: 'h1' });
    const item = detail.item, key = itemKey(item);
    assetQueryClient.setQueryData(assetQueryKey(api, 'detail', item.kind, item.id, undefined), detail);
    const render = (byDay: boolean) => renderToStaticMarkup(createElement(VirtualGrid, {
      api, scrollRef: { current: null }, gallery: true, byDay, items: [item], rowHeight: ROW_HEIGHTS.m, listKey: 'plate', initialSize: { width: 1296, height: 760 },
      sections: [{ type: 'days', headings: true, groups: [{ key: 'today', label: 'Today', count: 1, items: [{ key, aspect: imageAspect(item) }] }] }],
      selected: new Set([key]), selecting: true, activeKey: null, memberships: new Map(), batches: new Map(),
      onOpen: () => {}, onSelect: () => {}, collectEntries: () => [],
    }));
    const plate = render(false), grouped = render(true);
    assetQueryClient.clear();
    expect(plate).toContain('<img ');
    expect(plate).toContain('aria-pressed="true"');
    expect(plate).not.toContain('ui-kado');
    expect(plate).toContain('lib-tile-tl');
    expect(plate).not.toContain('Today');
    expect(grouped).toContain('Today');
    expect(grouped).not.toContain('<img ');
  });

  it('one flat list of keyed elements: a tile is matched by its item key whichever rows are rendered', () => {
    const groups: Array<[string, number[]]> = [['d1', Array.from({ length: 40 }, () => 1)], ['d2', Array.from({ length: 40 }, () => 0.7)]];
    const layout = layoutGrid([days(groups), { type: 'heading', key: 'other', label: 'Other' }, { type: 'cards', items: Array.from({ length: 9 }, (_, index) => ({ key: `c${index}`, estimate: () => 200 })), lead: 240 }], 1000, 200);
    const items = layout.keys.map(key => ({ kind: key.startsWith('c') ? 'tag' : 'history', id: key, key }) as never);
    const render = {
      heading: (block: { key: string }) => createElement('h3', { key: block.key }),
      tile: (item: { key: string }) => createElement('div', { key: item.key }),
      card: (item: { key: string }) => createElement('div', { key: item.key }),
      cardRow: (block: { key: string }, children: unknown[]) => createElement('div', { key: block.key }, children as never),
    };
    const range = (from: number, to: number) => Array.from({ length: to - from }, (_, offset) => from + offset);
    const a = gridElements(layout, range(0, 6), items, render as never), b = gridElements(layout, range(3, layout.blocks.length), items, render as never);
    for (const list of [a, b]) {
      expect(list.every(element => !Array.isArray(element) && element && typeof element === 'object' && typeof element.key === 'string' && element.key.length > 0)).toBe(true);
      expect(new Set(list.map(element => element.key)).size).toBe(list.length);
    }
    // Tiles of a row rendered in both ranges carry the same keys (React keeps their elements as the range moves).
    const tileKeys = (list: typeof a) => list.map(element => element.key).filter(key => /^d\d-/.test(String(key)));
    const shared = tileKeys(a).filter(key => tileKeys(b).includes(key));
    expect(shared.length).toBeGreaterThan(5);
    // Card rows are keyed elements whose cards are keyed too.
    const row = b.find(element => String(element.key).startsWith('c:'))!;
    expect(((row.props as { children: Array<{ key: string }> }).children).every(child => typeof child.key === 'string')).toBe(true);
  });
});

describe('keeping the view in place', () => {
  it('keeps the same item through paging, new arrivals, grouping, resizing and deletions', () => {
    const groups: Array<[string, number[]]> = [['today', album], ['older', album]];
    const view = (groups: Array<[string, number[]]>, width = 1296, byDay = false) => layoutGrid([days(groups)], width, 260, undefined, { gallery: true, height: 760, byDay });
    const before = view(groups), top = before.blocks[5].top + 40;
    const anchor = anchorAt(before, top)!;
    expect(anchor.offset).toBeCloseTo(-40);
    expect(anchor.key).toBe('older-0');
    for (const next of [view([...groups, ['past', album]]), view([['new', [1]], ...groups]), view(groups, 800), view(groups, 1296, true)]) {
      const row = next.blocks[next.blockOf.get(anchor.key)!];
      expect(row.top - anchorTop(next, anchor)!).toBeCloseTo(anchor.offset);
    }
    const narrow = view(groups, 800), index = narrow.blockOf.get(anchor.key)!;
    expect(anchorTop(narrow, { ...anchor, offset: -400 })).toBe(narrow.blocks[index].top);
    narrow.blockOf.delete(anchor.key);
    expect(anchorTop(narrow, anchor)).toBe(narrow.blocks[narrow.blockOf.get(anchor.after[0])!].top - anchor.offset);
    expect(anchorTop({ ...narrow, blockOf: new Map() }, anchor)).toBeNull();
  });

  it('reveals a row with the least movement, below the sticky heading', () => {
    expect(revealTop({ top: 1000, height: 200 }, 900, 800)).toBeNull();
    expect(revealTop({ top: 500, height: 200 }, 900, 800)).toBe(500 - HEADING_HEIGHT);
    expect(revealTop({ top: 2000, height: 200 }, 900, 800)).toBe(2000 + 200 - 800 + 8);
  });
});
