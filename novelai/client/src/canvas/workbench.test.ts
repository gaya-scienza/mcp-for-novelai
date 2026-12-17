import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../store';
import { DEFAULT_PARAMS, type AnlasQuoteRequest, type HistoryItem } from '../types';
import { dismissToast, getToasts } from '../ui';
import { uiText, type UiText } from '../ui/i18n';
import { popoverPosition } from './controls';
import { draggedPosition, finishPosition, moveCharacter, openPosition } from './PositionOverlay';
import { generationSource } from './scope';
import { removeCharacters } from './sections/characters';
import { enhanceRequest, runEnhance } from './sections/post';
import { prepareCanvasSource } from './sections/source';

const source = { filePath: 'current.png', fileUrl: 'local-media://current.png', width: 512, height: 768 };
const older = { ...source, filePath: 'older.png', fileUrl: 'local-media://older.png', width: 832, height: 1216 };
const history: HistoryItem = { ...source, id: 'current', date: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', actualSeed: 0, model: DEFAULT_PARAMS.model, params: DEFAULT_PARAMS };
const manuscript = { ...DEFAULT_PARAMS, positivePrompt: 'A bright day.\n\nTwo distant trees.', negativePrompt: 'rain', effort: 'medium' as const };
const account = { hasToken: true, anlasBalance: 1000 };
const characters = ['first', 'second'].map(id => ({ id, prompt: id, useCoords: false, x: .5, y: .5 }));
const t: UiText = (key, params) => uiText('en', key, params);
const state = useAppStore.getState;

beforeEach(() => {
  useAppStore.setState({ ...useAppStore.getInitialState(), account, currentImage: history, charCaptions: characters, params: manuscript }, true);
});
afterEach(() => {
  finishPosition();
  getToasts().forEach(toast => dismissToast(toast.id));
  vi.unstubAllGlobals();
});

describe('the plate and the input of a click', () => {
  it('adopts the durable current file once for all five image modes, without importing its embedded recipe', async () => {
    const loadImageFromPath = vi.fn(async () => ({ ok: true, image: source, metadata: { imported: { positivePrompt: 'not this one' } } }));
    vi.stubGlobal('window', { naiDesktop: { loadImageFromPath } });
    await prepareCanvasSource();
    expect(loadImageFromPath).toHaveBeenCalledExactlyOnceWith(source.filePath);
    for (const mode of ['i2i', 'inpaint', 'enhance', 'upscale', 'director'] as const) {
      expect(generationSource(state(), mode)).toEqual({ ...source, origin: { kind: 'canvas' } });
    }
    expect(state().params).toBe(manuscript);
    expect(state().currentImage).toBe(history);
    expect(state().charCaptions).toBe(characters);
    useAppStore.setState({ inpaintMask: 'work-in-progress', currentImage: { ...history, ...older } });
    await prepareCanvasSource();
    expect(loadImageFromPath).toHaveBeenCalledTimes(1);
    expect(state().workbenchImage?.filePath).toBe(source.filePath);
    expect(state().inpaintMask).toBe('work-in-progress');
  });

  it('does not overwrite a newer input or mask while the automatic file read is in flight', async () => {
    vi.stubGlobal('window', { naiDesktop: { loadImageFromPath: vi.fn(async () => ({ ok: true, image: source })) } });
    const pending = prepareCanvasSource();
    useAppStore.setState({ workbenchImage: older, i2iOriginalImage: older, inpaintMask: 'new mask' });
    await pending;
    expect(state()).toMatchObject({ workbenchImage: older, i2iOriginalImage: older, inpaintMask: 'new mask' });
  });

  it.each([1, 2, 'max'] as const)('freezes Enhance %s on the visible working image, with the exact preview recipe and count', async scale => {
    const manualCaptureSource = vi.fn(async () => ({ ok: true, result: { sourceId: 'source' } }));
    const quoteAnlas = vi.fn(async (_request: AnlasQuoteRequest) => ({ ok: true, amount: 10 }));
    const manualEnqueue = vi.fn(async (_request: unknown) => ({ ok: false, error: { message: 'fixture: do not generate' } }));
    vi.stubGlobal('window', { naiDesktop: { manualCaptureSource, quoteAnlas, manualEnqueue, hasToken: async () => account } });
    useAppStore.setState({ workbenchImage: source, i2iOriginalImage: older, i2iSourceMode: 'original', i2iSizeMode: 'custom',
      enhanceScale: scale, enhanceMagnitude: 7, batchCount: 4, activeCanvasSurface: 'generate:enhance' });
    const { width, height, strength, noise, max } = enhanceRequest(state())!;
    expect({ width, height, max }).toEqual({ width: scale === 2 ? 1024 : 512, height: scale === 2 ? 1536 : 768, max: scale === 'max' });
    expect(strength).toBeCloseTo(.338);
    const sampling = state().i2iParams;
    const pending = runEnhance();
    expect(state().params).toBe(manuscript);
    expect(state().i2iParams).toBe(sampling);
    // The user can edit while the queue awaits a reply; nothing in the click writes the old size back.
    useAppStore.setState({ params: { ...manuscript, width: 640, height: 640 } });
    await pending;
    expect(state().params.width).toBe(640);
    expect(manualCaptureSource).toHaveBeenCalledExactlyOnceWith(source.filePath);
    const quote = quoteAnlas.mock.calls[0][0];
    expect(quote).toMatchObject({ feature: 'i2i', batchCount: 4, params: { width, height }, image: { width: source.width, height: source.height }, i2iParams: { strength, noise } });
    expect(quote.params).not.toHaveProperty('effort');
    expect(Boolean(quote.i2iParams?.upscaledEnhance)).toBe(max);
    expect(manualEnqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: 'i2i', sourceId: 'source', count: 4, params: quote.params, i2i: quote.i2iParams }));
    expect(state().workbenchImage).toBe(source);
    expect(state().i2iOriginalImage).toBe(older);
  });

  it('does not quote or capture an impossible target', async () => {
    const generateI2I = vi.fn();
    useAppStore.setState({ generateI2I, workbenchImage: null, enhanceScale: 2 });
    await runEnhance();
    useAppStore.setState({ workbenchImage: older });
    await runEnhance();
    expect(generateI2I).not.toHaveBeenCalled();
  });
});

describe('position session and guarded deletion', () => {
  it('records the grab offset and keeps a click at the edge from writing a position', () => {
    const grab = { x: .5, y: .5, width: 1024, height: 512, clientX: 528, clientY: 256 };
    const same = draggedPosition(grab, grab);
    expect(same).toEqual({ x: .5, y: .5 });
    expect(draggedPosition(grab, { clientX: 784, clientY: 128 })).toEqual({ x: .75, y: .25 });
    openPosition();
    moveCharacter('first', same);
    finishPosition();
    expect(state().charCaptions).toBe(characters);
  });

  it('restores the whole session on Escape, not the prompt text typed alongside it', () => {
    openPosition('first');
    moveCharacter('first', { x: .1, y: .2 });
    openPosition('second');
    moveCharacter('second', { x: .7, y: .8 });
    expect(state().charCaptions.map(c => c.useCoords)).toEqual([true, true]);
    state().updateCharCaption('second', { prompt: 'updated' });
    finishPosition(true);
    expect(state().charCaptions).toEqual([characters[0], { ...characters[1], prompt: 'updated' }]);
  });

  it('restores a removed character at its index once, but never discards a later character edit', () => {
    removeCharacters(t, 'first');
    expect(state().charCaptions).toEqual([characters[1]]);
    getToasts().at(-1)!.action!.onClick();
    expect(state().charCaptions).toEqual(characters);
    removeCharacters(t, 'first');
    state().updateCharCaption('second', { prompt: 'new text' });
    getToasts().at(-1)!.action!.onClick();
    expect(state().charCaptions).toEqual([{ ...characters[1], prompt: 'new text' }]);
  });
});

describe('binding and picker layout', () => {
  it('distinguishes the explicitly dragged 548px from auto sizing', () => {
    const storage = { setItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal('localStorage', storage);
    for (const width of [547, 548, 549]) { state().setWsWidth(width); expect(state().wsRightWidth).toBe(width); }
    state().setWsWidth(548); state().saveWsWidths();
    expect(storage.setItem).toHaveBeenCalledWith(expect.any(String), '548');
    state().resetWsWidths();
    expect(state().wsRightWidth).toBeNull();
    expect(storage.removeItem).toHaveBeenCalledWith(storage.setItem.mock.calls[0][0]);
  });

  it('keeps a picker on the image side regardless of trigger, constraining both axes on a small screen', () => {
    const anchor = { left: 1180, right: 1210, top: 728, bottom: 756 };
    const placed = popoverPosition(anchor, 392, 562, { width: 1280, height: 768 }, 'bottom-end', 800);
    expect(placed.width).toBe(380);
    expect(placed.left + placed.width).toBe(792);
    expect(placed.top + placed.maxHeight).toBeLessThanOrEqual(760);
    const small = popoverPosition(anchor, 420, 562, { width: 280, height: 380 }, 'bottom-start', 160);
    expect(small).toEqual({ top: 8, left: 8, maxHeight: 364, width: 264 });
  });
});
