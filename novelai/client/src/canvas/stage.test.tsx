import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { assetQueryClient, assetQueryKey } from '../asset-library/query';
import { useShellRoute } from '../shell/route';
import { useAppStore } from '../store';
import { consumeProofIntent, openProofInCanvas, useProofIntent } from './proof-intent';
import { arrangeProofs, selectProof } from './proof-model';
import { ProofStrip, type ProofBrowser } from './ProofStrip';
import { ProofViewport, proofShortcut } from './ProofViewport';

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
  const browser = { api, active: true, shelf: arrangeProofs(null, [], false) } as unknown as ProofBrowser;
  const html = renderToStaticMarkup(<ProofViewport browser={browser} proof={selectProof({ kind: 'idle' }, intent.historyId, null)} />);
  assetQueryClient.clear();
  expect(html).toContain('data-history-id="old"><img');
  expect(html).toContain('src="scarf.png"');
  expect(html).toContain('B · ');
  expect(html).toContain('data-testid="proof-name">Red scarf</b>');
  expect(html).not.toMatch(/proof-(adopt|handoff|pin)/);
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
  const browser = { api: { assetLibrary: vi.fn() }, active: true, state: proof, results: new Map(), shelf,
    scope: { kind: 'batch', batchId: '0000-example' }, library: { items: [] } } as unknown as ProofBrowser;
  const strip = renderToStaticMarkup(<ProofStrip browser={browser} />);
  expect(strip).toMatch(/aria-pressed="true"[^>]+data-history-id="a"[^>]*>.*?ui-kado/);
  expect(strip.match(/ui-kado/g)).toHaveLength(1);
  expect(strip).toContain('title="0000-example"');
  const html = renderToStaticMarkup(<ProofViewport browser={browser} proof={proof} />);
  expect(html).toContain('data-side="A"');
  expect(html).not.toMatch(/data-side="B"|proof-(recipe|adopt|handoff)/);
  expect(selectProof(proof, 'c', null)).toMatchObject({ solo: 'B', bId: 'c', a: proof.a });
});
