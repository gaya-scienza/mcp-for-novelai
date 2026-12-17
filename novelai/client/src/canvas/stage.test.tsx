import { renderToStaticMarkup } from 'react-dom/server';
import type { HistoryItem } from '../types';
import { expect, it, vi } from 'vitest';
import { assetQueryClient, assetQueryKey } from '../asset-library/query';
import { useShellRoute } from '../shell/route';
import { useAppStore } from '../store';
import { consumeProofIntent, openProofInCanvas, useProofIntent } from './proof-intent';
import { arrangeProofs, selectProof, withAnchors } from './proof-model';
import { nearEnd, ProofStrip, type ProofBrowser } from './ProofStrip';
import { PlateInfo, PlateTitle, ProofViewport, proofShortcut } from './ProofViewport';

it('opens a gallery original outside the recent page by ID, with no forced batch or draft write', () => {
  const route = useShellRoute.getState(), before = useAppStore.getState();
  const api = { assetLibrary: vi.fn() };
  openProofInCanvas({ historyId: 'old' });
  const intent = useProofIntent.getState().intent!;
  expect(intent.batchId).toBeUndefined();
  expect(consumeProofIntent(intent.seq)).toBe(true);
  useShellRoute.setState(route);
  assetQueryClient.setQueryData(assetQueryKey(api, 'detail', 'history', 'old', undefined), {
    item: { id: 'old', kind: 'history', name: 'Red scarf.jpg', revision: 1, payload: { width: 832, height: 1216 } },
    assets: [{ role: 'original', id: 'original', fileUrl: 'scarf.png' }],
  });
  // The anchor joins the recent page at its time, so the arrows can leave it and come back.
  const recent = [{ id: 'new', width: 832, height: 1216, agent: false, createdAt: '2026-03-01T00:00:00Z' }];
  const shelf = arrangeProofs(null, withAnchors(recent, [{ id: 'old', width: 832, height: 1216, agent: false, createdAt: '2025-01-01T00:00:00Z' }]), false);
  expect(shelf.order).toEqual(['new', 'old']);
  const browser = { api, active: true, shelf } as unknown as ProofBrowser;
  const html = renderToStaticMarkup(<ProofViewport browser={browser} proof={selectProof({ kind: 'idle' }, intent.historyId, null)} />);
  assetQueryClient.clear();
  expect(html).toContain('data-history-id="old"><img');
  expect(html).toContain('src="scarf.png"');
  // A single preview is not one side of a pair: no B, a number and a way back.
  expect(html).toMatch(/data-testid="proof-preview">.*Preview 02 ·<button[^>]*data-testid="proof-close">Back to canvas<\/button>/);
  expect(html).not.toMatch(/>B\b|B · |data-side="B"[^>]*>[^<]*B/);
  expect(html).toContain('data-testid="proof-name">Red scarf</b>');
  // An import without settings has no recipe to compare with the canvas.
  expect(html).not.toContain('proof-recipe');
  expect(html).not.toMatch(/data-testid="proof-(adopt|handoff|pin)"/);
  expect(useAppStore.getState()).toBe(before);
});

it('reserves X for in-place comparison, yielding to the position layer and parameter desk', () => {
  vi.stubGlobal('Element', class {});
  const key = { key: 'x' } as KeyboardEvent;
  for (const open of ['.cv-position', '.cv-param-desk', '']) {
    vi.stubGlobal('document', { querySelector: (selector: string) => open && selector.includes(open) });
    expect(proofShortcut(key)).toBe(open ? null : 'x');
  }
  vi.unstubAllGlobals();
});

it('flips in place without offering B’s recipe on A; selecting another print returns to B', () => {
  const proof = { kind: 'pair', a: { id: 'a', name: 'A', fileUrl: 'a.png', width: 832, height: 1216 }, bId: 'b', solo: 'A', seq: 1 } as const;
  const shelf = arrangeProofs(null, ['a', 'b'].map(id => ({ id, width: 832, height: 1216, agent: true, createdAt: '' })), false);
  const browser = { api: { assetLibrary: vi.fn() }, active: true, state: proof, results: new Map(), shelf, anchors: new Map(),
    scope: { kind: 'batch', batchId: '0000-example' }, library: { items: [], total: 0, hasMore: false } } as unknown as ProofBrowser;
  const strip = renderToStaticMarkup(<ProofStrip browser={browser} />);
  expect(strip).toMatch(/aria-pressed="true"[^>]+data-history-id="a"[^>]*>.*?ui-kado/);
  expect(strip.match(/ui-kado/g)).toHaveLength(1);
  expect(strip).toContain('title="0000-example"');
  const html = renderToStaticMarkup(<ProofViewport browser={browser} proof={proof} />);
  expect(html).toContain('data-side="A"');
  expect(html).not.toMatch(/data-side="B"|data-testid="proof-(adopt|handoff|diff)"/);
  // B's actions hold their place in the foot, disabled, so flipping back to B does not move the spread.
  expect(html).toMatch(/data-testid="proof-adopt-slot"[^>]*disabled=""/);
  expect(selectProof(proof, 'c', null)).toMatchObject({ solo: 'B', bId: 'c', a: proof.a });
});

it('counts the whole library on the recent shelf, and marks a filtered shelf that has more to load', () => {
  const shelf = arrangeProofs(null, ['a', 'b'].map(id => ({ id, width: 832, height: 1216, agent: false, createdAt: '' })), false);
  const strip = (scope: object, library: object) => renderToStaticMarkup(<ProofStrip browser={{ api: { assetLibrary: vi.fn() }, active: true, state: { kind: 'idle' },
    results: new Map(), shelf, anchors: new Map(), scope, library: { items: [], ...library } } as unknown as ProofBrowser} />);
  expect(strip({ kind: 'recent', source: 'all' }, { total: 1234, hasMore: true })).toContain('data-testid="proof-count">1,234 images<');
  expect(strip({ kind: 'recent', source: 'manual' }, { total: 1234, hasMore: true })).toContain('data-testid="proof-count">2+ images<');
  expect(strip({ kind: 'recent', source: 'manual' }, { total: 1234, hasMore: false })).toContain('data-testid="proof-count">2 images<');
  expect(strip({ kind: 'recent', source: 'all' }, { total: 1, hasMore: false, loadingMore: true })).toMatch(/proof-count">2 images<\/span><span[^>]*ui-spinner/);
});

it('loads the next page within one screen of the end, along the strip’s axis', () => {
  const box = { scrollTop: 0, scrollLeft: 0, scrollHeight: 3000, scrollWidth: 400, clientHeight: 600, clientWidth: 400 };
  expect(nearEnd(box, false)).toBe(false);
  expect(nearEnd({ ...box, scrollTop: 1800 }, false)).toBe(true);
  expect(nearEnd({ ...box, scrollWidth: 2000, scrollLeft: 1100 }, true)).toBe(false);
  expect(nearEnd({ ...box, scrollWidth: 2000, scrollLeft: 1300 }, true)).toBe(true);
});

it('titles a template file name by its source and time, and moves the name to the second line', () => {
  const name = 'act3_2026-12-16_01_nai-diffusion-5-full-2';
  const createdAt = '2026-12-16T09:30:00';
  const shelf = arrangeProofs(null, [{ id: 'h', width: 832, height: 1216, agent: true, client: 'Claude Code', createdAt }], false);
  const browser = { shelf } as unknown as ProofBrowser;
  const image = { id: 'h', name: `${name}.png`, fileUrl: 'h.png', width: 832, height: 1216 };
  const history = { id: 'h', filePath: `/out/${name}.png`, createdAt } as HistoryItem;
  const title = renderToStaticMarkup(<PlateTitle browser={browser} image={image} history={history} />);
  expect(title).toMatch(new RegExp(`<b title="${name}" data-testid="proof-name">Claude Code · [^<]*09:30</b>`));
  const info = renderToStaticMarkup(<PlateInfo browser={browser} image={image} history={history} />);
  expect(info).toContain(`data-testid="cv-plate-file">${name}</span>`);
  expect(info).not.toContain('Claude Code');
  // A name somebody chose stays the title.
  expect(renderToStaticMarkup(<PlateTitle browser={browser} image={{ ...image, name: 'Red scarf.png' }} history={{ ...history, filePath: '/out/Red scarf.png' }} />)).toContain('>Red scarf</b>');
});
