import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { LayoutSection } from './grid-layout';
import clsx from 'clsx';
import type { AssetCollection, AssetDetail, AssetItem } from '../asset-library/types';
import { assetQueryClient, invalidateAssetQueries } from '../asset-library/query';
import { hostMessageText } from '../host-errors/compose';
import { useAppStore } from '../store';
import type { HistoryItem } from '../types';
import { Button, Chip, ConfirmDialog as ConfirmDialogLite, Dialog, Drawer, EmptyState, IconButton, MenuButton, Seg, Spinner, Tag, showToast, type MenuEntry } from '../ui';
import { uiText, useUiText, type UiText } from '../ui/i18n';
import { navigate, useShellRoute } from '../shell/route';
import { openQueueBatch } from '../queue/intent';
import type { CaptureRequest } from '../shell/capture';
import { useQueueView, type QueueMonitor } from '../workspace/queue-monitor';
import type { MaterialComponent } from '../workspace/material-library-types';
import { imageFromAssetDetail } from '../app/ImageActions';
import { HistoryParametersDialog } from '../canvas/HistoryParametersDialog';
import { applyLibraryItem } from '../asset-library/apply';
import { addLibraryImageReference, stageLibraryImage, restoreInputSnapshot, type ReferenceUse } from '../asset-library/reference-input';
import { ReferenceImportReview } from './ReferencePresets';
import type { ReferenceImportPreview } from '../types';
import { addToCollection, commitDeleteCollection, createCollection, moveToProject, previewDeleteCollection, removeFromCollection, removeFromProjects, renameCollection, restoreListed, setArchived, type LibraryApi } from './api';
import { libraryErrorText } from './errors';
import { ensureReferenceGroup, itemDetailOptions, useCategoryCounts, useCollections, useItemDetail, useLibraryChanges, useLibraryItems, useMembershipIndex, useReferenceGroups } from './data';
import {
  afterRemoval, batchIndex, dayGroups, DEFAULT_VIEW, filterArgs, filtersActive, hasImageFilters, imageAspect, isImageKind, isImageView, isReferenceView, isTrayView, itemKey, listRequest,
  neighbour, NO_FILTERS, NO_REFERENCE_FILTER, PRESET_FILTERS, projectGroupId, rangeSelection, REFERENCE_MODES, refreshSelection, rowDate, sameView, shortcutsBlocked, viewKey,
  type ArchivedFilter, type DayGroup, type ImageFilters, type LibraryView, type PresetFilter, type ReferenceFilter,
} from './model';
import { imageFacts, isProcessedImage, localDayKey } from './image-facts';
import { Sidebar } from './Sidebar';
import { MiddleName } from './MiddleName';
import { Toolbar, type ThumbSize } from './Toolbar';
import { ROW_HEIGHTS, VirtualGrid, type VirtualGridHandle } from './VirtualGrid';
import { ImageDetail, detailImage, type ImageTab } from './ImageDetail';
import { ReferenceDetail, type WithImage } from './ReferenceDetail';
import { AddReferenceDialog, acceptReferenceFiles, type ReferenceSource } from './AddReference';
import { hasInputSnapshot } from './InputSnapshot';
import { MaterialDetail, hasUnsavedDraft, type NewKind } from './MaterialDetail';
import { SelectionBar } from './SelectionBar';
import { DeleteDialog, NameDialog, type DeletedResult, type DeleteTarget } from './dialogs';
import { CreateDialog } from './CreateDialog';
import { ComboTray, trayMembersOf } from './ComboTray';
import { TrashView } from './TrashView';
import { VersionHistory } from './VersionHistory';
import { SearchAll } from './SearchAll';
import { useSearchDelay } from './SearchBox';
import { exportLibraryBackup, LIBRARY_BACKUP_MAX_BYTES, parseLibraryBackup, saveJsonFile } from './library-backup';
import { backupImportText, backupParseText, LibraryBackupImport } from './LibraryBackupImport';
import type { MaterialBackup } from '../workspace/material-library-types';
import { versionUse } from './versions';
import { hasCover, itemTitle } from './present';
import { captureScenario, type LibraryScenario } from './scenarios';
import { CensorEditor } from '../censor/CensorEditor';
import { consumeLibraryIntent, openInLibrary, useLibraryIntent } from './intent';
import './library.css';

type PageDialog =
  | { type: 'delete'; target: DeleteTarget; next?: Pick<AssetItem, 'kind' | 'id'> | null }
  | { type: 'newCollection'; items?: AssetItem[] }
  | { type: 'renameCollection'; collection: AssetCollection }
  | { type: 'deleteCollection'; collection: AssetCollection }
  | { type: 'newProject' }
  | { type: 'renameProject'; project: AssetCollection }
  | { type: 'deleteProject'; project: AssetCollection }
  | { type: 'renameItem'; item: AssetItem }
  | { type: 'create'; kind: NewKind }
  | { type: 'newReferenceGroup'; onName(name: string): void };

const EMPTY_ICONS = { history: 'history', references: 'image', tags: 'tag', combos: 'combo', notes: 'note', presets: 'preset', artists: 'palette' } as const;
/** A card row's height before it is measured (grid-layout.ts): a cover card or a text card. */
function cardEstimate(item: AssetItem): (columnWidth: number) => number {
  return width => hasCover(item) ? width * 0.75 + 76 : item.kind === 'tag' || item.kind === 'artist_favorite' ? 72 : 150;
}
/** Near the end of what is loaded, the drawer's → loads the next page. */
const ARROW_LOOKAHEAD = 12;
const focusReader = (node: HTMLElement | null) => node?.focus({ preventScroll: true });

export interface LibraryPageProps { materials?: boolean; api: LibraryApi; active: boolean; monitor: QueueMonitor | null; capture?: CaptureRequest | null; /** Capture runs: the sample image the 添加参考图 scenario opens. */ sampleImport?: () => Promise<File> }

/** Gallery and Materials share the host model, not their local view, selection or scroll state. */
export function LibraryPage({ api, active, monitor, materials = false, capture = null, sampleImport }: LibraryPageProps) {
  const { t, lang } = useUiText();
  useLibraryChanges(api);
  const scenario = useMemo<LibraryScenario | null>(() => capture ? captureScenario(capture.page) : null, [capture]);
  const [view, setViewState] = useState<LibraryView>(scenario?.view ?? (materials ? { type: 'category', category: 'references' } : DEFAULT_VIEW));
  const [showDirectory, setShowDirectory] = useState(false);
  const directoryVisible = materials || showDirectory || view.type === 'trash';
  const [search, setSearch] = useState('');
  const query = useSearchDelay(search, 250);
  const [archivedFilter, setArchivedFilter] = useState<ArchivedFilter>('exclude');
  const [filters, setFilters] = useState<ImageFilters>(NO_FILTERS);
  const [presetFilter, setPresetFilter] = useState<PresetFilter>('all');
  const [referenceFilter, setReferenceFilter] = useState<ReferenceFilter>(NO_REFERENCE_FILTER);
  // Step 4c1: 在全部类别中搜 (results grouped by category), and prompt tag filters of history images (all / any).
  const [scopeAll, setScopeAll] = useState(false);
  const [historyTags, setHistoryTags] = useState<string[]>([]);
  const [tagMatch, setTagMatch] = useState<'all' | 'any'>('all');
  useEffect(() => { if (!search.trim()) setScopeAll(false); }, [search]);
  const [size, setSize] = useState<ThumbSize>('m');
  const [selecting, setSelecting] = useState(!!scenario?.selected);
  const [selected, setSelected] = useState<ReadonlyMap<string, AssetItem>>(new Map());
  const anchor = useRef<string | null>(null);
  const [open, setOpen] = useState<{ kind: AssetItem['kind']; id: string } | null>(scenario?.open ?? null);
  const [tab, setTab] = useState<ImageTab | null>(scenario?.tab ?? null);
  const [byDay, setByDay] = useState(false);
  const [rowDates, setRowDates] = useState<[string, string]>();
  const reportDate = useCallback((first: AssetItem, last: AssetItem) => setRowDates([first.createdAt, last.createdAt]), []);
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<PageDialog | null>(scenario?.dialog === 'archived' ? { type: 'delete', target: { kind: 'archived' } } : null);
  const [tray, setTray] = useState<MaterialComponent[]>([]);
  const [referenceAdd, setReferenceAdd] = useState<ReferenceSource | null>(null);
  const [dropOver, setDropOver] = useState(false);
  const [referenceImport, setReferenceImport] = useState<ReferenceImportPreview | null>(null);
  const [paramsItem, setParamsItem] = useState<HistoryItem | null>(null);
  // 版本历史 of the item the drawer shows (its kind:id; closed when the drawer shows another item).
  const [versionsOf, setVersionsOf] = useState<string | null>(null);
  const paramsBefore = useRef<unknown>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const grid = useRef<VirtualGridHandle | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const backupInput = useRef<HTMLInputElement | null>(null);
  const [backup, setBackup] = useState<MaterialBackup | null>(null);

  const counts = useCategoryCounts(api, active && directoryVisible, materials);
  const collections = useCollections(api, active, materials, directoryVisible);
  const memberships = useMembershipIndex(api, collections.user, active);
  const referenceGroups = useReferenceGroups(api, active && materials);
  const queue = useQueueView(active && !materials ? monitor : null);
  const batches = useMemo(() => batchIndex(queue.batches), [queue.batches]);
  // The filters go to the host (ui-list); a date range is fixed for the day it was set on (local midnight).
  const today = localDayKey(new Date().toISOString());
  const searchAll = scopeAll && !!query.trim() && view.type !== 'trash';
  const tagFilters = hasImageFilters(view) && historyTags.length ? historyTags : null;
  const request = useMemo(() => view.type === 'trash' || searchAll ? null : {
    ...listRequest(view, { query, archived: archivedFilter, presetFilter, filters: filterArgs(filters), reference: referenceFilter }), ...(!materials ? { summary: true } : {}),
    ...(tagFilters ? { historyTags: tagFilters, historyTagMatch: tagMatch } : {}),
  }, [view, query, archivedFilter, presetFilter, referenceFilter, filters, today, searchAll, tagFilters, tagMatch, materials]);
  const listKey = useMemo(() => JSON.stringify(request), [request]);
  const list = useLibraryItems(api, request, active);
  // A filtered result: image filters, or only archived items (the header says it is a filter's result).
  const filtering = (hasImageFilters(view) && (filtersActive(filters) || !!tagFilters)) || archivedFilter === 'only' || (view.type === 'category' && view.category === 'presets' && presetFilter !== 'all') || (isReferenceView(view) && (referenceFilter.group !== null || referenceFilter.mode !== 'all'));
  const images = useMemo(() => materials ? list.items.filter(item => isImageKind(item.kind)) : list.items, [materials, list.items]);
  const rawOthers = useMemo(() => materials ? list.items.filter(item => !isImageKind(item.kind)) : [], [materials, list.items]);
  const indexView = materials && !!open && !isImageKind(open.kind);
  const { coveredOthers, textOthers, others } = useMemo(() => {
    if (indexView || !rawOthers.length) return { coveredOthers: [] as AssetItem[], textOthers: [] as AssetItem[], others: rawOthers };
    const covered = rawOthers.filter(hasCover), text = rawOthers.filter(item => !hasCover(item));
    if (!covered.length || !text.length) return { coveredOthers: covered, textOthers: text, others: rawOthers };
    return { coveredOthers: covered, textOthers: text, others: [...covered, ...text] };
  }, [rawOthers, indexView]);
  const visible = useMemo(() => others.length ? [...images, ...others] : images, [images, others]);
  const choices = useMemo(() => ({ models: list.summary?.models ?? [], agents: list.summary?.agents ?? [], months: list.summary?.months ?? [] }), [list.summary]);
  const order = useMemo(() => visible.map(itemKey), [visible]);
  const byKey = useMemo(() => new Map(visible.map(item => [itemKey(item), item])), [visible]);
  const detailQuery = useItemDetail(api, open, active, !materials);
  const activeKey = open && itemKey(open);
  const position = activeKey ? order.indexOf(activeKey) : -1;
  const detail = detailQuery.isPlaceholderData ? undefined : detailQuery.data;
  const previousItem = position > 0 ? visible[position - 1] : undefined;
  const nextItem = position >= 0 ? visible[position + 1] : undefined;
  useEffect(() => {
    if (!active || !open || !isImageKind(open.kind)) return;
    let live = true;
    const decoded: HTMLImageElement[] = [];
    for (const item of [previousItem, nextItem]) {
      if (!item || !isImageKind(item.kind)) continue;
      const options = itemDetailOptions(api, item);
      void assetQueryClient.prefetchQuery(options).then(() => {
        if (!live) return;
        const data = assetQueryClient.getQueryData(options.queryKey);
        const url = data && detailImage(data)?.url;
        if (!url) return;
        const image = new Image(); decoded.push(image);
        image.decoding = 'async'; image.src = url;
        // A missing original is handled by the reader's thumbnail fallback, not by a background toast.
        void image.decode().catch(() => undefined);
      });
    }
    return () => { live = false; decoded.length = 0; };
  }, [active, open, api, previousItem, nextItem]);

  // The selection follows the saved state: an item that changed (moved to a project, renamed, archived) is kept with
  // its current revision, so a later delete or archive does not send an old snapshot.
  useEffect(() => { setSelected(current => refreshSelection(current, list.items)); }, [list.items]);

  // Scrolling near the end of what is loaded loads the next page (the grid asks).
  const loadMore = useRef(list.loadMore);
  loadMore.current = list.loadMore;
  const onNearEnd = useCallback(() => { if (active) loadMore.current(); }, [active]);

  // The grid keeps each list's place itself (VirtualGrid): another section opens at its own last place, or the top.
  const setView = useCallback((next: LibraryView) => {
    setScopeAll(false);
    if (sameView(next, view)) return;
    setViewState(next); setSelected(new Map()); setSelecting(false); setOpen(null); setEditing(false); anchor.current = null;
  }, [view]);

  // Shared collection invalidation also reaches the other (mounted but hidden) space.
  useLayoutEffect(() => {
    if (!collections.loaded) return;
    if ((view.type === 'collection' && !collections.user.some(folder => folder.id === view.id)) ||
        (view.type === 'project' && !collections.projects.some(project => project.id === view.id))) {
      setView(materials ? { type: 'category', category: 'references' } : DEFAULT_VIEW);
    }
  }, [collections.loaded, collections.user, collections.projects, view, setView, materials]);

  const clearFilters = (archived: ArchivedFilter = 'exclude') => {
    setFilters(NO_FILTERS); setArchivedFilter(archived); setHistoryTags([]); setReferenceFilter(NO_REFERENCE_FILTER); setPresetFilter('all');
  };
  const opener = useRef<HTMLElement | null>(null);
  const intent = useLibraryIntent(state => state.intent);
  useLayoutEffect(() => {
    if (!active || !intent || !consumeLibraryIntent(intent, materials)) return;
    setView(intent.view); clearFilters(intent.archived); setSearch(intent.query ?? '');
    setSelecting(false); setSelected(new Map()); setEditing(false); setTab(null); opener.current = null;
    setOpen(intent.open ?? null);
  }, [active, materials, intent, setView]);

  // Capture scenarios: a selection, a dialog or a menu that is open in the prototype's screenshot.
  useEffect(() => {
    if (!scenario || !list.items.length) return;
    if (scenario.selected && !selected.size) setSelected(new Map(list.items.filter(item => scenario.selected!.includes(item.id)).map(item => [itemKey(item), item])));
    if (scenario.tray && !tray.length) setTray(list.items.filter(item => scenario.tray!.includes(item.id)).flatMap(trayMembersOf));
    if (scenario.dialog === 'delete' && !dialog) setDialog({ type: 'delete', target: { kind: 'items', items: list.items.filter(item => scenario.selected?.includes(item.id)) } });
    if (scenario.click) { const timer = setTimeout(() => document.querySelector<HTMLElement>(`[data-capture="${scenario.click}"]`)?.click(), 700); return () => clearTimeout(timer); }
  }, [scenario, list.items.length]);
  // Host-backed large-library captures: load pages up to the middle image of the history, show it (and open it).
  const middleShown = useRef(false);
  useEffect(() => {
    if (!scenario?.hostMiddle || middleShown.current || !list.total) return;
    const middle = Math.floor(list.total / 2), item = list.items[middle];
    if (!item) { if (!list.loadingMore && list.hasMore) list.loadMore(); return; }
    middleShown.current = true;
    requestAnimationFrame(() => { grid.current?.reveal(itemKey(item)); if (scenario.hostMiddle === 'open') setOpen({ kind: item.kind, id: item.id }); });
  }, [scenario, list.items.length, list.total, list.loadingMore, list.hasMore]);
  useEffect(() => {
    if (!scenario?.importFile || !sampleImport) return;
    let live = true;
    void sampleImport().then(file => { if (live) setReferenceAdd({ kind: 'files', files: [file] }); });
    return () => { live = false; };
  }, [scenario]);

  // Keyboard: ⌘K search, Esc leaves selection then closes the drawer, ← → in the drawer.
  useEffect(() => {
    if (!active) return;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
      // Not while a dialog, menu, the settings dialog or the first-run guide is open over the page.
      if (shortcutsBlocked(document)) return;
      if (event.metaKey || event.ctrlKey) {
        if (event.key.toLowerCase() === 'k' && (materials || !open)) { event.preventDefault(); searchRef.current?.focus(); }
        return;
      }
      const typing = event.target instanceof HTMLElement && !!event.target.closest('input,textarea,select,[contenteditable="true"]');
      if (event.key === 'Escape' && !typing) { if (selecting) { setSelecting(false); setSelected(new Map()); } else if (open) closeDrawer(); return; }
      if (!typing && open && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) { const next = neighbour(order, `${open.kind}:${open.id}`, event.key === 'ArrowRight' ? 1 : -1); if (next) openKey(next); else if (event.key === 'ArrowRight' && list.hasMore) loadMore.current(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [active, materials, selecting, open, order, list.hasMore]);

  // The reader overlays an inert grid. Restore the last picture, not the tile that opened the reader.
  const closeDrawer = () => {
    const shown = open && itemKey(open), first = opener.current;
    setOpen(null); setEditing(false);
    requestAnimationFrame(() => {
      if (shown && grid.current?.reveal(shown)) { grid.current.focus(shown); return; }
      if (first?.isConnected) first.focus({ preventScroll: true });
    });
  };
  const resetNonce = useShellRoute(state => state.resetNonce);
  const seenReset = useRef(resetNonce);
  useLayoutEffect(() => {
    if (seenReset.current === resetNonce) return;
    seenReset.current = resetNonce;
    if (!active) return;
    if (open) closeDrawer();
    if (view.type === 'trash' || (!open && (view.type === 'project' || view.type === 'collection'))) {
      setView(materials ? { type: 'category', category: 'references' } : DEFAULT_VIEW);
    }
    if (scopeAll) { setScopeAll(false); setSearch(''); }
    setTab(null); setSelecting(false); setSelected(new Map()); setVersionsOf(null);
  }, [resetNonce, active]);
  const openKey = (key: string) => {
    const index = order.indexOf(key), item = visible[index];
    if (!item) return;
    setOpen({ kind: item.kind, id: item.id }); setEditing(false);
    if (index >= order.length - ARROW_LOOKAHEAD && list.hasMore) loadMore.current();
  };
  const onOpen = useCallback((item: AssetItem) => {
    opener.current = document.activeElement as HTMLElement | null; anchor.current = itemKey(item);
    setOpen({ kind: item.kind, id: item.id }); setEditing(false);
  }, []);
  const onSelect = useCallback((item: AssetItem, mode: 'toggle' | 'range') => {
    setSelecting(true);
    const key = itemKey(item);
    setSelected(current => {
      const next = new Map(current);
      if (mode === 'range') { for (const value of rangeSelection(order, anchor.current, key)) { const found = byKey.get(value); if (found) next.set(value, found); } }
      else if (next.has(key)) next.delete(key); else next.set(key, item);
      return next;
    });
    anchor.current = key;
  }, [order, byKey]);

  const fail = (failure: unknown) => showToast({ message: libraryErrorText(failure, t, lang), tone: 'danger' });
  const run = async (work: () => Promise<unknown>) => { try { await work(); } catch (failure) { fail(failure); } };
  const addToTray = useCallback((item: AssetItem) => { setTray(current => [...current, ...trayMembersOf(item)]); showToast({ message: t('tray.added'), tone: 'ok', durationMs: 1800 }); }, [t]);

  // ── Collections ──────────────────────────────────────────────────────────
  const inCollection = (item: AssetItem, collectionId: string) => (memberships.get(itemKey(item)) ?? []).includes(collectionId);
  const collectEntries = (items: AssetItem[], memberOf?: (collectionId: string) => boolean): MenuEntry[] => [
    ...(collections.user.length ? collections.user.map(collection => {
      const checked = items.length > 0 && items.every(item => memberOf ? memberOf(collection.id) : inCollection(item, collection.id));
      return { id: collection.id, icon: 'collection' as const, label: <MiddleName name={collection.name} />, checked, onSelect: () => void run(async () => {
        if (checked) await removeFromCollection(api, items, collection.id); else await addToCollection(api, items, collection.id);
        if (!checked) showToast({ message: t('sel.collected', { name: collection.name }), tone: 'ok' });
      }) };
    }) : [{ kind: 'heading' as const, id: 'none', label: t('d.collect.none') }]),
    { kind: 'separator', id: 'sep' },
    { id: 'new', icon: 'plus', label: t('d.collect.new'), onSelect: () => setDialog({ type: 'newCollection', items }) },
  ];
  const tileCollectEntries = useCallback((item: AssetItem) => collectEntries([item]), [collections.user, memberships, t]);
  const collectionMenu = (collection: AssetCollection): MenuEntry[] => [
    { id: 'rename', icon: 'edit', label: t('c.rename'), onSelect: () => setDialog({ type: 'renameCollection', collection }) },
    { id: 'delete', icon: 'trash', danger: true, label: t('coll.delete'), onSelect: () => setDialog({ type: 'deleteCollection', collection }) },
  ];
  const projectMenu = (project: AssetCollection): MenuEntry[] => [
    { id: 'rename', icon: 'edit', label: t('proj.rename'), onSelect: () => setDialog({ type: 'renameProject', project }) },
    { id: 'export', icon: 'download', label: t('proj.export'), onSelect: () => void run(async () => {
      // The outcome replaces the "exporting" toast in place (one toast, not two).
      const key = `project-export:${project.id}`;
      showToast({ message: lang => uiText(lang, 'proj.exporting'), key, durationMs: 0 });
      try {
        const result = await api.exportHistoryGroup?.(projectGroupId(project.id));
        showToast({ message: hostMessageText(result, lang), tone: (result as { ok?: boolean } | undefined)?.ok === false ? 'danger' : 'ok', key });
      } catch (failure) { showToast({ message: libraryErrorText(failure, t, lang), tone: 'danger', key }); }
    }) },
    { kind: 'separator', id: 'sep' },
    { id: 'delete', icon: 'trash', danger: true, label: t('proj.delete'), onSelect: () => setDialog({ type: 'deleteProject', project }) },
  ];

  // ── Using an image on the canvas ─────────────────────────────────────────
  // A reference is added beside the canvas's own (prompt, source and the other references stay); its toast opens the canvas.
  const addReference = (item: AssetItem, use?: ReferenceUse, current?: AssetDetail) => void run(async () => {
    const added = await addLibraryImageReference(api, item, use, current);
    showToast({ message: t(added === 'vibe' ? 'rf.addedVibe' : 'rf.addedPrecise', { name: itemTitle(item) }), tone: 'ok', action: { label: lang => uiText(lang, 'rf.goCanvas'), onClick: () => navigate('canvas') } });
  });
  const stageEntries = (withImage: WithImage): MenuEntry[] => {
    const stage = (mode: 'i2i' | 'inpaint' | 'enhance' | 'upscale' | 'director') => () => withImage(current => void run(async () => {
      navigate('canvas');
      await stageLibraryImage(api, current.item, mode, current);
    }));
    return [
      { id: 'i2i', icon: 'image', label: t('d.reuse.i2i'), onSelect: stage('i2i') },
      { id: 'inpaint', icon: 'brush', label: t('d.reuse.inpaint'), onSelect: stage('inpaint') },
      { kind: 'separator', id: 'sep-stage' },
      { id: 'enhance', icon: 'wand', label: t('d.reuse.enhance'), onSelect: stage('enhance') },
      { id: 'upscale', icon: 'fit', label: t('d.reuse.upscale'), onSelect: stage('upscale') },
      { id: 'director', icon: 'sparkle', label: t('d.reuse.director'), onSelect: stage('director') },
    ];
  };
  const referenceEntries = (withImage: WithImage): MenuEntry[] => [
    { id: 'as-precise', icon: 'image', label: t('d.reuse.asPrecise'), hint: t('d.reuse.asRefHint'), onSelect: () => withImage(current => addReference(current.item, 'precise', current)) },
    { id: 'as-vibe', icon: 'sparkle', label: t('d.reuse.asVibe'), hint: t('d.reuse.asRefHint'), onSelect: () => withImage(current => addReference(current.item, 'vibe', current)) },
  ];
  /** 复用到工作台 ▾ of a history image: its recipe, its recorded inputs, as a reference, as a 参考图, as a source. */
  const reuseEntries = (current: AssetDetail): MenuEntry[] => {
    const item = current.item, snapshot = item.payload?.inputSnapshot;
    const withImage: WithImage = action => action(current);
    const assetId = imageFromAssetDetail(current)?.assetId ?? item.preview?.assetId;
    return [
      { id: 'recipe', icon: 'canvas', label: t('d.reuse.recipe'), hint: t('d.reuse.recipeHint'), disabled: !item.payload?.params || isProcessedImage(item), onSelect: () => { paramsBefore.current = useAppStore.getState().params; setParamsItem(item.payload as HistoryItem); } },
      ...(hasInputSnapshot(snapshot) ? [{ id: 'restore-input', icon: 'refresh' as const, label: t('in.restore'), hint: t('in.restoreHint'), onSelect: () => void run(async () => {
        const done = await restoreInputSnapshot(api, item, snapshot);
        navigate('canvas'); showToast({ message: t('in.restored', { n: done.references }), tone: 'ok' });
      }) }] : []),
      { kind: 'separator', id: 'sep-ref' },
      ...referenceEntries(withImage),
      { id: 'save-ref', icon: 'star', label: t('d.reuse.saveRef'), disabled: !assetId, onSelect: () => setReferenceAdd({ kind: 'history', item, assetId: assetId! }) },
      { kind: 'separator', id: 'sep' },
      ...stageEntries(withImage),
    ];
  };
  /** The ▾ beside 加到工作台参考栏 of a 参考图: the other mode, then the canvas's source of a mode. */
  const referenceCanvasEntries = (withImage: WithImage): MenuEntry[] => [
    ...referenceEntries(withImage),
    { kind: 'separator', id: 'sep-src' },
    { kind: 'heading', id: 'src', label: t('rf.asSource') },
    ...stageEntries(withImage),
  ];
  const useOnCanvas = (item: AssetItem) => void run(async () => {
    await applyLibraryItem(item, 'base', useAppStore.getState(), window.naiDesktop, { field: 'positive' });
    navigate('canvas'); showToast({ message: t('pre.usedOnCanvas'), tone: 'ok' });
  });
  // 版本历史 › 用这一版: what the drawer's main action does, with that version's saved content.
  const projectNames = useMemo(() => new Map(collections.projects.map(value => [value.id, value.name])), [collections.projects]);
  const useVersion = async (item: AssetItem) => {
    const use = versionUse(item.kind);
    if (use === 'tray') {
      setVersionsOf(null);
      if (!isTrayView(view)) setView({ type: 'category', category: item.kind === 'tag' ? 'tags' : 'combos' });
      setTray(current => [...current, ...trayMembersOf(item)]);
      showToast({ message: t('ver.used', { n: item.revision }), tone: 'ok' });
      return;
    }
    if (use !== 'canvas') return;
    try {
      await applyLibraryItem(item, 'base', useAppStore.getState(), window.naiDesktop, { field: 'positive' });
      setVersionsOf(null); navigate('canvas'); showToast({ message: t('ver.used', { n: item.revision }), tone: 'ok' });
    } catch (failure) { fail(failure); }
  };

  // ── Selection actions ────────────────────────────────────────────────────
  const selection = [...selected.values()];
  const visibleKeys = useMemo(() => new Set(order), [order]);
  const outside = selection.filter(item => !visibleKeys.has(itemKey(item))).length;
  const allVisibleSelected = visible.length > 0 && visible.every(item => selected.has(itemKey(item)));
  // Export, censor and projects take generated images only (a 参考图's file belongs to its reference).
  const selectionHistory = materials ? [] : selection;
  const exportImages = (items: AssetItem[]) => void run(async () => {
    if (!api.exportAssetImages) return;
    if (items.length > 100) { showToast({ message: t('sel.exportTooMany'), tone: 'warn' }); return; }
    const result = await api.exportAssetImages({ items: items.map(item => ({ kind: item.kind, id: item.id, revision: item.revision })), stripMetadata: false });
    if (result.status === 'cancelled') showToast({ message: t('sel.exportCancelled') });
    else if (result.status === 'saved') showToast({ message: result.failed + result.skipped ? t('sel.exportPartial', { n: result.success, m: result.failed + result.skipped }) : t('sel.exported', { n: result.success }), tone: 'ok' });
    else showToast({ message: t('c.failed'), tone: 'danger' });
  });
  // Censor and export as JPG: the editor takes the images as they are now, in the order they were selected.
  const [censorItems, setCensorItems] = useState<AssetItem[] | null>(null);
  const censorImages = api.exportCensoredImage ? (items: AssetItem[]) => {
    if (items.length > 100) { showToast({ message: t('cz.tooMany'), tone: 'warn' }); return; }
    if (items.length) setCensorItems(items);
  } : undefined;
  const projectEntries: MenuEntry[] = [
    ...collections.projects.map(project => ({ id: project.id, icon: 'group' as const, label: <MiddleName name={project.name} />, onSelect: () => void run(async () => { await moveToProject(api, selectionHistory, project.id); showToast({ message: t('sel.moved', { name: project.name }), tone: 'ok' }); }) })),
    { kind: 'separator', id: 'sep' },
    { id: 'none', icon: 'x', label: t('sel.noProject'), onSelect: () => void run(async () => { await removeFromProjects(api, selectionHistory); showToast({ message: t('sel.removedFromProject'), tone: 'ok' }); }) },
  ];
  // 移入分组 of selected 参考图: their group changes, each with the revision it was selected at.
  const selectionReferences = selection.filter(item => item.kind === 'reference_preset');
  const moveReferences = (group: string) => void run(async () => {
    if (group) await ensureReferenceGroup(api, group, referenceGroups);
    for (const item of selectionReferences) await api.assetLibrary({ action: 'mutate', command: 'update', items: [{ kind: 'reference_preset', id: item.id, expectedRevision: item.revision }], patch: { group } });
    await invalidateAssetQueries();
    showToast({ message: group ? t('rf.movedTo', { name: group, n: selectionReferences.length }) : t('rf.movedNone', { n: selectionReferences.length }), tone: 'ok' });
  });
  const groupEntries: MenuEntry[] = [
    ...referenceGroups.map(group => ({ id: `group:${group}`, icon: 'group' as const, label: group, onSelect: () => moveReferences(group) })),
    { kind: 'separator', id: 'sep-g' },
    { id: 'group-none', icon: 'x', label: t('rf.group.none'), onSelect: () => moveReferences('') },
    { id: 'group-new', icon: 'plus', label: t('rf.group.new'), onSelect: () => setDialog({ type: 'newReferenceGroup', onName: moveReferences }) },
  ];
  const allArchived = selection.length > 0 && selection.every(item => item.archived);
  // Undo restores every entry the deletion created (500 per request); the toast says what it could not name.
  const deletedToast = ({ summary, trashIds, unnamed }: DeletedResult, onUndone?: (restored: number) => void) => {
    const undo = () => void run(async () => {
      const result = await restoreListed(api, trashIds);
      onUndone?.(result.restored);
      showToast({ message: unnamed > 0 ? t('del.undonePartial', { n: result.restored, m: unnamed }) : result.gone > 0 ? t('del.undoneGone', { n: result.restored, m: result.gone }) : t('del.undone'), tone: unnamed || result.gone ? 'warn' : 'ok' });
    });
    // Long-lived (8 s, with Undo): its text follows a language switch (step 4c1).
    showToast({ message: lang => summary.count === 1 ? uiText(lang, 'del.done') : uiText(lang, 'del.doneMany', { n: summary.count }), tone: 'ok', durationMs: 8000, ...(trashIds.length ? { action: { label: lang => uiText(lang, 'c.undo'), onClick: undo } } : {}) });
  };
  // Do not take over if the user paged elsewhere while an archive request was in flight.
  const advance = (item: AssetItem, next: Pick<AssetItem, 'kind' | 'id'> | null) => {
    setOpen(current => current && itemKey(current) === itemKey(item) ? next : current);
  };
  const onDeleted = (result: DeletedResult) => {
    setDialog(null); setSelected(new Map()); setSelecting(false);
    if (open && dialog?.type === 'delete' && dialog.target.kind === 'items') {
      const removed = dialog.target.items.find(item => itemKey(item) === itemKey(open));
      if (removed) advance(removed, dialog.next ?? null);
    }
    deletedToast(result);
  };

  // ── View heading, actions and content ────────────────────────────────────
  const collection = view.type === 'collection' ? collections.user.find(value => value.id === view.id) : undefined;
  const project = view.type === 'project' ? collections.projects.find(value => value.id === view.id) : undefined;
  const title = view.type === 'collection' ? t('lib.title.collection', { name: collection?.name ?? '' }) : view.type === 'project' ? t('lib.title.project', { name: project?.name ?? '' }) : view.type === 'category' ? t(`side.${view.category}`) : t('tr.title');
  const freshCount = materials && filtering ? t('lib.count.filtered', { n: list.total })
    : !materials || isReferenceView(view) ? t('lib.count.images', { n: list.total }) : t('lib.count.items', { n: list.total });
  // While another list of the same section loads (new filter or search) the header keeps the last count instead of a
  // passing "0"; another section shows 正在读取… until its count is known.
  const lastCount = useRef<{ view: string; text: string } | null>(null);
  if (!list.loading) lastCount.current = { view: viewKey(view), text: freshCount };
  const countText = list.loading ? (lastCount.current?.view === viewKey(view) ? lastCount.current.text : t('c.loading')) : freshCount;
  const selectedMaterials = selection.filter(item => item.kind === 'tag' || item.kind === 'combo' || item.kind === 'note');
  const moreEntries: MenuEntry[] = [
    ...(project ? [...projectMenu(project), { kind: 'separator' as const, id: 'sep-p' }] : []),
    ...(collection ? [...collectionMenu(collection), { kind: 'separator' as const, id: 'sep-c' }] : []),
    // .nairp (the mobile apps' reference archive): every 参考图, or the group the view shows.
    ...(isReferenceView(view) ? [
      { id: 'export-nairp', icon: 'download' as const, label: t('rf.exportNairp'), onSelect: () => exportNairp() },
      ...(referenceFilter.group ? [{ id: 'export-nairp-group', icon: 'download' as const, label: t('rf.exportGroup', { name: referenceFilter.group }), onSelect: () => exportNairp(referenceFilter.group!) }] : []),
      { kind: 'separator' as const, id: 'sep-r' }] : []),
    // 素材 JSON (step 4c1): tags, combos and notes with their local covers, the same file Settings › Storage reads.
    ...(view.type === 'category' && (view.category === 'tags' || view.category === 'combos' || view.category === 'notes') ? [
      { id: 'mj-export', icon: 'download' as const, label: selectedMaterials.length ? t('mj.exportSel', { n: selectedMaterials.length }) : t('mj.export'), onSelect: () => void exportMaterials() },
      { id: 'mj-import', icon: 'upload' as const, label: t('mj.import'), onSelect: () => backupInput.current?.click() },
      { kind: 'separator' as const, id: 'sep-mj' }] : []),
    { id: 'archived', icon: 'archive', label: t('lib.m.clearArchived'), onSelect: () => setDialog({ type: 'delete', target: { kind: 'archived' } }) },
    { id: 'refresh', icon: 'refresh', label: t('lib.m.refresh'), onSelect: () => void invalidateAssetQueries() },
  ];
  const exportMaterials = () => run(async () => {
    const { data, coversLeftOut } = await exportLibraryBackup(api, selectedMaterials.length ? selectedMaterials.map(item => item.id) : undefined);
    saveJsonFile(data, 'novelai-material-library.json');
    showToast({ message: [t('mj.exported', { n: data.entries.length }), coversLeftOut ? t('set.st.libCoversOut', { n: coversLeftOut }) : ''].filter(Boolean).join(' · '), tone: 'ok' });
  });
  const chooseBackup = async (chosen: File) => {
    if (chosen.size > LIBRARY_BACKUP_MAX_BYTES) { showToast({ message: t('set.st.libTooBig'), tone: 'danger' }); return; }
    const parsed = parseLibraryBackup(await chosen.text());
    if (!parsed.ok) showToast({ message: backupParseText(parsed, t), tone: 'danger' }); else setBackup(parsed.data);
  };
  const importNairp = () => void run(async () => {
    const result = await window.naiDesktop.prepareReferenceImport();
    if (result.ok && result.importId) setReferenceImport(result);
    else if (!result.canceled) showToast({ message: hostMessageText(result, lang, t('rpi.previewFailed')), tone: 'danger' });
  });
  const exportNairp = (group?: string) => void run(async () => {
    const result = await window.naiDesktop.exportReferencePresets(group !== undefined ? { group } : undefined);
    if ((result as { canceled?: boolean }).canceled) return;
    showToast({ message: result.ok ? t('rf.exported') : hostMessageText(result, lang), tone: result.ok ? 'ok' : 'danger' });
  });
  const categoryActions: ReactNode = view.type !== 'category' ? null
    : view.category === 'references' ? <>
      <Button icon="upload" onClick={importNairp} data-testid="reference-import-nairp">{t('rf.importNairp')}</Button>
      <Button variant="primary" icon="plus" onClick={() => fileInput.current?.click()} data-testid="reference-add">{t('rf.add')}</Button>
    </>
    : view.category === 'tags' ? <Button variant="primary" icon="plus" onClick={() => setDialog({ type: 'create', kind: 'tag' })}>{t('tag.add')}</Button>
    : view.category === 'combos' ? <Button variant="primary" icon="plus" onClick={() => setDialog({ type: 'create', kind: 'combo' })}>{t('combo.new')}</Button>
    : view.category === 'notes' ? <Button variant="primary" icon="plus" onClick={() => setDialog({ type: 'create', kind: 'note' })}>{t('note.new')}</Button>
    : view.category === 'presets' ? <>
      <MenuButton label={t('pre.new')} placement="bottom-end" entries={[
        { id: 'style', icon: 'preset', label: t('edit.newStyle'), onSelect: () => setDialog({ type: 'create', kind: 'style_preset' }) },
        { id: 'positive', icon: 'preset', label: t('edit.newPositive'), onSelect: () => setDialog({ type: 'create', kind: 'positive_preset' }) },
        { id: 'chunk', icon: 'preset', label: t('edit.newChunk'), onSelect: () => setDialog({ type: 'create', kind: 'prompt_chunk' }) },
      ]}>{trigger => <Button {...trigger} variant="primary" icon="plus">{t('pre.new')}</Button>}</MenuButton>
    </> : null;
  // Image files dropped on (or chosen in) the 参考图 view open 添加参考图.
  const onFiles = (files: File[]) => {
    const { accepted, refused } = acceptReferenceFiles(files, t);
    for (const message of refused) showToast({ message, tone: 'warn' });
    if (accepted.length) setReferenceAdd({ kind: 'files', files: accepted });
  };

  const emptyState = () => {
    if (query || filtering) return <EmptyState icon="search" title={t('empty.search.t')} body={t('empty.search.d')} action={filtering ? <Button size="sm" onClick={() => clearFilters()}>{t('lib.f.clear')}</Button> : undefined} />;
    if (view.type === 'collection') return <EmptyState icon="collection" title={t('empty.collection.t')} body={t('empty.collection.d')} />;
    if (view.type === 'project') return <EmptyState icon="group" title={t('empty.project.t')} body={t('empty.project.d', { name: project?.name ?? '' })} />;
    if (view.type === 'category') { const key = view.category; return <EmptyState icon={EMPTY_ICONS[view.category]} title={t(`empty.${key}.t`)} body={t(`empty.${key}.d`)} action={!materials ? <Button icon="canvas" onClick={() => navigate('canvas')}>{t('rf.goCanvas')}</Button> : undefined} />; }
    return null;
  };

  const imageView = isImageView(view) && (!materials || isReferenceView(view) || images.length > 0);
  const references = isReferenceView(view);

  // The grid's sections: images by day (day counts from the host's summary), then the cards of the other kinds.
  const days = list.summary?.days;
  const sections = useMemo<LayoutSection[]>(() => {
    const out: LayoutSection[] = [];
    if (images.length) {
      // 参考图 are one wall of images (no day headings); the other image views go by day.
      const groups: DayGroup[] = materials ? [{ key: 'all', day: 'all', label: '', items: images }] : dayGroups(images, lang);
      // The host counts the whole day; a day split over two groups (mixed time zones) counts what each group holds.
      out.push({ type: 'days', headings: !materials, groups: groups.map(group => ({ key: group.key, label: group.label, count: group.split || materials ? group.items.length : days?.get(group.day) ?? group.items.length, items: group.items.map(item => ({ key: itemKey(item), aspect: imageAspect(item) })) })) });
    }
    if (others.length) {
      if (images.length) out.push({ type: 'heading', key: 'other', label: t('lib.otherKinds') });
      if (!indexView && coveredOthers.length && textOthers.length) {
        out.push({ type: 'cards', index: false, items: coveredOthers.map(item => ({ key: itemKey(item), estimate: cardEstimate(item) })) });
        out.push({ type: 'cards', index: false, items: textOthers.map(item => ({ key: itemKey(item), estimate: cardEstimate(item) })) });
      } else {
        out.push({ type: 'cards', index: indexView, items: others.map(item => ({ key: itemKey(item), estimate: indexView ? () => 74 : cardEstimate(item) })) });
      }
    }
    return out;
  }, [images, others, coveredOthers, textOthers, materials, indexView, days, lang, today, t]);
  const selectedKeys = useMemo(() => new Set(selected.keys()), [selected]);
  let content: ReactNode;
  if (searchAll) content = <SearchAll active={active} api={api} query={query} archived={archivedFilter}
    onOpen={item => openInLibrary({ open: { kind: item.kind, id: item.id }, query, archived: archivedFilter })}
    onShowAll={category => openInLibrary({ view: { type: 'category', category }, query, archived: archivedFilter })} />;
  else if (list.loading && !list.items.length) content = <p className="lib-wait" role="status"><Spinner size={16} /> {t('c.loading')}</p>;
  else if (list.error && !list.items.length) content = <p className="lib-error" role="alert">{t('lib.loadFailed')} · {libraryErrorText(list.error, t, lang)} <Button size="sm" variant="ghost" onClick={list.refetch}>{t('c.retry')}</Button></p>;
  else if (!visible.length) content = emptyState();
  else content = <VirtualGrid handle={grid} api={api} scrollRef={scrollRef} sections={sections} items={visible} gallery={!materials} byDay={byDay} onFirstVisible={materials ? undefined : reportDate} rowHeight={ROW_HEIGHTS[size]} listKey={listKey}
    selected={selectedKeys} selecting={selecting} activeKey={materials ? activeKey : null} memberships={memberships} batches={batches}
    onOpen={onOpen} onSelect={onSelect} collectEntries={tileCollectEntries} onAddToTray={isTrayView(view) ? addToTray : undefined}
    hasMore={list.hasMore} onNearEnd={onNearEnd} />;

  const shownItem = detail?.item ?? (activeKey ? byKey.get(activeKey) : undefined);
  const drawerMenu: MenuEntry[] = shownItem ? [
    ...(!materials && detail ? [
      { id: 'export', icon: 'download' as const, label: t('d.export'), onSelect: () => exportImages([detail.item]) },
      ...(censorImages && detailImage(detail) ? [{ id: 'censor', icon: 'mosaic' as const, label: t('cz.open'), onSelect: () => censorImages([detail.item]) }] : []),
    ] : []),
    ...(shownItem.kind === 'history' ? [{ id: 'rename', icon: 'edit' as const, label: t('d.m.rename'), onSelect: () => setDialog({ type: 'renameItem', item: shownItem }) }] : []),
    ...(detail && detailImage(detail)?.filePath && api.openInExplorer ? [{ id: 'reveal', icon: 'folder' as const, label: t('d.m.reveal'), onSelect: () => void api.openInExplorer!(detailImage(detail)!.filePath!) }] : []),
    { id: 'versions', icon: 'history', label: t('d.m.versions'), disabled: !detail, onSelect: () => setVersionsOf(itemKey(shownItem)) },
    { id: 'archive', icon: 'archive', label: shownItem.archived ? t('d.m.unarchive') : t('d.m.archive'), onSelect: () => void run(async () => {
      const next = afterRemoval(visible, position);
      await setArchived(api, [shownItem], !shownItem.archived);
      if (!materials && (!shownItem.archived || archivedFilter === 'only')) advance(shownItem, next);
      showToast({ message: shownItem.archived ? t('d.unarchived') : t('d.archived'), tone: 'ok' });
    }) },
    { kind: 'separator', id: 'sep' },
    { id: 'delete', icon: 'trash', danger: true, label: t('d.delete'), onSelect: () => setDialog({ type: 'delete', target: { kind: 'items', items: [shownItem] }, next: materials ? null : afterRemoval(visible, position) }) },
  ] : [];
  const userMemberOf = (collectionId: string) => !!detail?.memberships?.some(value => value.namespace === 'user' && `user:${value.collectionId}` === collectionId);
  const menu = shownItem && <MenuButton label={t('d.m.menu')} entries={drawerMenu} placement="bottom-end">{trigger => <IconButton {...trigger} icon="more" disabled={detailQuery.isPlaceholderData} label={t('d.m.menu')} />}</MenuButton>;
  const imageActions = {
    onPrev: position > 0 ? () => openKey(order[position - 1]) : undefined,
    onNext: position >= 0 && position + 1 < order.length ? () => openKey(order[position + 1]) : undefined,
    collectEntries: detail ? collectEntries([detail.item], userMemberOf) : [],
    collected: !!detail?.memberships?.some(value => value.namespace === 'user'),
  };
  // A previous result is paint only: every action that could write it is inert until the new detail arrives.
  const reader = !materials && open ? detailQuery.data : undefined;
  const details = reader ? <ImageDetail {...imageActions} api={api} pending={detailQuery.isPlaceholderData} detail={reader} batches={batches} projects={collections.projects} collections={collections.user} tab={tab} onTab={setTab}
        reuseEntries={reuseEntries(reader)} onOpenQueue={() => { const id = imageFacts(reader.item).batchId; if (id) openQueueBatch(id); }} onOpenItem={open => openInLibrary({ open })} />
    : !detail ? (detailQuery.error ? <p className="lib-sect lib-error" role="alert">{t('d.gone')}</p> : <p className="lib-sect lib-wait" role="status"><Spinner size={16} /> {t('c.loading')}</p>)
    : detail.item.kind === 'reference_preset' ? <ReferenceDetail {...imageActions} api={api} detail={detail} onAddToCanvas={item => addReference(item)} canvasEntries={referenceCanvasEntries}
        onDelete={() => setDialog({ type: 'delete', target: { kind: 'items', items: [detail.item] } })} onOpenHistory={item => openInLibrary({ open: { kind: 'history', id: item.id } })} />
    : <MaterialDetail key={detail.item.id} api={api} detail={detail} onAddToTray={isTrayView(view) || detail.item.kind === 'tag' || detail.item.kind === 'combo' ? item => { if (!isTrayView(view)) setView({ type: 'category', category: item.kind === 'tag' ? 'tags' : 'combos' }); addToTray(item); } : undefined}
        onUseOnCanvas={useOnCanvas} onDelete={() => setDialog({ type: 'delete', target: { kind: 'items', items: [detail.item] } })} editing={editing} onEditing={setEditing} />;
  const dateRange = rowDates ?? [images[0]?.createdAt, images[0]?.createdAt];
  const heading = <div className="lib-head">
    <h1 data-testid={materials ? undefined : 'gallery-title'}><MiddleName name={title} /></h1>
    {!materials && <Button variant="ghost" icon="folder" size="sm" aria-expanded={showDirectory} data-testid="gallery-directory" onClick={() => setShowDirectory(value => !value)}>{t('lib.directory')}</Button>}
    {!searchAll && <span className="ui-muted ui-num" aria-busy={list.loading} data-testid="library-count">{countText}</span>}
    {!materials && !byDay && images.length > 0 && <time dateTime={dateRange[0]} data-testid="gallery-date">{rowDate(dateRange[0], dateRange[1], lang)}</time>}
  </div>;

  return <div className={clsx('ui-scope lib', materials ? 'lib-materials' : 'lib-gallery', indexView && 'is-index')} data-testid={materials ? 'materials-page' : 'library-page'}>
    {directoryVisible && <Sidebar view={view} onView={setView} counts={counts} collections={collections.user} memberCounts={collections.counts} workCounts={collections.workCounts}
      collectionMenu={collectionMenu} onNewCollection={() => setDialog({ type: 'newCollection' })}
      gallery={materials ? undefined : { projects: collections.projects, projectMenu, onNewProject: () => setDialog({ type: 'newProject' }), inert: !!open }} />}
    {view.type === 'trash' ? <div className="lib-main"><TrashView api={api} active={active} initialSelected={scenario?.trashSelected} initialPurge={scenario?.dialog === 'purge'} initialEmpty={scenario?.trashEmpty} /></div>
      : <div inert={!materials && !!open} className={clsx('lib-main', dropOver && 'is-drop')} onDragOver={references ? event => { if (!event.dataTransfer.types.includes('Files')) return; event.preventDefault(); setDropOver(true); } : undefined}
        onDragLeave={references ? event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropOver(false); } : undefined}
        onDrop={references ? event => { event.preventDefault(); setDropOver(false); onFiles([...event.dataTransfer.files]); } : undefined}>
        <Toolbar heading={heading} byDay={byDay} onByDay={setByDay} api={api} search={search} onSearch={setSearch} searchRef={searchRef} archived={archivedFilter} onArchived={setArchivedFilter}
          scopeAll={searchAll} onScopeAll={setScopeAll} onAddTag={hasImageFilters(view) ? tag => setHistoryTags(current => current.some(value => value.toLowerCase() === tag.toLowerCase()) ? current : [...current, tag].slice(0, 30)) : undefined}
          filters={hasImageFilters(view) ? filters : undefined} onFilters={setFilters} choices={choices}
          size={imageView ? size : undefined} onSize={setSize} selecting={selecting} onToggleSelecting={() => { setSelecting(value => !value); setSelected(new Map()); }}
          actions={categoryActions} moreEntries={moreEntries} />
        {tagFilters && !searchAll && <div className="lib-tagchips" role="group" aria-label={t('lib.tags.label')} data-testid="library-tag-filters">
          {tagFilters.map(tag => <Chip key={tag} active icon="tag" aria-label={t('lib.tags.remove', { tag })} onClick={() => setHistoryTags(current => current.filter(value => value !== tag))} data-testid={`library-tag-${tag}`}><span className="ui-mono">{tag}</span> ×</Chip>)}
          {tagFilters.length > 1 && <Seg<'all' | 'any'> size="sm" label={t('lib.tags.label')} value={tagMatch} onChange={setTagMatch} options={[{ value: 'all', label: t('lib.tags.all') }, { value: 'any', label: t('lib.tags.any') }]} />}
          <Button size="sm" variant="ghost" onClick={() => setHistoryTags([])}>{t('lib.tags.clear')}</Button>
        </div>}
        <div className="lib-scroll" ref={scrollRef}>
          {references && !searchAll && <ReferenceFilters groups={referenceGroups} value={referenceFilter} onChange={setReferenceFilter} />}
          {!searchAll && view.type === 'category' && view.category === 'presets' && <div className="lib-subchips" role="group" aria-label={t('pre.filter')}>{PRESET_FILTERS.map(value => <button key={value} type="button" className={clsx('ui-chip', presetFilter === value && 'ui-chip--on')} aria-pressed={presetFilter === value} onClick={() => setPresetFilter(value)}>{t(value === 'all' ? 'pre.all' : `pre.kind.${value}`)}</button>)}</div>}
          {content}
          {list.loadingMore && <p className="lib-wait" role="status"><Spinner size={14} /> {t('lib.loadingMore')}</p>}
        </div>
        {selecting && !searchAll && <SelectionBar count={selection.length} outside={outside} allSelected={allVisibleSelected} loaded={list.hasMore ? visible.length : undefined} onAll={() => setSelected(current => allVisibleSelected ? new Map() : new Map([...current, ...visible.map(item => [itemKey(item), item] as const)]))}
          collectEntries={collectEntries(selection)} projectEntries={selectionHistory.length ? projectEntries : undefined} groupEntries={selectionReferences.length ? groupEntries : undefined}
          onExport={selectionHistory.length ? () => exportImages(selectionHistory) : undefined} onCensor={censorImages && selectionHistory.length ? () => censorImages(selectionHistory) : undefined}
          archived={allArchived} onArchive={() => void run(async () => { await setArchived(api, selection, !allArchived); showToast({ message: allArchived ? t('sel.unarchived', { n: selection.length }) : t('sel.archived', { n: selection.length }), tone: 'ok' }); setSelected(new Map()); })}
          onDelete={() => setDialog({ type: 'delete', target: { kind: 'items', items: selection, outside } })} onDone={() => { setSelecting(false); setSelected(new Map()); }} />}
        {!selecting && !searchAll && materials && !references && tray.length > 0 && <ComboTray api={api} members={tray} onChange={setTray} onApplied={() => navigate('canvas')} />}
      </div>}
    {open && (materials ? <Drawer className="lib-drawer" title={shownItem && <>{itemTitle(shownItem)}{hasUnsavedDraft(shownItem) && <Tag tone="warn">{t('edit.unsaved')}</Tag>}</>}
      label={t('d.label')} closeLabel={t('c.close')} onClose={closeDrawer} actions={menu}>{details}</Drawer>
      : <section className="lib-reader" ref={focusReader} tabIndex={-1} data-history-id={open.id} aria-label={t('d.label')}>
        <div className="lib-reader-back">
          <Button icon="left" variant="ghost" onClick={closeDrawer} data-testid="gallery-back">{t('d.back')}</Button>
          {position >= 0 && <span className="ui-muted ui-num">{position + 1} / {list.total}</span>}
        </div>
        {details}{menu}
      </section>)}
    {materials && <input ref={fileInput} type="file" hidden multiple accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" aria-label={t('rf.add')} data-testid="reference-files" onChange={event => { const files = [...(event.target.files ?? [])]; event.target.value = ''; if (files.length) onFiles(files); }} />}
    {dialog && <PageDialogs api={api} dialog={dialog} t={t} onClose={() => setDialog(null)} onDeleted={onDeleted} onPartial={deletedToast} onView={setView} currentView={view}
      onOpenItem={item => { setDialog(null); setOpen(item); }} />}
    {censorItems && <CensorEditor api={api} items={censorItems} onClose={() => setCensorItems(null)} />}
    {referenceAdd && <AddReferenceDialog api={api} source={referenceAdd} initialGroup={referenceFilter.group ?? ''} onClose={() => setReferenceAdd(null)}
      onSaved={items => { if (items.length === 1 && isReferenceView(view)) { setOpen({ kind: 'reference_preset', id: items[0].id }); setEditing(false); } }} />}
    {paramsItem && <HistoryParametersDialog item={paramsItem} onClose={() => { setParamsItem(null); if (useAppStore.getState().params !== paramsBefore.current) { navigate('canvas'); showToast({ message: t('d.applied'), tone: 'ok' }); } }} />}
    {detail && versionsOf === itemKey(detail.item) && <VersionHistory api={api} current={detail.item} projects={projectNames} onClose={() => setVersionsOf(null)} onUse={useVersion} />}
    {materials && <input ref={backupInput} type="file" hidden accept="application/json,.json" aria-label={t('mj.import')} data-testid="library-backup-file"
      onChange={event => { const chosen = event.target.files?.[0]; event.target.value = ''; if (chosen) void chooseBackup(chosen); }} />}
    {backup && <LibraryBackupImport api={api} data={backup} onClose={() => setBackup(null)}
      onDone={result => { setBackup(null); showToast({ message: backupImportText(result, t, lang === 'zh' ? 'zh-CN' : 'en-US'), tone: result.error ? 'warn' : 'ok', durationMs: 8000 }); }} />}
    {referenceImport && <ReferenceImportReview preview={referenceImport} onClose={() => setReferenceImport(null)} onCommitted={async () => { await invalidateAssetQueries(); }} />}
  </div>;
}

function PageDialogs({ api, dialog, t, onClose, onDeleted, onPartial, onView, currentView, onOpenItem }: { api: LibraryApi; dialog: PageDialog; t: UiText; onClose(): void; onDeleted(result: DeletedResult): void; onPartial(result: DeletedResult, onUndone: (restored: number) => void): void; onView(view: LibraryView): void; currentView: LibraryView; onOpenItem(item: { kind: AssetItem['kind']; id: string }): void }) {
  const { lang } = useUiText();
  const [busy, setBusy] = useState(false);
  const store = useAppStore.getState;
  switch (dialog.type) {
    case 'delete': return <DeleteDialog api={api} target={dialog.target} onClose={onClose} onDeleted={onDeleted} onPartial={onPartial} />;
    case 'create': return <CreateDialog api={api} kind={dialog.kind} onClose={onClose} onCreated={onOpenItem} />;
    case 'newReferenceGroup': return <NameDialog title={t('rf.group.newTitle')} label={t('rf.group')} confirmLabel={t('c.create')} onClose={onClose} onSubmit={async name => { dialog.onName(name.trim()); onClose(); }} />;
    case 'newCollection': return <NameDialog title={t('coll.createTitle')} label={t('coll.namePlaceholder')} confirmLabel={t('c.create')} onClose={onClose} onSubmit={async name => {
      const result = await createCollection(api, name);
      if (dialog.items?.length) await addToCollection(api, dialog.items, result.collection.id);
      showToast({ message: dialog.items?.length ? t('sel.collected', { name }) : t('coll.created', { name }), tone: 'ok' }); onClose();
    }} />;
    case 'renameCollection': return <NameDialog title={t('coll.renameTitle')} label={t('coll.namePlaceholder')} initial={dialog.collection.name} confirmLabel={t('c.save')} onClose={onClose} onSubmit={async name => { await renameCollection(api, dialog.collection.id, name); onClose(); }} />;
    case 'newProject': return <NameDialog title={t('side.newProject')} label={t('c.name')} confirmLabel={t('c.create')} onClose={onClose} onSubmit={async name => {
      const groups = await api.createHistoryGroup!(name);
      useAppStore.setState({ historyGroups: groups }); await invalidateAssetQueries();
      const group = groups.find(value => value.name.toLowerCase() === name.toLowerCase());
      if (group) onView({ type: 'project', id: `history:${group.id}` });
      onClose();
    }} />;
    case 'renameProject': return <NameDialog title={t('proj.renameTitle')} label={t('c.name')} hint={t('proj.renameHint')} initial={dialog.project.name} confirmLabel={t('c.save')} onClose={onClose} onSubmit={async name => {
      const groups = await api.renameHistoryGroup!(projectGroupId(dialog.project.id), name);
      useAppStore.setState({ historyGroups: groups }); await invalidateAssetQueries();
      showToast({ message: t('proj.renamed', { name }), tone: 'ok' }); onClose();
    }} />;
    case 'renameItem': return <NameDialog title={t('d.renameTitle')} label={t('c.name')} hint={t('d.renameHint')} initial={itemTitle(dialog.item).replace(/\.(png|jpe?g|webp)$/i, '')} confirmLabel={t('c.save')} onClose={onClose} onSubmit={async name => {
      const result = await api.renameHistoryItem!(dialog.item.id, name);
      if (!result.ok) throw Object.assign(new Error(result.message || t('c.failed')), result);
      await invalidateAssetQueries(); showToast({ message: t('d.renamed'), tone: 'ok' }); onClose();
    }} />;
    case 'deleteProject': return <ConfirmProjectDelete api={api} t={t} dialog={dialog} busy={busy} onClose={onClose} onConfirm={async () => {
      setBusy(true);
      try {
        const id = projectGroupId(dialog.project.id), groups = await api.deleteHistoryGroup!(id);
        const state = store(); const generationGroupId = state.generationGroupId === id ? '' : state.generationGroupId;
        useAppStore.setState({ historyGroups: groups, selectedGroupId: state.selectedGroupId === id ? '' : state.selectedGroupId, generationGroupId, settings: state.settings ? { ...state.settings, generationGroupId } : state.settings });
        await invalidateAssetQueries();
        if (currentView.type === 'project' && currentView.id === dialog.project.id) onView({ type: 'category', category: 'history' });
        showToast({ message: t('proj.deleted'), tone: 'ok' }); onClose();
      } catch (failure) { showToast({ message: libraryErrorText(failure, t, lang), tone: 'danger' }); setBusy(false); }
    }} />;
    case 'deleteCollection': return <ConfirmCollectionDelete api={api} t={t} dialog={dialog} onClose={onClose} onDone={trashId => {
      if (currentView.type === 'collection' && currentView.id === dialog.collection.id) onView({ type: 'category', category: currentView.materials ? 'references' : 'history' });
      showToast({ message: lang => uiText(lang, 'coll.deleted'), tone: 'ok', durationMs: 8000, ...(trashId ? { action: { label: lang => uiText(lang, 'c.undo'), onClick: () => { void restoreListed(api, [trashId]).then(() => showToast({ message: t('del.undone'), tone: 'ok' })).catch(failure => showToast({ message: libraryErrorText(failure, t, lang), tone: 'danger' })); } } } : {}) });
      onClose();
    }} />;
  }
}

/**
 * Deleting a project only dissolves it (its images stay and leave the project); the project itself does not go to
 * Recently deleted. The image count is read from the host when the dialog opens.
 */
function ConfirmProjectDelete({ api, t, dialog, busy, onClose, onConfirm }: { api: LibraryApi; t: UiText; dialog: { project: AssetCollection }; busy: boolean; onClose(): void; onConfirm(): void }) {
  const [members, setMembers] = useState<number | null | 'unknown'>(null);
  useEffect(() => {
    let live = true;
    api.assetLibrary({ action: 'list', collectionId: dialog.project.id, kinds: ['history'], includeArchived: true, limit: 1 })
      .then((list: { total?: number }) => { if (live) setMembers(Number.isSafeInteger(list?.total) ? Number(list.total) : 'unknown'); }, () => { if (live) setMembers('unknown'); });
    return () => { live = false; };
  }, []);
  return <ConfirmDialogLite open tone="danger" icon="group" busy={busy || members === null} title={t('proj.deleteTitle', { name: dialog.project.name })}
    description={members === null ? t('proj.counting') : members === 'unknown' ? t('proj.deleteBodyNoCount') : t('proj.deleteBody', { n: members })} confirmLabel={t('proj.deleteConfirm')} cancelLabel={t('c.cancel')} onCancel={onClose} onConfirm={onConfirm} />;
}

/** The collection's member count comes from the host's preview (it moves to Recently deleted; its items stay); no preview, no delete. */
function ConfirmCollectionDelete({ api, t, dialog, onClose, onDone }: { api: LibraryApi; t: UiText; dialog: { collection: AssetCollection }; onClose(): void; onDone(trashId?: string): void }) {
  const { lang } = useUiText();
  const [members, setMembers] = useState<number | null>(null);
  const [failed, setFailed] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    let live = true;
    setMembers(null); setFailed('');
    previewDeleteCollection(api, dialog.collection.id).then(result => {
      if (!live) return;
      const value = result.collections?.[0]?.members;
      if (Number.isSafeInteger(value)) setMembers(Number(value)); else setFailed(t('coll.previewFailed'));
    }, failure => { if (live) setFailed(`${t('coll.previewFailed')} ${libraryErrorText(failure, t, lang)}`); });
    return () => { live = false; };
  }, [attempt]);
  const confirm = async () => {
    if (members === null || busy) return;
    setBusy(true);
    try { const result = await commitDeleteCollection(api, dialog.collection.id); onDone(result.collections?.[0]?.trashId); }
    catch (failure) { showToast({ message: libraryErrorText(failure, t, lang), tone: 'danger' }); setBusy(false); }
  };
  return <Dialog open onClose={onClose} busy={busy} tone="danger" icon="collection" title={t('coll.deleteTitle', { name: dialog.collection.name })} initialFocusRef={cancelRef}
    description={members === null ? undefined : t('coll.deleteBody', { n: members })}
    footer={<><Button ref={cancelRef} onClick={onClose} disabled={busy}>{t('c.cancel')}</Button><Button variant="danger" icon="trash" busy={busy} disabled={members === null} onClick={() => void confirm()}>{t('c.delete')}</Button></>}>
    {members === null && !failed && <p className="lib-del-wait" role="status"><Spinner size={16} />{t('del.checking')}</p>}
    {failed && <div className="lib-error" role="alert"><p>{failed}</p><Button size="sm" variant="ghost" icon="refresh" onClick={() => setAttempt(value => value + 1)}>{t('c.retry')}</Button></div>}
  </Dialog>;
}

/** The 参考图 view's filters: its group (every group, Ungrouped, one group) and its reference mode. */
function ReferenceFilters({ groups, value, onChange }: { groups: readonly string[]; value: ReferenceFilter; onChange(next: ReferenceFilter): void }) {
  const { t } = useUiText();
  const groupLabel = value.group === null ? t('rf.group.all') : value.group === '' ? t('rf.group.none') : value.group;
  const groupEntries: MenuEntry[] = [
    { id: 'all', label: t('rf.group.all'), checked: value.group === null, onSelect: () => onChange({ ...value, group: null }) },
    { id: 'none', label: t('rf.group.none'), checked: value.group === '', onSelect: () => onChange({ ...value, group: '' }) },
    ...(groups.length ? [{ kind: 'separator' as const, id: 'sep' }] : []),
    ...groups.map(group => ({ id: `g:${group}`, icon: 'group' as const, label: group, checked: value.group === group, onSelect: () => onChange({ ...value, group }) })),
  ];
  return <div className="lib-subchips" role="group" aria-label={t('rf.filters')} data-testid="reference-filters">
    <MenuButton label={t('rf.group')} entries={groupEntries} minWidth={200}>{trigger => <Button {...trigger} size="sm" icon="group" iconAfter="down" data-testid="reference-group-filter">{groupLabel}</Button>}</MenuButton>
    <span className="lib-selbar-sep" aria-hidden="true" />
    {REFERENCE_MODES.map(mode => <button key={mode} type="button" className={clsx('ui-chip', value.mode === mode && 'ui-chip--on')} aria-pressed={value.mode === mode} onClick={() => onChange({ ...value, mode })} data-testid={`reference-mode-${mode}`}>{t(`rf.mode.${mode}`)}</button>)}
  </div>;
}
