#!/usr/bin/env node
// End-to-end smoke run with the dev-tools, in a real window, without any real generation:
//   fake NovelAI → small seeded library → test client (DevTools, fake endpoint) → gallery: scroll, read, select two
//   images, open the delete confirmation and CANCEL it → compare → materials → canvas: one Generate click (fake service) → result on the
//   canvas → queue page shows the batch → MCP reads the same batch → screenshots → client and fake service stopped.
//   node dev-tools/examples/smoke.mjs [--out <folder under .tmp>] [--keep]
import fs from 'node:fs';
import path from 'node:path';
import { ToolError, allowOptions, parseArgs, pollUntil, runCli, sleep } from '../lib/cli.mjs';
import { connectPage } from '../lib/cdp.mjs';
import { startFakeNovelAI } from '../lib/fake-novelai-server.mjs';
import { connectMcp } from '../lib/mcp-client.mjs';
import { worktreeRoot } from '../lib/paths.mjs';
import { seedLibrary } from '../lib/seed.mjs';
import { startClient, stopClient } from '../test-client.mjs';
import { frontDetectedError, startFrontWatch } from '../lib/front-watch.mjs';

const MOD = process.platform === 'darwin' ? 4 : 2; // Meta on macOS, Control elsewhere (toggle selection)

async function main(argv) {
  const { options } = parseArgs(argv, { booleans: ['keep'] });
  allowOptions(options, ['out', 'keep']);
  const out = path.resolve(String(options.out ?? path.join(worktreeRoot, '.tmp', 'dev-tools-examples', `smoke-${new Date().toISOString().replace(/[:.]/g, '-')}`)));
  const data = path.join(out, 'data'), shots = path.join(out, 'shots');
  fs.mkdirSync(shots, { recursive: true });
  const steps = [];
  const screenshots = [];
  const step = async (name, run) => {
    const started = Date.now();
    try { const value = await run(); steps.push({ step: name, ok: true, ms: Date.now() - started, ...(value && typeof value === 'object' && !Array.isArray(value) ? { result: value } : {}) }); return value; }
    catch (error) { steps.push({ step: name, ok: false, ms: Date.now() - started, error: error.message, ...(error.details ? { details: error.details } : {}) }); throw error; }
  };
  let fake, page, mcp, client, failure = null;
  // The whole run under the front-app watcher (macOS): a test client in front fails it (review rework 2).
  const front = await startFrontWatch({ dataRoot: data });
  const shot = async name => { if (!page) return; const file = path.join(shots, `${String(screenshots.length + 1).padStart(2, '0')}-${name}.png`); await page.screenshot(file); screenshots.push(file); };
  try {
    fake = await step('fake-novelai', async () => { const service = await startFakeNovelAI({ delayMs: 400, streamSteps: 3 }); return Object.assign(service, { toJSON: () => ({ url: service.url }) }); });
    const seeded = await step('seed-library', async () => { const value = await seedLibrary({ data, history: 40, tags: 12, combos: 3, notes: 3, referencePresets: 4, favorites: 3, trash: 2 }); return { counts: value.counts, timingsMs: value.timingsMs }; });
    client = await step('test-client start', () => startClient({ data, port: 'auto', 'fake-novelai': fake.url, 'agent-start': true, locale: 'zh-CN', size: '1440x900' }));
    page = await connectPage({ port: client.port });
    await page.captureConsole();

    const draft = '1girl, lighthouse, night sky, dev-tools smoke';
    const adder = '[data-testid="cv-positive-blocks"] [data-testid="cv-tag-adder"]';
    const positive = 'textarea[data-testid="cv-positive"]';
    const checkDraft = async () => {
      const chips = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="cv-positive-blocks"] [data-testid="cv-tag-chip"]')].map(n => n.dataset.tag).join(', ')
      );
      if (chips) {
        if (chips !== draft) throw new ToolError('draft_changed', 'Read-only preview changed the tag blocks.', { chips });
        return;
      }
      const value = await page.evaluate(selector => document.querySelector(selector)?.value, positive);
      if (value !== draft) throw new ToolError('draft_changed', 'Read-only preview changed the manuscript.', { value });
    };
    const checkPreview = async id => {
      await page.wait(`.cv-proof-frame[data-side="B"][data-history-id="${id}"] img`, { timeoutMs: 15_000 });
      await page.wait('[data-testid="proof-pin"]');
      await checkDraft();
    };
    await step('scroll the proof strip and write a manuscript', async () => {
      await page.route('canvas');
      await page.wait('.cv-proof-item', { nth: 12, timeoutMs: 15_000 });
      const track = '.cv-proof-track';
      const { position } = await page.scroll(track, { deltaY: 340, settleMs: 300 });
      const top = await page.evaluate(selector => document.querySelector(selector).scrollTop, track);
      if (top <= 0 || Math.abs(position.top - top) > 1) throw new ToolError('proof_scroll', 'The vertical proof strip did not scroll.', position);
      await page.scroll(track, { deltaY: -position.height, settleMs: 300 });
      await page.type(adder, draft, { clear: true });
      await page.key('Enter');
      await checkDraft();
    });
    const gallery = '[data-testid="library-page"]';
    const scroll = `${gallery} .lib-scroll`;
    const tile = id => `${gallery} [data-testid="tile-${id}"] .lib-tile-open`;
    const anchor = await step('scroll the gallery', async () => {
      await page.route('library');
      await page.wait(`${gallery} .lib-tile-open`, { timeoutMs: 20_000 });
      const date = () => page.evaluate(() => document.querySelector('[data-testid="gallery-date"]')?.dateTime);
      const firstDate = await pollUntil(date);
      if (!firstDate) throw new ToolError('gallery_date', 'The continuous view did not report a date.');
      const { position } = await page.scroll(scroll, { deltaY: 525, settleMs: 300 });
      if (position.top <= 0) throw new ToolError('scroll', 'The gallery did not move.', position);
      const changedDate = await pollUntil(async () => { const value = await date(); return value && value !== firstDate ? value : null; }, { timeoutMs: 3_000 });
      if (!changedDate) throw new ToolError('gallery_date', 'The reported date did not follow the visible row.');
      // Virtualization keeps overscan rows mounted: pick two fully visible tiles, not the first DOM nodes.
      const ids = await page.evaluate(selector => {
        const pane = document.querySelector(selector), box = pane.getBoundingClientRect();
        return [...pane.querySelectorAll('.lib-tile')].filter(node => {
          const r = node.getBoundingClientRect();
          return r.top >= box.top && r.bottom <= box.bottom;
        }).slice(0, 2).map(node => node.dataset.testid.slice('tile-'.length));
      }, scroll);
      if (ids.length !== 2) throw new ToolError('tiles', 'Expected two fully visible gallery tiles.', { ids });
      await shot('gallery');
      return { ids, top: position.top, firstDate, changedDate, seededHistory: seeded.counts.history };
    });
    await step('return from reader to the same row', async () => {
      await page.click(tile(anchor.ids[0]));
      await page.wait(`.lib-reader[data-history-id="${anchor.ids[0]}"] .lib-plate img`, { timeoutMs: 10_000 });
      await page.click('[data-testid="gallery-recipe"]');
      await page.wait('.lib-reader .lib-recipe .lib-dr-tabs');
      await page.click('[data-testid="gallery-recipe"]');
      await page.wait('.lib-reader .lib-recipe', { state: 'hidden' });
      await shot('gallery-reader');
      await page.key('Escape');
      await page.wait('.lib-reader', { state: 'hidden' });
      await page.wait(tile(anchor.ids[0]));
      const restored = await pollUntil(() => page.evaluate((selector, top) => Math.abs(document.querySelector(selector).scrollTop - top) <= 1, scroll, anchor.top), { timeoutMs: 3_000 });
      if (!restored) throw new ToolError('anchor', 'Closing the reader lost the scrolled gallery row.', anchor);
    });
    await step('select two images', async () => {
      for (const id of anchor.ids) await page.click(tile(id), { modifiers: MOD });
      const bar = await page.wait('[data-testid="selection-bar"]');
      const count = await page.evaluate(() => document.querySelector('.lib-selbar-count')?.textContent ?? '');
      if (!/(?:^|\D)2(?:\D|$)/.test(count)) throw new ToolError('selection', `The selection bar says "${count}", not 2 selected.`);
      await shot('library-two-selected');
      const total = await page.evaluate(() => document.querySelectorAll('[data-testid="library-page"] .lib-tile').length);
      return { selectionBar: count, tilesInDom: total, barFound: bar.count };
    });
    await step('delete confirmation, then cancel', async () => {
      await page.click('[data-testid="selection-delete"]');
      const dialog = await page.wait('[role="dialog"][aria-modal="true"]', { timeoutMs: 10_000 });
      await page.wait('text^=删除 2 项', { timeoutMs: 10_000 });
      // The confirmation computes its impacts first; wait until it stops checking.
      await page.wait('text^=正在检查会影响什么', { state: 'hidden', timeoutMs: 15_000 });
      await shot('library-delete-confirm');
      await page.clickText('取消', { within: '[role="dialog"]', exact: true });
      await page.wait('[role="dialog"][aria-modal="true"]', { state: 'hidden', timeoutMs: 5_000 });
      return { dialog: dialog.element.label ?? dialog.element.text.slice(0, 40), cancelled: true };
    });
    await step('nothing was deleted', async () => {
      mcp = await connectMcp({ data, clientName: 'dev-tools-smoke' });
      const trash = await mcp.call('asset_library', { action: 'recently-deleted', limit: 20 });
      const entries = trash.structuredContent?.entries ?? [];
      if (entries.length !== seeded.counts.recentlyDeleted) throw new ToolError('deleted', `Recently Deleted has ${entries.length} entries, expected the seeded ${seeded.counts.recentlyDeleted}.`);
      return { recentlyDeleted: entries.length };
    });

    await step('preview a gallery original without adopting it', async () => {
      await page.key('Escape');
      await page.wait('[data-testid="selection-bar"]', { state: 'hidden' });
      await page.click(tile(anchor.ids[0]));
      await page.click('[data-testid="gallery-compare"]');
      await checkPreview(anchor.ids[0]);
      await shot('gallery-compare');
      await page.click('[data-testid="proof-close"]');
    });
    await step('materials tags', async () => {
      await page.route('materials');
      await page.clickText('标签', { within: '[data-testid="materials-page"] .lib-side' });
      await page.wait('[data-testid="materials-page"] .lib-card-open');
      await shot('materials');
    });
    await step('switch creative modes', async () => {
      await page.route('canvas');
      for (const [mode, text] of [['i2i', '图生图'], ['inpaint', '局部重绘'], ['enhance', '增强'], ['upscale', '放大'], ['director', '图像处理'], ['t2i', '文生图']]) {
        const post = ['enhance', 'upscale', 'director'].includes(mode);
        if (post) await page.click('[data-testid="cv-post"]');
        await page.clickText(text, { within: post ? '[role="menu"]' : '[data-testid="canvas-mode-switch"]', exact: true });
        await page.wait(`[data-testid="canvas-page"][data-mode="${mode}"]`);
        if (post) await page.wait(`[data-testid="cv-pp-${mode}"]`);
      }
      await checkDraft();
    });
    const generated = await step('canvas generate (fake service)', async () => {
      const currentImage = () => page.evaluate(() => {
        const img = document.querySelector('[data-testid="cv-image"] img');
        return img?.complete && img.naturalWidth ? img.closest('[data-testid="cv-image"]').dataset.historyId : null;
      });
      const before = await currentImage();
      const sinceSeq = fake.requests().at(-1)?.seq ?? 0;
      await page.click('[data-testid="cv-generate"]');
      const request = await pollUntil(() => fake.requests({ class: 'generation', since: sinceSeq }).find(record => record.response), { timeoutMs: 30_000 });
      if (!request) throw new ToolError('no_request', 'The fake service saw no generation request after the click.');
      if (request.response.status !== 200) throw new ToolError('generation_failed', `Generation returned HTTP ${request.response.status}.`);
      const shown = await pollUntil(async () => {
        const id = await currentImage();
        return id && id !== before ? id : null;
      }, { timeoutMs: 30_000 });
      if (!shown) throw new ToolError('no_result', 'The generated image did not come back to the canvas.');
      await sleep(500);
      await shot('canvas-result');
      return { endpoint: request.endpoint, status: request.response.status, size: request.response.images?.[0], historyId: shown };
    });

    // ── Queue page and MCP read of the same batch ───────────────────────────────────────────────────────────
    const queue = await step('queue page shows the batch', async () => {
      await page.route('queue');
      const article = await page.wait('[data-testid^="queue-batch-"]', { timeoutMs: 15_000 });
      const batches = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="queue-batch-"]')].map(el => ({ batchId: el.getAttribute('data-testid').slice('queue-batch-'.length), status: el.getAttribute('data-status') })));
      await shot('queue');
      return { batches, articles: article.count };
    });
    await step('MCP reads the same batch', async () => {
      const listed = await mcp.call('list_queue', {});
      const ids = (listed.structuredContent?.batches ?? []).map(batch => batch.batchId);
      const batchId = queue.batches[0].batchId;
      if (!ids.includes(batchId)) throw new ToolError('mcp_mismatch', `list_queue does not list the batch the queue page shows (${batchId}); it lists ${JSON.stringify(ids)}.`);
      const read = await mcp.call('read_queue', { batchId });
      const batch = read.structuredContent ?? {};
      const results = (batch.results ?? []).map(result => ({ historyId: result.historyId, fileName: result.fileName }));
      if (!results.some(result => result.historyId === generated.historyId)) throw new ToolError('result_mismatch', 'Queue and workbench show different results.', { results, generated });
      return { batchId, status: batch.status, results };
    });
    await step('preview the same result from the queue', async () => {
      await page.click(`[data-testid^="queue-preview-${queue.batches[0].batchId}-"]`);
      await checkPreview(generated.historyId);
      await shot('queue-preview');
    });
    await step('page errors', async () => {
      const errors = page.consoleEntries({ errorsOnly: true });
      if (errors.length) throw new ToolError('page_errors', `The window logged ${errors.length} error(s).`, { entries: errors.slice(0, 10) });
      return { count: 0 };
    });
  } catch (error) {
    failure = error;
    await shot('failure').catch(() => undefined);
  } finally {
    page?.close();
    await mcp?.close().catch(() => undefined);
    if (client) await step('test-client stop', () => stopClient({ data })).catch(() => undefined);
    if (fake) await step('fake-novelai stop', async () => { const requests = fake.requests(); await fake.close(); return { requests: requests.length, generation: requests.filter(record => record.classes.includes('generation')).length, endpoints: [...new Set(requests.map(record => record.endpoint))] }; }).catch(() => undefined);
    const seen = await front.stop();
    if (seen.hits.length && !failure) failure = frontDetectedError('the smoke run', seen);
    steps.push({ step: 'front-app watch', ok: !seen.hits.length, result: { supported: seen.supported, hits: seen.hits, samples: seen.samples, maxGapMs: seen.maxGapMs } });
    if (!options.keep && !failure) fs.rmSync(data, { recursive: true, force: true });
  }
  return { ok: !failure, out, screenshots, steps, ...(failure ? { error: failure.message } : {}), dataKept: Boolean(options.keep || failure) };
}

await runCli(main);
