import { useMemo } from 'react';
import clsx from 'clsx';
import { useUiText } from '../ui/i18n';
import { useAppStore } from '../store';
import { useTagMetaMap, normalizeTagKey } from '../tag-gloss';
import { useDraftGroups } from './draft-model';
import { showStepToast } from './guarded-undo';
import { setPromptField } from './scope';
import {
  appendPromptEntry,
  compactWeightBadge,
  parsePromptBlocks,
  setPromptBlockMultiplier,
  weightMultiplier,
} from './prompt-blocks';
import { useActiveProofCandidate, usePromptView, type ActiveProofCandidate } from './prompt-view';

export { useActiveProofCandidate, type ActiveProofCandidate };

type PickField = 'positivePrompt' | 'stylePrompt' | 'negativePrompt';

interface CherryChip {
  key: string;
  field: PickField;
  kind: 'add' | 'weight';
  raw: string;
  core: string;
  display: string;
  multiplier: number;
  badge: string;
}

function collectFieldPicks(
  field: PickField,
  currentRaw: string,
  candidateRaw: string | undefined,
  locked: boolean,
): CherryChip[] {
  if (locked || !candidateRaw?.trim()) return [];
  const extractArtists = field === 'stylePrompt';
  const curBlocks = parsePromptBlocks(currentRaw, { extractArtists });
  const candBlocks = parsePromptBlocks(candidateRaw, { extractArtists });

  const curByKey = new Map<string, { mult: number }>();
  for (const b of curBlocks) {
    if (b.kind === 'prose') continue;
    curByKey.set(normalizeTagKey(b.core), { mult: Math.round(weightMultiplier(b.weight) * 100) / 100 });
  }

  const out: CherryChip[] = [];
  const seen = new Set<string>();
  for (const b of candBlocks) {
    if (b.kind === 'prose') continue;
    const norm = normalizeTagKey(b.core);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);

    const candMult = Math.round(weightMultiplier(b.weight) * 100) / 100;
    const existing = curByKey.get(norm);
    const display = b.artistName ?? b.core;
    const badge = compactWeightBadge(b.weight);

    if (!existing) {
      out.push({
        key: `${field}:add:${norm}`,
        field,
        kind: 'add',
        raw: b.raw,
        core: b.core,
        display,
        multiplier: candMult,
        badge,
      });
    } else if (Math.abs(existing.mult - candMult) >= 0.02) {
      out.push({
        key: `${field}:weight:${norm}`,
        field,
        kind: 'weight',
        raw: b.raw,
        core: b.core,
        display,
        multiplier: candMult,
        badge: `${candMult.toFixed(2)}×`,
      });
    }
  }
  return out;
}

/**
 * Self-evident single-click cherry-picking tray shown at the top of the Recipe Deck
 * while previewing or comparing a proof `B` that differs from the active recipe.
 */
export function ProofCherryPick() {
  const { t, lang } = useUiText();
  const candidate = useActiveProofCandidate();
  const positive = useAppStore((s) => s.params.positivePrompt);
  const style = useAppStore((s) => s.params.stylePrompt);
  const negative = useAppStore((s) => s.params.negativePrompt);
  const lockStyle = useAppStore((s) => s.settings?.lockStylePrompt ?? false);
  const lockNeg = useAppStore((s) => s.settings?.lockNegativePrompt ?? false);
  const hasAgentDraft = useDraftGroups().size > 0;
  const glossOn = usePromptView((s) => s.gloss) && lang === 'zh';

  const picks = useMemo(() => {
    if (!candidate?.recipe || hasAgentDraft) return [];
    const r = candidate.recipe.params;
    return [
      ...collectFieldPicks('positivePrompt', positive, r.positivePrompt, false),
      ...collectFieldPicks('stylePrompt', style, r.stylePrompt, lockStyle),
      ...collectFieldPicks('negativePrompt', negative, r.negativePrompt, lockNeg),
    ].slice(0, 18);
  }, [candidate, hasAgentDraft, positive, style, negative, lockStyle, lockNeg]);

  const metaMap = useTagMetaMap(
    useMemo(() => picks.map((p) => p.core), [picks]),
    picks.length > 0,
  );

  if (!candidate?.recipe || picks.length === 0) return null;

  function applyPick(chip: CherryChip) {
    const before = useAppStore.getState().params[chip.field];
    let after = before;
    if (chip.kind === 'add') {
      after = appendPromptEntry(before, chip.raw);
    } else {
      const blocks = parsePromptBlocks(before, { extractArtists: chip.field === 'stylePrompt' });
      const target = blocks.find((b) => b.kind !== 'prose' && normalizeTagKey(b.core) === normalizeTagKey(chip.core));
      if (target) after = setPromptBlockMultiplier(before, target, chip.multiplier);
    }
    if (after === before) return;
    setPromptField('base', chip.field, after);
    const read = () => useAppStore.getState().params[chip.field];
    showStepToast(t, t('cv.pick.done', { tag: chip.display }), {
      read,
      after,
      restore: () => setPromptField('base', chip.field, before),
    });
  }

  return (
    <section className="cv-pickbar" aria-label={t('cv.pick.label')} data-testid="cv-proof-cherrypick">
      <span className="cv-pickbar-tag ui-num">{candidate.label}</span>
      <div className="cv-pickbar-chips">
        {picks.map((chip) => {
          const zh = glossOn ? metaMap.get(chip.core)?.zh : undefined;
          const isNeg = chip.field === 'negativePrompt';
          return (
            <button
              key={chip.key}
              type="button"
              data-testid="cv-cherry-chip"
              className={clsx('cv-pickchip', chip.kind === 'weight' && 'is-weight', isNeg && 'is-neg')}
              title={t(chip.kind === 'add' ? 'cv.pick.add' : 'cv.pick.weight', { tag: chip.raw })}
              onClick={() => applyPick(chip)}
            >
              <i aria-hidden="true">{chip.kind === 'add' ? '+' : '↻'}</i>
              <span className="cv-pickchip-en">{chip.display}</span>
              {zh && <small className="cv-pickchip-zh">{zh}</small>}
              {chip.badge && <em className="ui-num">{chip.badge}</em>}
            </button>
          );
        })}
      </div>
    </section>
  );
}
