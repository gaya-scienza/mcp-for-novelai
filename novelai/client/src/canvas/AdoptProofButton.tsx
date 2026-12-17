import { useState } from 'react';
import { historyLockConflicts, planHistoryParameters, type HistoryParameterPlan } from '../history-parameters';
import { useAppStore } from '../store';
import type { HistoryItem } from '../types';
import { Button, showToast } from '../ui';
import { useUiText } from '../ui/i18n';
import type { WorkspaceController } from '../workspace/controller';
import { useWorkspaceController } from './draft-model';
import { historyApplyErrorText, HistoryParametersDialog } from './HistoryParametersDialog';

/** Capture both sides of the decision on click, not when a preview was loaded or a dialog renders. */
export function adoptProof(controller: WorkspaceController, item: HistoryItem) {
  const { workspaceId, revision: expectedRevision } = controller.getView();
  const { params, charCaptions, settings } = useAppStore.getState();
  const plan = planHistoryParameters(item, params, charCaptions);
  const locks = { stylePrompt: settings?.lockStylePrompt, negativePrompt: settings?.lockNegativePrompt };
  const adoption = (confirmed: HistoryParameterPlan) => controller.adoptHistory({ workspaceId, expectedRevision, historyId: item.id, plan: confirmed });
  if (plan.blocked || plan.missing.length || plan.invalid.length || !plan.isTextToImage || plan.characters === undefined || historyLockConflicts(plan, params, locks).length) {
    return { item, initialPlan: plan, adoption };
  }
  adoption(plan);
  return null;
}

export function AdoptProofButton({ item, preview = false }: { item: HistoryItem; preview?: boolean }) {
  const controller = useWorkspaceController();
  const { t, language } = useUiText();
  const [review, setReview] = useState<ReturnType<typeof adoptProof>>(null);
  const adopt = () => {
    if (!controller) return;
    try { setReview(adoptProof(controller, item)); }
    catch (error) { showToast({ message: historyApplyErrorText(error, t, language, preview), tone: 'warn' }); }
  };
  return <>
    <Button size="sm" variant="agent" title={t('cv.proof.kept')} disabled={!controller} onClick={adopt} data-testid="proof-adopt">{t(preview ? 'cv.proof.adoptPreview' : 'cv.proof.adopt')}</Button>
    {review && <HistoryParametersDialog {...review} preview={preview} onClose={() => setReview(null)} />}
  </>;
}
