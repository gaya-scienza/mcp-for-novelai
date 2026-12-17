import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetQueryClient, assetQueryKey } from '../asset-library/query';
import { SHORTCUT_BLOCKERS } from '../library/model';
import { useAppStore } from '../store';
import type { ProofBrowser } from './ProofStrip';
import { ProofViewport, proofShortcut } from './ProofViewport';

afterEach(() => { assetQueryClient.clear(); vi.unstubAllGlobals(); });

describe('read-only proof viewer', () => {
  it('renders the two originals and B’s full recipe from the shared detail cache without applying either', () => {
    const api = { assetLibrary: vi.fn() };
    const read = vi.fn();
    const stop = useAppStore.subscribe(read);
    const before = useAppStore.getState();
    assetQueryClient.setQueryData(assetQueryKey(api, 'detail', 'history', 'b', undefined), {
      item: { id: 'b', name: 'B', kind: 'history', revision: 1, payload: { model: 'full', width: 1024, height: 1024, actualSeed: 0, params: { positivePrompt: 'morning' } } },
      assets: [{ role: 'preview', id: 'thumb', fileUrl: 'tiny.png' }, { role: 'original', id: 'orig', fileUrl: 'full.png' }],
    });
    const browser = { api, active: true, pin: vi.fn(), move: vi.fn(), close: vi.fn() } as unknown as ProofBrowser;
    const a = { id: 'a', name: 'A', width: 512, height: 768, fileUrl: 'first.png' };
    const html = renderToStaticMarkup(<ProofViewport browser={browser} proof={{ kind: 'pair', a, bId: 'b', seq: 1 }} />);
    stop();
    expect(html).toContain('data-side="A" data-history-id="a"><img');
    expect(html).toContain('data-side="B" data-history-id="b"><img');
    expect(html).toContain('src="first.png"');
    expect(html).toContain('src="full.png"');
    expect(html).not.toContain('tiny.png');
    expect(html).toContain('morning');
    expect(html).toContain('Seed 0');
    // Until the original has loaded, neither an adoption nor an explicit share can be started.
    expect(html).not.toMatch(/proof-(adopt|handoff)/);
    expect(api.assetLibrary).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(useAppStore.getState()).toBe(before);
  });

  it('lets the editor, IME, dialogs, menus and a mask stroke own their keys', () => {
    const querySelector = vi.fn();
    vi.stubGlobal('document', { querySelector });
    class Input { closest(selector: string) { return selector.includes('textarea'); } }
    vi.stubGlobal('Element', Input);
    const key = (key: string, extra = {}) => proofShortcut({ key, ...extra } as KeyboardEvent);
    for (const name of ['Escape', 'ArrowLeft', 'ArrowRight']) {
      expect(key(name)).toBe(name);
      for (const extra of [{ target: new Input() }, { isComposing: true }, { defaultPrevented: true }, { metaKey: true }, { ctrlKey: true }]) expect(key(name, extra)).toBeNull();
      querySelector.mockReturnValueOnce({});
      expect(key(name)).toBeNull();
    }
    for (const selector of [SHORTCUT_BLOCKERS, ':popover-open', '.cv-pop', '.cv-sheet', '[data-mask-drawing="true"]']) {
      expect(querySelector).toHaveBeenCalledWith(expect.stringContaining(selector));
    }
    expect(key('Enter')).toBeNull();
  });
});
