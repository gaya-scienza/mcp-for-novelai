import { useCallback, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode, type Ref, type RefObject } from 'react';
import clsx from 'clsx';
import type { AssetItem } from '../asset-library/types';
import type { MenuEntry } from '../ui';
import { formatNumber, useUiText } from '../ui/i18n';
import type { LibraryApi } from './api';
import { Card } from './CardGrid';
import { ImageTile } from './ImageGrid';
import { anchorAt, anchorTop, blocksIn, firstRowAt, HEADING_HEIGHT, layoutGrid, revealTop, type GridAnchor, type GridHeading, type GridLayout, type LayoutSection } from './grid-layout';
import { imageSource, itemKey, type BatchIndex, type MembershipIndex } from './model';
import './grid.css';

/** Targets only: a row's actual height comes from its images. */
export const ROW_HEIGHTS = { s: 160, m: 260, l: 360 } as const;

export interface VirtualGridHandle {
  /** Scrolls the least needed to show the item (it is rendered then); false when the grid has no such item. */
  reveal(key: string): boolean;
  /** Shows the item and moves the keyboard focus to it (its open button), once it is rendered. */
  focus(key: string): boolean;
}

export interface VirtualGridProps {
  api: LibraryApi;
  /** The scroll container the grid lives in (it may hold other content above the grid). */
  scrollRef: RefObject<HTMLDivElement | null>;
  sections: readonly LayoutSection[];
  /** The items of the sections, in their flat order (images first, then cards). */
  items: readonly AssetItem[];
  rowHeight: number;
  gallery?: boolean;
  byDay?: boolean;
  onFirstVisible?(first: AssetItem, last: AssetItem): void;
  /** The list the grid shows (view, search and filters): a new one starts at its saved place, else at the top. */
  listKey: string;
  selected: ReadonlySet<string>;
  selecting: boolean;
  activeKey: string | null;
  memberships: MembershipIndex;
  batches: BatchIndex;
  onOpen(item: AssetItem): void;
  onSelect(item: AssetItem, mode: 'toggle' | 'range'): void;
  collectEntries(item: AssetItem): MenuEntry[];
  onAddToTray?(item: AssetItem): void;
  /** The first card cell of a cards section that has one (the drop zone of imports). */
  lead?: ReactNode;
  /** Called when the view comes near the end of what is loaded (and more can load). */
  onNearEnd?(): void;
  hasMore?: boolean;
  handle?: Ref<VirtualGridHandle>;
  /** Server rendering and tests: the width and height to lay out before the window measures them. */
  initialSize?: { width: number; height: number };
}

// Where each list was left (anchor item and offset), so returning to it (another section, filters cleared) restores it.
const places = new Map<string, GridAnchor>();
const PLACES_KEPT = 40;
const remember = (listKey: string, anchor: GridAnchor | null) => {
  places.delete(listKey);
  if (anchor) places.set(listKey, anchor);
  while (places.size > PLACES_KEPT) places.delete(places.keys().next().value!);
};

interface Viewport { top: number; height: number; width: number }

/** Render only nearby rows, preserving the top item through reflow, paging and list changes. */
export function VirtualGrid(props: VirtualGridProps) {
  const { api, scrollRef, sections, items, rowHeight, gallery, byDay, onFirstVisible, listKey, selected, selecting, activeKey, memberships, batches, onOpen, onSelect, collectEntries, onAddToTray, lead, onNearEnd, hasMore, handle, initialSize } = props;
  const { t, lang } = useUiText();
  const body = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<Viewport>({ top: 0, height: initialSize?.height ?? 0, width: initialSize?.width ?? 0 });
  const [measured, setMeasured] = useState<ReadonlyMap<string, number>>(() => new Map());
  const layout = useMemo(() => viewport.width > 0
    ? layoutGrid(sections, viewport.width, rowHeight, measured, { height: viewport.height, gallery, byDay, hasCaption: index => items[index].kind === 'reference_preset' })
    : null, [sections, items, viewport.width, viewport.height, rowHeight, measured, gallery, byDay]);

  // The scroll container: the page's ref, or (in the commit that mounts both, before the page's ref is attached) the
  // nearest scrolling ancestor of the grid.
  const scrollerOf = (): HTMLElement | null => {
    if (scrollRef.current) return scrollRef.current;
    for (let node = body.current?.parentElement ?? null; node; node = node.parentElement) if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
    return null;
  };
  // The grid's own top inside the scroll container, and the view's top in grid coordinates.
  const gridTop = () => {
    const scroller = scrollerOf(), node = body.current;
    if (!scroller || !node) return 0;
    return node.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  };
  const readViewport = useCallback((): Viewport | null => {
    const scroller = scrollerOf(), node = body.current;
    if (!scroller || !node) return null;
    return { top: scroller.scrollTop - gridTop(), height: scroller.clientHeight, width: node.clientWidth };
  }, [scrollRef]);

  // Sizes: the grid's width (it changes with the drawer and the window) and the view's height.
  useLayoutEffect(() => {
    const scroller = scrollerOf(), node = body.current;
    if (!scroller || !node) return;
    const update = () => { const next = readViewport(); if (next && next.width > 0) setViewport(current => current.width === next.width && current.height === next.height && current.top === next.top ? current : next); };
    update();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(update);
    observer.observe(scroller); observer.observe(node);
    return () => observer.disconnect();
  }, [scrollRef, readViewport]);

  // Report the actual visible row, not the overscan edge. The header can advance even if
  // the set of mounted tiles is unchanged; scrolling within one row never updates it.
  const reported = useRef<{ list: string; key: string; date: string } | null>(null);
  const observeView = useEffectEvent((view: Viewport) => {
    if (!layout || !view.height) return;
    if (hasMore && view.top + view.height * 3 >= layout.height) onNearEnd?.();
    if (onFirstVisible) {
      const row = firstRowAt(layout, view.top);
      if (!row || row.top >= view.top + view.height) return;
      const key = layout.keys[row.start], item = items[row.start], end = items[row.end - 1], last = reported.current;
      const date = `${item.createdAt}/${end.createdAt}`;
      if (last?.list === listKey && last.key === key && last.date === date) return;
      reported.current = { list: listKey, key, date };
      onFirstVisible(item, end);
    }
  });
  const onScrollFrame = useEffectEvent(() => {
    const next = readViewport();
    if (!next || !layout) return;
    lastViewTop.current = next.top;
    if (pendingPlace.current === undefined) remember(listKey, next.top > 0 ? anchorAt(layout, next.top) : null);
    observeView(next);
    const before = visibleRange(layout, viewport), after = visibleRange(layout, next);
    if (before.from !== after.from || before.to !== after.to || before.sticky?.key !== after.sticky?.key || before.sticky?.push !== after.sticky?.push) setViewport(next);
  });
  useEffect(() => {
    const scroller = scrollerOf();
    if (!scroller) return;
    let frame = 0;
    const onScroll = () => { frame ||= requestAnimationFrame(() => { frame = 0; onScrollFrame(); }); };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => { scroller.removeEventListener('scroll', onScroll); if (frame) cancelAnimationFrame(frame); };
  }, [scrollRef]);

  // Layout changes: keep the view on the item it showed at its top; a new list starts where it was left, or at the top.
  // null until the first layout: a grid mounted again (back from Recently deleted) restores its list's place too.
  const listKeyRef = useRef<string | null>(null);
  const previous = useRef<GridLayout | null>(null);
  const pendingPlace = useRef<GridAnchor | null | undefined>(undefined);
  const pendingFocus = useRef<string | null>(null);
  const lastActive = useRef<{ key: string | null; width: number }>({ key: null, width: 0 });
  // The view's top as last seen (scroll events, own scrolls): a layout change reads its anchor there, because by then
  // the browser may already have clamped scrollTop to a shorter grid (the drawer closing makes the grid shorter).
  const lastViewTop = useRef(0);
  const scrollTo = (gridOffset: number) => { const scroller = scrollerOf(); if (scroller) { scroller.scrollTop = Math.max(0, gridOffset + gridTop()); lastViewTop.current = scroller.scrollTop - gridTop(); } };
  useLayoutEffect(() => {
    const scroller = scrollerOf();
    if (listKey !== listKeyRef.current) {
      listKeyRef.current = listKey;
      pendingPlace.current = places.get(listKey) ?? null;
      previous.current = null;
    }
    if (!layout || !scroller) return;
    if (pendingPlace.current !== undefined) {
      // A list shown again: once it has items, back to where it was (when that item is still there), else the top.
      if (!layout.keys.length) return;
      const top = pendingPlace.current ? anchorTop(layout, pendingPlace.current) : null;
      pendingPlace.current = undefined;
      if (top !== null) scrollTo(top); else { scroller.scrollTop = 0; lastViewTop.current = scroller.scrollTop - gridTop(); }
    } else if (previous.current && previous.current !== layout) {
      const viewTop = lastViewTop.current;
      // At the very top new items simply appear above; further down the item at the top of the view stays put.
      if (viewTop > 0) {
        const anchor = anchorAt(previous.current, viewTop);
        const top = anchor ? anchorTop(layout, anchor) : null;
        if (top !== null && Math.abs(top - viewTop) >= 1) scrollTo(top);
      }
    }
    previous.current = layout;
    // The drawer's item stays in view when it changes (← →) and when the grid's width changes (drawer opened).
    if (activeKey && (lastActive.current.key !== activeKey || lastActive.current.width !== layout.width)) revealKey(activeKey);
    lastActive.current = { key: activeKey, width: layout.width };
    const next = readViewport();
    if (next) {
      observeView(next);
      if (next.top !== viewport.top && next.width) setViewport(next);
    }
  }, [layout, listKey, activeKey]);

  function revealKey(key: string): boolean {
    const scroller = scrollerOf(), index = layout?.blockOf.get(key);
    if (!layout || !scroller || index === undefined) return false;
    const block = layout.blocks[index], viewTop = scroller.scrollTop - gridTop();
    const inset = layout.headings.length ? HEADING_HEIGHT : 0;
    const top = revealTop(block, viewTop, scroller.clientHeight, inset);
    if (top !== null) scrollTo(top);
    return true;
  }
  const focusNow = (key: string) => {
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(key) : key.replace(/["\\]/g, '\\$&');
    const target = body.current?.querySelector<HTMLElement>(`[data-key="${escaped}"] .lib-tile-open, [data-key="${escaped}"] .lib-card-open`);
    if (!target) return false;
    target.focus({ preventScroll: true });
    return true;
  };
  // A focus asked for is kept for a moment: the row may render only after the reveal, or a card row be made again by a
  // new layout (the drawer closing changes the width), and the focus then goes to the new element.
  const pendingFocusUntil = useRef(0);
  useImperativeHandle(handle, () => ({
    reveal: key => revealKey(key),
    focus: key => {
      if (!revealKey(key)) return false;
      pendingFocus.current = key; pendingFocusUntil.current = Date.now() + 600;
      focusNow(key);
      return true;
    },
  }));
  useLayoutEffect(() => {
    const key = pendingFocus.current;
    if (!key) return;
    if (Date.now() > pendingFocusUntil.current) { pendingFocus.current = null; return; }
    const active = document.activeElement as HTMLElement | null;
    if (active?.closest?.('[data-key]')?.getAttribute('data-key') !== key) focusNow(key);
    if (pendingFocus.current === key) revealKey(key);
  });

  // The focused item's row stays rendered while it is out of view (the keyboard focus is not lost).
  const [focusKey, setFocusKey] = useState<string | null>(null);
  useEffect(() => {
    const node = body.current;
    if (!node) return;
    const onFocus = (event: FocusEvent) => setFocusKey((event.target as HTMLElement | null)?.closest?.('[data-key]')?.getAttribute('data-key') ?? null);
    node.addEventListener('focusin', onFocus);
    return () => node.removeEventListener('focusin', onFocus);
  }, []);

  // One source object per item and batch list, so a tile that did not change is not rendered again while scrolling.
  const sourceOf = useMemo(() => {
    const known = new WeakMap<AssetItem, ReturnType<typeof imageSource>>();
    return (item: AssetItem) => { let value = known.get(item); if (!value) { value = imageSource(item, batches); known.set(item, value); } return value; };
  }, [batches]);

  // Card rows: their measured heights replace the estimates.
  const observer = useMemo(() => typeof ResizeObserver === 'function' ? new ResizeObserver(entries => {
    setMeasured(current => {
      let next: Map<string, number> | null = null;
      for (const entry of entries) {
        const key = (entry.target as HTMLElement).dataset.rowKey, height = Math.ceil((entry.target as HTMLElement).offsetHeight);
        if (!key || !(height > 0) || Math.abs((current.get(key) ?? -1) - height) < 1) continue;
        next ??= new Map(current); next.set(key, height);
      }
      return next ?? current;
    });
  }) : null, []);
  useEffect(() => () => observer?.disconnect(), [observer]);
  const measure = useCallback((node: HTMLDivElement | null) => { if (node && observer) { observer.observe(node); return () => observer.unobserve(node); } }, [observer]);

  if (!layout) return <div ref={body} className="lib-vbody" style={{ height: 0 }} data-testid="library-grid" />;
  const { from, to, sticky } = visibleRange(layout, viewport);
  const indexes = new Set<number>();
  for (let index = from; index < to; index++) indexes.add(index);
  for (const key of [focusKey, activeKey]) { const index = key ? layout.blockOf.get(key) : undefined; if (index !== undefined) indexes.add(index); }

  const tile = (item: AssetItem, index: number, x: number, y: number, w: number, h: number) => {
    const key = itemKey(item);
    return <ImageTile key={key} api={api} item={item} index={index} plate={gallery && !byDay && items.length <= 2} selected={selected.has(key)} selecting={selecting} active={activeKey === key || (!!gallery && focusKey === key)}
      favorited={(memberships.get(key)?.length ?? 0) > 0} source={sourceOf(item)} t={t} onOpen={onOpen} onSelect={onSelect} collectEntries={collectEntries} x={x} y={y} w={w} h={h} />;
  };
  const card = (item: AssetItem, index: number) => {
    const key = itemKey(item);
    return <Card key={key} api={api} item={item} index={index} t={t} selected={selected.has(key)} selecting={selecting} active={activeKey === key} onOpen={onOpen} onSelect={onSelect} onAddToTray={onAddToTray} />;
  };
  return <div ref={body} className={clsx('lib-vbody', gallery && 'lib-gallery-grid', selecting && 'is-selecting')} style={{ height: layout.height }} data-testid="library-grid" data-total={layout.keys.length}>
    {sticky && <div className="lib-vstick" aria-hidden="true"><div className="lib-day-h" style={sticky.push ? { transform: `translateY(${sticky.push}px)` } : undefined}>{sticky.label}{sticky.kind === 'day' && sticky.count > 0 && <span className="ui-faint"> · {formatNumber(sticky.count, lang)}</span>}</div></div>}
    {gridElements(layout, indexes, items, {
      heading: block => <h3 key={block.key} className="lib-day-h" style={{ top: block.top }}>{block.label}{block.kind === 'day' && <> <span className="ui-faint">· {formatNumber(block.count, lang)}</span></>}</h3>,
      tile, card,
      cardRow: (block, children) => <div key={block.key} ref={measure} data-row-key={block.measureKey}
        className="lib-vcards" style={{ top: block.top, gridTemplateColumns: `repeat(${block.columns}, minmax(0, 1fr))` }}>
        {block.lead && lead}
        {children}
      </div>,
    })}
  </div>;
}

type Block = GridLayout['blocks'][number];
export interface GridRenderers {
  heading(block: GridHeading): ReactElement;
  tile(item: AssetItem, index: number, x: number, y: number, width: number, height: number): ReactElement;
  card(item: AssetItem, index: number): ReactElement;
  cardRow(block: Extract<Block, { kind: 'cards' }>, children: ReactElement[]): ReactElement;
}
/** One flat keyed list: changing rows or overscan preserves each tile's DOM, focus and picture. */
export function gridElements(layout: GridLayout, indexes: Iterable<number>, items: readonly AssetItem[], render: GridRenderers): ReactElement[] {
  const out: ReactElement[] = [];
  for (const index of [...indexes].sort((a, b) => a - b)) {
    const block = layout.blocks[index];
    if (!block) continue;
    if (block.kind === 'day' || block.kind === 'heading') out.push(render.heading(block));
    // Tiles are placed one by one (not in row elements), so a new layout moves them without recreating them.
    else if (block.kind === 'tiles') for (let offset = 0; offset < block.end - block.start; offset++) out.push(render.tile(items[block.start + offset], block.start + offset, block.xs[offset], block.top, block.widths[offset], block.imageHeight));
    else out.push(render.cardRow(block, items.slice(block.start, block.end).map((item, offset) => render.card(item, block.start + offset))));
  }
  return out;
}

function visibleRange(layout: GridLayout, { height, top }: Viewport) {
  const overscan = Math.max(600, height);
  const [from, to] = blocksIn(layout, top - overscan, top + height + overscan);
  return { from, to, sticky: stickyHeading(layout, top) };
}

/** Find the last heading whose top has passed the viewport, without scanning image rows. */
function stickyHeading({ headings }: GridLayout, top: number) {
  if (!headings.length || top <= 0) return null;
  const bottom = top + HEADING_HEIGHT;
  const [next] = blocksIn({ blocks: headings }, bottom, bottom);
  if (!next) return null;
  return { ...headings[next - 1], push: next < headings.length ? Math.min(0, headings[next].top - bottom) : 0 };
}
