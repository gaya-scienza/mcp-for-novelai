import { afterEach, describe, expect, it, vi } from 'vitest';
// SSR reads a zustand store's initial state; select from the live state instead (as the other SSR tests do).
vi.mock('../store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store')>();
  const store = actual.useAppStore;
  const select = (selector: (state: ReturnType<typeof store.getState>) => unknown) => selector(store.getState());
  return { ...actual, useAppStore: Object.assign(select, store) };
});
vi.mock('./intent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./intent')>();
  const store = actual.useQueueIntent;
  const select = (selector: (state: ReturnType<typeof store.getState>) => unknown) => selector(store.getState());
  return { ...actual, useQueueIntent: Object.assign(select, store) };
});

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { assetQueryClient } from '../asset-library/query';
import { createCaptureFixture } from '../library/capture-fixture';
import { useShellRoute } from '../shell/route';
import { useAppStore } from '../store';
import { uiText } from '../ui/i18n';
import type { QueueMonitorView } from '../workspace/queue-monitor';
import { BatchDetail } from './BatchDetail';
import { historyThumbKey } from './HistoryThumb';
import { consumeQueueIntent, openQueueBatch, useQueueIntent } from './intent';
import { QueueView } from './QueuePage';
import {
  DEFAULT_RATIO, QUEUE_ENDED_WINDOW, batchInFilter, briefReason, itemLayout, itemSeconds, promptDigest, promptTags, queueJump, selectedBatchId, titleRuns,
  type QueueBatch, type QueueFilter,
} from './model';
import { batch, item } from './test-batch';

afterEach(() => { assetQueryClient.clear(); useQueueIntent.setState({ intent: null }); });
const now = new Date();
const zh = (key: Parameters<typeof uiText>[1], params?: Record<string, string | number>) => uiText('zh', key, params);
const noop = () => Promise.resolve();
const loaded = (batches: QueueBatch[]): QueueMonitorView => ({ loaded: true, batches, error: '' });
const textOf = (html: string) => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#x27;/g, '\'').replace(/&amp;/g, '&');
const setZh = () => useAppStore.setState({ settings: { ...(useAppStore.getState().settings ?? {}), language: 'zh-CN' } as never });
const fixture = () => createCaptureFixture('zh', now);
function page(batches: QueueBatch[], options: { selected?: string; filter?: QueueFilter } = {}) {
  setZh();
  return renderToStaticMarkup(<QueueView view={loaded(batches)} hasToken api={fixture().api} active={false} capture={null}
    onAction={noop} onRefresh={noop} initialSelected={options.selected ?? null} initialFilter={options.filter} />);
}
const css = readFileSync(path.join(__dirname, 'queue.css'), 'utf8');
const at = (minute: number) => new Date(Date.UTC(2026, 10, 3, 8, minute)).toISOString();

describe('the jump from the gallery (openQueueBatch)', () => {
  it('asks for the queue page with a new request each time, also for the same batch', () => {
    useShellRoute.setState({ page: 'library', history: [] });
    openQueueBatch('b-7');
    const first = useQueueIntent.getState().intent!;
    expect(first.batchId).toBe('b-7');
    expect(useShellRoute.getState().page).toBe('queue');
    openQueueBatch('b-7');
    const second = useQueueIntent.getState().intent!;
    expect(second.seq).toBeGreaterThan(first.seq);
    // An older request can't clear the newer one; the newer one is consumed once.
    expect(consumeQueueIntent(first.seq)).toBe(false);
    expect(consumeQueueIntent(second.seq)).toBe(true);
    expect(consumeQueueIntent(second.seq)).toBe(false);
    openQueueBatch('  ');
    expect(useQueueIntent.getState().intent).toBeNull();
  });

  it('lands under a filter that holds the batch and an ended window that lists it', () => {
    const running = batch('r', 'running', [item(0, 'running')]);
    const ended = Array.from({ length: QUEUE_ENDED_WINDOW * 2 + 3 }, (_, index) => batch(`e${index}`, 'succeeded', [item(0, 'succeeded')], { finishedAt: at(59 - index) }));
    const all = [running, ...ended];
    expect(queueJump(all, 'r', 'open', QUEUE_ENDED_WINDOW)).toEqual({ filter: 'open', endedLimit: QUEUE_ENDED_WINDOW });
    expect(queueJump(all, 'e3', 'ended', QUEUE_ENDED_WINDOW)).toEqual({ filter: 'ended', endedLimit: QUEUE_ENDED_WINDOW });
    // The 22nd newest ended batch under 未结束: 全部, three windows.
    expect(queueJump(all, 'e21', 'open', QUEUE_ENDED_WINDOW)).toEqual({ filter: 'all', endedLimit: QUEUE_ENDED_WINDOW * 3 });
    expect(queueJump(all, 'e1', 'all', 50)).toEqual({ filter: 'all', endedLimit: 50 });
    expect(queueJump(all, 'gone', 'all', QUEUE_ENDED_WINDOW)).toBeNull();
  });

  it('a jump waiting when the page opens selects its batch at once, past the filter and the ended window', () => {
    const running = batch('r', 'running', [item(0, 'running')]);
    const ended = Array.from({ length: QUEUE_ENDED_WINDOW + 4 }, (_, index) => batch(`x${index}`, 'succeeded', [item(0, 'succeeded')], { finishedAt: at(59 - index) }));
    useQueueIntent.setState({ intent: { seq: 99, batchId: 'x12' } });
    const html = page([running, ...ended], { filter: 'open' });
    expect(html).toContain('data-testid="queue-detail-x12"');
    expect(html).toMatch(/data-testid="queue-batch-x12" data-status="succeeded"/);
    expect(html).toMatch(/aria-checked="true"[^>]*>全部</);
    // Without the jump the same page shows the running batch under 未结束.
    useQueueIntent.setState({ intent: null });
    const plain = page([running, ...ended], { filter: 'open' });
    expect(plain).toContain('data-testid="queue-detail-r"');
    expect(plain).not.toContain('queue-batch-x12');
  });

  it('the page consumes the request in its effect and asks for one fresh list when the batch is missing', () => {
    const source = readFileSync(path.join(__dirname, 'QueuePage.tsx'), 'utf8');
    expect(source).toContain('if (!consumeQueueIntent(intent.seq)) return;');
    expect(source).toContain('if (onRefresh) void onRefresh().catch(() => undefined).finally(settle);');
    expect(source).toContain("data-testid=\"queue-jump-missing\"");
  });
});

describe('the right side follows the filter', () => {
  const running = batch('fr', 'running', [item(0, 'running')], { createdAt: at(1) });
  const done = batch('fd', 'succeeded', [item(0, 'succeeded')], { finishedAt: at(30) });
  const older = batch('fo', 'succeeded', [item(0, 'succeeded')], { finishedAt: at(20) });
  it('keeps a selection the filter holds, else its first card, else none', () => {
    const all = [done, older, running];
    expect(batchInFilter(running, 'open')).toBe(true);
    expect(batchInFilter(running, 'ended')).toBe(false);
    expect(batchInFilter(done, 'ended')).toBe(true);
    expect(selectedBatchId(all, 'fo', 'ended')).toBe('fo');
    expect(selectedBatchId(all, 'fr', 'ended')).toBe('fd');
    expect(selectedBatchId(all, 'fd', 'open')).toBe('fr');
    expect(selectedBatchId([done], 'fd', 'open')).toBeNull();
    expect(selectedBatchId(all, 'fd', 'all')).toBe('fd');
  });
  it('shows the first card of the filter, or 暂无 when it has none', () => {
    expect(page([done, older, running], { selected: 'fr', filter: 'ended' })).toContain('data-testid="queue-detail-fd"');
    const none = page([done, older], { selected: 'fd', filter: 'open' });
    expect(none).toContain('data-testid="queue-detail-none"');
    expect(textOf(none)).toContain(zh('q.detail.none'));
    expect(none).not.toContain('data-testid="queue-detail-fd"');
  });
});

describe('results without a fixed plate', () => {
  const done = (index: number, width: number, height: number, extra = {}) => item(index, 'succeeded', { results: [{ index: 0, id: `h-${index}`, width, height, model: 'nai-diffusion-4-5-full', actualSeed: 100 + index }], ...extra });

  it('the old 54vh plate is gone; tiles keep their own shape in justified rows', () => {
    expect(css).not.toMatch(/54vh|540px/);
    expect(css).not.toMatch(/\.qp-cell\s*\{[^}]*(?<![-\w])height:/);
    expect(css).toMatch(/\.qp-flow > \.qp-cell \{[^}]*flex: var\(--ar\) 1 calc\(var\(--ar\) \* var\(--row-h\)\)[^}]*aspect-ratio: var\(--ar\)/);
    expect(css).toMatch(/\.qp-hero-fig\.qp-cell \{[^}]*width: min\(100%, calc\(var\(--hero-h\) \* var\(--ar\)\)\)[^}]*aspect-ratio: var\(--ar\)/);
  });

  it('lays out each output in its shape, keeps running / failed / unknown tiles, and counts the rest', () => {
    const value = batch('L', 'running', [done(0, 832, 1216), done(1, 1216, 832), item(2, 'failed'), item(3, 'unknown'), item(4, 'running'), item(5, 'pending'), item(6, 'pending'), item(7, 'cancelled')]);
    const layout = itemLayout(value);
    expect(layout.hero).toBe(false);
    expect(layout.tiles.map(tile => [tile.kind, tile.item.index, Math.round(tile.ratio * 1000) / 1000])).toEqual([
      ['image', 0, 0.684], ['image', 1, 1.462], ['state', 2, 1.462], ['state', 3, 1.462], ['state', 4, 1.462],
    ]);
    expect(layout.rest).toEqual([{ status: 'pending', count: 2, first: 6, last: 7 }, { status: 'cancelled', count: 1, first: 8, last: 8 }]);
    expect(layout.density).toBe('m');
    expect(itemLayout(batch('E', 'queued', [item(0, 'pending')])).ratio).toBe(DEFAULT_RATIO);
    expect(itemLayout(batch('E', 'queued', [item(0, 'pending')])).tiles).toEqual([]);
    expect(itemLayout(batch('M', 'running', Array.from({ length: 30 }, (_, index) => done(index, 1024, 1024)))).density).toBe('xs');
  });

  it('one finished image is the hero: its shape, its parameters and both ways on beside it', () => {
    setZh();
    const { api } = fixture();
    const single = batch('one', 'succeeded', [done(0, 1216, 832, { startedAt: at(0), finishedAt: new Date(Date.parse(at(0)) + 83_000).toISOString() })]);
    assetQueryClient.setQueryData(historyThumbKey(api, 'h-0'), { item: { kind: 'history', id: 'h-0', payload: { params: { steps: 28, sampler: 'k_euler_ancestral', cfgScale: 5 } } } });
    expect(itemLayout(single).hero).toBe(true);
    const html = renderToStaticMarkup(<BatchDetail api={api} batch={single} hasToken eta={null} onAction={noop} t={zh} lang="zh" language="zh-CN" />);
    expect(html).toContain('data-testid="queue-hero-one"');
    expect(html).not.toContain('qp-flow');
    expect(html).toMatch(/data-testid="queue-item-one-0" data-status="succeeded"/);
    expect(html).toMatch(/class="qp-cell is-done qp-hero-fig" style="--ar:1.4615"/);
    const text = textOf(html);
    for (const value of ['1216 × 832', 'NAI Diffusion 4.5 Full', zh('q.hero.steps', { n: 28 }), 'CFG 5', '100', zh('q.dur.min', { m: 1, s: '23' }), zh('q.item.proof'), zh('q.item.open')]) expect(text).toContain(value);
    expect(html).toMatch(/data-testid="queue-preview-one-0"[^>]*class="ui-btn ui-btn--primary/);
    expect(html).toContain('data-testid="queue-open-one-0"');
    expect(itemSeconds({ startedAt: at(0), finishedAt: at(1) })).toBe(60);
    expect(itemSeconds({ startedAt: null, finishedAt: at(1) })).toBeNull();
  });

  it('failed and unknown tiles say why inside, in different colours and icons', () => {
    setZh();
    const { api } = fixture();
    const value = batch('fu', 'partial', [done(0, 832, 1216), item(1, 'failed', { error: { code: 'rate_limited', message: 'x', reason: 'remote.rate_limited', params: { status: 429 } } }), item(2, 'unknown')]);
    const html = renderToStaticMarkup(<BatchDetail api={api} batch={value} hasToken eta={null} onAction={noop} t={zh} lang="zh" language="zh-CN" />);
    expect(html).toMatch(/data-testid="queue-item-fu-1" data-status="failed"[^>]*class="qp-cell is-state is-failed"/);
    expect(html).toMatch(/data-testid="queue-item-fu-2" data-status="unknown"[^>]*class="qp-cell is-state is-unknown"/);
    expect(textOf(html.slice(html.indexOf('queue-reason-fu-1')))).toMatch(/^[^<]*?NovelAI/);
    expect(html).toContain('<code class="qp-cell-code">rate_limited</code>');
    expect(textOf(html)).toContain(zh('q.item.unknownBrief'));
    expect(css).toMatch(/\.qp-cell\.is-failed \{[^}]*color: var\(--ui-danger\)/);
    expect(css).toMatch(/\.qp-cell\.is-unknown \{[^}]*color: var\(--ui-warn\)/);
    expect(css).toMatch(/\.qp-flag\.is-failed \{[^}]*color: var\(--ui-danger\)/);
    expect(css).toMatch(/\.qp-flag\.is-unknown \{[^}]*color: var\(--ui-warn\)/);
    // Text over an image uses the image tokens; the hover of the workbench chip the solid accent.
    expect(css).toMatch(/\.qp-cell-proof \{[^}]*background: var\(--ui-image-scrim\); color: var\(--ui-on-image\)/);
    expect(css).toMatch(/\.qp-cell-proof:hover \{ background: var\(--ui-accent-strong\); color: var\(--ui-on-accent\)/);
  });

  it('cuts a reason to its first sentence', () => {
    expect(briefReason('生成请求未完成（HTTP 400）；请检查账号配置和输入。')).toBe('生成请求未完成（HTTP 400）');
    expect(briefReason('The provider refused the request. Try again later.')).toBe('The provider refused the request');
    expect(briefReason('x'.repeat(80), 20)).toBe(`${'x'.repeat(19)}…`);
    expect(briefReason('  ')).toBe('');
  });
});

describe('the list: marks and runs of same-named batches', () => {
  it('marks failures and unknown results apart on the cover', () => {
    const value = batch('mk', 'partial', [item(0, 'failed'), item(1, 'failed'), item(2, 'unknown')], { finishedAt: at(40) });
    const html = page([value]);
    expect(html).toMatch(/class="qp-flag is-unknown" data-flag="unknown" data-testid="queue-flag-mk-unknown"/);
    expect(html).toMatch(/class="qp-flag is-failed" data-flag="failed" data-testid="queue-flag-mk-failed"[^]*?aria-hidden="true">2</);
  });

  it('finds runs within a section', () => {
    expect(titleRuns(['a', 'a', 'b', 'c', 'c', 'c', 'a'], value => value)).toEqual(['start', 'end', null, 'start', 'mid', 'end', null]);
    expect(titleRuns([], value => value)).toEqual([]);
  });

  it('a run of same-named ended batches shows count and what each drew (else its mode), joined by a connector', () => {
    const project = { output: { historyGroupName: 'cafe', historyGroupId: 'cafe' } };
    const a = batch('ra', 'succeeded', [item(0, 'succeeded')], { ...project, finishedAt: at(50) });
    const b = batch('rb', 'succeeded', [item(0, 'succeeded', { results: [{ index: 0, id: 'h-b', width: 832, height: 1216, model: 'm', actualSeed: 1 }] }), item(1, 'succeeded')], { ...project, finishedAt: at(49), mode: 'i2i' });
    const lone = batch('rl', 'succeeded', [item(0, 'skipped')], { finishedAt: at(48) });
    const { api } = fixture();
    assetQueryClient.setQueryData(historyThumbKey(api, 'h-0'), { item: { kind: 'history', id: 'h-0', payload: { params: { positivePrompt: '{{1girl}}, solo, cafe interior, 1.2::window light::, smile', stylePrompt: 'very aesthetic, artist:foo' } } } });
    setZh();
    const html = renderToStaticMarkup(<QueueView view={loaded([a, b, lone])} hasToken api={api} active={false} onAction={noop} />);
    expect(html).toMatch(/class="qp-card is-on is-run is-linked"[^>]*data-testid="queue-batch-ra"[^>]*data-run="start"/);
    expect(html).toMatch(/class="qp-card is-run is-linked"[^>]*data-testid="queue-batch-rb"[^>]*data-run="end"/);
    expect(html).not.toContain('data-testid="queue-run-rl"');
    expect(textOf(html)).toContain('1girl, cafe interior, window light · artist:foo');
    // No image read for rb's cover: its mode instead.
    expect(html).toMatch(/data-testid="queue-run-rb"[^>]*>[^]*?图生图/);
    expect(html).toContain('data-testid="queue-count-rb">2 张');
    expect(css).toMatch(/\.qp-card\.is-linked:not\(\[data-run="end"\]\) \.qp-cover-wrap::after/);
  });

  it('digests a prompt without weights, brackets and boilerplate', () => {
    expect(promptTags('masterpiece, best quality, {{1girl}}, [solo], -1::blurry::, 2::red eyes::', 3)).toEqual(['1girl', 'blurry', 'red eyes']);
    expect(promptDigest({ params: { positivePrompt: 'rooftop, night', stylePrompt: 'soft lighting, pastel colors' } })).toBe('rooftop, night · soft lighting');
    expect(promptDigest({ params: { positivePrompt: '' } })).toBe('');
    expect(promptDigest(undefined)).toBe('');
  });
});
