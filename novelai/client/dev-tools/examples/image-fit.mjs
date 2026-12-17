#!/usr/bin/env node
// Large image views show the whole image, in a real background test window (regression check for 0.1.2: "only part of
// the image is shown"). A new data root gets five full-size history images of 832×1216, 1216×832, 1024×1024,
// 1664×2432 and 64×64 and three Style preset images (1664×2432, 1216×832, 64×64), all with a white frame, both
// diagonals and coloured corners; then, at each window size, every view is measured through DevTools
// (img.getBoundingClientRect() against its container, the drawn picture worked out from object-fit):
//   gallery reader and full screen (click the picture to keep it, beside it to close), gallery tiles,
//   material tag cards and a tag's detail cover (cropped covers must fill their box exactly), canvas stage,
//   canvas full screen, the image-metadata reader, single and paired
//   proof originals, the generation preview (injected, as no generation runs), the Inpaint stage (its mask canvas on
//   the image), Style preset images and their full-screen preview, and whether the Style and prompt preset hover
//   previews load in the freshly started app (their saved image URLs must be served after a restart too).
//   "contain" views: the whole picture inside the container's content box and the window, its aspect ratio kept,
//   filling the box in at least one direction (or shown at its own size when it is smaller than the box);
//   "cover" views: the image box is exactly the container's box.
//   node dev-tools/examples/image-fit.mjs [--out <folder under .tmp>] [--window 1440x900,1120x720] [--keep]
// Prints one JSON report (also <out>/report.json) and exits with 0 when every check passes, 1 when one fails (the
// report lists each failure with its numbers). Screenshots go to <out>/shots. Uses the fake NovelAI service; nothing
// is generated. The data root is removed afterwards unless --keep or a failure.
import fs from 'node:fs';
import path from 'node:path';
import { ToolError, allowOptions, parseArgs, pollUntil, runCli, sleep } from '../lib/cli.mjs';
import { connectPage } from '../lib/cdp.mjs';
import { startFakeNovelAI } from '../lib/fake-novelai-server.mjs';
import { frontDetectedError, startFrontWatch } from '../lib/front-watch.mjs';
import { worktreeRoot } from '../lib/paths.mjs';
import { parseSizeList, seedLibrary } from '../lib/seed.mjs';
import { startClient, stopClient } from '../test-client.mjs';

const HISTORY_SIZES = [[832, 1216], [1216, 832], [1024, 1024], [1664, 2432], [64, 64]];
const PRESET_SIZES = [[1664, 2432], [1216, 832], [64, 64]];

/**
 * In the window: measures image(s) in their container(s). spec: { container, image (inside the container), kind
 * 'contain'|'cover', all (every container match, default the first visible one), reserve (a selector inside the
 * container whose box, with the container's row gap, is taken off the bottom of the area the image may use),
 * caption (selector relative to the container's parent; must align with the painted picture, not the img box) }.
 */
function inspectImages(spec) {
  const round = value => Math.round(value * 10) / 10;
  const rect = (r) => ({ x: round(r.left), y: round(r.top), w: round(r.width), h: round(r.height) });
  const visible = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const px = value => parseFloat(value) || 0;
  const contentBox = el => {
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    const left = px(cs.borderLeftWidth) + px(cs.paddingLeft), right = px(cs.borderRightWidth) + px(cs.paddingRight);
    const top = px(cs.borderTopWidth) + px(cs.paddingTop), bottom = px(cs.borderBottomWidth) + px(cs.paddingBottom);
    return { left: r.left + left, top: r.top + top, right: r.right - right, bottom: r.bottom - bottom };
  };
  // The picture as drawn inside the img box (object-fit, object-position centred as the app uses it).
  const painted = (img) => {
    const box = contentBox(img), bw = box.right - box.left, bh = box.bottom - box.top;
    const nw = img.naturalWidth, nh = img.naturalHeight, fit = getComputedStyle(img).objectFit;
    let w = bw, h = bh;
    if (fit === 'contain' || fit === 'scale-down') { const scale = Math.min(bw / nw, bh / nh); const used = fit === 'scale-down' ? Math.min(1, scale) : scale; w = nw * used; h = nh * used; }
    else if (fit === 'cover') { const scale = Math.max(bw / nw, bh / nh); w = nw * scale; h = nh * scale; }
    else if (fit === 'none') { w = nw; h = nh; }
    return { left: box.left + (bw - w) / 2, top: box.top + (bh - h) / 2, right: box.left + (bw + w) / 2, bottom: box.top + (bh + h) / 2, fit };
  };
  const containers = [...document.querySelectorAll(spec.container)].filter(visible);
  const chosen = spec.all ? containers : containers.slice(0, 1);
  if (!chosen.length) return [{ ok: false, problems: [`no visible ${spec.container}`] }];
  return chosen.map(container => {
    const img = container.querySelector(spec.image);
    const problems = [];
    if (!img) return { ok: false, problems: [`no ${spec.image} in ${spec.container}`] };
    if (!img.complete || !img.naturalWidth) return { ok: false, problems: ['image not loaded'], src: img.currentSrc.slice(0, 120) };
    const area = contentBox(container);
    let caption;
    if (spec.reserve) {
      const reserved = container.querySelector(spec.reserve);
      if (reserved) area.bottom = Math.min(area.bottom, reserved.getBoundingClientRect().top - px(getComputedStyle(container).rowGap));
    }
    const box = img.getBoundingClientRect(), drawn = painted(img);
    const nw = img.naturalWidth, nh = img.naturalHeight, aw = area.right - area.left, ah = area.bottom - area.top;
    const tolerance = 1;
    if (spec.kind === 'cover') {
      const off = ['left', 'top', 'right', 'bottom'].map(side => [side, box[side] - area[side]]).filter(([, value]) => Math.abs(value) > tolerance);
      if (off.length) problems.push(`image box is not the container box: ${off.map(([side, value]) => `${side} ${value > 0 ? '+' : ''}${round(value)}px`).join(', ')}`);
      if (drawn.fit !== 'cover' && Math.abs((box.width / box.height) / (nw / nh) - 1) > 0.01) problems.push(`stretched (object-fit ${drawn.fit})`);
    } else {
      const outside = [['left', area.left - drawn.left], ['top', area.top - drawn.top], ['right', drawn.right - area.right], ['bottom', drawn.bottom - area.bottom]].filter(([, value]) => value > tolerance);
      if (outside.length) problems.push(`picture goes past the container: ${outside.map(([side, value]) => `${side} ${round(value)}px`).join(', ')}`);
      // Containment in the nominal area is insufficient if a nested viewport clips the actual drawing.
      for (let el = img; el; el = el.parentElement) {
        const cs = getComputedStyle(el), bounds = el.getBoundingClientRect();
        const clipsX = el === img || cs.overflowX !== 'visible', clipsY = el === img || cs.overflowY !== 'visible';
        if ((clipsX && (drawn.left < bounds.left - tolerance || drawn.right > bounds.right + tolerance)) ||
            (clipsY && (drawn.top < bounds.top - tolerance || drawn.bottom > bounds.bottom + tolerance))) {
          problems.push(`picture clipped by ${el.tagName}.${el.className}`);
        }
      }
      if (spec.caption) {
        const node = container.parentElement.querySelector(spec.caption);
        if (!node || !visible(node)) problems.push('no visible caption');
        else {
          const r = node.getBoundingClientRect();
          caption = rect(r);
          for (const side of ['left', 'right']) {
            if (Math.abs(r[side] - drawn[side]) > tolerance) problems.push(`caption ${side} edge is ${round(r[side] - drawn[side])}px off the painted image`);
          }
          if (r.top < drawn.bottom - tolerance || r.bottom > innerHeight + tolerance) problems.push('caption overlaps the picture or goes off screen');
        }
      }
      const screen = [['left', -drawn.left], ['top', -drawn.top], ['right', drawn.right - innerWidth], ['bottom', drawn.bottom - innerHeight]].filter(([, value]) => value > tolerance);
      if (screen.length) problems.push(`picture goes past the window: ${screen.map(([side, value]) => `${side} ${round(value)}px`).join(', ')}`);
      const dw = drawn.right - drawn.left, dh = drawn.bottom - drawn.top;
      if (Math.abs((dw / dh) / (nw / nh) - 1) > 0.01) problems.push(`aspect ratio ${round(dw / dh * 1000) / 1000} instead of ${round(nw / nh * 1000) / 1000}`);
      const filled = dw >= aw - 1.5 || dh >= ah - 1.5;
      const ownSize = nw <= aw + 0.5 && nh <= ah + 0.5 && Math.abs(dw - nw) <= 1 && Math.abs(dh - nh) <= 1;
      if (!filled && !ownSize) problems.push(`picture ${round(dw)}×${round(dh)} fills the ${round(aw)}×${round(ah)} area in neither direction`);
    }
    return {
      ok: problems.length === 0, problems, caption, natural: `${nw}×${nh}`,
      container: rect({ left: area.left, top: area.top, width: area.right - area.left, height: area.bottom - area.top }),
      imageBox: rect(box), picture: rect({ left: drawn.left, top: drawn.top, width: drawn.right - drawn.left, height: drawn.bottom - drawn.top }), objectFit: drawn.fit,
    };
  });
}

/** In the window: the element at a point and whether it is (inside) the given selector's first visible match. */
function hitTest(x, y, selector) {
  const el = document.elementFromPoint(x, y);
  const target = selector ? [...document.querySelectorAll(selector)].find(node => node.getBoundingClientRect().width > 0) : null;
  return { hit: el ? `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? `.${el.className.split(/\s+/).filter(Boolean).join('.')}` : ''}` : null, inside: Boolean(target && el && target.contains(el)) };
}

/** In the window: the proof shelf turns a corner without moving the manuscript. */
function bindingGeometry(spread, manuscript) {
  const box = selector => document.querySelector(selector).getBoundingClientRect();
  const right = box('[data-testid="cv-right"]'), shelf = box('[data-testid="proof-strip"]'), plate = box('.cv-vhost');
  const problems = [];
  if (spread ? shelf.top < plate.bottom - 1 || shelf.width <= shelf.height : shelf.right > plate.left + 1 || shelf.width >= shelf.height) {
    problems.push(`proof strip is not ${spread ? 'below' : 'left of'} the picture`);
  }
  if (right.left < plate.right - 1) problems.push('manuscript is not to the right of the plate');
  for (const side of ['left', 'top', 'width', 'height']) {
    if (right[side] !== manuscript[side]) problems.push(`manuscript ${side} moved by ${right[side] - manuscript[side]}px`);
  }
  return problems;
}

/** In the window: the first visible img under a selector, its source and whether it finished loading. */
function imageState(selector) {
  const img = [...document.querySelectorAll(selector)].find(node => node.getBoundingClientRect().width > 0);
  return img ? { src: img.currentSrc || img.src, loaded: img.complete && img.naturalWidth > 0, natural: `${img.naturalWidth}×${img.naturalHeight}` } : null;
}

async function main(argv) {
  const { options } = parseArgs(argv, { booleans: ['keep'] });
  allowOptions(options, ['out', 'keep', 'window']);
  const windows = parseSizeList(options.window ?? '1440x900,1120x720', 'window');
  const out = path.resolve(String(options.out ?? path.join(worktreeRoot, '.tmp', 'dev-tools-examples', `image-fit-${new Date().toISOString().replace(/[:.]/g, '-')}`)));
  const data = path.join(out, 'data'), shots = path.join(out, 'shots');
  fs.mkdirSync(shots, { recursive: true });
  const checks = [], steps = [], screenshots = [];
  let fake, page, client, failure = null, label = '';
  const front = await startFrontWatch({ dataRoot: data });
  const step = async (name, run) => {
    const started = Date.now();
    try { const value = await run(); steps.push({ step: name, ok: true, ms: Date.now() - started }); return value; }
    catch (error) { steps.push({ step: name, ok: false, ms: Date.now() - started, error: error.message, ...(error.details ? { details: error.details } : {}) }); throw error; }
  };
  const shot = async name => { const file = path.join(shots, `${label}-${String(screenshots.length + 1).padStart(2, '0')}-${name.replace(/×/g, 'x')}.png`); await page.screenshot(file); screenshots.push(path.relative(out, file)); return path.relative(out, file); };
  const record = (view, image, results, extra = {}) => {
    for (const result of results) checks.push({ window: label, view, image: image ?? result.natural ?? null, ...result, ...extra, problems: [...(result.problems ?? []), ...(extra.problems ?? [])], ok: result.ok && !(extra.problems ?? []).length });
  };
  const inspect = spec => page.evaluate(inspectImages, spec);
  // Waits until the first visible img under `selector` shows a new (or the given) source and has loaded, then lets
  // the layout settle (the canvas sizes its frame after the load event).
  const loaded = async (selector, { not = null, src = null, natural = null, timeoutMs = 15_000 } = {}) => {
    const state = await pollUntil(async () => {
      const value = await page.evaluate(imageState, selector).catch(() => null);
      return value?.loaded && (!not || value.src !== not) && (!src || value.src === src) && (!natural || value.natural === natural) ? value : null;
    }, { timeoutMs });
    if (!state) {
      const last = await page.evaluate(imageState, selector).catch(() => null);
      if (last) last.src = last.src.slice(0, 120);
      throw new ToolError('image_not_loaded', `${selector} did not show the expected image within ${timeoutMs} ms.`, { expectedSize: natural, last });
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await sleep(250);
    return state;
  };
  // Both Img2Img and Inpaint have a source card. Pick through its library UI, not the read-only proof strip.
  // Staging creates a working copy (a data URL); the five distinct natural sizes identify the originals here.
  const pickSource = async (historyId, natural, selector) => {
    await page.click('[data-testid="cv-source-library"]');
    await page.clickText('历史图片', { within: '.cv-lib-pop', exact: true });
    await page.click(`[data-testid="cv-lib-list-history"] [data-testid="cv-lib-image-${historyId}"]`);
    await page.click('.ui-toast--ok button[aria-label="关闭"]');
    return loaded(selector, { natural });
  };
  // A preset's hover preview (the pictures shown beside a preset when the pointer rests on it) loads every image.
  const hoverPreview = async (view, item, previews) => {
    await page.hover(item);
    const read = () => page.evaluate(selector => [...document.querySelectorAll(selector)].map(img => ({ done: img.complete, loaded: img.complete && img.naturalWidth > 0, natural: `${img.naturalWidth}×${img.naturalHeight}`, file: decodeURIComponent(img.currentSrc || img.src).split('/').pop() })), previews);
    const list = (await pollUntil(async () => { const value = await read(); return value.length && value.every(entry => entry.done) ? value : null; }, { timeoutMs: 10_000 })) ?? await read();
    const screenshot = await shot(view.replace(/\W+/g, '-'));
    if (!list.length) record(view, null, [{ ok: false, problems: ['no hover preview is shown'] }], { screenshot });
    for (const entry of list) record(view, entry.loaded ? entry.natural : null, [{ ok: entry.loaded, problems: entry.loaded ? [] : [`${entry.file} did not load`] }], { screenshot });
  };
  const gone = (selector, timeoutMs = 3_000) => page.wait(selector, { state: 'hidden', timeoutMs }).then(() => true).catch(() => false);
  // A real click on the picture keeps an overlay open; a real click on its backdrop (a corner of its padding) closes it.
  const overlayClicks = async (container, image, picture) => {
    const problems = [];
    await page.clickAt(picture.x + picture.w / 2, picture.y + picture.h / 2);
    await sleep(300);
    if (!(await page.evaluate(selector => Boolean(document.querySelector(selector)), container))) problems.push('a click on the picture closed the view');
    const point = await page.evaluate(selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.left + 10, y: r.bottom - 10 }; }, container);
    const hit = await page.evaluate(hitTest, point.x, point.y, `${container} ${image}`);
    if (hit.inside) problems.push('the backdrop point is on the picture');
    await page.clickAt(point.x, point.y);
    if (!(await gone(container))) problems.push('a click beside the picture did not close the view');
    return problems;
  };

  try {
    fake = await step('fake-novelai', () => startFakeNovelAI());
    await step('seed-library', () => seedLibrary({
      data, history: HISTORY_SIZES.length, sizes: HISTORY_SIZES, presetImages: PRESET_SIZES, marks: true, imageScale: 1, agentRatio: 0, archivedRatio: 0,
      // Cross dates without breaking the continuous gallery into separate rows.
      days: 3, now: new Date(new Date().setHours(12, 0, 0, 0)).toISOString(),
      tags: 4, combos: 0, notes: 0, favorites: 0, collections: 0, trash: 0, stylePresets: 2, positivePresets: 1, chunks: 0, referencePresets: 0,
    }));
    const [firstWidth, firstHeight] = windows[0];
    client = await step('test-client start', () => startClient({ data, port: 'auto', 'fake-novelai': fake.url, 'agent-start': true, locale: 'zh-CN', size: `${firstWidth}x${firstHeight}` }));
    page = await connectPage({ port: client.port });
    await page.captureConsole();
    const applied = [];

    for (const [width, height] of windows) {
      // A hidden desktop window can be shorter than requested due to OS work-area limits.
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      label = await page.evaluate(() => `${innerWidth}x${innerHeight}`);
      if (label !== `${width}x${height}`) throw new ToolError('viewport', `Expected ${width}x${height}, measured ${label}.`);
      applied.push(label);
      const originals = new Map();
      await sleep(500);

      // The order is the gallery’s own, independent of the proof shelf’s order.
      await step(`${label} gallery reader and full screen`, async () => {
        await page.route('library');
        const grid = '[data-testid="library-page"] .lib-gallery-grid';
        const reader = '.lib-reader .lib-dr-img';
        await page.wait(`${grid} .lib-tile-open`, { nth: HISTORY_SIZES.length - 1, timeoutMs: 20_000 });
        const ids = await page.evaluate(selector => [...document.querySelectorAll(`${selector} .lib-tile`)]
          .sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index)).map(el => el.dataset.testid.slice('tile-'.length)), grid);
        if (ids.length !== HISTORY_SIZES.length || new Set(ids).size !== ids.length) throw new ToolError('history_id', 'Expected one gallery tile for every original.', { ids });
        for (const historyId of ids) {
          const tile = `${grid} [data-testid="tile-${historyId}"] .lib-tile-open`;
          await page.hover(tile);
          await loaded(`${tile} img`);
          record('gallery tile', null, await inspect({ container: `${tile} .lib-thumb`, image: 'img', kind: 'contain' }), { historyId });
        }
        await shot('gallery-grid');
        await page.click(`${grid} [data-index="0"] .lib-tile-open`);
        let previous = null;
        for (const [index, historyId] of ids.entries()) {
          if (index > 0) await page.click(`${reader} .lib-dr-nav.is-right`);
          const state = await loaded(`.lib-reader[data-history-id="${historyId}"] .lib-plate img`, { not: previous });
          previous = state.src;
          originals.set(historyId, state);
          const [detail] = await inspect({ container: reader, image: '.lib-plate img', kind: 'contain', caption: '.lib-plate .lib-caption' });
          const extra = await page.evaluate((selector, index, count) => {
            const problems = [], host = document.querySelector(selector), box = host.getBoundingClientRect();
            for (const [button, expected] of [['.lib-dr-full', true], ['.lib-dr-nav.is-left', index > 0], ['.lib-dr-nav.is-right', index < count - 1]]) {
              const el = host.querySelector(button);
              if (Boolean(el) !== expected) problems.push(`${expected ? 'missing' : 'unexpected'} ${button}`);
              if (!el) continue;
              const r = el.getBoundingClientRect();
              if (!el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) problems.push(`${button} is covered`);
              const inset = el.matches('.is-left') ? r.left - box.left : box.right - r.right;
              if (Math.abs(inset - 8) > 1) problems.push(`${button} has a ${inset}px side inset, not 8px`);
              if (el.matches('.lib-dr-nav') && Math.abs(r.top + r.height / 2 - box.top - box.height / 2) > 1.5) problems.push(`${button} is not vertically centred`);
              if (el.matches('.lib-dr-full') && Math.abs(box.bottom - r.bottom - 8) > 1) problems.push('full screen button is not 8px from the bottom');
            }
            return problems;
          }, reader, index, ids.length);
          if (detail.picture) {
            const center = await page.evaluate(hitTest, detail.picture.x + detail.picture.w / 2, detail.picture.y + detail.picture.h / 2, '.lib-reader .lib-plate img');
            const draggable = await page.evaluate(() => document.querySelector('.lib-reader .lib-plate img')?.draggable === true);
            if (!center.inside) extra.push(`the picture's centre is covered by ${center.hit} (a drag would not start from the image)`);
            if (!draggable) extra.push('the image is not draggable');
          }
          record('gallery reader', state.natural, [detail], { historyId, problems: extra, screenshot: await shot(`gallery-reader-${state.natural}`) });

          await page.click(`${reader} .lib-dr-full`);
          await loaded('.lib-lightbox img', state);
          const [full] = await inspect({ container: '.lib-lightbox', image: 'img', kind: 'contain' });
          const screenshot = await shot(`gallery-full-${state.natural}`);
          const clicks = full.picture ? await overlayClicks('.lib-lightbox', 'img', full.picture) : [];
          if (await page.evaluate(() => Boolean(document.querySelector('.lib-lightbox')))) { await page.key('Escape'); await gone('.lib-lightbox'); }
          record('gallery full screen', state.natural, [full], { problems: clicks, screenshot });
        }
        const sizes = new Set([...originals.values()].map(image => image.natural));
        if (!HISTORY_SIZES.every(size => sizes.has(size.join('×')))) throw new ToolError('history_sizes', 'The library did not show all five original sizes.', { sizes: [...sizes] });
        await page.key('Escape');
        await page.wait('.lib-reader', { state: 'hidden' });
      });

      // ── Materials: tag cards and a tag's detail cover (cropped covers fill their box) ──────────────────────────────
      await step(`${label} tag covers`, async () => {
        await page.route('materials');
        await page.clickText('标签', { within: '[data-testid="materials-page"] .lib-side' });
        await page.wait('.lib-card-cv', { timeoutMs: 10_000 });
        await pollUntil(() => page.evaluate(() => document.querySelectorAll('.lib-card-cv .lib-thumb[data-state="ready"] img').length > 0), { timeoutMs: 20_000 });
        await sleep(300);
        record('tag card cover', null, await inspect({ container: '.lib-card-cv .lib-thumb[data-state="ready"]', image: 'img', kind: 'cover', all: true }));
        await shot('tag-cards');
        const withCover = await page.evaluate(() => [...document.querySelectorAll('.lib-card')].findIndex(card => card.querySelector('.lib-card-cv .lib-thumb[data-state="ready"] img')));
        await page.click('.lib-card button.lib-card-open', { nth: Math.max(0, withCover) });
        await loaded('.lib-dr-cover .lib-thumb img');
        record('tag detail cover', null, await inspect({ container: '.lib-dr-cover .lib-thumb', image: 'img', kind: 'cover' }), { screenshot: await shot('tag-detail-cover') });
        await page.key('Escape');
        await gone('.lib-detail');
      });

      // ── Canvas: stage, full screen, metadata reader, generation preview (injected) ─────────────────────────────────
      await step(`${label} canvas`, async () => {
        await page.route('canvas');
        await page.clickText('图生图', { within: '.cv-modes', exact: true });
        await page.wait('[data-testid="cv-stage"] [data-testid="cv-i2i-source"]');
        for (const [historyId, { src, natural }] of originals) {
          const state = await pickSource(historyId, natural, '[data-testid="cv-image"] img.cv-zoom-img');
          record('canvas stage', state.natural, await inspect({ container: '.cv-viewport:not(.is-hidden) .cv-zoom-shell', image: 'img.cv-zoom-img', kind: 'contain', caption: ':scope > [data-testid="cv-caption"]' }), { historyId, screenshot: await shot(`canvas-stage-${state.natural}`) });

          await page.click('button[aria-label="全屏查看"]');
          await loaded('.cv-full img', { src: state.src, natural });
          const [full] = await inspect({ container: '.cv-full', image: 'img', kind: 'contain' });
          const screenshot = await shot(`canvas-full-${state.natural}`);
          const clicks = full.picture ? await overlayClicks('.cv-full', 'img', full.picture) : [];
          if (await page.evaluate(() => Boolean(document.querySelector('.cv-full')))) { await page.key('Escape'); await gone('.cv-full'); }
          record('canvas full screen', state.natural, [full], { problems: clicks, screenshot });

          await page.click('button[aria-label="图片操作"]');
          await page.clickText('图片原数据');
          await loaded('.cv-read-img img', { natural });
          record('image metadata reader', state.natural, await inspect({ container: '.cv-read-img', image: 'img', kind: 'contain' }), { screenshot: await shot(`reader-${state.natural}`) });
          await page.clickText('关掉', { within: '[role="dialog"]', exact: true });
          await gone('.cv-read-img');

          // The running generation's preview over the stage: a stream frame of this size (no generation runs here).
          await page.evaluate(src => {
            const viewport = document.querySelector('.cv-viewport:not(.cv-viewport--inpaint)');
            const overlay = document.createElement('div');
            overlay.className = 'cv-gen has-preview';
            overlay.dataset.imageFitProbe = '1';
            overlay.innerHTML = '<img class="cv-gen-frame" alt=""><div class="cv-gen-status"><b>生成中 · 14/28</b><span class="cv-gen-track"><i style="width: 50%"></i></span></div>';
            overlay.querySelector('img').src = src;
            viewport.append(overlay);
          }, src);
          await loaded('[data-image-fit-probe] img', { src, natural });
          const preview = await inspect({ container: '[data-image-fit-probe]', image: 'img', kind: 'contain', reserve: '.cv-gen-status' });
          record('generation preview (injected)', state.natural, preview, { screenshot: await shot(`generation-preview-${state.natural}`) });
          await page.evaluate(() => document.querySelectorAll('[data-image-fit-probe]').forEach(node => node.remove()));
        }
      });

      // ── Read-only proofs: match the gallery originals by history id, never by strip position or thumbnail URL. ──
      await step(`${label} single and paired proofs`, async () => {
        const strip = '.cv-proof-item[data-history-id]';
        await page.wait(strip, { nth: originals.size - 1, timeoutMs: 15_000 });
        const ids = await page.evaluate(selector => [...document.querySelectorAll(selector)].map(item => item.dataset.historyId), strip);
        if (ids.length !== originals.size || new Set(ids).size !== originals.size || ids.some(id => !originals.has(id))) {
          throw new ToolError('proof_strip', 'The proof strip does not match the library originals.', { ids, expected: [...originals.keys()] });
        }
        const stage = '.cv-viewport:not(.is-hidden) [data-testid="cv-image"] img.cv-zoom-img';
        const underlying = await loaded(stage);
        const manuscript = await page.evaluate(() => document.querySelector('[data-testid="cv-right"]').getBoundingClientRect().toJSON());
        const fold = '[data-testid="proof-fold"]';
        const space = () => page.evaluate(() => document.querySelector('.cv-vhost').getBoundingClientRect().width);
        const openWidth = await space();
        await page.click(fold);
        await page.wait(`${fold}[aria-expanded="false"]`);
        if (!await pollUntil(async () => (await space()) > openWidth + 1, { timeoutMs: 2_000 })) throw new ToolError('fold', 'Folding the strip did not give space back to the picture.');
        await page.click(fold);
        await page.wait(`${fold}[aria-expanded="true"]`);
        if (!await pollUntil(async () => Math.abs((await space()) - openWidth) < 1, { timeoutMs: 2_000 })) throw new ToolError('unfold', 'Unfolding did not restore the original picture area.');
        const frameA = '.cv-proof-frame[data-side="A"]';
        const frameB = id => `.cv-proof-frame[data-side="B"][data-history-id="${id}"]`;
        const measure = async (container, id) => {
          const { src, natural } = originals.get(id);
          await loaded(`${container} img`, { src, natural });
          return inspect({ container, image: 'img', kind: 'contain' });
        };
        for (const [index, historyId] of ids.entries()) {
          const { natural } = originals.get(historyId);
          const thumb = `.cv-proof-item[data-history-id="${historyId}"]`;
          await loaded(`${thumb} img`);
          record('proof strip thumbnail', null, await inspect({ container: `${thumb} .cv-proof-print`, image: 'img', kind: 'contain' }), { historyId });
          await page.click(thumb);
          await page.wait(`${thumb}[aria-pressed="true"] .ui-kado`);
          await loaded(`${frameB(historyId)} img`, originals.get(historyId));
          const single = await inspect({ container: '.cv-proof-viewport .cv-zoom-shell', image: 'img.cv-zoom-img', kind: 'contain', caption: ':scope > [data-testid="cv-caption"]' });
          const layout = await page.evaluate(bindingGeometry, false, manuscript);
          const hasA = await page.evaluate(selector => Boolean(document.querySelector(selector)?.getClientRects().length), frameA);
          record('proof single B', natural, single, { historyId, problems: hasA ? [...layout, 'single proof also shows A'] : layout, screenshot: await shot(`proof-single-${natural}`) });

          // Pin the current B as A; the strip advances B once. Measure all five originals on each side.
          const nextId = ids[(index + 1) % ids.length];
          await page.click('[data-testid="proof-pin"]');
          const b = await measure(frameB(nextId), nextId);
          const a = await measure(frameA, historyId);
          const left = a[0].picture, right = b[0].picture, problems = await page.evaluate(bindingGeometry, true, manuscript);
          if (left && right) {
            if (Math.abs(left.y - right.y) > 1 || Math.abs(left.h - right.h) > 1) problems.push('A and B pictures are not aligned at equal height');
            if (left.x + left.w > right.x + 1) problems.push('A and B frames overlap or are reversed');
          }
          const screenshot = await shot(`proof-pair-${natural}`);
          record('proof pair A', natural, a, { historyId, screenshot });
          record('proof pair B', originals.get(nextId).natural, b, { historyId: nextId, problems, screenshot });
          if (index === 0) {
            const third = ids[2];
            await page.key('ArrowRight');
            await loaded(`${frameB(third)} img`, originals.get(third));
            await loaded(`${frameA} img`, originals.get(historyId));
            for (const [side, id] of [['A', historyId], ['B', third]]) {
              await page.click('[data-testid="proof-flip"]');
              await page.wait(`.cv-proof-viewport[data-solo="${side}"]`);
              record(`proof flip ${side}`, originals.get(id).natural, await measure(side === 'A' ? frameA : frameB(id), id), { historyId: id });
            }
          }
          await page.click('[data-testid="proof-close"]');
          await loaded(stage, { src: underlying.src, natural: underlying.natural });
        }
        await page.clickText('文生图', { within: '.cv-modes', exact: true });
      });

      // ── Style preset images and their full-screen preview ───────────────────────────────────────────────────────
      await step(`${label} style preset images`, async () => {
        await page.click('[data-testid="cv-style-presets"]');
        // First (in a freshly started app, before the preset's image dialog was ever opened): the hover preview.
        await hoverPreview('style preset hover preview', '[data-testid="cv-style-preset-sp-01"]', '.cv-style-pop .cv-pop-preview img');
        await page.click('.cv-pop-item:has([data-testid="cv-style-preset-sp-01"]) .cv-iconbtn');
        await page.wait('.spi-img img', { timeoutMs: 10_000 });
        await pollUntil(() => page.evaluate(count => [...document.querySelectorAll('.spi-img img')].filter(img => img.complete && img.naturalWidth).length >= count, PRESET_SIZES.length), { timeoutMs: 10_000 });
        await sleep(300);
        record('style preset image', null, await inspect({ container: '.spi-img', image: 'img', kind: 'contain', all: true }), { screenshot: await shot('style-preset-images') });
        for (let index = 0; index < PRESET_SIZES.length; index++) {
          await page.click('.spi-img', { nth: index, clickCount: 2 });
          const state = await loaded('.spi-lightbox img');
          const [full] = await inspect({ container: '.spi-lightbox', image: 'img', kind: 'contain' });
          const screenshot = await shot(`style-preset-full-${state.natural}`);
          const clicks = full.picture ? await overlayClicks('.spi-lightbox', 'img', full.picture) : [];
          if (await page.evaluate(() => Boolean(document.querySelector('.spi-lightbox')))) { await page.key('Escape'); await gone('.spi-lightbox'); }
          record('style preset full screen', state.natural, [full], { problems: clicks, screenshot });
        }
        await page.clickText('关闭', { within: '[role="dialog"]', exact: true });
        await gone('.spi-grid');
        // The prompt presets (正文预设) of the prompt's 预设 picker show theirs the same way.
        await page.click('[data-testid="cv-prompt-presets"]');
        await page.wait('[data-testid="cv-lib-item-pp-01"]', { timeoutMs: 10_000 });
        await hoverPreview('prompt preset hover preview', '[data-testid="cv-lib-item-pp-01"]', '.cv-lib-preview img');
        await page.key('Escape');
        await gone('[data-testid="cv-lib-item-pp-01"]');
      });

      // ── Inpaint stage: the source image and its mask canvas ────────────────────────────────────────────────────
      await step(`${label} inpaint stage`, async () => {
        await page.clickText('局部重绘', { within: '.cv-modes', exact: true });
        for (const [historyId, { natural }] of originals) {
          const state = await pickSource(historyId, natural, '.inpaint-stage .inpaint-base-img');
          const [stage] = await inspect({ container: '.inpaint-stage', image: '.inpaint-base-img', kind: 'contain' });
          const mask = await page.evaluate(() => {
            const img = document.querySelector('.inpaint-base-img')?.getBoundingClientRect(), canvas = document.querySelector('.inpaint-mask-canvas')?.getBoundingClientRect();
            if (!img || !canvas) return ['no mask canvas'];
            const off = ['left', 'top', 'width', 'height'].filter(key => Math.abs(img[key] - canvas[key]) > 1);
            return off.length ? [`the mask canvas is not on the image (${off.join(', ')})`] : [];
          });
          record('inpaint stage', state.natural, [stage], { historyId, problems: mask, screenshot: await shot(`inpaint-${state.natural}`) });
        }
        await page.clickText('文生图', { within: '.cv-modes', exact: true });
      });
    }

    const errors = page.consoleEntries({ errorsOnly: true });
    steps.push({ step: 'page errors', ok: errors.length === 0, result: { count: errors.length, entries: errors.slice(0, 10) } });
    if (errors.length) failure = new ToolError('page_errors', `The window logged ${errors.length} error(s).`);
    steps.push({ step: 'windows', ok: true, result: applied });
  } catch (error) {
    failure = error;
    if (page) await shot('failure').catch(() => undefined);
  } finally {
    page?.close();
    if (client) await step('test-client stop', () => stopClient({ data })).catch(() => undefined);
    if (fake) await fake.close().catch(() => undefined);
    const seen = await front.stop();
    if (seen.hits.length && !failure) failure = frontDetectedError('the image-fit run', seen);
    steps.push({ step: 'front-app watch', ok: !seen.hits.length, result: { supported: seen.supported, hits: seen.hits, samples: seen.samples, maxGapMs: seen.maxGapMs } });
  }
  const failed = checks.filter(check => !check.ok);
  const byView = {};
  for (const check of checks) { const entry = byView[`${check.window} ${check.view}`] ??= { checks: 0, failed: 0 }; entry.checks++; if (!check.ok) entry.failed++; }
  const ok = !failure && failed.length === 0 && checks.length > 0;
  if (!options.keep && ok) fs.rmSync(data, { recursive: true, force: true });
  const report = {
    ok, out, summary: { checks: checks.length, failed: failed.length, byView },
    failures: failed.map(check => ({ window: check.window, view: check.view, image: check.image, problems: check.problems, container: check.container, imageBox: check.imageBox, picture: check.picture, caption: check.caption, screenshot: check.screenshot })),
    ...(failure ? { error: { code: failure.code ?? 'failed', message: failure.message, ...(failure.details ? { details: failure.details } : {}) } } : {}),
    steps, checks, screenshots: screenshots.length, shots: path.relative(out, shots), dataKept: fs.existsSync(data),
  };
  fs.writeFileSync(path.join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

await runCli(main);
