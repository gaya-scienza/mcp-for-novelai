import { memo, useMemo, type CSSProperties, type ReactNode } from 'react';
import { hostErrorText } from '../host-errors';
import { upstreamText } from './upstream';
import type { LibraryApi } from '../library/api';
import { openInLibrary } from '../library/intent';
import { modelName, samplerName } from '../library/present';
import { openProofInCanvas } from '../canvas/proof-intent';
import { Button, Icon, Spinner } from '../ui';
import type { UiText } from '../ui/i18n';
import type { AppLanguage } from '../types';
import type { BatchItem } from '../workspace/batch-types';
import { HistoryImage, HistoryThumb, useHistoryRead } from './HistoryThumb';
import {
  ITEM_TEXT, batchProjectId, briefReason, finishedImages, itemLayout, itemSeconds, modeIcon,
  type ItemRest, type ItemTile, type QueueBatch,
} from './model';

export interface ItemGridProps { api: LibraryApi; batch: QueueBatch; done: number; eta: number | null; t: UiText; language: AppLanguage }

/** Tiles of at most this many per batch read the original file instead of the 768px thumbnail (they are drawn large). */
const LARGE_TILES = 4;

/**
 * The results of one batch, without a fixed plate: a single finished image is the hero, drawn in its own shape beside
 * its parameters and its two ways on (workbench preview, gallery); several fill justified rows in their own shapes
 * (rows get lower as tiles get more). The running, failed and unknown images keep a tile each, failures with their
 * reason inside; images not started, cancelled or never generated are one count each, however many (a manual batch
 * may hold 999). Tiles skip layout off screen (content-visibility) and read their picture only near the viewport.
 */
export function ItemGrid({ api, batch, done, eta, t, language }: ItemGridProps) {
  const projectId = batchProjectId(batch);
  const layout = useMemo(() => itemLayout(batch), [batch]);
  const hasImages = finishedImages(batch, 1).length > 0 || batch.items.some(item => item.status === 'unknown');
  const openAll = () => openInLibrary({ view: projectId ? { type: 'project', id: `history:${projectId}` } : { type: 'category', category: 'history' } });
  const large = layout.tiles.length <= LARGE_TILES;
  return <section className="qp-items" aria-labelledby={`qp-items-${batch.batchId}`}>
    <div className="qp-items-h">
      <h3 id={`qp-items-${batch.batchId}`}>{t('q.items')}</h3>
      <span className="qp-num" data-testid={`queue-progress-${batch.batchId}`}>
        {t('q.progress', { done, total: batch.count })}
        {eta !== null && <> · {eta === 0 ? t('q.etaSoon') : t('q.eta', { n: eta })}</>}
      </span>
      {hasImages && <button type="button" className="qp-link" onClick={openAll} data-testid={`queue-open-all-${batch.batchId}`}>
        <Icon name="image" size={14} />{projectId ? t('q.openAll') : t('q.openHistory')}
      </button>}
    </div>
    {layout.hero && layout.tiles[0].kind === 'image'
      ? <Hero api={api} batchId={batch.batchId} mode={batch.mode} tile={layout.tiles[0]} t={t} />
      : layout.tiles.length > 0 && <div className="qp-flow" role="list" data-density={layout.density} data-testid={`queue-flow-${batch.batchId}`}>
        {layout.tiles.map(tile => <ItemCell key={tile.kind === 'image' ? `${tile.item.index}${tile.suffix}` : tile.item.index} api={api} batchId={batch.batchId} mode={batch.mode} tile={tile} large={large} t={t} language={language} />)}
      </div>}
    {layout.rest.length > 0 && <RestBar batchId={batch.batchId} rest={layout.rest} t={t} />}
  </section>;
}

const REST_ICON = { pending: 'clock', cancelled: 'stop', skipped: 'minus' } as const;
const REST_TEXT = { pending: 'q.rest.pending', cancelled: 'q.rest.cancelled', skipped: 'q.rest.skipped' } as const;
/** The images not worth a tile each, as one line: 还有 86 张等待生成 · 第 15–100 张. */
function RestBar({ batchId, rest, t }: { batchId: string; rest: readonly ItemRest[]; t: UiText }) {
  return <div className="qp-rest" data-testid={`queue-rest-${batchId}`}>
    {rest.map(entry => <span key={entry.status} className="qp-rest-entry" data-status={entry.status} data-count={entry.count} data-testid={`queue-rest-${batchId}-${entry.status}`}>
      <Icon name={REST_ICON[entry.status]} size={14} />
      <span>{t(REST_TEXT[entry.status], { n: entry.count })}</span>
      <span className="qp-rest-range qp-num">{entry.first === entry.last ? t('q.rest.single', { a: entry.first }) : t('q.rest.range', { a: entry.first, b: entry.last })}</span>
    </span>)}
  </div>;
}

/** Seconds as 23 秒 / 1 分 05 秒. */
export function durationText(seconds: number, t: UiText) {
  if (seconds < 60) return t('q.m.sec', { n: seconds });
  return t('q.dur.min', { m: Math.floor(seconds / 60), s: String(seconds % 60).padStart(2, '0') });
}

const ratioStyle = (ratio: number) => ({ '--ar': String(Math.round(ratio * 10_000) / 10_000) }) as CSSProperties;
const openImage = (historyId: string) => openInLibrary({ open: { kind: 'history', id: historyId } });

/** One finished image large, its parameters and its two ways on, side by side (below each other when narrow). */
function Hero({ api, batchId, mode, tile, t }: { api: LibraryApi; batchId: string; mode: string; tile: Extract<ItemTile, { kind: 'image' }>; t: UiText }) {
  const read = useHistoryRead(api, tile.historyId, true);
  const payload = read.data?.item?.payload as Record<string, any> | undefined;
  const params = (payload?.params ?? {}) as Record<string, unknown>;
  const result = tile.item.results.find(value => value.id === tile.historyId);
  const index = `${tile.item.index + 1}${tile.suffix}`;
  const seed = tile.item.actualSeed ?? result?.actualSeed ?? payload?.actualSeed ?? null;
  const model = result?.model || payload?.model || params.model;
  const processed = mode === 'upscale' || mode === 'director';
  const seconds = itemSeconds(tile.item);
  const facts: Array<[string, ReactNode]> = [];
  const width = tile.width ?? Number(payload?.width), height = tile.height ?? Number(payload?.height);
  const ratio = width > 0 && height > 0 ? width / height : tile.ratio;
  if (width > 0 && height > 0) facts.push([t('d.p.size'), `${width} × ${height}`]);
  if (processed) facts.push([t('d.p.mode'), t(mode === 'upscale' ? 'mode.upscale' : 'mode.director')]);
  else if (typeof model === 'string' && model) facts.push([t('d.p.model'), modelName(model)]);
  const steps = typeof params.steps === 'number' ? params.steps : null, sampler = samplerName(params.sampler), cfg = typeof params.cfgScale === 'number' ? params.cfgScale : null;
  if (!processed && (steps !== null || sampler)) facts.push([t('q.hero.sampling'), [steps !== null ? t('q.hero.steps', { n: steps }) : '', sampler, cfg !== null ? `CFG ${cfg}` : ''].filter(Boolean).join(' · ')]);
  if (!processed && seed !== null && seed !== undefined) facts.push([t('d.p.seed'), <span className="ui-num">{String(seed)}</span>]);
  if (seconds !== null) facts.push([t('q.hero.time'), durationText(seconds, t)]);
  const label = t('q.item.succeeded', { index });
  return <div className="qp-hero" data-testid={`queue-hero-${batchId}`}>
    <div className="qp-cell is-done qp-hero-fig" style={ratioStyle(ratio)} data-testid={`queue-item-${batchId}-${tile.item.index}${tile.suffix}`} data-status="succeeded" data-n={index}>
      <button type="button" className="qp-cell-open" aria-label={label} title={label} onClick={() => openImage(tile.historyId)}>
        <HistoryImage api={api} historyId={tile.historyId} icon={modeIcon(mode)} failedTitle={t('q.item.thumbFailed')} />
      </button>
    </div>
    <div className="qp-hero-side">
      <div className="qp-hero-acts">
        <Button variant="primary" icon="canvas" data-testid={`queue-preview-${batchId}-${tile.item.index}${tile.suffix}`} aria-label={t('q.item.proofLabel', { index })}
          onClick={() => openProofInCanvas({ batchId, historyId: tile.historyId })}>{t('q.item.proof')}</Button>
        <Button icon="library" data-testid={`queue-open-${batchId}-${tile.item.index}${tile.suffix}`} onClick={() => openImage(tile.historyId)}>{t('q.item.open')}</Button>
      </div>
      <dl className="qp-hero-facts" aria-label={t('q.hero.facts')}>
        {facts.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
      </dl>
    </div>
  </div>;
}

interface CellProps { api: LibraryApi; batchId: string; mode: string; tile: ItemTile; large: boolean; t: UiText; language: AppLanguage }

/** Why a failed or unknown image ended: the host's reason (and NovelAI's own answer), full in the title, short in the cell. */
function reasonOf(error: BatchItem['error'], t: UiText, language: AppLanguage) {
  if (!error) return { full: '', brief: '' };
  const host = hostErrorText(error, language), upstream = upstreamText(error, t, language);
  return { full: [host, upstream].filter(Boolean).join(' · '), brief: briefReason(upstream || host) };
}

export const ItemCell = memo(function ItemCell({ api, batchId, mode, tile, large, t, language }: CellProps) {
  const { item } = tile;
  const n = item.index + 1;
  const common = { 'data-testid': `queue-item-${batchId}-${item.index}`, 'data-status': item.status, 'data-n': n, role: 'listitem', style: ratioStyle(tile.ratio) } as const;
  if (tile.kind === 'image') {
    const index = `${n}${tile.suffix}`;
    const label = t('q.item.succeeded', { index });
    return <div {...common} data-testid={`${common['data-testid']}${tile.suffix}`} data-n={index} className="qp-cell is-done">
      <button type="button" className="qp-cell-open" aria-label={label} title={label} onClick={() => openImage(tile.historyId)}>
        {large ? <HistoryImage api={api} historyId={tile.historyId} icon={modeIcon(mode)} failedTitle={t('q.item.thumbFailed')} />
          : <HistoryThumb api={api} historyId={tile.historyId} icon={modeIcon(mode)} failedTitle={t('q.item.thumbFailed')} />}
      </button><button type="button" className="qp-cell-proof" data-testid={`queue-preview-${batchId}-${item.index}${tile.suffix}`} aria-label={t('q.item.proofLabel', { index })} onClick={() => openProofInCanvas({ batchId, historyId: tile.historyId })}>
        {t('q.item.proof')}
      </button>
    </div>;
  }
  if (item.status === 'succeeded') return <div {...common} className="qp-cell is-state"><Icon name="check" size={16} /><span>{t('q.s.succeeded')}</span></div>;
  if (item.status === 'running' || item.status === 'submitting') {
    return <div {...common} className="qp-cell is-state is-running"><Spinner size={18} /><span>{t(ITEM_TEXT[item.status])}</span></div>;
  }
  const reason = reasonOf(item.error, t, language);
  if (item.status === 'failed') {
    return <div {...common} className="qp-cell is-state is-failed" title={reason.full || undefined}>
      <span className="qp-cell-k"><Icon name="x" size={15} />{t('q.item.failed')}</span>
      {reason.brief && <span className="qp-cell-why" data-testid={`queue-reason-${batchId}-${item.index}`}>{reason.brief}</span>}
      {item.error?.code && <code className="qp-cell-code">{item.error.code}</code>}
    </div>;
  }
  if (item.status === 'unknown') {
    const title = reason.full ? `${t('q.item.unknownTip')} · ${reason.full}` : t('q.item.unknownTip');
    return <div {...common} className="qp-cell is-state is-unknown" title={title}>
      <span className="qp-cell-k"><Icon name="alert" size={15} />{t('q.item.unknown')}</span>
      <span className="qp-cell-why" data-testid={`queue-reason-${batchId}-${item.index}`}>{t('q.item.unknownBrief')}{reason.brief && ` · ${reason.brief}`}</span>
      {item.error?.code && <code className="qp-cell-code">{item.error.code}</code>}
    </div>;
  }
  return <div {...common} className="qp-cell is-state" title={reason.full || undefined}><span>{t(ITEM_TEXT[item.status])}</span></div>;
});
