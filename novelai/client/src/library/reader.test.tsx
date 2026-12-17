import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// SSR reads a zustand store's initial state; select from the live state instead (as the other SSR tests do).
vi.mock('../store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store')>();
  const store = actual.useAppStore;
  const select = (selector: (state: ReturnType<typeof store.getState>) => unknown) => selector(store.getState());
  return { ...actual, useAppStore: Object.assign(select, store) };
});
vi.mock('../ui/Portal', () => ({ UiPortal: ({ children }: { children: unknown }) => children, uiPortalRoot: () => null }));

import { renderToStaticMarkup } from 'react-dom/server';
import { assetQueryClient } from '../asset-library/query';
import type { AssetItem } from '../asset-library/types';
import { useAppStore } from '../store';
import { isProcessedImage, processingOf } from './image-facts';
import { ImageDetail, type ImageTab } from './ImageDetail';
import { DetailImage, Lightbox, recordedAspect } from './ReaderImage';
import { FIT, canPan, clampView, containSize, isZoomed, lightboxAction, oneToOne, panBy, scaleLimits, swapFrame, toggleZoom, wheelFactor, zoomAt, zoomPercent, type ZoomBox } from './reader-zoom';

const api = () => ({ assetLibrary: vi.fn(async () => ({})) });
beforeEach(() => { useAppStore.setState({ ...useAppStore.getInitialState(), settings: { language: 'zh-CN' } as never }, true); });
afterEach(() => { assetQueryClient.clear(); });

// A 1024 × 1536 image fitted at 400 × 600 inside an 800 × 600 viewport: 1:1 is 2.56×.
const box: ZoomBox = { vw: 800, vh: 600, cw: 400, ch: 600, nw: 1024, nh: 1536 };

describe('reader zoom geometry', () => {
  it('measures the fitted picture and its 1:1 scale', () => {
    expect(containSize(800, 600, 1024, 1536)).toEqual({ width: 400, height: 600 });
    expect(oneToOne(box)).toBeCloseTo(2.56);
    expect(scaleLimits(box)).toEqual({ min: 1, max: 2.56 * 4 });
    // An image smaller than its frame may go down to its own pixels.
    expect(scaleLimits({ ...box, nw: 200, nh: 300 }).min).toBe(0.5);
  });
  it('keeps the point under the pointer in place while zooming', () => {
    const point = { x: 100, y: -120 };
    const view = zoomAt(FIT, 3, point, box);
    expect(view.scale).toBe(3);
    // The picture point under (100, -120) at fit is c = (100, -120); after: view + 3 · c must be the same point.
    expect(view.x + 3 * 100).toBeCloseTo(100);
    expect(view.y + 3 * -120).toBeCloseTo(-120);
    // Zooming back out by the same factor returns to fit, centred.
    expect(zoomAt(view, 1 / 3, point, box)).toEqual(FIT);
  });
  it('clamps the pan so the picture never leaves its viewport and centres an axis it does not fill', () => {
    const view = clampView({ scale: 1.5, x: 999, y: -999 }, box);
    // 600 × 900 at 1.5: narrower than the 800 viewport (x centred), 300 taller (y within ±150).
    expect(view).toEqual({ scale: 1.5, x: 0, y: -150 });
    expect(canPan(view, box)).toBe(true);
    expect(canPan(FIT, box)).toBe(false);
    expect(panBy(view, 0, 400, box).y).toBe(150);
  });
  it('snaps near fit and near 1:1, and caps the zoom', () => {
    expect(clampView({ scale: 1.005, x: 20, y: 0 }, box)).toEqual(FIT);
    expect(clampView({ scale: 2.57, x: 0, y: 0 }, box).scale).toBeCloseTo(2.56);
    expect(clampView({ scale: 50, x: 0, y: 0 }, box).scale).toBeCloseTo(10.24);
    expect(clampView({ scale: 0.2, x: 0, y: 0 }, box).scale).toBe(1);
  });
  it('double click goes to 1:1 at the pointer, then back to fit; 2× when 1:1 is about the fit', () => {
    const one = toggleZoom(FIT, { x: 50, y: 0 }, box);
    expect(one.scale).toBeCloseTo(2.56);
    expect(zoomPercent(one, box)).toBe(100);
    expect(isZoomed(one)).toBe(true);
    expect(toggleZoom(one, { x: 0, y: 0 }, box)).toEqual(FIT);
    expect(toggleZoom(FIT, { x: 0, y: 0 }, { ...box, nw: 410, nh: 615 }).scale).toBe(2);
  });
  it('turns a pinch into a smooth factor and a mouse notch into one capped step', () => {
    let slow = FIT;
    for (let i = 0; i < 12; i++) slow = zoomAt(slow, wheelFactor({ deltaY: -.5 }), { x: 0, y: 0 }, box);
    expect(clampView(slow, box).scale).toBeGreaterThan(1.05);
    expect(wheelFactor({ deltaY: -2 })).toBeGreaterThan(1);
    expect(wheelFactor({ deltaY: -2 })).toBeLessThan(1.02);
    expect(wheelFactor({ deltaY: 3 })).toBeLessThan(1);
    expect(wheelFactor({ deltaY: -100 })).toBeCloseTo(wheelFactor({ deltaY: -40 }));
    expect(wheelFactor({ deltaY: -3, deltaMode: 1 })).toBeCloseTo(wheelFactor({ deltaY: -40 }));
  });
  it('maps the lightbox keys', () => {
    expect(['Escape', 'ArrowLeft', 'ArrowRight', '0', '1', '+', '-', 'a'].map(key => lightboxAction({ key }))).toEqual(['close', 'prev', 'next', 'fit', 'one', 'in', 'out', null]);
    expect(lightboxAction({ key: 'ArrowLeft', metaKey: true })).toBeNull();
  });
});

describe('image swap without a flash', () => {
  const a = { url: 'served://a', aspect: 0.75 };
  it('keeps the previous image until the next one is ready', () => {
    expect(swapFrame('served://a', null, null)).toEqual({ failed: false, ready: false, stale: null, visible: null });
    expect(swapFrame('served://a', a, null)).toMatchObject({ ready: true, stale: null, visible: a });
    expect(swapFrame('served://b', a, null)).toMatchObject({ ready: false, stale: a, visible: a });
  });
  it('never shows the previous image in place of one that failed', () => {
    expect(swapFrame('served://b', a, 'served://b')).toMatchObject({ failed: true, stale: null, visible: null });
    expect(swapFrame('served://a', a, 'served://b')).toMatchObject({ failed: false, ready: true });
  });
});

const history = (payload: Record<string, any>, extra: Partial<AssetItem> = {}): AssetItem => ({ kind: 'history', id: 'h1', revision: 1, name: 'h1', archived: false, createdAt: '2026-11-21T09:30:00.000Z', updatedAt: '2026-11-21T09:30:00.000Z',
  payload: { id: 'h1', filePath: '/gallery/h1.png', fileUrl: 'served://h1', ...payload }, ...extra } as AssetItem);
const DEFAULTS = { steps: 28, cfgScale: 5, sampler: 'k_euler_ancestral', seed: 0 };
const emotion = history({ model: 'director-emotion', actualSeed: 0, width: 832, height: 1216, params: { ...DEFAULTS, positivePrompt: 'director-emotion' },
  queueOrigin: { batchId: 'b-manual', requestKey: 'r', itemIndex: 2 }, feature: 'director',
  inputSnapshot: { mode: 'director', settings: { mode: 'director', tool: 'emotion', options: { emotion: 'happy', emotionLevel: 2, defry: 0, colorizePrompt: '' } }, references: [],
    source: { sha256: 'a'.repeat(64), mimeType: 'image/png', byteLength: 10, width: 832, height: 1216, origin: { kind: 'history', id: 'h0', revision: 1, assetId: 'x', name: 'knight' } } } });
const queuedUpscale = history({ model: 'nai-diffusion-5-curated', actualSeed: 0, width: 2048, height: 3072, params: { ...DEFAULTS, positivePrompt: 'upscale' },
  generationOrigin: { mode: 'upscale', jobId: 'j' }, inputSnapshot: { mode: 'upscale', settings: { mode: 'upscale', scale: 2 }, references: [],
    source: { sha256: 'b'.repeat(64), mimeType: 'image/png', byteLength: 10, width: 1024, height: 1536, origin: { kind: 'canvas' } } } });

describe('post-processing records (image-facts processingOf)', () => {
  it('recognises Director tools and upscales from what the host saves for them', () => {
    expect(processingOf(emotion)).toEqual({ kind: 'director', tool: 'emotion', options: { emotion: 'happy', emotionLevel: 2, defry: 0, colorizePrompt: '' } });
    expect(processingOf(queuedUpscale)).toEqual({ kind: 'upscale', scale: 2 });
    // A manual upscale (its own save path) and an older director record without a snapshot.
    expect(processingOf(history({ model: 'upscale', actualSeed: 0, width: 4096, params: { positivePrompt: 'upscale' }, inputSnapshot: { mode: 'upscale', references: [], source: { width: 1024 } } }))).toEqual({ kind: 'upscale', scale: 4 });
    expect(processingOf(history({ model: 'director-lineart', actualSeed: 0, params: { positivePrompt: 'director:lineart' } }))).toEqual({ kind: 'director', tool: 'lineart' });
    expect(isProcessedImage(emotion)).toBe(true);
  });
  it('leaves generations and reference images alone, whatever their prompt says', () => {
    expect(processingOf(history({ model: 'nai-diffusion-5-full', actualSeed: 0, params: { positivePrompt: 'knight' } }))).toBeNull();
    expect(processingOf(history({ model: 'nai-diffusion-5-full', actualSeed: 41, params: { positivePrompt: 'upscale' } }))).toBeNull();
    expect(processingOf(history({ model: 'nai-diffusion-5-full', actualSeed: 0, params: { positivePrompt: 'upscale' }, generationOrigin: { mode: 't2i' } }))).toBeNull();
    expect(isProcessedImage({ ...emotion, kind: 'reference_preset' })).toBe(false);
  });
});

describe('the reader (SSR)', () => {
  const render = (item: AssetItem, tab: ImageTab | null, extra: { pending?: boolean } = {}) => renderToStaticMarkup(<ImageDetail api={api()} detail={{ item, assets: [{ id: 'o', role: 'original', fileUrl: item.payload.fileUrl, filePath: item.payload.filePath }], links: [] } as never}
    batches={new Map()} projects={[]} collections={[]} tab={tab} onTab={() => undefined} reuseEntries={[]} collectEntries={[]} collected={false} onOpenQueue={() => undefined} onPrev={() => undefined} onNext={() => undefined} {...extra} />);

  it('titles a processed image by what was done and when, without its placeholder model, seed or prompt', () => {
    const html = render(emotion, 'prompt');
    expect(html).toMatch(/<strong[^>]*>表情调整 · [^<]*\d\d:\d\d<\/strong>/);
    for (const fake of ['director-emotion', 'Seed 0', '提示词</', '>参数<', 'Director Emotion']) expect(html, fake).not.toContain(fake);
    // 处理 + 信息 only; the 配方 opens on 处理 with the tool's real options and the recorded input.
    expect(html).toContain('>处理<');
    for (const part of ['这张图由图像处理生成', '处理方式', '表情调整', '开心', '表情强度', '输出尺寸', '832 × 1216', '输入图', '历史图片：knight', '本次参考与底图']) expect(html, part).toContain(part);
    expect(html).not.toContain('Defry');
  });
  it('shows an upscale with its scale, and opens its batch from 信息', () => {
    const html = render({ ...queuedUpscale, payload: { ...queuedUpscale.payload, queueOrigin: { batchId: 'b1', requestKey: 'r', itemIndex: 0 } } }, 'info');
    expect(html).toMatch(/<strong[^>]*>放大 2× · /);
    expect(html).not.toContain('NAI Diffusion V5 Curated');
    expect(html).toContain('data-testid="detail-open-batch"');
    expect(html).toContain('2048 × 3072');
  });
  it('opens the batch of a manual queued image too, by its batch id alone', () => {
    const html = render(history({ model: 'nai-diffusion-5-full', actualSeed: 7, params: { positivePrompt: 'knight' }, queueOrigin: { batchId: 'b2' } }), 'info');
    expect(html).toContain('data-testid="detail-open-batch"');
    expect(html).toContain('在队列中查看');
  });
  it('lays out an ordinary recipe compactly and keeps its seed', () => {
    const html = render(history({ model: 'nai-diffusion-5-full', actualSeed: 0, width: 832, height: 1216, params: { ...DEFAULTS, positivePrompt: 'knight' } }), 'params');
    expect(html).toContain('lib-params');
    expect(html).toMatch(/lib-kv-row is-half"><dt>步数<\/dt><dd>28<\/dd>/);
    expect(html).toContain('Seed 0');
  });
  it('makes the tools and the recipe inert while the next detail loads, never the page turns', () => {
    const html = render(emotion, 'params', { pending: true });
    expect(html).toMatch(/class="lib-reader-tools" inert=""/);
    expect(html).toMatch(/<aside class="lib-recipe is-processed"[^>]* inert=""/);
    expect(html).toMatch(/class="ui-iconbtn lib-dr-nav is-left"/);
    expect(html.slice(html.indexOf('lib-dr-img'), html.indexOf('<aside'))).not.toContain('inert');
    expect(render(emotion, 'params')).not.toContain('inert');
  });
});

describe('DetailImage (SSR)', () => {
  const reference = { kind: 'reference_preset', id: 'r1', revision: 1, name: 'r1', archived: false, createdAt: '', updatedAt: '',
    payload: { width: 832, height: 1216 }, preview: { assetId: 'p', cacheKey: 'r1:1', width: 832, height: 1216 } } as unknown as AssetItem;
  it('frames the picture at its recorded aspect, arrows outside it, and nothing dark pressed on it', () => {
    const html = renderToStaticMarkup(<DetailImage api={api()} image={{ url: 'served://r1', filePath: '/refs/r1.png' }} title="r1" item={reference} onPrev={() => undefined} onNext={() => undefined} />);
    expect(recordedAspect(reference)).toBeCloseTo(832 / 1216);
    expect(html).toContain('aspect-ratio:0.684');
    expect(html).toMatch(/<figure class="lib-plate"[^>]*><div class="lib-zoom"/);
    expect(html).toMatch(/lib-dr-nav is-left[\s\S]*<\/figure>/);
    expect(html).not.toContain('ui-iconbtn--overlay');
    // The record's thumbnail sits under the original while it loads; the original drags out as its file.
    expect(html).toContain('class="lib-thumb"');
    expect(html).toMatch(/<img src="served:\/\/r1" alt="r1" title="[^"]*拖到桌面[^"]*" draggable="true"/);
  });
  it('keeps a real thumbnail and a notice when a record has no original URL', () => {
    const html = renderToStaticMarkup(<DetailImage api={api()} image={null} item={reference} title="archived" />);
    expect(html).toContain('lib-zoom-fail');
    expect(html).toContain('class="lib-thumb"');
    expect(html).toContain('role="status"');
  });
  it('fills its frame while the aspect is unknown', () => {
    const html = renderToStaticMarkup(<DetailImage api={api()} image={{ url: 'served://x' }} title="x" />);
    expect(html).toContain('class="lib-plate is-fill"');
    expect(html).toContain('draggable="false"');
  });
  it('opens a full-screen dialog with page turns and close', () => {
    const html = renderToStaticMarkup(<Lightbox api={api()} image={{ url: 'served://x' }} title="x" onPrev={() => undefined} onNext={() => undefined} onClose={() => undefined} />);
    for (const part of ['role="dialog"', 'aria-modal="true"', 'lib-lightbox-nav is-left', 'lib-lightbox-nav is-right', 'lib-lightbox-close', 'class="lib-zoom"']) expect(html, part).toContain(part);
  });
});
