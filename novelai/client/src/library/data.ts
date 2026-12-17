import { useEffect, useMemo } from 'react';
import { keepPreviousData, queryOptions, useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query';
import { assetQueryClient, assetQueryKey, useLocalAssetQuery, watchAssetLibraryChanges } from '../asset-library/query';
import type { AssetCollection, AssetDetail, AssetItem, AssetList } from '../asset-library/types';
import { TRASH_PAGE, type LibraryApi } from './api';
import { CATEGORY_KINDS, collectionKinds, collectionNamespace, MATERIAL_CATEGORIES, UI_LIST_PAGE, membershipIndex, projectCollections, userCollections, type MembershipIndex } from './model';
import type { TrashEntry, TrashPage } from './impacts';

/**
 * Reads of the library page (step 4b1), all through the existing asset_library IPC and the shared query client:
 * every list key here re-reads on any host change batch (asset-library/query.ts, default branch), details re-read
 * when their item changed.
 */

/** Keeps the page's queries following host changes while it is mounted. */
export function useLibraryChanges(api: LibraryApi) {
  useEffect(() => watchAssetLibraryChanges(api), [api]);
}

export type CategoryCounts = Record<typeof MATERIAL_CATEGORIES[number], number> & { trash: number };
const ZERO_COUNTS: CategoryCounts = { references: 0, tags: 0, combos: 0, notes: 0, presets: 0, artists: 0, trash: 0 };
/** Totals of every sidebar section (one list of a single item each; the host counts). */
export function useCategoryCounts(api: LibraryApi, enabled = true, includeCategories = true) {
  const trash = useLocalAssetQuery<number>(assetQueryKey(api, 'ui-trash-count'), async () => {
    const page: TrashPage = await api.assetLibrary({ action: 'recently-deleted', limit: 1 });
    return page.total;
  }, enabled, 0);
  const query = useLocalAssetQuery<CategoryCounts>(assetQueryKey(api, 'ui-counts'), async () => {
    const totals = await Promise.all(MATERIAL_CATEGORIES.map(category => api.assetLibrary({ action: 'list', kinds: [...CATEGORY_KINDS[category]], limit: 1 }).then((list: AssetList) => list.total)));
    return { ...Object.fromEntries(MATERIAL_CATEGORIES.map((category, index) => [category, totals[index]])), trash: 0 } as CategoryCounts;
  }, enabled && includeCategories, ZERO_COUNTS);
  return { ...(query.data ?? ZERO_COUNTS), trash: trash.data ?? 0 };
}

export interface CollectionsState { collections: AssetCollection[]; revision: number }
function useMemberCounts(api: LibraryApi, ids: string[], materials: boolean, enabled: boolean) {
  const counts = useLocalAssetQuery<Record<string, number>>(assetQueryKey(api, 'ui-collection-counts', ids, materials), async () => {
    const values = await Promise.all(ids.map(async id => {
      const list: AssetList = await api.assetLibrary({ action: 'list', collectionId: id, kinds: collectionKinds(materials), limit: 1 });
      return [id, list.total] as const;
    }));
    return Object.fromEntries(values);
  }, enabled && ids.length > 0, {});
  return counts.data ?? {};
}

/** Both spaces share one directory. Work-only folders retain a route and a real count in Materials. */
export function useCollections(api: LibraryApi, enabled = true, materials = false, countMembers = true) {
  const query = useLocalAssetQuery<CollectionsState>(assetQueryKey(api, 'collections'), () => api.assetLibrary({ action: 'collections' }), enabled);
  const all = query.data?.collections;
  const user = useMemo(() => userCollections(all ?? []), [all]);
  const projects = useMemo(() => projectCollections(all ?? []), [all]);
  const workCounts = useMemberCounts(api, (materials ? user : [...user, ...projects]).map(item => item.id), false, enabled && countMembers);
  const materialCounts = useMemberCounts(api, user.map(item => item.id), true, enabled && countMembers && materials);
  return { user, projects, counts: materials ? materialCounts : workCounts, workCounts, loaded: query.isSuccess, error: query.error, revision: query.data?.revision ?? 0 };
}

/** The groups of 参考图 (the 'reference' collections, by name), in the host's order. */
export function useReferenceGroups(api: LibraryApi, enabled = true): string[] {
  const query = useLocalAssetQuery<CollectionsState>(assetQueryKey(api, 'collections'), () => api.assetLibrary({ action: 'collections' }), enabled);
  const all = query.data?.collections;
  return useMemo(() => [...new Set((all ?? []).filter(item => collectionNamespace(item) === 'reference').map(item => item.name).filter(Boolean))], [all]);
}
/** Makes sure a 参考图 group exists before items name it (create-collection is idempotent per name). */
export async function ensureReferenceGroup(api: LibraryApi, group: string, known: readonly string[]) {
  const name = group.trim();
  if (name && !known.includes(name)) await api.assetLibrary({ action: 'create-collection', name, namespace: 'reference' });
  return name;
}

/** Page compact records to exhaustion. Only identities survive the page; no prompts or image payloads. */
export async function collectionImageMembers(api: LibraryApi, collectionId: string, signal?: AbortSignal) {
  const items: Pick<AssetItem, 'kind' | 'id'>[] = [];
  for (let offset = 0;;) {
    signal?.throwIfAborted();
    const list: AssetList = await api.assetLibrary({ action: 'ui-list', collectionId, kinds: ['history', 'reference_preset'], archived: 'include', offset, limit: 500 });
    for (const { kind, id } of list.items) items.push({ kind, id });
    if (!list.hasMore || !list.items.length) break;
    offset += list.items.length;
  }
  return items;
}
/** Which images are in which user collections (for the star on a tile). */
export function useMembershipIndex(api: LibraryApi, collections: readonly AssetCollection[], enabled = true): MembershipIndex {
  const ids = collections.map(item => item.id);
  const query = useQuery({
    queryKey: assetQueryKey(api, 'ui-memberships', ids),
    queryFn: async ({ signal }) => membershipIndex(await Promise.all(ids.map(async collectionId => ({
      collectionId, items: await collectionImageMembers(api, collectionId, signal),
    })))),
    enabled: enabled && ids.length > 0,
  }, assetQueryClient);
  return query.data ?? EMPTY_MEMBERS;
}
const EMPTY_MEMBERS: MembershipIndex = new Map();

/** The host's summary of a list (ui-list summary): day counts of the result, and the filter choices of the view. */
export interface ListSummary {
  /** Local day ("2026-11-03" or "unknown") → images that day in the result. */
  days: ReadonlyMap<string, number>;
  /** Models and agents of the view's images, most frequent first; months ("2026-10") newest first, with counts. */
  models: string[];
  agents: string[];
  months: Array<{ month: string; count: number }>;
}
export interface ItemsState {
  items: AssetItem[];
  total: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: Error | null;
  /** From the first page (ui-list summary), when the request asked for it. */
  summary: ListSummary | null;
  loadMore: () => void;
  refetch: () => void;
}
type ListPage = AssetList & { summary?: { days?: Array<{ day: string; count: number }>; models?: Array<{ model: string; count: number }>; agents?: Array<{ label: string; count: number }>; months?: Array<{ month: string; count: number }> } };
/**
 * The query of one list request, page by page (exported for tests): the window's ui-list (oss/lib-1103), UI_LIST_PAGE
 * items a page; the first page also asks for the summary when the request has summary. enabled is off while the page
 * is hidden (review rework): a host change then only marks the pages stale, and they are read again once when the page
 * shows.
 */
export function libraryListOptions(api: LibraryApi, request: Record<string, unknown> | null, enabled = true) {
  const { summary, ...base } = request ?? {};
  return {
    queryKey: assetQueryKey(api, 'ui-list', request),
    queryFn: ({ pageParam }: { pageParam: number }) => api.assetLibrary({ ...base, offset: pageParam, limit: UI_LIST_PAGE, ...(summary && pageParam === 0 ? { summary: true } : {}) }) as Promise<ListPage>,
    initialPageParam: 0,
    getNextPageParam: (last: ListPage) => last.hasMore ? last.offset + last.items.length : undefined,
    enabled: request !== null && enabled,
  };
}
function summaryOf(page: ListPage | undefined): ListSummary | null {
  const value = page?.summary;
  if (!value) return null;
  return {
    days: new Map((value.days ?? []).map(entry => [entry.day, entry.count])),
    models: (value.models ?? []).map(entry => entry.model), agents: (value.agents ?? []).map(entry => entry.label), months: value.months ?? [],
  };
}
/** The pages of one list request, newest first; more pages load on request (scrolling near the end, the drawer's →). */
export function useLibraryItems(api: LibraryApi, request: Record<string, unknown> | null, enabled = true): ItemsState {
  const query = useInfiniteQuery<ListPage, Error, InfiniteData<ListPage, number>, readonly unknown[], number>(libraryListOptions(api, request, enabled), assetQueryClient);
  const pages = query.data?.pages ?? [];
  const items = useMemo(() => {
    // A later page can repeat an item when the list changed between page reads; the first copy wins.
    const seen = new Set<string>(), out: AssetItem[] = [];
    for (const page of pages) for (const item of page.items) { const key = `${item.kind}:${item.id}`; if (!seen.has(key)) { seen.add(key); out.push(item); } }
    return out;
  }, [pages]);
  const summary = useMemo(() => summaryOf(pages[0]), [pages[0]]);
  return {
    items, total: pages.at(-1)?.total ?? pages[0]?.total ?? 0, hasMore: !!query.hasNextPage, summary,
    loading: query.isPending && request !== null, loadingMore: query.isFetchingNextPage, error: query.error ?? null,
    loadMore: () => { if (enabled && query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage(); },
    refetch: () => { void query.refetch(); },
  };
}

/**
 * The current saved state of one item (the window's ui-read: the read action, with the file size of images whose record
 * has none): item, its image assets, links and collection memberships.
 */
type ItemTarget = Pick<AssetItem, 'kind' | 'id'>;
type ItemDetail = AssetDetail & { memberships?: Array<{ namespace: string; collectionId: string }> };
export function itemDetailOptions(api: LibraryApi, target: ItemTarget | null) {
  return queryOptions({
    queryKey: assetQueryKey(api, 'detail', target?.kind, target?.id, undefined),
    queryFn: (): Promise<ItemDetail> => api.assetLibrary({ action: 'ui-read', kind: target!.kind, id: target!.id }),
    enabled: !!target,
  });
}

/** Only the gallery reader can paint a previous result. Canvas actions and editors always need an exact match. */
export function useItemDetail(api: LibraryApi, target: ItemTarget | null, enabled = true, reader = false) {
  return useQuery({ ...itemDetailOptions(api, target), enabled: !!target && enabled,
    placeholderData: reader && target?.kind === 'history' ? keepPreviousData : undefined,
  }, assetQueryClient);
}

/** Recently deleted in all (the window's ui-trash-totals): entries, files and their size. */
export interface TrashTotals { entries: number; collections: number; files: { moved: number; kept: number; missing: number }; bytes: { moved: number; unknownSize: number } }
export function useTrashTotals(api: LibraryApi, enabled = true) {
  return useLocalAssetQuery<TrashTotals>(assetQueryKey(api, 'ui-trash-totals'), () => api.assetLibrary({ action: 'ui-trash-totals' }), enabled).data ?? null;
}

export interface TrashState { entries: TrashEntry[]; total: number; hasMore: boolean; loading: boolean; loadingMore: boolean; error: Error | null; loadMore(): void }
/** Recently deleted, 100 entries per page (the host's maximum) with 加载更多; the host keeps entries 30 days. */
export function useTrash(api: LibraryApi, enabled = true): TrashState {
  const query = useInfiniteQuery<TrashPage, Error, InfiniteData<TrashPage, number>, readonly unknown[], number>({
    queryKey: assetQueryKey(api, 'ui-trash'),
    queryFn: ({ pageParam }) => api.assetLibrary({ action: 'recently-deleted', offset: pageParam, limit: TRASH_PAGE }),
    initialPageParam: 0,
    getNextPageParam: last => last.hasMore ? (last.nextOffset ?? last.offset + last.entries.length) : undefined,
    enabled,
  }, assetQueryClient);
  const pages = query.data?.pages ?? [];
  const entries = useMemo(() => {
    const seen = new Set<string>(), out: TrashEntry[] = [];
    for (const page of pages) for (const entry of page.entries) if (!seen.has(entry.trashId)) { seen.add(entry.trashId); out.push(entry); }
    return out;
  }, [pages]);
  return {
    entries, total: pages.at(-1)?.total ?? 0, hasMore: !!query.hasNextPage, loading: query.isPending, loadingMore: query.isFetchingNextPage, error: query.error ?? null,
    loadMore: () => { if (enabled && query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage(); },
  };
}
