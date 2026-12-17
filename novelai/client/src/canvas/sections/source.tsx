import { useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { Icon, Seg, showToast } from '../../ui';
import { useUiText } from '../../ui/i18n';
import { useAppStore } from '../../store';
import { hostErrorText } from '../../host-errors';
import { droppedImagePath, hasDraggedFiles } from '../../drag-drop';
import { stageImageInput, type ActionImage } from '../../app/ImageActions';
import { fileOrigin } from '../../asset-library/reference-input';
import { originLabel } from '../../library/input-labels';
import type { InputOrigin } from '../../types';
import type { GenerationSourceMode } from '../../workspace/source-selection';
import { SliderField } from '../controls';
import { LibraryImagePicker } from '../LibraryPicker';
import { useGenerationSource } from '../scope';

/** The file name of an image without its folder and extension. */
export const imageName = (filePath?: string) => (filePath ?? '').split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') ?? '';
/** The name of a prepared working copy is its id (a UUID): not worth showing. */
export const shownName = (filePath?: string) => { const name = imageName(filePath); return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(name) ? '' : name; };

/** Stages an image as the source of a mode through the canvas's source draft (as every old entry did). */
export function useStageSource(mode: GenerationSourceMode) {
  const { language } = useUiText();
  const [busy, setBusy] = useState(false);
  const stage = (image: ActionImage | File, origin?: InputOrigin) => {
    setBusy(true);
    void stageImageInput(image, mode, origin).catch(error => showToast({ message: hostErrorText(error, language), tone: 'danger' })).finally(() => setBusy(false));
  };
  return { busy, stage };
}

/**
 * The source image of an image mode (prototype 16's 源图 card): replace it from a file or by dropping one, use the
 * canvas's current image, or remove it. Staging goes through the canvas's source draft (stageImageInput), as before.
 */
export function SourceCard({ mode, next }: { mode: GenerationSourceMode; next?: ReactNode }) {
  const { t } = useUiText();
  const source = useGenerationSource(mode);
  const current = useAppStore(state => state.currentImage);
  const clear = useAppStore(state => state.clearWorkbenchImage);
  const { busy, stage } = useStageSource(mode);
  const input = useRef<HTMLInputElement>(null);
  const libraryButton = useRef<HTMLButtonElement>(null);
  const [over, setOver] = useState(false);
  const [picker, setPicker] = useState(false);
  const canUseCurrent = !!current?.filePath && current.filePath !== source?.filePath;
  return <div className={clsx('cv-src', over && 'is-over', !source && 'is-empty')} data-testid="cv-source" data-image-paste="drop" tabIndex={0}
    onDragOver={event => { if (!hasDraggedFiles(event.dataTransfer)) return; event.preventDefault(); setOver(true); }}
    onDragLeave={() => setOver(false)}
    onDrop={event => {
      if (!hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault(); setOver(false);
      void droppedImagePath(event.dataTransfer).then(filePath => { if (filePath) stage({ filePath }, fileOrigin(filePath)); });
    }}>
    <input ref={input} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) stage(file); }} />
    <div className="cv-src-main">
      {source ? <>
        <img src={source.fileUrl} alt={t('cv.src')} />
        <div className="cv-src-tx">
          <b title={source.filePath}>{shownName(source.filePath) || t('cv.src')}</b>
          <div className="cv-row"><span className="ui-faint ui-num">{source.width}×{source.height}</span>
            {source.origin && source.origin.kind !== 'canvas' && <span className="cv-ref-origin" title={originLabel(t, source.origin)} data-testid="cv-source-origin">{originLabel(t, source.origin)}</span>}
          </div>
        </div>
      </> : <span className="cv-src-empty ui-muted"><Icon name="upload" size={16} />{t('cv.src.empty')}</span>}
      <button type="button" className="ui-btn ui-btn--sm" disabled={busy} onClick={() => input.current?.click()} data-testid={source ? 'cv-source-replace' : 'cv-source-pick'}>{t(busy ? 'cv.src.preparing' : source ? 'cv.src.replace' : 'cv.src.pick')}</button>
      {source && <button type="button" className="cv-iconbtn" aria-label={t('cv.src.clear')} title={t('cv.src.clear')} onClick={() => void clear()}><Icon name="x" size={14} /></button>}
    </div>
    <div className="cv-src-more">
      {next && <div className="cv-src-next" title={t('cv.src.nextHint')}>{next}</div>}
      {canUseCurrent && <button type="button" className="cv-hact" disabled={busy} onClick={() => stage(current!, { kind: 'canvas' })} data-testid="cv-source-current" title={t('cv.src.useCurrent')}>{t('cv.src.current')}</button>}
      <button ref={libraryButton} type="button" className="cv-hact" disabled={busy} aria-expanded={picker} title={t('cv.lib.srcBtn')} onClick={() => setPicker(open => !open)} data-testid="cv-source-library"><Icon name="library" size={13} />{t('cv.fromLib')}</button>
    </div>
    <LibraryImagePicker purpose="source" open={picker} anchor={libraryButton} onClose={() => setPicker(false)} mode={mode} />
  </div>;
}

/** Img2Img: the source card, where the next image starts from, and strength. */
export function I2ISourceSection() {
  const { t } = useUiText();
  const i2iParams = useAppStore(state => state.i2iParams);
  const setI2IParam = useAppStore(state => state.setI2IParam);
  const sourceMode = useAppStore(state => state.i2iSourceMode);
  const setSourceMode = useAppStore(state => state.setI2ISourceMode);
  return <section data-testid="cv-i2i-source" className="cv-stage-source" aria-label={t('cv.src')}>
    <SourceCard mode="i2i" />
    <div>
      <div title={t('cv.src.nextHint')}><Seg<'original' | 'latest'> size="sm" label={t('cv.src.next')} value={sourceMode} onChange={setSourceMode} options={[
        { value: 'original', label: t('cv.src.original') }, { value: 'latest', label: t('cv.src.latest') },
      ]} /></div>
      <SliderField inline label={t('cv.i2i.strength')} value={i2iParams.strength} min={0} max={1} step={0.01} onChange={value => setI2IParam('strength', value)} testId="cv-i2i-strength" />
    </div>
  </section>;
}
