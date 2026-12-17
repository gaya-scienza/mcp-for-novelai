/**
 * The reader's zoom and pan (DetailImage and the full-screen lightbox), as pure geometry. The picture is drawn with
 * `transform: translate(x, y) scale(scale)` around its own centre, which is also the centre of the viewport that clips
 * it, so a point p of the viewport (from its centre) shows the picture point c where p = (x, y) + scale · c.
 * scale 1 is the picture fitted to its frame; oneToOne() is the scale where one image pixel is one CSS pixel.
 */
export interface ZoomView { scale: number; x: number; y: number }
/** The viewport (vw × vh), the fitted picture at scale 1 (cw × ch) and the image's own pixels (nw × nh). */
export interface ZoomBox { vw: number; vh: number; cw: number; ch: number; nw: number; nh: number }
export interface ZoomPoint { x: number; y: number }

export const FIT: ZoomView = Object.freeze({ scale: 1, x: 0, y: 0 });
const SNAP = 0.012;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The size an image of nw × nh takes inside a w × h box with object-fit: contain. */
export function containSize(w: number, h: number, nw: number, nh: number) {
  if (!(w > 0 && h > 0 && nw > 0 && nh > 0)) return { width: Math.max(0, w), height: Math.max(0, h) };
  const scale = Math.min(w / nw, h / nh);
  return { width: nw * scale, height: nh * scale };
}

/** The scale where one image pixel is one CSS pixel (1 when the image is not measured yet). */
export function oneToOne(box: ZoomBox) {
  return box.nw > 0 && box.cw > 0 ? box.nw / box.cw : 1;
}

/** From a little under fit (a small image at 1:1) up to 4× the fit or 4× the image's own pixels, whichever is more. */
export function scaleLimits(box: ZoomBox) {
  const one = oneToOne(box);
  return { min: Math.min(1, one), max: Math.max(4, one * 4) };
}

/** A view the box allows: scale within the limits (snapped to fit and to 1:1 when close), the picture never pulled
 * off its viewport (centred along an axis it does not fill). */
export function clampView(view: ZoomView, box: ZoomBox, snap = true): ZoomView {
  const { min, max } = scaleLimits(box), one = oneToOne(box);
  let scale = clamp(Number.isFinite(view.scale) ? view.scale : 1, min, max);
  if (snap && Math.abs(scale - 1) < SNAP) scale = 1;
  else if (snap && Math.abs(scale - one) < SNAP * one) scale = one;
  const limitX = Math.max(0, (box.cw * scale - box.vw) / 2), limitY = Math.max(0, (box.ch * scale - box.vh) / 2);
  return { scale, x: clamp(view.x || 0, -limitX, limitX), y: clamp(view.y || 0, -limitY, limitY) };
}

/** Zooms by a factor around a viewport point (from the viewport's centre): the picture point under it stays there. */
export function zoomAt(view: ZoomView, factor: number, point: ZoomPoint, box: ZoomBox): ZoomView {
  const { min, max } = scaleLimits(box);
  const target = clamp(view.scale * (Number.isFinite(factor) && factor > 0 ? factor : 1), min, max);
  const ratio = target / view.scale;
  // A trackpad emits sub-pixel steps. Snap only at gesture end, or slow pinches get stuck at fit.
  return clampView({ scale: target, x: point.x - ratio * (point.x - view.x), y: point.y - ratio * (point.y - view.y) }, box, false);
}

/** Zooms to a scale around a viewport point. */
export const zoomTo = (view: ZoomView, scale: number, point: ZoomPoint, box: ZoomBox) => zoomAt(view, scale / view.scale, point, box);

export const panBy = (view: ZoomView, dx: number, dy: number, box: ZoomBox) => clampView({ scale: view.scale, x: view.x + dx, y: view.y + dy }, box, false);

export const isZoomed = (view: ZoomView) => view.scale !== 1 || view.x !== 0 || view.y !== 0;

/** Whether the picture is larger than its viewport along an axis (so a drag moves it). */
export const canPan = (view: ZoomView, box: ZoomBox) => box.cw * view.scale > box.vw + 0.5 || box.ch * view.scale > box.vh + 0.5;

/** Double click: from fit to 1:1 at the pointer (2× when 1:1 is about the fit), from anything else back to fit. */
export function toggleZoom(view: ZoomView, point: ZoomPoint, box: ZoomBox): ZoomView {
  if (isZoomed(view)) return FIT;
  const one = oneToOne(box);
  return zoomTo(view, Math.abs(one - 1) < 0.05 ? 2 : one, point, box);
}

/** The share of the image's own size shown (100 at 1:1). */
export const zoomPercent = (view: ZoomView, box: ZoomBox) => Math.round(view.scale / oneToOne(box) * 100);

/**
 * The zoom factor of one wheel event with ctrlKey: a trackpad pinch (Chromium sends it as a ctrl wheel with small
 * pixel deltas) moves smoothly; a ctrl + mouse wheel notch (100px, or lines/pages) is capped to one comfortable step.
 */
export function wheelFactor(event: { deltaY: number; deltaMode?: number }) {
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
  return Math.exp(-clamp(event.deltaY * unit, -40, 40) * 0.0085);
}

/** A wheel delta in pixels (for panning a zoomed picture with two-finger scrolling). */
export const wheelPixels = (delta: number, deltaMode = 0) => delta * (deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1);

export type LightboxAction = 'close' | 'prev' | 'next' | 'fit' | 'one' | 'in' | 'out';
/** The lightbox's keys: Esc closes, ← → turn the page, 0 fits, 1 shows 1:1, + and − zoom. */
export function lightboxAction(event: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean }): LightboxAction | null {
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  switch (event.key) {
    case 'Escape': return 'close';
    case 'ArrowLeft': return 'prev';
    case 'ArrowRight': return 'next';
    case '0': return 'fit';
    case '1': return 'one';
    case '+': case '=': return 'in';
    case '-': case '_': return 'out';
    default: return null;
  }
}

/**
 * Which image a frame shows while it changes (no flash between images): the last image that finished loading stays
 * until the wanted one is ready; a failed one is never replaced by the previous picture (that would show the wrong
 * image), it shows its fallback instead.
 */
export interface SwapShown { url: string; filePath?: string; aspect: number }
export function swapFrame(want: string | undefined, shown: SwapShown | null, failed: string | null) {
  const isFailed = !!want && failed === want;
  const ready = !!want && !isFailed && shown?.url === want;
  const stale = !!want && !isFailed && !ready && shown && shown.url !== want ? shown : null;
  return { failed: isFailed, ready, stale, visible: ready ? shown : stale };
}
