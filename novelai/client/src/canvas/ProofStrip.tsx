import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import clsx from 'clsx';
import type { AssetItem } from '../asset-library/types';
import { useLibraryChanges, useLibraryItems } from '../library/data';
import { DEFAULT_VIEW, listRequest, UI_LIST_PAGE } from '../library/model';
import { Thumb } from '../library/Thumb';
import { HistoryThumb } from '../queue/HistoryThumb';
import { batchCode } from '../queue/model';
import { useWorkspaceController } from './draft-model';
import { Button, Icon, IconButton, MenuButton, type MenuEntry } from '../ui';
import { formatWhen, useUiText } from '../ui/i18n';
import { useQueueView } from '../workspace/queue-monitor';
import { consumeProofIntent, useProofData, useProofIntent } from './proof-intent';
import { adjacentProof, advanceProofFeed, arrangeProofs, pinProof, proofResults, proofRows, RECENT, selectProof,
  type FixedImage, type ProofFeed, type ProofOrder, type ProofScope, type ProofState } from './proof-model';

const REQUEST = listRequest(DEFAULT_VIEW, { query: '', archived: 'exclude', presetFilter: 'all' });
const EMPTY: AssetItem[] = [];
const noController = () => () => {};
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
    if (reset) track.current?.scrollTo(0, 0);
    const hold = open || !!strip.current?.contains(document.activeElement) || !!strip.current?.querySelector('[aria-haspopup="menu"][aria-expanded="true"]') || !!track.current?.scrollLeft || !!track.current?.scrollTop;
    setShelf(previous => arrangeProofs(reset ? null : previous, fresh, hold || fresh.some(row => row.agent && !previous.rows.has(row.id))));
  }, [active, queue.loaded, results, items, scope, open]);

  useLayoutEffect(() => {
    if (!active || !intent || !consumeProofIntent(intent.seq) || drawing()) return;
    setScope(intent.batchId ? { kind: 'batch', batchId: intent.batchId } : RECENT);
    setState(selectProof({ kind: 'idle' }, intent.historyId, shown));
  }, [active, intent, shown]);

  const pick = (id: string) => { if (!drawing()) setState(previous => selectProof(previous, id, shown)); };
  const move = (delta: 1 | -1) => {
    if (!open) return;
    const next = adjacentProof(shelf.order, state.bId, delta, state.kind === 'pair' ? state.a.id : undefined);
    if (next) pick(next);
  };
  const pin = (image: FixedImage) => { if (open) setState(pinProof(state, image, shelf.order)); };
  const flip = () => { if (state.kind === 'pair') setState({ ...state, solo: state.solo === 'A' ? 'B' : 'A' }); };
  const togglePair = () => {
    if (state.kind === 'pair') setState(state.solo ? { ...state, solo: undefined } : { kind: 'single', anchor: state.a, bId: state.bId, seq: state.seq });
    if (state.kind === 'single' && state.anchor && state.anchor.id !== state.bId) setState({ kind: 'pair', a: state.anchor, bId: state.bId, seq: state.seq });
  };
  const close = () => setState({ kind: 'idle' });
  const next = shown && adjacentProof(shelf.order, shown.id ?? '', 1);
  const compareCurrent = next && shown ? () => setState({ kind: 'pair', a: shown, bId: next, seq: 1 }) : null;
  return { api, active, state, shown, pick, move, pin, flip, togglePair, compareCurrent, close, scope, setScope, shelf, strip, track, library, results };
}
export type ProofBrowser = ReturnType<typeof useProofBrowser>;

export function ProofStrip({ browser }: { browser: ProofBrowser }) {
  const { t, lang } = useUiText();
  const controller = useWorkspaceController();
  const handoff = () => controller?.getView().handoff;
  const shared = useSyncExternalStore(controller?.subscribe ?? noController, handoff, handoff);
  const { api, state, scope, setScope, shelf, strip, track, library, results, pick, move } = browser;
  const [collapsed, setCollapsed] = useState(false);
  const pair = state.kind === 'pair';
  const folded = collapsed && !pair;
  const { order, rows, pendingNew } = shelf;
  const aId = pair ? state.a.id : undefined;
  const bId = state.kind === 'idle' ? browser.shown?.id : state.bId;
  const selectedId = pair && state.solo === 'A' ? aId : bId;
  const seq = state.kind === 'idle' ? 0 : state.seq;
  const canMove = state.kind !== 'idle' && adjacentProof(order, state.bId, 1, aId);
  // Follow the selected print on resize and turns, but not when merging arrivals at the head.
  const selected = useRef<HTMLButtonElement>(null);
  const indexed = !!selectedId && order.includes(selectedId);
  useLayoutEffect(() => {
    const button = selected.current;
    if (!button || folded || !browser.active) return;
    const reveal = () => button.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(button);
    return () => observer.disconnect();
  }, [seq, selectedId, pair, folded, indexed, browser.active]);
  const batchId = scope.kind === 'batch' ? scope.batchId : null;
  const batchLabel = (id: string) => t('cv.proof.batch', { id: batchCode(id) });
  const batches = new Map<string, { agent: boolean; client?: string; createdAt: string }>();
  for (const row of [...results.values(), ...rows.values()]) if (row.batchId && !batches.has(row.batchId)) batches.set(row.batchId, row);
  const choices: MenuEntry[] = [
    { id: 'recent', label: t('cv.proof.recent'), checked: scope.kind === 'recent' && scope.source === 'all', onSelect: () => setScope(RECENT) },
    ...(['manual', 'agent'] as const).map(source => ({ id: source, label: t(source === 'agent' ? 'cv.proof.agent' : 'c.manual'),
      checked: scope.kind === 'recent' && scope.source === source, onSelect: () => setScope({ kind: 'recent', source }) })),
    ...(batches.size ? [{ id: 'batches', kind: 'heading' as const, label: t('cv.proof.batches') }] : []),
    ...[...batches].map(([id, row]) => ({ id: `batch:${id}`, label: batchLabel(id), checked: id === batchId,
      hint: `${row.agent ? row.client || t('cv.proof.agent') : t('c.manual')} · ${formatWhen(row.createdAt, lang)}`,
      onSelect: () => setScope({ kind: 'batch', batchId: id }) })),
  ];
  const label = t(scope.kind === 'batch' ? 'cv.proof.thisBatch' : scope.source === 'all' ? 'cv.proof.short' : scope.source === 'agent' ? 'cv.proof.agent' : 'c.manual');
  return <div className={clsx('cv-proofs', folded && 'is-folded')} ref={strip} role="region" aria-label={t('cv.proof.title')} data-testid="proof-strip" data-batch-id={batchId ?? undefined}>
    <div className="cv-proof-filters">
      {!pair && <IconButton size="sm" icon={folded ? 'right' : 'left'} label={t(folded ? 'cv.proof.unfold' : 'cv.proof.fold')} data-testid="proof-fold" aria-expanded={!folded} onClick={() => setCollapsed(!folded)} />}
      {!folded && <MenuButton entries={choices} label={t('cv.proof.source')} placement={pair ? 'top-start' : 'bottom-start'} minWidth={220}>{trigger =>
        <Button {...trigger} size="sm" variant="ghost" iconAfter="down" title={batchId ?? t('cv.proof.batches')} data-testid="proof-scope"><span>{label}</span></Button>}
      </MenuButton>}
    </div>
    <div className="cv-proof-track" ref={track} onWheel={event => {
      if (pair && !event.deltaX && !event.shiftKey) event.currentTarget.scrollLeft += event.deltaY;
    }}>
      {order.map((id, index) => {
        const row = rows.get(id)!;
        const source = row.agent ? row.client || t('cv.proof.agent') : t('c.manual');
        const handed = shared?.historyId === id;
        const title = [folio(index), source, formatWhen(row.createdAt, lang), row.item?.name, handed && t('cv.proof.handed')].filter(Boolean).join(' · ');
        const orphan = batchId && library.items.length >= UI_LIST_PAGE && row.createdAt <= library.items.at(-1)!.createdAt;
        return <button key={id} type="button" ref={id === selectedId ? selected : undefined} className="cv-proof-item"
          aria-pressed={id === selectedId} aria-label={t('cv.proof.open', { name: title })} data-history-id={id} title={title} onClick={() => pick(id)}>
          <span className="cv-proof-print" style={{ ['--ratio' as string]: row.width / row.height || 1 }}>
            {row.item ? <Thumb api={api} item={row.item} /> : orphan ? <HistoryThumb api={api} historyId={id} failedTitle={t('cv.proof.original')} /> : <Icon name="image" />}
            {id === selectedId && <i className="ui-kado" aria-hidden />}
          </span>
          <span className="ui-num">{id === aId ? 'A ' : pair && id === bId ? 'B ' : ''}{folio(index)}{handed && <Icon name="agent" size={12} title={t('cv.proof.handed')} />}</span>
        </button>;
      })}
      {!order.length && (library.error ? <IconButton icon="refresh" onClick={library.refetch} label={`${t('cv.proof.failed')} · ${t('c.retry')}`} />
        : <span className="ui-muted">{t(library.loading ? 'c.loading' : 'cv.proof.none')}</span>)}
    </div>
    <div className="cv-proof-status">
      {pendingNew.size ? <Button size="sm" variant="ghost" data-testid="proof-new" onClick={() => { setCollapsed(false); setScope({ ...scope }); }}>{t('cv.proof.new', { n: pendingNew.size })}</Button>
        : !folded && <span className="ui-num">{t('cv.proof.count', { n: order.length })}</span>}
      {state.kind !== 'idle' && !folded && <div className="cv-proof-nav">
        <IconButton size="sm" icon="left" disabled={!canMove} label={t('cv.proof.prev')} onClick={() => move(-1)} />
        <IconButton size="sm" icon="right" disabled={!canMove} label={t('cv.proof.next')} onClick={() => move(1)} />
      </div>}
    </div>
  </div>;
}

export const folio = (index: number) => index < 0 ? '' : String(index + 1).padStart(2, '0');
