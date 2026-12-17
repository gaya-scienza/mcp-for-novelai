import { useEffect, useId, useMemo, useState } from 'react';
import type { AssetDetail, AssetItem } from '../asset-library/types';
import { useInfiniteQuery, type InfiniteData } from '@tanstack/react-query';
import { assetQueryClient, assetQueryKey, invalidateAssetQueries } from '../asset-library/query';
import { Button, Field, Icon, IconButton, MenuButton, Spinner, Tag, TextArea, TextInput, showToast, type MenuEntry } from '../ui';
import { formatWhen, useUiText } from '../ui/i18n';
import type { LibraryApi } from './api';
import { ensureReferenceGroup, useReferenceGroups } from './data';
import { libraryErrorText } from './errors';
import { DetailImage, detailImage } from './ImageDetail';
import { itemTitle } from './present';
import { referenceParamsOf, referenceParamsPatch, referenceSummary, type ReferenceParams } from './reference-params';
import { ReferenceParamsFields } from './ReferenceParamsFields';
import { Thumb } from './Thumb';

/** History images read per page under 用过它的成图 (the uses contract allows at most 100 a page). */
export const REFERENCE_USES_PAGE = 24;

type Draft = { name: string; group: string; notes: string; params: ReferenceParams };
const draftOf = (item: AssetItem): Draft => ({ name: String(item.payload?.name ?? item.name ?? ''), group: String(item.payload?.group ?? ''), notes: String(item.payload?.notes ?? ''), params: referenceParamsOf(item.payload) });
const sameDraft = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

/** The asset_library update of a 参考图's edit: only what changed, with the revision it started from. */
export function referenceUpdate(item: AssetItem, draft: Draft) {
  const before = draftOf(item), patch: Record<string, unknown> = {};
  if (draft.name.trim() !== before.name) patch.name = draft.name.trim();
  if (draft.group.trim() !== before.group) patch.group = draft.group.trim();
  if (draft.notes !== before.notes) patch.notes = draft.notes;
  if (JSON.stringify(draft.params) !== JSON.stringify(before.params)) Object.assign(patch, referenceParamsPatch(draft.params));
  return { action: 'mutate', command: 'update', items: [{ kind: 'reference_preset', id: item.id, expectedRevision: item.revision }], patch };
}

export interface ReferenceDetailProps {
  api: LibraryApi;
  detail: AssetDetail;
  onPrev?(): void;
  onNext?(): void;
  /** 加到工作台参考栏 (with its own values). */
  onAddToCanvas(item: AssetItem): void;
  /** ▾: as Precise / as Vibe, and the canvas's source of a mode. */
  canvasEntries: MenuEntry[];
  collectEntries: MenuEntry[];
  collected: boolean;
  onDelete(): void;
  /** A history image of 用过它的成图 opens in the history view. */
  onOpenHistory(item: AssetItem): void;
}

/**
 * The drawer of a 参考图: the image (full screen, drag out as its file), its group and values, edited in place (name,
 * group, mode and Precise kind with the same-outfit switch, strength 0–5 or 0–1, fidelity or information, notes),
 * 加到工作台参考栏 ▾, and 用过它的成图 (the host's uses of this reference: history images whose input snapshot names it).
 */
export function ReferenceDetail({ api, detail, onPrev, onNext, onAddToCanvas, canvasEntries, collectEntries, collected, onDelete, onOpenHistory }: ReferenceDetailProps) {
  const { t, lang } = useUiText();
  const item = detail.item, payload = item.payload ?? {};
  const groups = useReferenceGroups(api);
  const saved = useMemo(() => draftOf(item), [item]);
  const [draft, setDraft] = useState<Draft>(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setDraft(saved); setError(''); }, [item.id, item.revision]);
  const listId = `rf-detail-groups-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const dirty = !sameDraft(draft, saved);
  const width = Number(payload.width), height = Number(payload.height);
  const save = async () => {
    if (!draft.name.trim()) { setError(t('rf.nameRequired')); return; }
    setBusy(true); setError('');
    try {
      await ensureReferenceGroup(api, draft.group, groups);
      await api.assetLibrary(referenceUpdate(item, draft));
      await invalidateAssetQueries();
      showToast({ message: t('edit.saved'), tone: 'ok' });
    } catch (failure) { setError(libraryErrorText(failure, t, lang)); }
    finally { setBusy(false); }
  };
  return <div className="lib-detail lib-refd" data-testid="reference-detail">
    <DetailImage api={api} image={detailImage(detail)} title={itemTitle(item)} onPrev={onPrev} onNext={onNext} />
    <div className="lib-dr-meta">
      <Tag tone="accent">{payload.kind === 'vibe' ? t('rf.vibe') : t('rf.precise')}</Tag>
      <Tag icon="group">{payload.group ? String(payload.group) : t('rf.group.none')}</Tag>
      {width > 0 && height > 0 && <span className="ui-num">{width}×{height}</span>}
      <span className="ui-num">{formatWhen(item.createdAt, lang)}</span>
      {item.archived && <Tag>{t('lib.archivedBadge')}</Tag>}
    </div>
    <div className="lib-dr-actions">
      <span className="lib-split">
        <Button variant="primary" icon="canvas" disabled={item.archived} onClick={() => onAddToCanvas(item)} data-testid="reference-to-canvas">{t('rf.toCanvas')}</Button>
        <MenuButton label={t('rf.canvasMore')} entries={canvasEntries} minWidth={260} placement="bottom-end">{trigger => <IconButton {...trigger} className="lib-split-more" icon="down" label={t('rf.canvasMore')} disabled={item.archived} data-testid="reference-canvas-more" />}</MenuButton>
      </span>
      <MenuButton label={t('d.collect.menu')} entries={collectEntries}>{trigger => <IconButton {...trigger} icon={collected ? 'starFill' : 'star'} label={collected ? t('d.collected') : t('d.collect')} />}</MenuButton>
      <IconButton icon="trash" className="lib-danger-icon" label={t('d.delete')} onClick={onDelete} />
    </div>
    <p className="lib-sect lib-refd-sum ui-faint" data-testid="reference-summary">{referenceSummary(payload, t)}</p>
    <form className="lib-edit lib-sect" onSubmit={event => { event.preventDefault(); void save(); }} data-testid="reference-edit">
      <Field label={t('rf.name')}><TextInput value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} data-testid="reference-name" /></Field>
      <Field label={t('rf.group')}><TextInput list={listId} value={draft.group} placeholder={t('rf.group.none')} onChange={event => setDraft({ ...draft, group: event.target.value })} data-testid="reference-group" /></Field>
      <datalist id={listId}>{groups.map(value => <option key={value} value={value} />)}</datalist>
      <ReferenceParamsFields value={draft.params} onChange={params => setDraft({ ...draft, params })} testId="reference-params" />
      <Field label={t('rf.notes')}><TextArea rows={3} value={draft.notes} onChange={event => setDraft({ ...draft, notes: event.target.value })} data-testid="reference-notes" /></Field>
      {error && <p className="lib-error" role="alert"><Icon name="alert" size={14} />{error}</p>}
      {dirty && <div className="lib-row lib-edit-actions">
        <Button variant="ghost" disabled={busy} onClick={() => { setDraft(saved); setError(''); }}>{t('edit.discard')}</Button>
        <Button variant="primary" type="submit" busy={busy} data-testid="reference-save">{t('c.save')}</Button>
      </div>}
    </form>
    <ReferenceUses api={api} item={item} onOpen={onOpenHistory} />
  </div>;
}

/** 用过它的成图: history images made with this 参考图 (asset_library uses), newest first, a page (offset + fixed limit) at a time. */
export function referenceUsesOptions(api: LibraryApi, id: string) {
  return {
    queryKey: assetQueryKey(api, 'reference-uses', id),
    queryFn: ({ pageParam }: { pageParam: number }) => api.assetLibrary({ action: 'uses', kind: 'reference_preset', id, includeArchived: false, offset: pageParam, limit: REFERENCE_USES_PAGE }) as Promise<UsesPage>,
    initialPageParam: 0,
    getNextPageParam: (last: UsesPage, pages: UsesPage[]) => last.hasMore && last.items.length ? pages.reduce((sum, page) => sum + page.items.length, 0) : undefined,
  };
}
type UsesPage = { items: AssetItem[]; total: number; hasMore: boolean };
/** The pages read so far as one list; an image met again on a later page (the list moved meanwhile) is shown once. */
export function mergeUses(pages: readonly UsesPage[]): AssetItem[] {
  const seen = new Set<string>(), out: AssetItem[] = [];
  for (const page of pages) for (const item of page.items) if (!seen.has(item.id)) { seen.add(item.id); out.push(item); }
  return out;
}

function ReferenceUses({ api, item, onOpen }: { api: LibraryApi; item: AssetItem; onOpen(item: AssetItem): void }) {
  const { t, lang } = useUiText();
  const uses = useInfiniteQuery<UsesPage, Error, InfiniteData<UsesPage, number>, readonly unknown[], number>(referenceUsesOptions(api, item.id), assetQueryClient);
  const pages = uses.data?.pages ?? [];
  const items = useMemo(() => mergeUses(pages), [pages]);
  const total = pages.at(-1)?.total ?? 0;
  return <section className="lib-sect lib-refd-uses" data-testid="reference-uses">
    <div className="lib-sect-h"><h3>{t('rf.usedBy')}</h3>{uses.isSuccess && <span className="ui-faint ui-num">{t('lib.count.images', { n: total })}</span>}</div>
    {uses.isPending ? <p className="lib-wait" role="status"><Spinner size={14} /> {t('c.loading')}</p>
      : uses.isError && !items.length ? <p className="lib-error" role="alert">{libraryErrorText(uses.error, t, lang)}</p>
      : !items.length ? <p className="ui-muted">{t('rf.usedNone')}</p>
      : <div className="lib-refd-grid">{items.map(use => <button key={use.id} type="button" className="lib-all-img" title={itemTitle(use)} aria-label={t('rf.openUse', { name: itemTitle(use) })} onClick={() => onOpen(use)} data-testid={`reference-use-${use.id}`}>
        <Thumb api={api} item={use} alt="" />
      </button>)}</div>}
    {uses.hasNextPage && <Button size="sm" variant="ghost" busy={uses.isFetchingNextPage} onClick={() => { if (!uses.isFetchingNextPage) void uses.fetchNextPage(); }} data-testid="reference-uses-more">{t('tr.loadMore')}</Button>}
  </section>;
}
