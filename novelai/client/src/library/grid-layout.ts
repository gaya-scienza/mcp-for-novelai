/** Absolute row geometry shared by virtualization, focus, and the scrolling date. */
export const DAY_GAP = 14;
export const HEADING_HEIGHT = 34;
export const TILE_GAP = 10;
export const REFERENCE_FOOT = 56;
export const CARD_GAP = 12;
export const CARD_MIN = 190;
export const CARDS_TOP = 14;

export interface LayoutTile { key: string; aspect: number }
export interface LayoutCard { key: string; estimate: (columnWidth: number) => number }
export type LayoutSection =
  | { type: 'days'; headings: boolean; groups: ReadonlyArray<{ key: string; label: string; count: number; items: readonly LayoutTile[] }> }
  | { type: 'heading'; key: string; label: string }
  | { type: 'cards'; index?: boolean; items: readonly LayoutCard[]; /** A first cell that is not an item (the drop zone of imports), with its minimum height. */ lead?: number };

/** start/end: the item indexes in the flat order of every section's items (images first, then cards). */
export type LayoutBlock =
  | { kind: 'day'; key: string; top: number; height: number; label: string; count: number }
  | { kind: 'heading'; key: string; top: number; height: number; label: string }
  | { kind: 'tiles'; key: string; top: number; height: number; imageHeight: number; start: number; end: number; /** Each image's left edge and width in the row. */ xs: number[]; widths: number[] }
  | { kind: 'cards'; key: string; top: number; height: number; start: number; end: number; lead: boolean; columns: number; /** Its measured height is kept under this key. */ measureKey: string };

export type GridHeading = Extract<LayoutBlock, { kind: 'day' | 'heading' }>;
export interface GridLayout { blocks: LayoutBlock[]; headings: GridHeading[]; height: number; width: number; /** Item key → the index of its block. */ blockOf: Map<string, number>; keys: string[] }

export const cardColumns = (width: number) => Math.max(1, Math.floor((width + CARD_GAP) / (CARD_MIN + CARD_GAP)));
export const columnWidth = (width: number, columns: number) => Math.max(1, (width - CARD_GAP * (columns - 1)) / columns);
/** The key a measured card row is kept under: its first item, columns and column width (a resize measures again). */
export const cardRowKey = (firstKey: string, columns: number, width: number) => `${firstKey}|${columns}|${Math.round(columnWidth(width, columns))}`;

/** For a short album compare one row with every in-order two-row split. Equal heights
 * preserve relative scale; centre the narrower row instead of inflating its last picture. */
function albumRows(items: readonly LayoutTile[], width: number, height: number, target: number) {
  const matWidth = width * .96, matHeight = height * (target < 200 ? .76 : target > 300 ? .96 : .9);
  const extent = (from: number, to: number) => {
    const aspect = items.slice(from, to).reduce((sum, tile) => sum + tile.aspect, 0);
    return { aspect, fit: (matWidth - TILE_GAP * (to - from - 1)) / aspect };
  };
  const single = Math.min(matHeight, extent(0, items.length).fit);
  let best = single, split = items.length, balance = Infinity;
  for (let i = 1; i < items.length; i++) {
    const left = extent(0, i), right = extent(i, items.length);
    const fit = Math.min(left.fit, right.fit, (matHeight - TILE_GAP) / 2);
    const difference = Math.abs(left.aspect - right.aspect);
    if (fit > best || (fit === best && difference < balance)) { best = fit; split = i; balance = difference; }
  }
  return { split, height: best, top: (height - (split === items.length ? best : best * 2 + TILE_GAP)) / 2 };
}

export function layoutGrid(sections: readonly LayoutSection[], width: number, rowHeight: number, measured: ReadonlyMap<string, number> = new Map(), view?: { height: number; gallery?: boolean; byDay?: boolean; hasCaption?(index: number): boolean }): GridLayout {
  const blocks: LayoutBlock[] = [], headings: GridHeading[] = [], blockOf = new Map<string, number>(), keys: string[] = [];
  let top = 0;
  const add = (block: LayoutBlock) => {
    if (block.kind === 'day' || block.kind === 'heading') headings.push(block);
    blocks.push(block); top = block.top + block.height;
  };
  for (const section of sections) {
    if (section.type === 'heading') { add({ kind: 'heading', key: `h:${section.key}`, top: top + DAY_GAP, height: HEADING_HEIGHT, label: section.label }); continue; }
    if (section.type === 'days') {
      const continuous = view?.gallery && !view.byDay;
      const groups = continuous ? [{ key: '', label: '', count: 0, items: section.groups.flatMap(group => group.items) }] : section.groups;
      for (const { key, label, count, items } of groups) {
        if (!continuous) top += DAY_GAP;
        if (section.headings && label) add({ kind: 'day', key: `d:${key}`, top, height: HEADING_HEIGHT, label, count });
        const offset = keys.length, plate = continuous && sections.length === 1 && items.length <= 2;
        const album = continuous && sections.length === 1 && items.length >= 3 && items.length <= 5 && width > 64 && view.height > 64
          ? albumRows(items, width, view.height, rowHeight) : null;
        if (album) top = album.top;
        for (let from = 0; from < items.length;) {
          // Compare the actual fitted heights on either side of the target. Take a final lone
          // image along if it still fits comfortably. No earlier row depends on the next page.
          let to = from + 1, sum = items[from].aspect, height = width / sum;
          let caption = view?.hasCaption?.(offset + from);
          const until = album && !from ? album.split : items.length;
          while (to < until) {
            const next = sum + items[to].aspect, fit = (width - TILE_GAP * (to - from)) / next;
            const alone = to === items.length - 1 && fit >= rowHeight * .8;
            if (fit <= 0 || (!plate && !album && !alone && Math.abs(fit - rowHeight) > Math.abs(height - rowHeight))) break;
            caption ||= view?.hasCaption?.(offset + to);
            sum = next; height = fit; to++;
          }
          // A mixed row reserves one shared foot, never deducted from the image rectangles.
          const foot = caption ? REFERENCE_FOOT : 0;
          let x = 0;
          if (album) {
            height = album.height;
            x = (width - height * sum - TILE_GAP * (to - from - 1)) / 2;
          } else if (plate) {
            const gaps = TILE_GAP * (to - from - 1);
            height = Math.min((view.height - foot) * .82, (width * .94 - gaps) / sum);
            top = (view.height - foot - height) / 2;
            x = (width - height * sum - gaps) / 2;
          } else if (to === items.length && height > rowHeight * 1.1) height = rowHeight;
          const xs: number[] = [], widths: number[] = [];
          for (let index = from; index < to; index++) {
            const item = items[index], w = height * item.aspect;
            blockOf.set(item.key, blocks.length); keys.push(item.key);
            xs.push(x); widths.push(w); x += w + TILE_GAP;
          }
          add({ kind: 'tiles', key: `r:${items[from].key}`, top: from ? top + TILE_GAP : top, height: height + foot, imageHeight: height, start: offset + from, end: offset + to, xs, widths });
          from = to;
        }
      }
      continue;
    }
    // Cards: a grid of equal columns; the lead cell (if any) takes the first place of the first row.
    const offset = keys.length, columns = section.index ? 1 : cardColumns(width), column = columnWidth(width, columns);
    const cells = (section.lead !== undefined ? 1 : 0) + section.items.length;
    top += CARDS_TOP;
    for (let cell = 0, row = 0; cell < cells; cell += columns, row++) {
      const lead = section.lead !== undefined && cell === 0;
      const from = Math.max(0, cell - (section.lead !== undefined ? 1 : 0)), to = Math.min(section.items.length, cell + columns - (section.lead !== undefined ? 1 : 0));
      const first = section.items[from]?.key ?? 'lead';
      const measureKey = cardRowKey(lead ? `lead:${first}` : section.index ? `index:${first}` : first, columns, width), known = measured.get(measureKey);
      let estimate = lead ? section.lead! : 0;
      for (let index = from; index < to; index++) estimate = Math.max(estimate, section.items[index].estimate(column));
      for (let index = from; index < to; index++) { blockOf.set(section.items[index].key, blocks.length); keys.push(section.items[index].key); }
      add({ kind: 'cards', key: `c:${lead ? 'lead:' : ''}${first}`, top: row === 0 ? top : top + CARD_GAP, height: known ?? Math.ceil(estimate), start: offset + from, end: offset + to, lead, columns, measureKey });
    }
  }
  return { blocks, headings, height: top, width, blockOf, keys };
}

/** The blocks that overlap [from, to) (offsets in the grid), by binary search over the sorted tops. */
export function blocksIn(layout: Pick<GridLayout, 'blocks'>, from: number, to: number): [number, number] {
  const { blocks } = layout;
  let low = 0, high = blocks.length;
  while (low < high) { const middle = (low + high) >>> 1; if (blocks[middle].top + blocks[middle].height <= from) low = middle + 1; else high = middle; }
  let end = low;
  while (end < blocks.length && blocks[end].top < to) end++;
  return [low, end];
}

/** Where the view is: the first item row at or below the view's top, the item it starts with, and how far up it sits. */
export interface GridAnchor { key: string; offset: number; /** The next items, for when the anchor item is gone. */ after: string[] }
export function firstRowAt(layout: GridLayout, viewTop: number) {
  const top = layout.headings[0]?.top <= viewTop ? viewTop + HEADING_HEIGHT : viewTop;
  const [first] = blocksIn(layout, top, top + 1);
  for (let index = first; index < layout.blocks.length; index++) {
    const block = layout.blocks[index];
    if (block.kind !== 'tiles' && block.kind !== 'cards') continue;
    if (block.end <= block.start) continue;
    return block;
  }
  return null;
}
export function anchorAt(layout: GridLayout, viewTop: number): GridAnchor | null {
  const row = firstRowAt(layout, viewTop);
  return row && { key: layout.keys[row.start], offset: row.top - viewTop, after: layout.keys.slice(row.start + 1, row.start + 60) };
}
/** The view top that puts the anchor (or the first remaining item after it) where it was; null when none is left. */
export function anchorTop(layout: GridLayout, anchor: GridAnchor): number | null {
  for (const key of [anchor.key, ...anchor.after]) {
    const index = layout.blockOf.get(key);
    if (index === undefined) continue;
    const row = layout.blocks[index];
    // A much smaller thumbnail size must not scroll the anchor entirely out of sight.
    return Math.max(0, row.top - (anchor.offset <= -row.height ? 0 : anchor.offset));
  }
  return null;
}
/** The scroll (view top) that shows a block whole with the least movement, or null when it is already shown. */
export function revealTop(block: Pick<LayoutBlock, 'top' | 'height'>, viewTop: number, viewHeight: number, topInset = HEADING_HEIGHT): number | null {
  if (block.top - topInset < viewTop) return Math.max(0, block.top - topInset);
  if (block.top + block.height > viewTop + viewHeight) return Math.max(0, Math.min(block.top - topInset, block.top + block.height - viewHeight + 8));
  return null;
}
