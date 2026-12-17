import { useRef, useState } from 'react';
import { Button, Icon, MenuButton, Seg, showToast, type MenuEntry } from '../../ui';
import { useUiText } from '../../ui/i18n';
import { useAppStore } from '../../store';
import { hostErrorText } from '../../host-errors';
import { stageImageInput, type ActionImage } from '../../app/ImageActions';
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

/** Automatic handoff never runs metadata recovery or replaces an existing editing surface. */
export function prepareCanvasSource() {
  const { workbenchImage, currentImage, inpaintMask, loadWorkbenchFromPath } = useAppStore.getState();
  if (!workbenchImage && !inpaintMask && currentImage?.filePath) {
    return loadWorkbenchFromPath(currentImage.filePath, { adoptCurrent: true });
  }
}

/** A single source chooser: in the caption (including Inpaint's footer), or centered on an empty plate. */
export function SourceControl({ mode, empty = false }: { mode: GenerationSourceMode; empty?: boolean }) {
  const { t, language } = useUiText();
  const source = useGenerationSource(mode);
  const current = useAppStore(state => state.currentImage);
  const clear = useAppStore(state => state.clearWorkbenchImage);
  const generating = useAppStore(state => state.isGenerating);
  const input = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(false);
  const stage = (image: ActionImage | File, origin?: InputOrigin) => {
    setBusy(true);
    void stageImageInput(image, mode, origin).catch(error => showToast({ message: hostErrorText(error, language), tone: 'danger' })).finally(() => setBusy(false));
  };
  const different = current?.filePath && current.filePath !== source?.filePath;
  const label = t(busy ? 'cv.src.preparing' : source ? 'cv.src.replace' : 'cv.src.pick');
  const entries: MenuEntry[] = [
    ...(different ? [{ id: 'current', label: t('cv.src.useCurrent'), icon: 'canvas' as const, onSelect: () => stage(current, { kind: 'canvas' }) }] : []),
    { id: 'gallery', icon: 'library', label: t('cv.lib.srcBtn'), onSelect: () => setPicker(true) },
    { id: 'file', icon: 'folder', label: t('cv.src.local'), onSelect: () => input.current?.click() },
    ...(source ? [{ kind: 'separator' as const, id: 'sep' }, { id: 'clear', label: t('cv.src.clear'), danger: true, onSelect: () => void clear() }] : []),
  ];
  const origin = source?.origin && source.origin.kind !== 'canvas' ? originLabel(t, source.origin) : undefined;
  return <span ref={anchor} className="cv-src" data-testid="cv-source" data-image-input-area title={generating ? t('cv.img.busy') : undefined}>
    <input ref={input} type="file" hidden disabled={busy || generating} accept="image/png,image/jpeg,image/webp" onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) stage(file); }} />
    {empty ? <>
      <Button icon="folder" disabled={busy || generating} onClick={() => input.current?.click()} data-testid="cv-source-pick">{label}</Button>
      <Button icon="library" variant="ghost" disabled={busy || generating} aria-expanded={picker} onClick={() => setPicker(!picker)} data-testid="cv-source-library">{t('cv.src.gallery')}</Button>
    </> : <>
      {source && <span className="cv-src-state" title={origin ?? source.filePath}>
        {different && mode !== 'inpaint' && <img src={source.fileUrl} alt="" />}
        <span className="ui-num">{t('cv.src')} {source.width}×{source.height}</span>
        {origin && <span className="cv-ref-origin" data-testid="cv-source-origin">{origin}</span>}
      </span>}
      <MenuButton entries={entries} label={label} minWidth={200} placement="top-start">{trigger =>
        <button {...trigger} type="button" className="cv-hact" disabled={busy || generating} data-testid={source ? 'cv-source-replace' : 'cv-source-pick'}>{label}<Icon name="down" size={12} /></button>}
      </MenuButton>
    </>}
    {picker && <LibraryImagePicker purpose="source" open anchor={anchor} onClose={() => setPicker(false)} mode={mode} />}
  </span>;
}

/** The manuscript owns the next redraw policy; the actual input stays under the plate. */
export function I2ISettings() {
  const { t } = useUiText();
  const strength = useAppStore(state => state.i2iParams.strength);
  const setI2IParam = useAppStore(state => state.setI2IParam);
  const sourceMode = useAppStore(state => state.i2iSourceMode);
  const setSourceMode = useAppStore(state => state.setI2ISourceMode);
  return <section data-testid="cv-i2i-settings" className="cv-redraw" aria-label={t('cv.mode.i2i')}>
    <SliderField inline label={t('cv.i2i.strength')} value={strength} min={0} max={1} step={0.01} onChange={value => setI2IParam('strength', value)} testId="cv-i2i-strength" />
    <div className="cv-src-next" title={t('cv.src.nextHint')}><span>{t('cv.src.continue')}</span><Seg<'original' | 'latest'> size="sm" label={t('cv.src.next')} value={sourceMode} onChange={setSourceMode} options={[
      { value: 'original', label: t('cv.src.original') }, { value: 'latest', label: t('cv.src.latest') },
    ]} /></div>
  </section>;
}
