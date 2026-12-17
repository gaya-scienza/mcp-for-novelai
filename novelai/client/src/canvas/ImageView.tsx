import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import clsx from 'clsx';
import { useUiText } from '../ui/i18n';
import { IconButton, UiPortal } from '../ui';
import { FIT, pixelScale, useZoomSurface, type Size, type ZoomView } from './zoom';

export type ViewableImage = { id?: string; fileUrl: string; width: number; height: number };
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** One measurement drives both the contained original and the two edges of its caption. */
export function ImageView({ image, before, alt, title, meta, tools, children, onDecode }: {
  image: ViewableImage; before?: ViewableImage | null; alt: string;
  title: ReactNode; meta: ReactNode; tools: ReactNode; children?: ReactNode; onDecode?(ok: boolean): void;
}) {
  const [full, setFull] = useState(false);
  const [compare, setCompare] = useState(true);
  const { t } = useUiText();
  const frameRef = useRef<HTMLDivElement>(null);
  const clipRef = useRef<HTMLDivElement>(null);
  const dividerRef = useRef<HTMLButtonElement>(null);
  const dragging = useRef(false);
  const dragRect = useRef<DOMRect | null>(null);
  const pending = useRef(50);
  const frame = useRef<number | null>(null);
  const [view, setView] = useState<ZoomView>(FIT);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const comparing = compare && !!before?.fileUrl;
  const source = { width: natural.width || image.width || 1, height: natural.height || image.height || 1 };
  const zoom = useZoomSurface({ ratio: source.width / source.height, natural: source, view, onView: setView });
  const { box } = zoom;

  const resetDivider = () => {
    pending.current = 50;
    if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null; }
    if (clipRef.current) clipRef.current.style.clipPath = 'inset(0 0 0 50%)';
    if (dividerRef.current) dividerRef.current.style.left = '50%';
  };
  // Before paint, so a new image never shows one frame at the previous zoom.
  useLayoutEffect(() => { setView(FIT); setCompare(true); resetDivider(); setNatural({ width: 0, height: 0 }); }, [image.fileUrl, before?.fileUrl]);
  useEffect(() => () => { if (frame.current !== null) cancelAnimationFrame(frame.current); }, []);

  function moveDivider(clientX: number) {
    const rect = dragRect.current ?? frameRef.current?.getBoundingClientRect();
    if (!rect) return;
    pending.current = clamp(((clientX - rect.left) / Math.max(1, rect.width)) * 100, 0, 100);
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      const position = pending.current;
      if (clipRef.current) clipRef.current.style.clipPath = `inset(0 0 0 ${position}%)`;
      if (dividerRef.current) dividerRef.current.style.left = `${position}%`;
      frame.current = null;
    });
  }
  const measured = (element: HTMLImageElement) => { if (element.naturalWidth > 0 && element.naturalHeight > 0) setNatural({ width: element.naturalWidth, height: element.naturalHeight }); };

  const scale = zoom.view.zoom;
  const caption = box && { width: Math.min(box.shellW, box.w * scale), bottom: Math.max(0, (box.shellH - box.h * scale) / 2) };
  return <div className="cv-figure">
    <div ref={zoom.shellRef} className={clsx('cv-zoom-shell', zoom.grab && 'is-zoomed', zoom.panning && 'is-panning')} {...zoom.shellProps}>
      <div ref={frameRef} className={clsx('cv-zoom-frame', onDecode && 'cv-proof-frame')} data-testid={onDecode ? undefined : 'cv-image'} style={zoom.frameStyle} data-side={onDecode && 'B'} data-history-id={image.id}>
        {comparing ? <>
          <img className="cv-zoom-img" src={before!.fileUrl} alt={t('cv.img.before')} draggable={false} />
          <div ref={clipRef} className="cv-compare-clip" style={{ clipPath: 'inset(0 0 0 50%)' }}><img className="cv-zoom-img cv-zoom-img--abs" src={image.fileUrl} alt={t('cv.img.after')} draggable={false} onLoad={event => measured(event.currentTarget)} /></div>
          <button ref={dividerRef} type="button" className="cv-compare-divider" style={{ left: '50%' }} aria-label={t('cv.img.divider')} title={t('cv.img.divider')}
            onPointerDown={event => { event.preventDefault(); event.stopPropagation(); dragging.current = true; dragRect.current = frameRef.current?.getBoundingClientRect() ?? null; event.currentTarget.setPointerCapture(event.pointerId); moveDivider(event.clientX); }}
            onPointerMove={event => { if (dragging.current) moveDivider(event.clientX); }}
            onPointerUp={event => { dragging.current = false; dragRect.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
            onPointerCancel={() => { dragging.current = false; dragRect.current = null; }}><span /></button>
        </> : <img className="cv-zoom-img" src={image.fileUrl} alt={alt} draggable={!zoom.zoomed} title={zoom.zoomed ? undefined : t('cv.img.dragTip')} onLoad={event => { measured(event.currentTarget); onDecode?.(true); }} onError={() => onDecode?.(false)}
          onDragStart={event => { event.preventDefault(); window.naiDesktop.startImageDrag(image.fileUrl); }} />}
      </div>
    </div>
    <div className="cv-caption" data-testid="cv-caption" style={caption}>
      <div className="cv-caption-line">
        <div className="cv-caption-title">{title}</div>
        <div className="cv-caption-tools">
          {zoom.zoomed && <span className="ui-num" data-testid="cv-zoom">{t('cv.img.zoom', { n: Math.round(pixelScale(scale, box, source) * 100) })}</span>}
          <IconButton icon="fit" label={t('cv.img.fit')} disabled={!zoom.zoomed} onClick={zoom.fit} />
          <IconButton icon="expand" label={t('cv.img.full')} onClick={() => setFull(true)} />
          {before && <IconButton icon="compare" label={t('cv.img.compare')} active={compare} onClick={() => setCompare(!compare)} />}
          {tools}
        </div>
      </div>
      <div className="cv-caption-meta">{meta}</div>
      {children}
    </div>
    {full && <UiPortal><FullScreen image={image} natural={source} alt={alt} view={view} onView={setView} onClose={() => setFull(false)} /></UiPortal>}
  </div>;
}

/** Shares the plate's view: zooming in full screen and closing leaves the plate at the same detail. */
function FullScreen({ image, natural, alt, view, onView, onClose }: {
  image: ViewableImage; natural: Size; alt: string; view: ZoomView; onView: Dispatch<SetStateAction<ZoomView>>; onClose(): void;
}) {
  const { t } = useUiText();
  const zoom = useZoomSurface({ ratio: natural.width / natural.height, natural, view, onView });
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);
  return <div className="cv-full" role="dialog" aria-modal="true" aria-label={t('cv.img.full')}>
    <div ref={zoom.shellRef} className={clsx('cv-zoom-shell', zoom.grab && 'is-zoomed', zoom.panning && 'is-panning')} {...zoom.shellProps}
      onClick={event => { if (!zoom.zoomed && event.target === event.currentTarget) onClose(); }}>
      <div className="cv-zoom-frame cv-full-frame" style={zoom.frameStyle}><img className="cv-zoom-img" src={image.fileUrl} alt={alt} draggable={false} /></div>
    </div>
    {zoom.zoomed && <span className="cv-full-scale ui-num">{t('cv.img.zoom', { n: Math.round(pixelScale(zoom.view.zoom, zoom.box, natural) * 100) })}</span>}
    <IconButton className="cv-full-close" icon="x" label={t('cv.img.close')} onClick={onClose} />
  </div>;
}
