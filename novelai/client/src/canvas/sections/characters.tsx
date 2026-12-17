import { useRef, useState } from 'react';
import clsx from 'clsx';
import { ConfirmDialog, Icon, Seg } from '../../ui';
import { useUiText, type UiText } from '../../ui/i18n';
import { persistWorkspaceState, useAppStore } from '../../store';
import { maxNAICharacterPrompts, supportsNAICharacterPrompts, type CharCaption } from '../../types';
import { PromptTextarea } from '../PromptTextarea';
import { PromptBlockEditor } from '../PromptBlockEditor';
import { usePromptView } from '../prompt-view';
import { usePromptCaret } from '../prompt-caret';
import { PromptWeight } from '../PromptWeight';
import { openPosition, setCharacterPositioning } from '../PositionOverlay';
import { HeadAction, Section } from '../controls';
import { useDraftGroups } from '../draft-model';
import { DraftBadge } from '../DraftBadge';
import { showStepToast } from '../guarded-undo';
import { PromptLibraryPicker } from '../LibraryPicker';

export const CHAR_COLOR_VARS = [
  'var(--ui-char-1)',
  'var(--ui-char-2)',
  'var(--ui-char-3)',
  'var(--ui-char-4)',
  'var(--ui-char-5)',
  'var(--ui-char-6)',
] as const;

export function removeCharacters(t: UiText, id?: string) {
  const state = useAppStore.getState();
  const before = state.charCaptions;
  const n = before.findIndex(c => c.id === id) + 1;
  if (id) state.removeCharCaption(id);
  else state.clearCharCaptions();
  const read = () => useAppStore.getState().charCaptions;
  showStepToast(t, id ? t('cv.char.removed', { n }) : t('cv.chars.cleared'), {
    read, after: read(), restore: () => { useAppStore.setState({ charCaptions: before }); persistWorkspaceState(); },
  });
}

export function CharactersSection() {
  const { t } = useUiText();
  const captions = useAppStore(state => state.charCaptions);
  const model = useAppStore(state => state.params.model);
  const supported = supportsNAICharacterPrompts(model);
  const max = maxNAICharacterPrompts(model);
  const custom = captions.some(caption => caption.useCoords);
  const marked = useDraftGroups().has('chars');
  const [confirm, setConfirm] = useState(false);
  const add = () => {
    useAppStore.getState().addCharCaption();
    requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>('.cv-char:last-child textarea, .cv-char:last-child .cv-badd-in');
      target?.focus();
    });
  };
  const summary = captions.map((caption, index) => caption.prompt.slice(0, 40) || t('cv.char.n', { n: index + 1 })).join(' · ');
  return <Section testId="cv-characters" className="cv-chars" title={t('cv.chars')} summary={summary} changed={marked} badge={marked ? <DraftBadge /> : undefined}
    headerControl={supported && captions.length > 0 && <Seg<'auto' | 'custom'> size="sm" label={t('cv.chars.position')} value={custom ? 'custom' : 'auto'} onChange={mode => setCharacterPositioning(mode === 'custom')}
      options={[{ value: 'auto', label: t('cv.chars.auto') }, { value: 'custom', label: t('cv.chars.custom') }]} />}
    actions={<>
      {captions.length > 0 && <button type="button" className="cv-iconbtn" data-testid="cv-char-clear" title={t('cv.chars.clearTip')} aria-label={t('cv.chars.clearTip')} onClick={() => setConfirm(true)}><Icon name="trash" size={14} /></button>}
      {supported && captions.length > 0 && <HeadAction icon="fit" onClick={() => openPosition()} title={t('cv.chars.customHint')} testId="cv-char-position">{t('cv.chars.place')}</HeadAction>}
      <HeadAction icon="plus" onClick={add} disabled={!supported || captions.length >= max} title={supported ? t('cv.chars.limit', { n: max }) : t('cv.chars.unsupported')} testId="cv-char-add">{t('cv.chars.add')}</HeadAction>
    </>}>
    {!supported && <p className="cv-note cv-note--warn">{t('cv.chars.unsupported')}</p>}
    <div className="cv-char-list">
      {captions.map((caption, index) => <Character key={caption.id} caption={caption} n={index + 1} model={model} />)}
    </div>
    <ConfirmDialog open={confirm} tone="danger" title={t('cv.chars.confirmClear')} confirmLabel={t('c.delete')} cancelLabel={t('c.cancel')}
      onConfirm={() => { removeCharacters(t); setConfirm(false); }} onCancel={() => setConfirm(false)} />
  </Section>;
}

function Character({ caption, n, model }: { caption: CharCaption; n: number; model: string }) {
  const { t } = useUiText();
  const update = useAppStore(state => state.updateCharCaption);
  const autoComplete = useAppStore(state => state.settings?.autoComplete ?? true);
  const viewMode = usePromptView(state => state.mode);
  const isText = viewMode === 'text';
  const libraryButton = useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = useState(false);
  const [expanded, setExpanded] = useState(!!caption.negativePrompt);
  const caret = usePromptCaret(), negCaret = usePromptCaret();
  const setPrompt = (prompt: string) => update(caption.id, { prompt });
  const setNegative = (negativePrompt: string) => update(caption.id, { negativePrompt });
  const label = t('cv.char.n', { n });
  const ink = CHAR_COLOR_VARS[(n - 1) % CHAR_COLOR_VARS.length];
  const coordText = `${caption.x.toFixed(2)}, ${caption.y.toFixed(2)}`;

  return <div className="cv-char" data-testid={`cv-char-${n}`} style={{ ['--cv-char-ink' as string]: ink }}>
    <div className="cv-char-head">
      <span className="cv-char-index ui-num">{String(n).padStart(2, '0')}</span>
      {caption.useCoords && (
        <button
          className="cv-char-position ui-num"
          type="button"
          title={t('cv.chars.marker', { n })}
          onClick={() => openPosition(caption.id)}
        >
          {coordText}
        </button>
      )}
      <div className="cv-char-actions">
        <button ref={libraryButton} type="button" className="cv-iconbtn" aria-label={`${label} · ${t('cv.fromLib')}`} aria-expanded={picker} title={t('cv.fromLibTip')} onClick={() => setPicker(!picker)} data-testid={`cv-char-library-${n}`}><Icon name="library" size={14} /></button>
        <button type="button" className={clsx('cv-iconbtn', (expanded || !!caption.negativePrompt) && 'is-on')} title={t('cv.char.negative')} aria-label={`${label} · ${t('cv.char.negative')}`} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><Icon name="minus" size={14} /></button>
        <button type="button" className="cv-iconbtn" aria-label={t('cv.char.remove', { n })} title={t('cv.char.remove', { n })} onClick={() => removeCharacters(t, caption.id)}><Icon name="x" size={14} /></button>
      </div>
      <MiniPositionRadar
        active={caption.useCoords}
        x={caption.x}
        y={caption.y}
        title={`${t('cv.chars.marker', { n })}${caption.useCoords ? ` (${coordText})` : ''}`}
        onClick={() => openPosition(caption.id)}
      />
    </div>

    <div className="cv-char-body">
      <div className="cv-char-text">
        {isText ? <>
          <PromptTextarea caret={caret} value={caption.prompt} model={model} enabled={autoComplete} rows={1} ariaLabel={`${label} · ${t('cv.char.prompt')}`} placeholder={t('cv.char.promptPlaceholder')} testId={`cv-char-prompt-${n}`} onChange={setPrompt} />
          <div className="cv-pfoot"><PromptWeight value={caption.prompt} caret={caret} onChange={setPrompt} /></div>
        </> : (
          <PromptBlockEditor caret={caret} value={caption.prompt} model={model} autoComplete={autoComplete}
            ariaLabel={`${label} · ${t('cv.char.prompt')}`} placeholder={t('cv.block.addChar')} testId={`cv-char-prompt-${n}`} onChange={setPrompt} />
        )}
      </div>

      {expanded && <div className="cv-char-negative">
        <span className="cv-char-neg-l">{t('cv.tab.neg')}</span>
        <div className="cv-char-text">
          {isText ? <>
            <PromptTextarea caret={negCaret} value={caption.negativePrompt ?? ''} model={model} enabled={autoComplete} rows={1} ariaLabel={`${label} · ${t('cv.char.negative')}`} placeholder={t('cv.char.negativePlaceholder')} testId={`cv-char-negative-${n}`} onChange={setNegative} />
            <div className="cv-pfoot"><PromptWeight value={caption.negativePrompt ?? ''} caret={negCaret} onChange={setNegative} /></div>
          </> : (
            <PromptBlockEditor caret={negCaret} value={caption.negativePrompt ?? ''} model={model} autoComplete={autoComplete}
              ariaLabel={`${label} · ${t('cv.char.negative')}`} placeholder={t('cv.block.addNeg')} testId={`cv-char-negative-${n}`} allowProse={false} onChange={setNegative} />
          )}
        </div>
      </div>}
    </div>

    <PromptLibraryPicker caret={caret} open={picker} anchor={libraryButton} onClose={() => setPicker(false)} field="character" characterId={caption.id} characterNumber={n} value={caption.prompt}
      read={() => useAppStore.getState().charCaptions.find(value => value.id === caption.id)?.prompt ?? ''} onChange={setPrompt} />
  </div>;
}

function MiniPositionRadar({
  active,
  x,
  y,
  title,
  onClick,
}: {
  active: boolean;
  x: number;
  y: number;
  title: string;
  onClick: () => void;
}) {
  const cx = Math.min(30, Math.max(4, Math.round(x * 34)));
  const cy = Math.min(30, Math.max(4, Math.round(y * 34)));
  return (
    <button
      type="button"
      className={clsx('cv-char-radar', active && 'is-custom')}
      title={title}
      aria-label={title}
      data-testid="cv-char-radar"
      onClick={onClick}
    >
      <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
        {[5, 11, 17, 23, 29].flatMap((gx) =>
          [5, 11, 17, 23, 29].map((gy) => (
            <circle key={`${gx}-${gy}`} cx={gx} cy={gy} r="0.9" className="cv-radar-grid" />
          )),
        )}
        {active && (
          <>
            <circle cx={cx} cy={cy} r="5.5" className="cv-radar-halo" />
            <circle cx={cx} cy={cy} r="3" className="cv-radar-dot" />
          </>
        )}
      </svg>
    </button>
  );
}
