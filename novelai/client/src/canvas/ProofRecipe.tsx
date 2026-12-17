import { useMemo, useEffect, useRef } from 'react';
import { Button } from '../ui';
import { PromptReadout } from '../ui/PromptReadout';
import { useUiText } from '../ui/i18n';
import { valueText } from './DraftReview';
import { promptDiff } from './draft-model';
import { RECIPE_LABEL, recipeDiff, recipeSummary, type RecipeChange, type RecipeSide } from './proof-recipe';

/**
 * 「差异 N 项：正面 · 画风 · 角色 · Seed ▾」 in place of a scrolling recipe line. Expands under the button with each
 * changed field before and after; prompts are marked tag by tag with the draft review's diff. The slot is always laid out
 * (empty while a side is still being read, the previous comparison dimmed while the next B loads), so the foot under a
 * spread never changes height as B turns; whether it is open belongs to the viewer, not to one B.
 */
export function ProofRecipe({ before, after, names, open, onOpen, stale = false }: {
  before: RecipeSide | null; after: RecipeSide | null; names: readonly [string, string]; open: boolean; onOpen(open: boolean): void; stale?: boolean;
}) {
  const { t } = useUiText();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target)) onOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open, onOpen]);
  const changes = useMemo(() => before && after ? recipeDiff(before, after) : [], [before, after]);
  if (!before || !after) return <div className="cv-recipe is-pending" data-testid="proof-recipe" aria-hidden />;
  if (!changes.length) return <div className="cv-recipe" data-testid="proof-recipe" aria-busy={stale || undefined}>
    <span className="cv-recipe-same">{t('cv.proof.same', { a: names[0], b: names[1] })}</span></div>;
  const summary = recipeSummary(changes, field => t(RECIPE_LABEL[field]));
  return <div ref={panel} className="cv-recipe" data-testid="proof-recipe" data-open={open || undefined} aria-busy={stale || undefined}>
    <Button size="sm" variant="ghost" iconAfter="down" aria-expanded={open} title={t('cv.proof.diffTip', { a: names[0], b: names[1] })}
      onClick={() => onOpen(!open)} data-testid="proof-diff"><span>{t('cv.proof.diff', { n: changes.length, fields: summary })}</span></Button>
    {open && <div className="cv-recipe-rows" role="group" aria-label={t('cv.proof.diffTip', { a: names[0], b: names[1] })}>
      {changes.map(change => <RecipeRow key={change.field} change={change} names={names} />)}
    </div>}
  </div>;
}

export function RecipeRow({ change, names }: { change: RecipeChange; names: readonly [string, string] }) {
  const { t, language } = useUiText();
  const [before, after] = useMemo(() => {
    if (change.kind === 'text') {
      const diff = promptDiff(String(change.before ?? ''), String(change.after ?? ''));
      return [diff.before, diff.after].map(parts => parts.length ? <PromptReadout tokens={parts} /> : <span className="ui-faint">{t('cv.draft.empty')}</span>);
    }
    const row = { id: change.id, kind: change.kind, label: { key: RECIPE_LABEL[change.field], inpaint: false }, before: change.before, after: change.after };
    return [change.before, change.after].map(value => <span className="ui-num">{valueText(t, row, value, language)}</span>);
  }, [change, t, language]);
  return <div className="cv-recipe-row" data-field={change.field}>
    <b>{t(RECIPE_LABEL[change.field])}</b>
    <span className="cv-recipe-side">{names[0]}</span><div>{before}</div>
    <span className="cv-recipe-side is-after">{names[1]}</span><div>{after}</div>
  </div>;
}
