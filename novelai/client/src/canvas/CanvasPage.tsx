import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useUiText } from '../ui/i18n';
import { useAppStore, WS_RIGHT_DEFAULT, WS_RIGHT_MAX, WS_RIGHT_MIN } from '../store';
import { ModeSwitch, useCanvasMode } from './ModeSwitch';
import { GenerateBar } from './GenerateBar';
import { Stage } from './Stage';
import { DraftLayer } from './DraftReview';
import { PromptSection, StyleSection } from './sections/prompt';
import { CharactersSection } from './sections/characters';
import { ReferencesSection } from './sections/references';
import { ParamStrip } from './sections/params';
import { InpaintSettings, useInpaintBlock } from './sections/inpaint';
import { DirectorSettings, EnhanceSettings, UpscaleSettings, runEnhance, useEnhanceTarget, useUpscaleTarget } from './sections/post';
import './canvas.css';

export interface CanvasPageProps {
  /** The viewport of Inpaint (its canvas and mask tools). */
  inpaintStage?: ReactNode;
}

export function CanvasPage({ inpaintStage }: CanvasPageProps) {
  const mode = useCanvasMode();
  const width = useAppStore(state => state.wsRightWidth);
  const page = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => { setOpen(false); scroll.current?.scrollTo(0, 0); }, [mode]);
  return <div className="ui-scope cv-page" data-testid="canvas-page" data-mode={mode}>
    <Stage inpaintStage={inpaintStage} overlay={<DraftLayer />} />
    <Binding column={page} />
    <aside ref={page} className="cv-right" aria-labelledby="cv-heading" data-testid="cv-right" style={{ width: width === WS_RIGHT_DEFAULT ? undefined : width }}>
      <ModeSwitch />
      <div className="cv-leaf">
        <div ref={scroll} className="cv-scroll" data-testid="cv-scroll" inert={open}>
          {mode === 't2i' || mode === 'i2i' ? <>
            <PromptSection />
            <StyleSection />
            <CharactersSection />
            <PromptSection negative />
            <ReferencesSection />
          </> : mode === 'inpaint' ? <InpaintSettings />
            : mode === 'enhance' ? <EnhanceSettings />
            : mode === 'upscale' ? <UpscaleSettings />
            : <DirectorSettings />}
        </div>
        {(mode === 't2i' || mode === 'i2i' || mode === 'inpaint') && <ParamStrip mode={mode} open={open} setOpen={setOpen} />}
      </div>
      <ModeGenerateBar mode={mode} />
    </aside>
  </div>;
}

/** The right sheet grows to the left. Read its rendered width, including the responsive default. */
function Binding({ column }: { column: RefObject<HTMLElement | null> }) {
  const { t } = useUiText();
  const drag = useRef(0);
  const store = useAppStore.getState;
  const [width, setWidth] = useState(WS_RIGHT_DEFAULT);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.borderBoxSize[0].inlineSize)));
    observer.observe(column.current!);
    return () => observer.disconnect();
  }, [column]);
  return <div className="cv-resizer" role="separator" aria-orientation="vertical" aria-label={t('cv.resize')} title={t('cv.resize')} tabIndex={0} data-testid="cv-resizer"
    aria-valuemin={WS_RIGHT_MIN} aria-valuemax={WS_RIGHT_MAX} aria-valuenow={width}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = width + event.clientX;
    }}
    onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) store().setWsWidth(drag.current - event.clientX); }}
    onLostPointerCapture={() => store().saveWsWidths()}
    onDoubleClick={() => store().resetWsWidths()}
    onKeyDown={event => {
      const step = event.key === 'ArrowLeft' ? 16 : event.key === 'ArrowRight' ? -16 : 0;
      if (!step) return;
      event.preventDefault();
      store().setWsWidth(width + step);
      store().saveWsWidths();
    }} />;
}

/** The generate bar of a mode: its quote feature (Enhance quotes as Img2Img, as before), label, run and refusals. */
function ModeGenerateBar({ mode }: { mode: ReturnType<typeof useCanvasMode> }) {
  const { t } = useUiText();
  const store = useAppStore;
  const inpaintBlock = useInpaintBlock();
  const enhance = useEnhanceTarget();
  const upscale = useUpscaleTarget();
  const enhanceScale = useAppStore(state => state.enhanceScale);
  const enhanceMagnitude = useAppStore(state => state.enhanceMagnitude);
  const hasSource = useAppStore(state => !!state.workbenchImage);
  const noSource = hasSource ? '' : t('cv.gen.noImage');
  if (mode === 't2i') return <GenerateBar feature="generate" onRun={() => void store.getState().generate()} />;
  if (mode === 'i2i') return <GenerateBar feature="i2i" disabled={!hasSource} disabledReason={noSource} onRun={() => void store.getState().generateI2I()} />;
  if (mode === 'inpaint') return <GenerateBar feature="inpaint" showCount={false} label={t('cv.ip.run')} onRun={() => void store.getState().inpaint()} disabled={!!inpaintBlock} disabledReason={inpaintBlock} />;
  if (mode === 'enhance') return <GenerateBar feature="i2i" label={enhanceScale === 'max' ? t('cv.pp.run.enhanceMax') : t('cv.pp.run.enhance', { scale: String(enhanceScale) })} onRun={() => void runEnhance()} disabled={enhance.tooLarge || !hasSource} disabledReason={enhance.reason || noSource}
    quoteOverride={{ enhance: true, ...(enhance.max && enhance.input ? { max: { width: enhance.input.width, height: enhance.input.height, strength: Math.min(0.48, 0.10 + enhanceMagnitude * 0.034) } } : {}) }} />;
  if (mode === 'upscale') return <GenerateBar feature="upscale" showCount={false} label={t('cv.pp.run.upscale', { scale: String(upscale.scale) })} onRun={() => void store.getState().upscaleCurrentImage()} disabled={upscale.tooLarge || !hasSource} disabledReason={upscale.reason || noSource} />;
  return <GenerateBar feature="director" showCount={false} label={t('cv.pp.run.director')} onRun={() => void store.getState().runDirectorTool()} disabled={!hasSource} disabledReason={noSource} />;
}
