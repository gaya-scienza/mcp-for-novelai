import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type PointerEvent as ReactPointerEvent,
  type MouseEvent as ReactMouseEvent, type SetStateAction } from 'react';

/**
 * One zoom model for the plate, full screen and both leaves of a spread. The view is stored as a scale over the fitted
 * print and the normalized image point at the centre of the shell, so two leaves of different widths (or the plate and
 * full screen) can share one view and each clamps it to its own box.
 */
export type ZoomView = Readonly<{ zoom: number; cx: number; cy: number }>;
export type ZoomBox = Readonly<{ shellW: number; shellH: number; w: number; h: number }>;
export type Size = Readonly<{ width: number; height: number }>;
export const FIT: ZoomView = { zoom: 1, cx: .5, cy: .5 };
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The contained print in a shell (undefined until the shell is laid out). */
export function fitBox(shell: Size, ratio: number): ZoomBox | undefined {
  if (shell.width <= 0 || shell.height <= 0) return undefined;
  const r = ratio > 0 && Number.isFinite(ratio) ? ratio : 1;
  let w = shell.width, h = w / r;
  if (h > shell.height) { h = shell.height; w = h * r; }
  return { shellW: shell.width, shellH: shell.height, w, h };
}

/** Pixel deltas, a continuous exponential step. Trackpad pinch arrives as ctrl+wheel with small deltas. A (mostly) horizontal scroll is not a zoom. */
export function wheelScale(event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey'>): number | null {
  if (!event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return null;
  const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1);
  return Math.exp(-pixels * (event.ctrlKey ? 0.01 : 0.0015));
}

/** Never smaller than fit; at least 8× fit, and room for 4× the original pixels. */
export const maxZoom = (box: ZoomBox, natural: Size) => Math.max(8, (natural.width / Math.max(1, box.w)) * 4);

export function clampView(view: ZoomView, box: ZoomBox): ZoomView {
  const zoom = Math.max(1, view.zoom);
  const hx = box.shellW / 2 / (box.w * zoom), hy = box.shellH / 2 / (box.h * zoom);
  const cx = hx >= .5 ? .5 : clamp(view.cx, hx, 1 - hx), cy = hy >= .5 ? .5 : clamp(view.cy, hy, 1 - hy);
  return zoom === view.zoom && cx === view.cx && cy === view.cy ? view : { zoom, cx, cy };
}

/** The transform of a frame that grid-centres the fitted print with transform-origin 0 0. */
export function zoomLayout(view: ZoomView, box: ZoomBox) {
  const { zoom, cx, cy } = clampView(view, box);
  return {
    zoom,
    x: box.shellW / 2 - cx * box.w * zoom - (box.shellW - box.w) / 2,
    y: box.shellH / 2 - cy * box.h * zoom - (box.shellH - box.h) / 2,
  };
}

/** Keep the image point under `point` (shell coordinates) where it is. */
export function zoomAt(view: ZoomView, nextZoom: number, point: { x: number; y: number }, box: ZoomBox, max = 8): ZoomView {
  const current = clampView(view, box);
  const zoom = clamp(nextZoom, 1, max);
  if (zoom === 1) return FIT;
  const W = box.w * current.zoom, H = box.h * current.zoom;
  const u = clamp((point.x - (box.shellW / 2 - current.cx * W)) / W, 0, 1);
  const v = clamp((point.y - (box.shellH / 2 - current.cy * H)) / H, 0, 1);
  const W2 = box.w * zoom, H2 = box.h * zoom;
  return clampView({ zoom, cx: (box.shellW / 2 - (point.x - u * W2)) / W2, cy: (box.shellH / 2 - (point.y - v * H2)) / H2 }, box);
}

export function panBy(view: ZoomView, dx: number, dy: number, box: ZoomBox): ZoomView {
  const current = clampView(view, box);
  if (current.zoom <= 1) return current;
  return clampView({ zoom: current.zoom, cx: current.cx - dx / (box.w * current.zoom), cy: current.cy - dy / (box.h * current.zoom) }, box);
}

/** Fit ↔ original pixels; an original no larger than the fitted print goes to 2× instead. */
export function toggleZoom(view: ZoomView, point: { x: number; y: number }, box: ZoomBox, natural: Size): ZoomView {
  if (view.zoom > 1.001) return FIT;
  const actual = natural.width / Math.max(1, box.w);
  return zoomAt(FIT, actual >= 1.1 ? actual : 2, point, box, Math.max(2, actual));
}

/** The scale against the original pixels, for the readout. */
export const pixelScale = (zoom: number, box: ZoomBox | undefined, natural: Size) => box && natural.width > 0 ? (zoom * box.w) / natural.width : zoom;

const editable = (target: EventTarget | null) => target instanceof Element && !!target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])');

/**
 * Wheel (non-passive, so a pinch never reaches the page), drag with the left button once zoomed, with Space held or with
 * the middle button, and double click. The divider and every other button keep their own pointer.
 */
export function useZoomSurface({ ratio, natural, view, onView }: {
  ratio: number; natural: Size; view: ZoomView; onView: Dispatch<SetStateAction<ZoomView>>;
}) {
  const shellRef = useRef<HTMLDivElement>(null);
  const [shell, setShell] = useState<Size>({ width: 0, height: 0 });
  // Measured before paint: the first frame already carries the print's size and the caption's edges.
  useLayoutEffect(() => {
    const element = shellRef.current;
    if (!element) return;
    const update = () => { const rect = element.getBoundingClientRect(); setShell(previous => previous.width === rect.width && previous.height === rect.height ? previous : { width: rect.width, height: rect.height }); };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const box = useMemo(() => fitBox(shell, ratio), [shell, ratio]);
  const max = box ? maxZoom(box, natural) : 8;
  const shown = box ? clampView(view, box) : view;
  const zoomed = shown.zoom > 1;
  const [panning, setPanning] = useState(false);
  const [space, setSpace] = useState(false);
  const hover = useRef(false);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const live = useRef({ box, max, natural, onView });
  live.current = { box, max, natural, onView };
  const point = (clientX: number, clientY: number) => {
    const rect = shellRef.current!.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  useEffect(() => {
    const element = shellRef.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      const { box, max, onView } = live.current;
      const scale = wheelScale(event);
      if (!box || scale === null) return;
      event.preventDefault();
      const at = point(event.clientX, event.clientY);
      onView(previous => zoomAt(previous, previous.zoom * scale, at, box, max));
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, []);
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !hover.current || editable(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      setSpace(true);
    };
    const up = (event: KeyboardEvent) => { if (event.code === 'Space') setSpace(false); };
    const blur = () => setSpace(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur); };
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button === 1) event.preventDefault();
    if (!zoomed || !box || (event.button !== 0 && event.button !== 1)) return;
    if (!space && (event.target as Element).closest('button')) return;
    event.preventDefault();
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    setPanning(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start || start.id !== event.pointerId || !box) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    start.x = event.clientX; start.y = event.clientY;
    onView(previous => panBy(previous, dx, dy, box));
  };
  const stop = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const onDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!box || (event.target as Element).closest('button')) return;
    const at = point(event.clientX, event.clientY);
    onView(previous => toggleZoom(previous, at, box, natural));
  };
  const fit = useCallback(() => onView(FIT), [onView]);
  const layout = box ? zoomLayout(shown, box) : { zoom: 1, x: 0, y: 0 };
  return {
    shellRef, shell, box, view: shown, zoomed, panning, grab: zoomed || space, fit,
    frameStyle: box ? { width: box.w, height: box.h, transform: `translate(${layout.x}px, ${layout.y}px) scale(${layout.zoom})` } : undefined,
    shellProps: {
      onPointerDown, onPointerMove, onPointerUp: stop, onPointerCancel: stop, onLostPointerCapture: stop, onDoubleClick,
      onPointerEnter: () => { hover.current = true; }, onPointerLeave: () => { hover.current = false; },
      onAuxClick: (event: ReactMouseEvent) => event.preventDefault(),
    },
  };
}
