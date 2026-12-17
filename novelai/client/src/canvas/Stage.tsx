import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { Icon, IconButton, MenuButton, showToast, type MenuEntry } from '../ui';
import { useUiText } from '../ui/i18n';
import { useAppStore } from '../store';
import { hostErrorText } from '../host-errors';
import { droppedImagePath, hasDraggedFiles } from '../drag-drop';
import { readActionImage, stageImageInput, type ActionImage } from '../app/ImageActions';
import { MetadataReader } from './MetadataReader';
import { fileOrigin } from '../asset-library/reference-input';
import { CollectPicker } from './CollectPicker';
import { HistoryParametersDialog } from './HistoryParametersDialog';
import { openInLibrary } from '../library/intent';
import type { GenerationSourceMode } from '../workspace/source-selection';
import type { GenerationPreviewEvent, HistoryItem } from '../types';
import { ImageView } from './ImageView';
import { SourceControl, imageName, shownName } from './sections/source';
import { useCanvasMode, isPostMode } from './ModeSwitch';
import { DraftUndoChip } from './DraftReview';
import { useProofIntent } from './proof-intent';
import { ProofStrip, useProofBrowser } from './ProofStrip';
import { CurrentHandoff, HandoffStatus, PlateInfo, PlateTitle, ProofViewport } from './ProofViewport';
import { PositionOverlay } from './PositionOverlay';
import { useGenerationSource } from './scope';
import './stage.css';

/** Whether the shown history image was made with the manuscript settings. */
function useMatch(shown: HistoryItem | null) {
  // A keystroke that doesn't change the match must not rerender the entire proof shelf.
  return useAppStore(state => {
    if (!shown?.params) return null;
    const recipe = state.activeTab === 'inpaint' && state.inpaintRecipe ? state.inpaintRecipe : state.params;
    return Object.entries(shown.params).every(([key, value]) => JSON.stringify(value) === JSON.stringify(recipe[key as keyof typeof recipe]));
  });
}

/** A proof temporarily covers the current result or mask without writing to either. */
export function Stage({ inpaintStage, overlay }: { inpaintStage?: ReactNode; overlay?: ReactNode }) {
  const { t, language } = useUiText();
  const mode = useCanvasMode();
  const currentImage = useAppStore(state => state.currentImage);
  const source = useGenerationSource(mode);
  const comparisonBefore = useAppStore(state => state.comparisonBeforeImage);
  const comparisonSurface = useAppStore(state => state.comparisonSurface);
  const activeSurface = useAppStore(state => state.activeCanvasSurface);
  const activeTab = useAppStore(state => state.activeTab);
  const superDrop = useAppStore(state => state.settings?.superDrop ?? false);
  const inpaint = mode === 'inpaint';
  const imageMode = mode === 'i2i' || isPostMode(mode);
  const comparisonHere = (activeTab === 'generate' && comparisonSurface?.startsWith('generate:')) || (activeTab === 'postprocess' && comparisonSurface?.startsWith('postprocess:'));
  const before = !inpaint && comparisonHere && comparisonSurface === activeSurface ? comparisonBefore : null;
  const shownHistory = inpaint ? null : currentImage;
  const match = useMatch(shownHistory);
  const [paramsItem, setParamsItem] = useState<HistoryItem | null>(null);
  const [dropOver, setDropOver] = useState(false);
  const [readFile, setReadFile] = useState<File | null>(null);
  const [collecting, setCollecting] = useState(false);
  const moreAnchor = useRef<HTMLSpanElement>(null);
  // While an image is generated the image can not become a source (as before): with 用最新结果 the result would
  // replace the source just chosen.
  const generating = useAppStore(state => state.isGenerating);
  // Inpaint's canvas stays mounted once shown (its stroke history and size survive a mode switch, as before).
  const [inpaintVisited, setInpaintVisited] = useState(inpaint);
  useEffect(() => { if (inpaint) setInpaintVisited(true); }, [inpaint]);
  const shown = shownHistory ?? source;
  const name = shown ? (shownHistory ? imageName(shown.filePath) : shownName(shown.filePath)) : '';
  const browser = useProofBrowser(shown && { id: shownHistory?.id, name, fileUrl: shown.fileUrl, width: shown.width, height: shown.height });
  const proof = browser.state;
  const proofOpen = proof.kind !== 'idle';
  const dropEnabled = superDrop || inpaint || activeTab === 'generate' || activeTab === 'postprocess';
  const returnToWork = useProofIntent(state => state.returnToWork);
  // Close on transitions, never when the reader deliberately opens a new proof in the same mode.
  useLayoutEffect(() => {
    if (proofOpen) browser.close();
  }, [mode, source?.filePath, returnToWork]);

  const stage = (image: ActionImage, target: GenerationSourceMode) => () => void stageImageInput(image, target, { kind: 'canvas' }).catch(error => showToast({ message: hostErrorText(error, language), tone: 'danger' }));
  const actionImage: ActionImage | null = shown ? { id: shownHistory?.id, filePath: shown.filePath, fileUrl: shown.fileUrl, width: shown.width, height: shown.height, name } : null;
  const busyHint = generating ? t('cv.img.busy') : undefined;
  // 图片原数据 (the old image actions'): the settings inside the image, read and offered for the canvas.
  const readMetadata = (image: ActionImage) => () => void readActionImage(image).then(file => setReadFile(file))
    .catch(error => showToast({ message: t('cv.img.readFailed', { reason: hostErrorText(error, language) }), tone: 'danger' }));
  const entries: MenuEntry[] = actionImage ? [
    { id: 'i2i', icon: 'image', label: t('cv.img.i2i'), hint: busyHint, disabled: generating, onSelect: stage(actionImage, 'i2i') },
    { id: 'inpaint', icon: 'brush', label: t('cv.img.inpaint'), hint: busyHint, disabled: generating, onSelect: stage(actionImage, 'inpaint') },
    { kind: 'separator', id: 'sep1' },
    { id: 'enhance', icon: 'wand', label: t('cv.img.enhance'), disabled: generating, onSelect: stage(actionImage, 'enhance') },
    { id: 'upscale', icon: 'fit', label: t('cv.img.upscale'), disabled: generating, onSelect: stage(actionImage, 'upscale') },
    { id: 'director', icon: 'sparkle', label: t('cv.img.director'), disabled: generating, onSelect: stage(actionImage, 'director') },
    { kind: 'separator', id: 'sep2' },
    ...(shownHistory?.params ? [{ id: 'params', icon: 'restore' as const, label: t('cv.img.params'), onSelect: () => setParamsItem(shownHistory) }] : []),
    { id: 'meta', icon: 'imported', label: t('cv.img.meta'), onSelect: readMetadata(actionImage) },
    ...(shownHistory ? [{ id: 'collect', icon: 'collection' as const, label: t('cv.img.collect'), onSelect: () => setCollecting(true) }] : []),
    ...(shownHistory ? [{ id: 'lib', icon: 'library' as const, label: t('cv.img.showLib'), onSelect: () => openInLibrary({ open: { kind: 'history', id: shownHistory.id } }) }] : []),
    ...(shown?.filePath ? [{ id: 'folder', icon: 'folder' as const, label: t('cv.img.folder'), onSelect: () => void window.naiDesktop.openInExplorer(shown.filePath) }] : []),
  ] : [];

  const menu = actionImage && <span ref={moreAnchor} className="cv-more-anchor"><MenuButton entries={entries} label={t('cv.img.more')} placement="top-end" minWidth={220}>
    {trigger => <IconButton {...trigger} icon="more" label={t('cv.img.more')} />}
  </MenuButton></span>;
  return <section className="cv-stage" data-testid="cv-stage" data-proof-open={proofOpen || undefined}>
    {overlay}
    <div className={clsx('cv-binding', proof.kind === 'pair' && 'is-spread')}>
      <ProofStrip browser={browser} />
      <div className="cv-paper">
        <div className="cv-vhost" data-image-paste="drop" tabIndex={-1}
          onDragOver={event => { if (!dropEnabled || !hasDraggedFiles(event.dataTransfer)) return; event.preventDefault(); setDropOver(true); }}
          onDragLeave={() => setDropOver(false)}
          onDrop={event => {
            event.preventDefault(); setDropOver(false);
            if (!dropEnabled || !hasDraggedFiles(event.dataTransfer)) return;
            if (proofOpen) browser.close();
            void droppedImagePath(event.dataTransfer).then(filePath => {
              if (filePath) void stageImageInput({ filePath }, mode === 't2i' ? 'i2i' : mode, fileOrigin(filePath))
                .catch(error => showToast({ message: hostErrorText(error, language), tone: 'danger' }));
            });
          }}>
          {dropOver && <div className="cv-drop"><span>{t('cv.drop')}</span></div>}
          {!proofOpen && <GenerationOverlay />}
          <div className={clsx('cv-viewport', (inpaint || proofOpen) && 'is-hidden')} aria-hidden={inpaint || proofOpen || undefined} inert={inpaint || proofOpen}>
            {!inpaint && (shown ? <ImageView image={shown} before={currentImage ? before : null} alt={t('cv.img.alt')}
              title={<PlateTitle browser={browser} image={browser.shown!} current />}
              meta={<>{imageMode && mode !== 't2i' && <SourceControl key={mode} mode={mode} />}
                {shownHistory && <PlateInfo browser={browser} image={shown} history={shownHistory} showSize={shownHistory.filePath !== source?.filePath} />}
                {match !== null && <span className="cv-match" data-testid="cv-match">{t(match ? 'cv.matches' : 'cv.changed')}</span>}
                {!proofOpen && shownHistory && <CurrentHandoff key={shownHistory.id} historyId={shownHistory.id} />}</>}
              tools={<>{!before && browser.compareCurrent && <IconButton icon="compare" label={t('cv.proof.compare')} onClick={browser.compareCurrent} data-testid="cv-compare" />}{menu}</>} />
              : <EmptyStage mode={mode} />)}
          </div>
          {inpaintVisited && <div className={clsx('cv-viewport cv-viewport--inpaint', (!inpaint || proofOpen) && 'is-hidden')} aria-hidden={!inpaint || proofOpen || undefined} inert={!inpaint || proofOpen}>{inpaintStage}</div>}
          {proofOpen && <ProofViewport key={proof.kind} browser={browser} proof={proof} />}
        </div>
        {!proofOpen && <div className="cv-page-marks">
          <DraftUndoChip />
          <HandoffStatus browser={browser} />
          {inpaint && source && <SourceControl mode="inpaint" />}
          {inpaint && menu}
        </div>}
      </div>
    </div>
    <PositionOverlay image={proofOpen ? null : shown} />
    {paramsItem && <HistoryParametersDialog item={paramsItem} onClose={() => setParamsItem(null)} />}
    {readFile && <MetadataReader file={readFile} onClose={() => setReadFile(null)} />}
    {collecting && shownHistory && <CollectPicker open anchor={moreAnchor} onClose={() => setCollecting(false)} historyId={shownHistory.id} />}
  </section>;
}

function EmptyStage({ mode }: { mode: ReturnType<typeof useCanvasMode> }) {
  const { t } = useUiText();
  const isGenerating = useAppStore(state => state.isGenerating);
  if (isGenerating) return null;
  return <div className="cv-empty" data-testid="cv-empty">
    <span className="cv-empty-mark"><Icon name="sparkle" size={22} /></span>
    <b>{t(mode === 't2i' ? 'cv.empty.title' : 'cv.empty.post')}</b>
    {mode !== 't2i' && <SourceControl mode={mode} empty />}
    <span className="ui-muted">{t('cv.empty.hint')}</span>
  </div>;
}

/** The running manual generation over the viewport: its stream preview, or the phase it is in (the old overlay). */
function GenerationOverlay() {
  const { t } = useUiText();
  const isGenerating = useAppStore(state => state.isGenerating);
  const preview = useAppStore(state => state.generationPreview);
  const phase = useAppStore(state => state.generationPhase);
  const currentImage = useAppStore(state => state.currentImage);
  const [handoff, setHandoff] = useState<GenerationPreviewEvent | null>(null);
  const [leaving, setLeaving] = useState(false);
  const streamComplete = phase === 'saving' || (preview?.progress ?? 0) >= 1;
  const visible = isGenerating ? preview : handoff;
  // The old ImageCanvas handoff: the final stream frame stays until the saved image is decoded, then fades.
  useEffect(() => {
    if (isGenerating) {
      if (preview?.imageDataUrl && streamComplete) { setHandoff(preview); setLeaving(false); }
      else if (phase === 'preparing' || phase === 'requesting') { setHandoff(null); setLeaving(false); }
      return;
    }
    if (!handoff?.imageDataUrl) return;
    if (currentImage?.fileUrl !== handoff.imageDataUrl) { setHandoff(null); setLeaving(false); return; }
    let first = 0, second = 0, finish = 0;
    first = window.requestAnimationFrame(() => { second = window.requestAnimationFrame(() => { setLeaving(true); finish = window.setTimeout(() => { setHandoff(null); setLeaving(false); }, 180); }); });
    return () => { window.cancelAnimationFrame(first); window.cancelAnimationFrame(second); window.clearTimeout(finish); };
  }, [phase, preview, handoff, isGenerating, streamComplete]);
  const waiting = phase === 'preparing' ? ['cv.wait.preparing', 'cv.wait.preparingHint'] as const
    : phase === 'queued' ? ['cv.wait.queued', 'cv.wait.queuedHint'] as const
    : phase === 'requesting' ? ['cv.wait.requesting', 'cv.wait.requestingHint'] as const
    : phase === 'saving' ? ['cv.wait.saving', 'cv.wait.savingHint'] as const
    : ['cv.wait.generating', 'cv.wait.generatingHint'] as const;
  if (!isGenerating && !handoff) return null;
  const complete = !isGenerating || streamComplete;
  return <div className={clsx('cv-gen', visible?.imageDataUrl ? 'has-preview' : 'is-waiting', !isGenerating && 'is-completing', leaving && 'is-leaving')} aria-live="polite" data-testid="cv-generating">
    {visible?.imageDataUrl ? <>
      <img className="cv-gen-frame" src={visible.imageDataUrl} alt={t('cv.wait.generating')} />
      <div className="cv-gen-status">
        <b>{complete ? t('cv.wait.saving') : t('cv.wait.streaming', { cur: String(visible.currentStep ?? 0), total: String(visible.totalSteps ?? 0), pct: String(Math.round(visible.progress * 100)) })}</b>
        <span className="cv-gen-track"><i style={{ width: `${Math.round(visible.progress * 100)}%` }} /></span>
      </div>
    </> : <div className="cv-gen-wait"><span className="cv-spinner" /><div><b>{t(waiting[0])}</b><small className="ui-muted">{t(waiting[1])}</small></div></div>}
  </div>;
}
