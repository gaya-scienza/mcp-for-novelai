import { useMemo, useSyncExternalStore, type MouseEvent } from 'react';
import clsx from 'clsx';
import { Icon } from '../ui';
import { useUiText } from '../ui/i18n';
import { tokenizePrompt } from '../prompt-reading';
import { applyWeight, formatWeight, isNeutral, stepWeight, weightTarget } from '../prompt-weight';
import type { PromptCaret } from './prompt-caret';

// The buttons keep the field focused, so its selection stays visible and the next step reads the same span.
const keepFocus = (event: MouseEvent) => event.preventDefault();

/**
 * The weight of the word at a field's caret, in place: − / + one step and 1× back to neutral. It reads the tag under
 * the caret or the selection (prompt-weight.ts) and rewrites only that span, then selects the same word again.
 */
export function PromptWeight({ value, caret, onChange }: { value: string; caret: PromptCaret; onChange(next: string): void }) {
  const { t } = useUiText();
  const mark = useSyncExternalStore(caret.subscribe, () => caret.mark, () => caret.mark);
  const tokens = useMemo(() => tokenizePrompt(value), [value]);
  const span = mark && mark.value === value ? mark : null;
  const target = span && weightTarget(value, tokens, span.start, span.end);
  if (!span || !target) return <span className="cv-weight is-idle" data-testid="cv-weight">{t('cv.weightHint')}</span>;
  const step = (delta: -1 | 0 | 1) => {
    const weight = stepWeight(target.weight, delta);
    if (!weight) return;
    const next = applyWeight(value, target, weight, span.start, span.end);
    onChange(next.text);
    caret.place(next.text, next.start, next.end);
  };
  const tag = target.core;
  const level = target.weight.kind === 'number' ? target.weight.value - 1 : target.weight.level;
  return <div role="group" aria-label={t('cv.weights')} className={clsx('cv-weight', level > 0 && 'is-up', level < 0 && 'is-down')} data-testid="cv-weight">
    <button type="button" onMouseDown={keepFocus} disabled={!stepWeight(target.weight, -1)} aria-label={t('cv.weightDown', { tag })} title={t('cv.weightDown', { tag })} onClick={() => step(-1)}><Icon name="minus" size={12} /></button>
    <span className="cv-weight-tag" title={tag}>{tag}</span>
    <em className="ui-num">{formatWeight(target.weight)}</em>
    <button type="button" onMouseDown={keepFocus} disabled={!stepWeight(target.weight, 1)} aria-label={t('cv.weightUp', { tag })} title={t('cv.weightUp', { tag })} onClick={() => step(1)}><Icon name="plus" size={12} /></button>
    <button type="button" onMouseDown={keepFocus} disabled={isNeutral(target.weight)} aria-label={t('cv.weightReset', { tag })} title={t('cv.weightReset', { tag })} onClick={() => step(0)}>1×</button>
  </div>;
}
