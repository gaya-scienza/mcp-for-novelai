import { useEffect, useRef, useState } from 'react';
import { assetQueryKey, readAssetQuery } from '../asset-library/query';
import type { AssetDetail } from '../asset-library/types';
import { useItemDetail } from '../library/data';
import { Thumb } from '../library/Thumb';
import { SHORTCUT_BLOCKERS } from '../library/model';
import { Button, Icon, IconButton, Spinner, showToast } from '../ui';
import { PromptReadout } from '../ui/PromptReadout';
import { formatWhen, useUiText } from '../ui/i18n';
import type { WorkspaceHandoff } from '../workspace/controller';
import { AdoptProofButton } from './AdoptProofButton';
import { DraftUndoChip } from './DraftReview';
import { useWorkspaceController, useWorkspaceView } from './draft-model';
import { useProofData } from './proof-intent';
import { adjacentProof, proofOriginal, type FixedImage, type OpenProof } from './proof-model';
import type { ProofBrowser } from './ProofStrip';

/** Always visible, including after leaving the preview or choosing a different B. */
export function HandoffStatus({ browser, currentId }: { browser: ProofBrowser; currentId?: string }) {
  const { t } = useUiText();
  const controller = useWorkspaceController();
  const shared = useWorkspaceView(controller)?.handoff;
  if (!shared || !controller) return null;
  const item = browser.shelf.rows.get(shared.historyId)?.item;
  const label = currentId === shared.historyId ? 'cv.proof.handed'
    : browser.state.kind === 'pair' && browser.state.a.id === shared.historyId ? 'cv.proof.sharedA' : 'cv.proof.sharedOther';
  return <div className="cv-handoff" data-testid="proof-shared" title={t('cv.proof.handoffTip', { id: shared.historyId, version: shared.historyRevision })}>
    {item?.revision === shared.historyRevision && item.preview?.assetId === shared.assetId
      ? <span className="cv-handoff-thumb"><Thumb api={browser.api} item={item} /></span> : <Icon name="agent" size={14} />}
    {t(label)} ·
    <button className="cv-hact" type="button" title={t('cv.proof.clearTip')} data-testid="proof-clear" onClick={() => controller.setHandoff(null)}>{t('cv.proof.clear')}</button>
  </div>;
}

/** A current canvas result is not a library reference. Resolve its registered original only on an explicit click. */
export function CurrentHandoff({ historyId }: { historyId: string }) {
  const { api } = useProofData();
  const { t } = useUiText();
  const controller = useWorkspaceController();
  const shared = useWorkspaceView(controller)?.handoff;
  const [busy, setBusy] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (shared?.historyId === historyId) return null;
  const share = async () => {
    if (!controller) return;
    setBusy(true);
    const prior = controller.getView().handoff;
    const detail = await readAssetQuery<AssetDetail>(assetQueryKey(api, 'detail', 'history', historyId, undefined),
      () => api.assetLibrary({ action: 'ui-read', kind: 'history', id: historyId }), true).catch(() => null);
    setBusy(false);
    if (!button.current || controller.getView().handoff !== prior) return;
    const target = detail && proofOriginal(detail, historyId)?.handoff;
    if (target) controller.setHandoff(target);
    else showToast({ message: t('cv.proof.original'), tone: 'warn' });
  };
  return <Button ref={button} size="sm" icon="agent" busy={busy} disabled={!controller} data-testid="current-handoff" onClick={share}>{t('cv.proof.handoff')}</Button>;
}

function ShareProof({ target }: { target: WorkspaceHandoff | null }) {
  const { t } = useUiText();
  const controller = useWorkspaceController();
  const shared = useWorkspaceView(controller)?.handoff;
  const same = shared && target && shared.historyId === target.historyId && shared.historyRevision === target.historyRevision && shared.assetId === target.assetId;
  return <Button size="sm" icon={same ? 'check' : 'agent'} disabled={!controller || !target || !!same} data-testid="proof-handoff"
    onClick={() => controller!.setHandoff(target)}>{t(same ? 'cv.proof.handed' : 'cv.proof.handoff')}</Button>;
}

type PreviewProps = { browser: ProofBrowser; proof: OpenProof };

/** Replaces the underlying image's actions, which would otherwise apply to an invisible image. */
export function ProofHeader({ browser, proof }: PreviewProps) {
  const { t, lang } = useUiText();
  const { shelf, move, close, togglePair } = browser;
  const { bId } = proof;
  const row = shelf.rows.get(bId);
  const index = shelf.order.indexOf(bId);
  const pair = proof.kind === 'pair';
  const canMove = !!adjacentProof(shelf.order, bId, 1, pair ? proof.a.id : undefined);
  const source = row && (row.agent ? row.client || t('cv.proof.agent') : t('c.manual'));
  return <>
    <div className="cv-proof-title"><b>{t(pair ? 'cv.proof.pair' : 'cv.proof.single')}</b>
      {row && <span className="ui-muted" title={row.item?.name}>{source} · {formatWhen(row.createdAt, lang)}</span>}
    </div>
    <DraftUndoChip />
    <HandoffStatus browser={browser} currentId={bId} />
    {(pair || (proof.anchor && proof.anchor.id !== bId)) && <Button size="sm" icon="compare" onClick={togglePair} data-testid="proof-compare">
      {t(pair ? 'cv.proof.solo' : proof.anchor?.fromProof ? 'cv.proof.resume' : 'cv.proof.compare')}
    </Button>}
    <div className="cv-proof-nav">
      <IconButton icon="left" disabled={!canMove} label={t('cv.proof.prev')} onClick={() => move(-1)} />
      {index >= 0 && <span className="ui-num">{index + 1} / {shelf.order.length}</span>}
      <IconButton icon="right" disabled={!canMove} label={t('cv.proof.next')} onClick={() => move(1)} />
    </div>
    <IconButton icon="x" label={t('cv.proof.close')} onClick={close} data-testid="proof-close" />
  </>;
}

/** A window-level listener must stand down for controls that own these keys, including canvas popovers. */
export function proofShortcut(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Escape'].includes(event.key) || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="slider"],[role="separator"]')) return null;
  if (document.querySelector(`${SHORTCUT_BLOCKERS}, :popover-open, .cv-pop, .cv-sheet, [data-mask-drawing="true"]`)) return null;
  return event.key;
}

function ImageLabel({ side, image }: { side: 'A' | 'B'; image: FixedImage }) {
  // Keep the file counter at the end visible when the two names have the same long prefix.
  const split = Math.max(0, image.name.length - 12);
  return <div className="cv-proof-label"><b>{side}</b>
    <span className="cv-proof-name" title={image.name}><span>{image.name.slice(0, split)}</span>{image.name.slice(split)}</span>
    <small className="ui-num">{image.width} × {image.height}</small>
  </div>;
}

export function ProofViewport({ browser, proof }: PreviewProps) {
  const { t } = useUiText();
  const { api, active, close, move, pin } = browser;
  const { bId } = proof;
  const detail = useItemDetail(api, { kind: 'history', id: bId }, active);
  const original = detail.isSuccess && proofOriginal(detail.data, bId);
  const [decoded, setDecoded] = useState<{ url: string; ok: boolean } | null>(null);
  const image = original && original.image;
  const loaded = image && decoded?.url === image.fileUrl;
  const ready = loaded && decoded.ok;
  const failed = detail.isError || (detail.isSuccess && !image) || (loaded && !decoded.ok);
  const a = proof.kind === 'pair' ? proof.a : null;
  useEffect(() => {
    if (!active) return;
    const key = (event: KeyboardEvent) => {
      const shortcut = proofShortcut(event);
      if (!shortcut) return;
      event.preventDefault();
      if (shortcut === 'Escape') close();
      else move(shortcut === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [active, close, move]);

  return <div className="cv-proof-viewport" data-testid="proof-viewport" data-view={proof.kind}>
    <div className="cv-proof-panes">
      {a && <div className="cv-proof-pane">
        <ImageLabel side="A" image={a} />
        <div className="cv-proof-frame" data-side="A" data-history-id={a.id}><img draggable={false} src={a.fileUrl} alt={`A · ${a.name}`} /></div>
      </div>}
      <div className="cv-proof-pane">
        {image && <ImageLabel side="B" image={image} />}
        <div className="cv-proof-frame" data-side="B" data-history-id={bId}>
          {failed ? <div className="cv-proof-error" role="alert">{t('cv.proof.original')}<Button size="sm" onClick={() => { setDecoded(null); void detail.refetch(); }}>{t('c.retry')}</Button></div>
            : image ? <img key={image.fileUrl} draggable={false} src={image.fileUrl} alt={`B · ${image.name}`}
              onLoad={() => setDecoded({ url: image.fileUrl, ok: true })} onError={() => setDecoded({ url: image.fileUrl, ok: false })} />
              : <Spinner size={24} />}
        </div>
      </div>
    </div>
    <div className="cv-proof-foot">
      {original && <div className="cv-proof-recipe">
        <b>{t('cv.proof.recipe')}</b><span className="ui-num">{original.history.model}{original.history.actualSeed != null && ` · Seed ${original.history.actualSeed}`}</span>
        <span className="cv-proof-prompt" title={original.history.params?.positivePrompt}><PromptReadout raw={original.history.params?.positivePrompt ?? ''} /></span>
      </div>}
      {original && ready && <div className="cv-proof-actions">
        <small className="ui-muted">{t('cv.proof.kept')}</small>
        {proof.kind === 'single' && proof.anchor?.id === bId && proof.anchor.fromProof
          ? <span className="ui-muted">{t('cv.proof.pinned')}</span>
          : <Button size="sm" icon="compare" onClick={() => pin(original.image)} data-testid="proof-pin">{t('cv.proof.pin')}</Button>}
        <ShareProof target={original.handoff} />
        <AdoptProofButton item={original.history} />
      </div>}
    </div>
  </div>;
}
