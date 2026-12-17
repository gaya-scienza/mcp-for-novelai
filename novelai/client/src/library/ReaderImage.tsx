import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import clsx from 'clsx';
import type { AssetItem } from '../asset-library/types';
import { Icon, IconButton, UiPortal } from '../ui';
import { useUiText } from '../ui/i18n';
import type { LibraryApi } from './api';
import { FIT, canPan, clampView, containSize, isZoomed, lightboxAction, oneToOne, panBy, swapFrame, toggleZoom, wheelFactor, wheelPixels, zoomAt, zoomPercent, zoomTo, type SwapShown, type ZoomBox, type ZoomPoint, type ZoomView } from './reader-zoom';
import { Thumb } from './Thumb';

export type ReaderImage = { url: string; filePath?: string };

/** Width / height of an item from its record, or undefined when the record does not say. */
export function recordedAspect(item: Pick<AssetItem, 'payload' | 'preview'> | undefined): number | undefined {
  const width = Number(item?.payload?.width ?? item?.preview?.width), height = Number(item?.payload?.height ?? item?.preview?.height);
  return width > 0 && height > 0 && Number.isFinite(width / height) ? width / height : undefined;
}

/**
 * The image a frame shows while its url changes (reader-zoom swapFrame): the last loaded image stays until the new one
 * is decoded, a failed one shows its fallback. `attempt` re-reads after a failure.
 */
export function useImageSwap(image: ReaderImage | null) {
  const want = image?.url;
  const [shown, setShown] = useState<SwapShown | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(want);
  latest.current = want;
  const loaded = useCallback((target: ReaderImage, img: HTMLImageElement) => {
    const done = () => {
      if (latest.current !== target.url) return;
      setShown({ url: target.url, ...(target.filePath ? { filePath: target.filePath } : {}), aspect: img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1 });
      setFailed(value => value === target.url ? null : value);
    };
    // Shown once decoded, so the swap never paints an empty frame.
    const decoding = typeof img.decode === 'function' ? img.decode() : null;
    if (decoding) decoding.then(done, done); else done();
  }, []);
  const errored = useCallback((target: ReaderImage) => { if (latest.current === target.url) setFailed(target.url); }, []);
  const retry = useCallback(() => { setFailed(null); setAttempt(value => value + 1); }, []);
  return { ...swapFrame(want, shown, failed), attempt, loaded, errored, retry };
}

/**
 * Zoom and pan of one viewport (reader-zoom.ts): ctrl-wheel (a trackpad pinch) and two touch pointers zoom around the
 * pointer, a left drag or two-finger scroll pans a zoomed picture, a double click toggles 1:1 and fit. The view resets
 * when `resetKey` (the shown image) changes.
 */
export function useZoomPan(resetKey: string | undefined) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const picture = useRef<HTMLImageElement | null>(null);
  const [state, setState] = useState<{ key: string | undefined; view: ZoomView; percent: number }>({ key: resetKey, view: FIT, percent: 0 });
  const view = state.key === resetKey ? state.view : FIT;
  const current = useRef(view);
  current.current = view;
  const key = useRef(resetKey);
  key.current = resetKey;
  const [live, setLive] = useState(false);
  const pointers = useRef(new Map<number, ZoomPoint>());
  const dragged = useRef(false);

  const box = useCallback((): ZoomBox | null => {
    const img = picture.current;
    if (!viewport || !img || !img.naturalWidth || !img.naturalHeight) return null;
    const content = containSize(img.offsetWidth, img.offsetHeight, img.naturalWidth, img.naturalHeight);
    return { vw: viewport.clientWidth, vh: viewport.clientHeight, cw: content.width, ch: content.height, nw: img.naturalWidth, nh: img.naturalHeight };
  }, [viewport]);
  const update = useCallback((next: ZoomView, measured: ZoomBox | null) => {
    current.current = next;
    setState({ key: key.current, view: next, percent: measured ? zoomPercent(next, measured) : 0 });
  }, []);
  const settle = useCallback(() => {
    const measured = box();
    if (measured) update(clampView(current.current, measured), measured);
    setLive(false);
  }, [box, update]);
  const pointOf = useCallback((clientX: number, clientY: number): ZoomPoint => {
    const rect = viewport!.getBoundingClientRect();
    return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
  }, [viewport]);

  useEffect(() => {
    if (!viewport) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onWheel = (event: WheelEvent) => {
      const measured = box();
      if (!measured) return;
      const now = current.current;
      if (event.ctrlKey) update(zoomAt(now, wheelFactor(event), pointOf(event.clientX, event.clientY), measured), measured);
      else if (isZoomed(now) && canPan(now, measured)) update(panBy(now, -wheelPixels(event.deltaX, event.deltaMode), -wheelPixels(event.deltaY, event.deltaMode), measured), measured);
      else return;
      event.preventDefault();
      setLive(true);
      clearTimeout(timer);
      timer = setTimeout(settle, 140);
    };
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => { viewport.removeEventListener('wheel', onWheel); clearTimeout(timer); };
  }, [viewport, box, update, pointOf, settle]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const measured = box();
    if (!measured) return;
    const touch = event.pointerType === 'touch';
    // Unzoomed, a mouse press is left to the browser: the picture drags out as its file.
    if (!touch && !(isZoomed(current.current) && canPan(current.current, measured))) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragged.current = false;
    if (!touch) event.preventDefault();
    setLive(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const last = pointers.current.get(event.pointerId);
    if (!last) return;
    const measured = box();
    const now = { x: event.clientX, y: event.clientY };
    const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)?.[1];
    pointers.current.set(event.pointerId, now);
    if (!measured) return;
    if (other) {
      const before = Math.hypot(last.x - other.x, last.y - other.y), after = Math.hypot(now.x - other.x, now.y - other.y);
      const middle = pointOf((now.x + other.x) / 2, (now.y + other.y) / 2);
      const zoomed = zoomAt(current.current, before > 0 ? after / before : 1, middle, measured);
      update(panBy(zoomed, (now.x - last.x) / 2, (now.y - last.y) / 2, measured), measured);
      dragged.current = true;
      return;
    }
    if (!canPan(current.current, measured)) return;
    if (Math.abs(now.x - last.x) + Math.abs(now.y - last.y) > 0) dragged.current = true;
    update(panBy(current.current, now.x - last.x, now.y - last.y, measured), measured);
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(event.pointerId)) return;
    if (!pointers.current.size) settle();
  };
  const onDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const measured = box();
    if (!measured) return;
    event.preventDefault();
    update(toggleZoom(current.current, pointOf(event.clientX, event.clientY), measured), measured);
  };
  /** Keyboard and button zooms, around the viewport's centre. */
  const command = useCallback((action: 'fit' | 'one' | 'in' | 'out') => {
    const measured = box();
    if (!measured) return;
    const centre = { x: 0, y: 0 }, now = current.current;
    const next = action === 'fit' ? FIT : action === 'one' ? zoomTo(now, oneToOne(measured), centre, measured) : zoomAt(now, action === 'in' ? 1.25 : 0.8, centre, measured);
    update(next, measured);
  }, [box, update]);
  /** Whether the click that just ended was the end of a pan (so it neither closes nor selects). */
  const consumeDrag = () => { const value = dragged.current; dragged.current = false; return value; };

  const zoomed = isZoomed(view);
  const style: CSSProperties | undefined = zoomed ? { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` } : undefined;
  return {
    view, zoomed, live, percent: state.key === resetKey ? state.percent : 0, picture, style, command, consumeDrag,
    viewportProps: { ref: setViewport, onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd, onDoubleClick,
      // A second press would select the page text under the picture.
      onMouseDown: (event: ReactMouseEvent) => { if (event.detail > 1) event.preventDefault(); } },
  };
}

type Swap = ReturnType<typeof useImageSwap>;
type Zoom = ReturnType<typeof useZoomPan>;

/** The pictures of one frame: the previous image while the next one decodes, the image, or its fallback. */
function Pictures({ api, image, title, item, swap, zoom, dragOut }: { api: LibraryApi; image: ReaderImage | null; title: string; item?: AssetItem; swap: Swap; zoom: Zoom; dragOut: boolean }) {
  const { t } = useUiText();
  const hint = dragOut && !zoom.zoomed ? t('d.zoom.dragOut') : t('d.zoom.hint');
  if (swap.failed || !image) return <div className="lib-zoom-fail">
    {item ? <Thumb api={api} item={item} alt={title} /> : <Icon name="image" size={28} />}
    <p className="lib-zoom-note" role="status"><Icon name="alert" size={14} /><span>{t(item?.preview ? 'd.img.failedThumb' : 'd.img.failed')}</span>
      {image && <button type="button" onClick={swap.retry}>{t('c.retry')}</button>}</p>
  </div>;
  const stale = swap.stale;
  return <>
    {/* The record's thumbnail under a first image that is still loading. */}
    {!swap.ready && !stale && item && <Thumb api={api} item={item} alt="" />}
    {stale && <img key={`${stale.url}#${swap.attempt}`} className="is-stale" ref={zoom.picture} src={stale.url} alt={title} title={hint} draggable={false} style={zoom.style} />}
    <img key={`${image.url}#${swap.attempt}`} className={stale ? 'is-pending' : undefined} ref={stale ? undefined : zoom.picture} src={image.url} alt={title} title={hint}
      draggable={dragOut && !zoom.zoomed && !stale} style={stale ? undefined : zoom.style} aria-hidden={stale ? true : undefined}
      onLoad={event => swap.loaded(image, event.currentTarget)} onError={() => swap.errored(image)} />
  </>;
}

function ZoomBadge({ zoom }: { zoom: Zoom }) {
  const { t } = useUiText();
  if (!zoom.zoomed || !zoom.percent) return null;
  return <button type="button" className="lib-zoom-badge ui-num" title={t('d.zoom.level', { n: zoom.percent })} aria-label={t('d.zoom.level', { n: zoom.percent })}
    onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); zoom.command('fit'); }}>{zoom.percent}%</button>;
}

/**
 * The reader's and the reference sheet's image: fitted in a frame of its own aspect (`.lib-plate`, the caption under it
 * when given), pinch / double click / drag to zoom and pan inside the frame, the page-turn arrows outside its left and
 * right edges, drag it out as its file when not zoomed, full screen in the lightbox. Changing the image keeps the
 * previous one until the next is decoded; a failed original shows the item's thumbnail and says so.
 */
export function DetailImage({ api, image, title, onPrev, onNext, plate, item }: { plate?: { caption: ReactNode; aspect: number }; api: LibraryApi; image: ReaderImage | null; title: string; onPrev?(): void; onNext?(): void; item?: AssetItem }) {
  const { t } = useUiText();
  const [full, setFull] = useState(false);
  const swap = useImageSwap(image);
  const zoom = useZoomPan(swap.visible?.url ?? image?.url);
  const hint = plate?.aspect ?? recordedAspect(item);
  const ratio = (!swap.failed && swap.visible?.aspect) || hint;
  // The file of the picture in view (the previous one while the next decodes).
  const dragPath = swap.visible ? swap.visible.filePath : image?.filePath;
  return <>
    <div className={clsx('lib-dr-img', plate && 'is-plate')} onDragStart={event => { if (dragPath && api.startImageDrag) { event.preventDefault(); api.startImageDrag(dragPath); } }}>
      <figure className={clsx('lib-plate', !ratio && 'is-fill')} style={ratio ? { width: `min(100cqw, ${100 * ratio}cqh)`, aspectRatio: ratio } : undefined}>
        <div {...zoom.viewportProps} className={clsx('lib-zoom', zoom.zoomed && 'is-zoomed', zoom.live && 'is-live', swap.stale && 'is-swapping')} aria-busy={swap.stale ? true : undefined} data-testid="detail-image">
          <Pictures api={api} image={image} title={title} item={item} swap={swap} zoom={zoom} dragOut={!!dragPath} />
          <ZoomBadge zoom={zoom} />
        </div>
        {plate && <figcaption className="lib-caption" aria-live="polite">{plate.caption}</figcaption>}
        {onPrev && <IconButton className="lib-dr-nav is-left" icon="left" label={t('d.prev')} onClick={onPrev} />}
        {onNext && <IconButton className="lib-dr-nav is-right" icon="right" label={t('d.next')} onClick={onNext} />}
      </figure>
      {image && <IconButton className="lib-dr-full" size="sm" icon="expand" label={t('d.full')} onClick={() => setFull(true)} />}
    </div>
    {full && image && <Lightbox api={api} image={image} title={title} item={item} onPrev={onPrev} onNext={onNext} onClose={() => setFull(false)} />}
  </>;
}

/** Full screen: the same zoom and pan over the whole screen, Esc closes, ← → turn the page (0 fit, 1 is 1:1, + − zoom). */
export function Lightbox({ api, image, title, item, onPrev, onNext, onClose }: { api: LibraryApi; image: ReaderImage; title: string; item?: AssetItem; onPrev?(): void; onNext?(): void; onClose(): void }) {
  const { t } = useUiText();
  const swap = useImageSwap(image);
  const zoom = useZoomPan(swap.visible?.url ?? image.url);
  // The portal mounts a frame later: focus the dialog when it attaches, give the focus back when it closes.
  const opener = useRef<Element | null>(null);
  const attach = useCallback((node: HTMLDivElement | null) => {
    if (node) { opener.current = document.activeElement; node.focus(); }
    else if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus();
  }, []);
  return <UiPortal><div ref={attach} className="lib-lightbox" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} data-testid="detail-lightbox"
    onKeyDown={event => {
      const action = lightboxAction(event);
      if (!action) return;
      const handler = action === 'close' ? onClose : action === 'prev' ? onPrev : action === 'next' ? onNext : () => zoom.command(action);
      if (!handler) return;
      event.preventDefault();
      event.stopPropagation();
      handler();
    }}>
    <div {...zoom.viewportProps} className={clsx('lib-zoom', zoom.zoomed && 'is-zoomed', zoom.live && 'is-live', swap.stale && 'is-swapping')} aria-busy={swap.stale ? true : undefined}
      onClick={event => {
        // The backdrop closes (not the picture, not the end of a pan, not while zoomed: a stray click would lose the place).
        if (zoom.consumeDrag() || zoom.zoomed || (event.target as HTMLElement).closest('img, .lib-zoom-note')) return;
        onClose();
      }}>
      <Pictures api={api} image={image} title={title} item={item} swap={swap} zoom={zoom} dragOut={false} />
    </div>
    <ZoomBadge zoom={zoom} />
    {onPrev && <IconButton className="lib-lightbox-nav is-left" tone="overlay" icon="left" label={t('d.prev')} onClick={onPrev} />}
    {onNext && <IconButton className="lib-lightbox-nav is-right" tone="overlay" icon="right" label={t('d.next')} onClick={onNext} />}
    <IconButton className="lib-lightbox-close" tone="overlay" icon="x" label={t('c.close')} onClick={onClose} />
  </div></UiPortal>;
}
