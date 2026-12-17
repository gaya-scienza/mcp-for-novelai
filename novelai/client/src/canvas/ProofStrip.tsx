import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import type { AssetItem } from '../asset-library/types';
import { useLibraryChanges, useLibraryItems } from '../library/data';
import { DEFAULT_VIEW, listRequest, UI_LIST_PAGE } from '../library/model';
import { Thumb } from '../library/Thumb';
import { HistoryThumb } from '../queue/HistoryThumb';
import { batchCode } from '../queue/model';
import { navigate } from '../shell/route';
import { useAppStore } from '../store';
import { Button, Icon, MenuButton, Seg, type MenuEntry } from '../ui';
import { formatWhen, useUiText } from '../ui/i18n';
import { useQueueView } from '../workspace/queue-monitor';
import { imagesAhead } from '../workspace/manual-batches';
import { consumeProofIntent, useProofData, useProofIntent } from './proof-intent';
import { adjacentProof, advanceProofFeed, arrangeProofs, pinProof, proofResults, proofRows, RECENT, selectProof,
  type FixedImage, type ProofFeed, type ProofOrder, type ProofScope, type ProofSource, type ProofState } from './proof-model';

const REQUEST = listRequest(DEFAULT_VIEW, { query: '', archived: 'exclude', presetFilter: 'all' });
const EMPTY: AssetItem[] = [];
const drawing = () => !!document.querySelector('[data-mask-drawing="true"]');

/** Local to Stage. The order is shared by the strip, the arrows and pinning; no canvas or library selection writes. */
export function useProofBrowser(shown: FixedImage | null) {
  const { api, monitor, active } = useProofData();
  const [state, setState] = useState<ProofState>({ kind: 'idle' });
  const [scope, setScope] = useState<ProofScope>(RECENT);
  const [shelf, setShelf] = useState<ProofOrder>(() => arrangeProofs(null, [], false));
  const track = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const feed = useRef<ProofFeed | null>(null);
  const currentScope = useRef(scope);
  const intent = useProofIntent(store => store.intent);
  const queue = useQueueView(active ? monitor : null);
  const results = useMemo(() => proofResults(queue.batches), [queue.batches]);
  useLibraryChanges(api);
  const library = useLibraryItems(api, REQUEST, active);
  const items = library.items.length ? library.items : EMPTY;
  const open = state.kind !== 'idle';

  useLayoutEffect(() => {
    if (!active) return;
    if (queue.loaded) feed.current = advanceProofFeed(feed.current, results, items);
    const fresh = proofRows(items, results, feed.current?.waiting ?? new Set(), scope);
    const reset = currentScope.current !== scope;
    currentScope.current = scope;
    if (reset && track.current) track.current.scrollLeft = 0;
    const hold = open || !!strip.current?.contains(document.activeElement) || !!strip.current?.querySelector('[aria-expanded="true"]') || (track.current?.scrollLeft ?? 0) > 0;
    setShelf(previous => arrangeProofs(reset ? null : previous, fresh, hold));
  }, [active, queue.loaded, results, items, scope, open]);

  useLayoutEffect(() => {
    if (!active || !intent || !consumeProofIntent(intent.seq) || drawing()) return;
    setScope({ kind: 'batch', batchId: intent.batchId });
    setState(selectProof({ kind: 'idle' }, intent.historyId, shown));
  }, [active, intent, shown]);

  const pick = (id: string) => { if (!drawing()) setState(previous => selectProof(previous, id, shown)); };
  const move = (delta: 1 | -1) => {
    if (!open) return;
    const next = adjacentProof(shelf.order, state.bId, delta, state.kind === 'pair' ? state.a.id : undefined);
    if (next) pick(next);
  };
  const pin = (image: FixedImage) => { if (open) setState(pinProof(state, image, shelf.order)); };
  const togglePair = () => {
    if (state.kind === 'pair') setState({ kind: 'single', anchor: state.a, bId: state.bId, seq: state.seq });
    if (state.kind === 'single' && state.anchor && state.anchor.id !== state.bId) setState({ kind: 'pair', a: state.anchor, bId: state.bId, seq: state.seq });
  };
  const close = () => setState({ kind: 'idle' });
  return { api, active, state, pick, move, pin, togglePair, close, scope, setScope, shelf, strip, track, library, results, ahead: imagesAhead(queue.batches) };
}
export type ProofBrowser = ReturnType<typeof useProofBrowser>;

export function ProofStrip({ browser }: { browser: ProofBrowser }) {
  const { t, lang } = useUiText();
  const manual = useAppStore(state => state.manualBatches.length);
  const { api, state, scope, setScope, shelf, strip, track, library, results, pick, ahead } = browser;
  const queueHint = [manual > 0 && t('cv.queueFromCanvas', { n: manual }), ahead > 0 && t('cv.gen.ahead', { n: ahead })].filter(Boolean).join(' · ');
  const { order, rows, pendingNew } = shelf;
  const aId = state.kind === 'pair' ? state.a.id : undefined;
  const bId = state.kind === 'idle' ? null : state.bId;
  const seq = state.kind === 'idle' ? 0 : state.seq;
  // Only a user navigation reveals a slot. Merging new arrivals always goes to the head, never back to B.
  const selected = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { selected.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' }); }, [seq, bId]);
  const batchId = scope.kind === 'batch' ? scope.batchId : null;
  const batchLabel = (id: string) => t('cv.proof.batch', { id: batchCode(id) });
  const batches = new Map<string, { agent: boolean; client?: string; createdAt: string }>();
  for (const row of [...results.values(), ...rows.values()]) if (row.batchId && !batches.has(row.batchId)) batches.set(row.batchId, row);
  const choices: MenuEntry[] = [
    { id: 'recent', label: t('cv.proof.recent'), checked: !batchId, onSelect: () => setScope(RECENT) },
    ...(batches.size ? [{ id: 'batches', kind: 'heading' as const, label: t('cv.proof.batches') }] : []),
    ...[...batches].map(([id, row]) => ({ id: `batch:${id}`, label: batchLabel(id), checked: id === batchId,
      hint: `${row.agent ? row.client || t('cv.proof.agent') : t('c.manual')} · ${formatWhen(row.createdAt, lang)}`,
      onSelect: () => setScope({ kind: 'batch', batchId: id }) })),
  ];
  return <div className="cv-proofs" ref={strip} role="region" aria-label={t('cv.proof.title')} data-testid="proof-strip" data-batch-id={batchId ?? undefined}>
    <div className="cv-proof-filters">
      <MenuButton entries={choices} label={t('cv.proof.batches')} placement="top-start" minWidth={220}>{trigger =>
        <Button {...trigger} size="sm" iconAfter="down" title={batchId ?? t('cv.proof.batches')} data-testid="proof-scope">{batchId ? batchLabel(batchId) : t('cv.proof.recent')}</Button>}
      </MenuButton>
      {scope.kind === 'recent' ? <Seg<ProofSource> size="sm" label={t('cv.proof.source')} value={scope.source} onChange={source => setScope({ kind: 'recent', source })}
        options={[{ value: 'all', label: t('cv.proof.all') }, { value: 'manual', label: t('c.manual') }, { value: 'agent', label: t('cv.proof.agent') }]} />
        : <Button size="sm" variant="ghost" icon="left" onClick={() => setScope(RECENT)}>{t('cv.proof.recent')}</Button>}
    </div>
    <div className="cv-proof-track" ref={track}>
      {order.map(id => {
        const row = rows.get(id)!;
        const source = row.agent ? row.client || t('cv.proof.agent') : t('c.manual');
        const title = [source, formatWhen(row.createdAt, lang), row.index !== undefined ? `#${row.index + 1}` : '', row.item?.name].filter(Boolean).join(' · ');
        const orphan = batchId && library.items.length >= UI_LIST_PAGE && row.createdAt <= library.items.at(-1)!.createdAt;
        return <button key={id} type="button" ref={id === bId ? selected : undefined} className={clsx('cv-proof-item', id === bId && 'is-on', id === aId && 'is-fixed')}
          aria-pressed={id === bId} aria-label={t('cv.proof.open', { name: title })} data-history-id={id} title={title} onClick={() => pick(id)}>
          {row.item ? <Thumb api={api} item={row.item} /> : orphan ? <HistoryThumb api={api} historyId={id} failedTitle={t('cv.proof.original')} /> : <Icon name="image" />}
          {id === aId || id === bId ? <b>{id === aId ? 'A' : 'B'}</b> : row.agent && <b><Icon name="agent" size={12} /></b>}
        </button>;
      })}
      {!order.length && (library.error ? <Button size="sm" icon="refresh" onClick={library.refetch}>{t('cv.proof.failed')} · {t('c.retry')}</Button>
        : <span className="ui-faint">{t(library.loading ? 'c.loading' : 'cv.proof.none')}</span>)}
    </div>
    <div className="cv-proof-status">
      {pendingNew.size ? <Button size="sm" variant="agent" data-testid="proof-new" onClick={() => setScope({ ...scope })}>{t('cv.proof.new', { n: pendingNew.size })}</Button>
        : <span className="ui-num ui-faint">{t('cv.proof.count', { n: order.length })}</span>}
      {queueHint ? <button type="button" className="ui-chip cv-qchip" title={queueHint} aria-label={queueHint} onClick={() => navigate('queue')} data-testid={manual ? 'cv-queue-chip' : 'cv-queue-ahead'}>
        <span className="cv-dot is-live" /><Icon name="queue" size={14} />{manual || ahead}<Icon name="right" size={12} />
      </button> : <Button size="sm" variant="ghost" iconAfter="right" onClick={() => navigate('queue')}>{t('cv.gen.queueLink')}</Button>}
    </div>
  </div>;
}
