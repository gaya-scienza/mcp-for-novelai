import { useRef, useState } from 'react';
import { Icon, Seg } from '../../ui';
import { useUiText } from '../../ui/i18n';
import { persistWorkspaceState, useAppStore } from '../../store';
import { maxNAICharacterPrompts, supportsNAICharacterPrompts, type CharCaption } from '../../types';
import { PromptTextarea } from '../PromptTextarea';
import { openPosition, setCharacterPositioning } from '../PositionOverlay';
import { HeadAction, NumberField, Section } from '../controls';
import { useDraftGroups } from '../draft-model';
import { DraftBadge } from '../DraftBadge';
import { showStepToast } from '../guarded-undo';
import { PromptLibraryPicker } from '../LibraryPicker';

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export function CharactersSection() {
  const { t } = useUiText();
  const captions = useAppStore(state => state.charCaptions);
  const model = useAppStore(state => state.params.model);
  const supported = supportsNAICharacterPrompts(model);
  const max = maxNAICharacterPrompts(model);
  const custom = captions.some(caption => caption.useCoords);
  const marked = useDraftGroups().has('chars');
  const clearAll = () => {
    useAppStore.getState().clearCharCaptions();
    showStepToast(t, t('cv.chars.cleared'), { read: () => useAppStore.getState().charCaptions, after: [], restore: () => { useAppStore.setState({ charCaptions: captions }); persistWorkspaceState(); } });
  };
  const add = () => {
    useAppStore.getState().addCharCaption();
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.cv-char:last-child textarea')?.focus());
  };
  return <Section testId="cv-characters" className="cv-chars" title={t('cv.chars')} changed={marked} badge={marked ? <DraftBadge /> : undefined}
    headerControl={supported && captions.length > 0 && <Seg<'auto' | 'custom'> size="sm" label={t('cv.chars.position')} value={custom ? 'custom' : 'auto'} onChange={mode => setCharacterPositioning(mode === 'custom')}
      options={[{ value: 'auto', label: t('cv.chars.auto') }, { value: 'custom', label: t('cv.chars.custom') }]} />}
    actions={<>
      {captions.length > 0 && <button type="button" className="cv-iconbtn" data-testid="cv-char-clear" title={t('cv.chars.clearTip')} aria-label={t('cv.chars.clearTip')} onClick={clearAll}><Icon name="trash" size={14} /></button>}
      {supported && captions.length > 0 && <HeadAction icon="fit" onClick={openPosition} title={t('cv.chars.customHint')} testId="cv-char-position">{t('cv.chars.place')}</HeadAction>}
      <HeadAction icon="plus" onClick={add} disabled={!supported || captions.length >= max} title={supported ? t('cv.chars.limit', { n: max }) : t('cv.chars.unsupported')} testId="cv-char-add">{t('cv.chars.add')}</HeadAction>
    </>}>
    {!supported && <p className="cv-note cv-note--warn">{t('cv.chars.unsupported')}</p>}
    {captions.map((caption, index) => <Character key={caption.id} caption={caption} n={index + 1} model={model} />)}
  </Section>;
}

function Character({ caption, n, model }: { caption: CharCaption; n: number; model: string }) {
  const { t } = useUiText();
  const update = useAppStore(state => state.updateCharCaption);
  const remove = useAppStore(state => state.removeCharCaption);
  const autoComplete = useAppStore(state => state.settings?.autoComplete ?? true);
  const libraryButton = useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = useState(false);
  const [expanded, setExpanded] = useState(!!caption.negativePrompt);
  const label = t('cv.char.n', { n });
  return <div className="cv-char" data-testid={`cv-char-${n}`}>
    <span className="cv-char-index ui-num">{String(n).padStart(2, '0')}</span>
    <PromptTextarea value={caption.prompt} model={model} enabled={autoComplete} rows={1} ariaLabel={`${label} · ${t('cv.char.prompt')}`} placeholder={t('cv.char.promptPlaceholder')} testId={`cv-char-prompt-${n}`} onChange={prompt => update(caption.id, { prompt })} />
    <div className="cv-char-actions">
      <button ref={libraryButton} type="button" className="cv-iconbtn" aria-label={`${label} · ${t('cv.fromLib')}`} aria-expanded={picker} title={t('cv.fromLibTip')} onClick={() => setPicker(!picker)} data-testid={`cv-char-library-${n}`}><Icon name="library" size={14} /></button>
      <button type="button" className="cv-iconbtn" title={t('cv.char.negative')} aria-label={`${label} · ${t('cv.char.negative')}`} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><Icon name="minus" size={14} /></button>
      <button type="button" className="cv-iconbtn" aria-label={t('cv.char.remove', { n })} title={t('cv.char.remove', { n })} onClick={() => remove(caption.id)}><Icon name="x" size={14} /></button>
    </div>
    {expanded && <div className="cv-char-negative">
      <span>{t('cv.tab.neg')}</span>
      <PromptTextarea value={caption.negativePrompt ?? ''} model={model} enabled={autoComplete} rows={1} ariaLabel={`${label} · ${t('cv.char.negative')}`} placeholder={t('cv.char.negativePlaceholder')} testId={`cv-char-negative-${n}`} onChange={negativePrompt => update(caption.id, { negativePrompt })} />
    </div>}
    {caption.useCoords && <div className="cv-char-xy">
      {(['x', 'y'] as const).map(axis => <label key={axis}>{axis.toUpperCase()}<NumberField label={`${label} · ${t(`cv.char.${axis}`)}`} value={caption[axis]} min={0} max={1} step={0.01} normalize={clamp01} onCommit={value => update(caption.id, { [axis]: value })} /></label>)}
    </div>}
    <PromptLibraryPicker open={picker} anchor={libraryButton} onClose={() => setPicker(false)} field="character" characterId={caption.id} characterNumber={n} value={caption.prompt}
      read={() => useAppStore.getState().charCaptions.find(value => value.id === caption.id)?.prompt ?? ''} onChange={prompt => update(caption.id, { prompt })} />
  </div>;
}
