import { memo, useEffect, useRef, type ReactNode } from 'react';
import clsx from 'clsx';
import { batchSourceLabel } from '../agent-clients';
import type { LibraryApi } from '../library/api';
import { Button, Dot, Icon, Seg, Tag } from '../ui';
import { formatTime, formatWhen, type UiLang, type UiText } from '../ui/i18n';
import { batchSourceOf } from '../workspace/batch-types';
import { HistoryThumb, useHistoryRead } from './HistoryThumb';
import {
  STATUS_TEXT, STATUS_TONE, batchCode, batchCounts, batchFlags, batchTitle, finishedImages, modeIcon, modeLabelKey, promptDigest, titleRuns,
  type BatchFlag, type QueueBatch, type QueueFilter, type QueueListModel, type RunPlace,
} from './model';

const GROUP_TEXT = { active: 'q.g.active', waiting: 'q.g.waiting', ended: 'q.g.ended' } as const;

/** Enqueue time: the time today, else 昨天 22:10 / Nov 1 (formatWhen). */
export function enqueuedText(value: string, lang: UiLang, now: Date = new Date()) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const today = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  return today ? formatTime(date) : formatWhen(date, lang, now);
}

export interface QueueListProps {
  api: LibraryApi;
  list: QueueListModel;
  filter: QueueFilter;
  onFilter(next: QueueFilter): void;
  selectedId: string | null;
  onSelect(batchId: string): void;
  onMore(): void;
  stats: { running: number; waiting: number; doneToday: number };
  t: UiText;
  lang: UiLang;
  /** Shown above the list when a refresh failed after the first read. */
  notice?: ReactNode;
  /** While the shown batch is not the running one: the batch that runs now or next, offered at the top of the list. */
  next?: { batch: QueueBatch; shownEnded: boolean } | null;
  /** Changes on each jump to a batch (openQueueBatch), so the selected card is scrolled into view again. */
  reveal?: number;
}

/** The left column: title, counts, filter, and the batches grouped 进行中 / 等待中 / 已结束. */
export function QueueList({ api, list, filter, onFilter, selectedId, onSelect, onMore, stats, t, lang, notice, next = null, reveal = 0 }: QueueListProps) {
  const scroller = useRef<HTMLDivElement>(null);
  // The selected card stays in view (also when it was chosen by default or by a capture scene far down the list).
  useEffect(() => {
    const root = scroller.current;
    if (!root || !selectedId) return;
    const card = Array.from(root.querySelectorAll<HTMLElement>('[data-testid^="queue-batch-"]')).find(node => node.dataset.testid === `queue-batch-${selectedId}`);
    card?.scrollIntoView?.({ block: reveal ? 'center' : 'nearest' });
  }, [selectedId, reveal]);
  return <aside className="qp-list" aria-label={t('q.list')}>
    <div className="qp-list-head">
      <h1>{t('nav.queue')}</h1>
      <p className="qp-stats">{t('q.summary', { a: stats.running, b: stats.waiting, c: stats.doneToday })}</p>
      <Seg full label={t('q.filter')} value={filter} onChange={onFilter}
        options={[{ value: 'all', label: t('q.f.all') }, { value: 'open', label: t('q.f.open') }, { value: 'ended', label: t('q.f.ended') }]} />
    </div>
    {next && <button type="button" className="qp-next" onClick={() => { if (filter === 'ended') onFilter('all'); onSelect(next.batch.batchId); }} data-testid="queue-next-active" data-batch={next.batch.batchId}
      aria-label={t('q.next.open', { name: batchTitle(next.batch, t) })}>
      <Dot tone={next.batch.status === 'running' ? 'agent' : 'neutral'} live={next.batch.status === 'running'} />
      <span className="qp-next-text">
        <span className="qp-next-k">{next.shownEnded ? <>{t('q.next.ended')}<span className="qp-sep" aria-hidden="true">·</span></> : null}{t(next.batch.status === 'running' ? 'q.next.running' : 'q.next.waiting')}</span>
        <b>{batchTitle(next.batch, t)}</b>
      </span>
      <Icon name="right" size={14} />
    </button>}
    <div className="qp-list-scroll" ref={scroller}>
      {notice}
      {list.sections.map(section => <section key={section.group} className="qp-group" aria-labelledby={`qp-group-${section.group}`}>
        <h2 id={`qp-group-${section.group}`} className="qp-group-h">{t(GROUP_TEXT[section.group])}</h2>
        <SectionCards api={api} batches={section.batches} connect={section.group === 'ended'} selectedId={selectedId} onSelect={onSelect} t={t} lang={lang} />
      </section>)}
      {list.hiddenEnded > 0 && <div className="qp-more"><Button size="sm" variant="ghost" onClick={onMore} data-testid="queue-more">{t('q.more', { n: list.hiddenEnded })}</Button></div>}
      {!list.sections.length && <p className="qp-list-empty">{t('q.filterEmpty')}</p>}
    </div>
  </aside>;
}

/** Status tag of a batch: running pulses. */
export function StatusTag({ batch, t }: { batch: QueueBatch; t: UiText }) {
  const tone = STATUS_TONE[batch.status] ?? 'neutral';
  return <Tag tone={tone} className="qp-status">
    {batch.status === 'running' && <Dot tone="agent" live />}
    {t(STATUS_TEXT[batch.status] ?? 'q.s.queued')}
  </Tag>;
}

export const sourceLabel = (batch: QueueBatch, t: UiText) => batchSourceLabel(batch.source, t('q.src.manualRun'));
export const isAgentBatch = (batch: QueueBatch) => batchSourceOf(batch).kind === 'agent';

function SectionCards({ api, batches, connect, selectedId, onSelect, t, lang }: { api: LibraryApi; batches: readonly QueueBatch[]; connect: boolean; selectedId: string | null; onSelect(batchId: string): void; t: UiText; lang: UiLang }) {
  const runs = titleRuns(batches, batch => batchTitle(batch, t));
  return <>{batches.map((batch, index) => <BatchCard key={batch.batchId} api={api} batch={batch} selected={batch.batchId === selectedId} onSelect={onSelect} t={t} lang={lang}
    run={runs[index]} connect={connect && runs[index] !== null} />)}</>;
}

const FLAG: Record<BatchFlag, { icon: 'alert' | 'x'; text: 'q.flag.unknown' | 'q.flag.failed' }> = {
  failed: { icon: 'x', text: 'q.flag.failed' },
  unknown: { icon: 'alert', text: 'q.flag.unknown' },
};

export interface BatchCardProps {
  api: LibraryApi; batch: QueueBatch; selected: boolean; onSelect(batchId: string): void; t: UiText; lang: UiLang;
  /** Its place in a run of same-named cards (null: on its own). */
  run?: RunPlace;
  /** Draw the light connector of an ended run. */
  connect?: boolean;
}

/**
 * One batch in the list: cover with its failure (red ×) and unknown (amber !) marks in the corner, name and status,
 * then source · image count · short code · time. A card in a run of same-named cards adds a line that tells it apart:
 * the first tags of its prompt and its style, else its mode.
 */
export const BatchCard = memo(function BatchCard({ api, batch, selected, onSelect, t, lang, run = null, connect = false }: BatchCardProps) {
  const [cover] = finishedImages(batch, 1);
  const title = batchTitle(batch, t);
  const flags = batchFlags(batch);
  const counts = batchCounts(batch);
  // Subscribe only: the cover starts this read near the viewport, even after a deep jump opens 1,000 rows.
  const read = useHistoryRead(api, run !== null ? cover : undefined, false);
  const digest = run !== null ? promptDigest(read.data?.item?.payload) : '';
  return <button type="button" className={clsx('qp-card', selected && 'is-on', run && 'is-run', connect && 'is-linked')} aria-pressed={selected} onClick={() => onSelect(batch.batchId)}
    data-testid={`queue-batch-${batch.batchId}`} data-status={batch.status} data-run={run ?? undefined}>
    <span className="qp-cover-wrap">
      <span className="qp-cover" aria-hidden="true">
        {cover ? <HistoryThumb api={api} historyId={cover} icon={modeIcon(batch.mode)} failedTitle={t('q.item.thumbFailed')} /> : <Icon name={modeIcon(batch.mode)} size={18} />}
        {selected && <i className="ui-kado" />}
      </span>
      {flags.length > 0 && <span className="qp-flags">
        {flags.map(flag => <span key={flag} className={`qp-flag is-${flag}`} data-flag={flag} data-testid={`queue-flag-${batch.batchId}-${flag}`} title={t(FLAG[flag].text)}>
          <Icon name={FLAG[flag].icon} size={10} /><span className="ui-sr-only">{t(FLAG[flag].text)}</span><span className="qp-flag-n qp-num" aria-hidden="true">{flag === 'failed' ? counts.failed : counts.unknown}</span>
        </span>)}
      </span>}
    </span>
    <span className="qp-card-body">
      <span className="qp-card-top"><b title={title}>{title}</b>
        <span>{t(STATUS_TEXT[batch.status])}</span>
      </span>
      <span className="qp-card-meta"><span>{sourceLabel(batch, t)}</span><span className="qp-sep" aria-hidden="true">·</span><span className="qp-num" data-testid={`queue-count-${batch.batchId}`}>{t('q.card.count', { n: batch.count })}</span><span className="ui-num qp-code-s" title={batch.batchId}>{batchCode(batch.batchId)}</span><time>{enqueuedText(batch.createdAt, lang)}</time></span>
      {run !== null && <span className="qp-card-run" data-testid={`queue-run-${batch.batchId}`} title={digest || undefined}>
        {digest ? <span className="qp-digest">{digest}</span> : <span className="qp-mode"><Icon name={modeIcon(batch.mode)} size={12} />{t(modeLabelKey(batch.mode))}</span>}
      </span>}
    </span>
  </button>;
});
