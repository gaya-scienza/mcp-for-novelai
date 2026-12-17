import { useEffect, useRef, useState } from 'react';
import { assetQueryKey, readAssetQuery } from '../asset-library/query';
import type { AssetDetail } from '../asset-library/types';
import { useItemDetail } from '../library/data';
import { Thumb } from '../library/Thumb';
import { SHORTCUT_BLOCKERS } from '../library/model';
import { Button, Icon, IconButton, Spinner, showToast } from '../ui';
import { PromptReadout } from '../ui/PromptReadout';
import { formatDay, formatTime, useUiText } from '../ui/i18n';
import type { WorkspaceHandoff } from '../workspace/controller';
import { AdoptProofButton } from './AdoptProofButton';
import { DraftUndoChip } from './DraftReview';
import { modelName } from '../library/present';
import type { HistoryItem } from '../types';
import { ImageView, type ViewableImage } from './ImageView';
import { Popover } from './controls';
import { useWorkspaceController, useWorkspaceView } from './draft-model';
import { useProofData } from './proof-intent';
import { proofOriginal, type FixedImage, type OpenProof } from './proof-model';
import { folio, type ProofBrowser } from './ProofStrip';

/** Always visible, including after leaving the preview or choosing a different B. */
export function HandoffStatus({ browser }: { browser: ProofBrowser }) {
  const { t } = useUiText();
  const controller = useWorkspaceController();
  const shared = useWorkspaceView(controller)?.handoff;
  if (!shared || !controller) return null;
  const { shelf, state } = browser;
  const id = shared.historyId;
  const item = shelf.rows.get(id)?.item;
  const image = state.kind !== 'idle' && state.bId === id ? 'B' : state.kind === 'pair' && state.a.id === id ? 'A'
    : folio(shelf.order.indexOf(id)) || id.slice(-6);
  return <div className="cv-handoff" data-testid="proof-shared" data-history-id={id} title={t('cv.proof.handoffTip', { id, version: shared.historyRevision })}>
    {item?.revision === shared.historyRevision && item.preview?.assetId === shared.assetId
      ? <span className="cv-handoff-thumb"><Thumb api={browser.api} item={item} /></span> : <Icon name="agent" size={14} />}
    {t('cv.proof.shared', { image })} ·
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
  return <Button ref={button} size="sm" variant="ghost" icon="agent" busy={busy} disabled={!controller} data-testid="current-handoff" onClick={share}>{t('cv.proof.handoff')}</Button>;
}

function ShareProof({ target }: { target: WorkspaceHandoff | null }) {
  const { t } = useUiText();
  const controller = useWorkspaceController();
  const shared = useWorkspaceView(controller)?.handoff;
  const same = shared && target && shared.historyId === target.historyId && shared.historyRevision === target.historyRevision && shared.assetId === target.assetId;
  if (same) return null;
  return <Button size="sm" variant="ghost" icon="agent" disabled={!controller || !target} data-testid="proof-handoff"
    onClick={() => controller!.setHandoff(target)}>{t('cv.proof.handoff')}</Button>;
}

const titleOf = (name: string) => name.replace(/\.(png|jpe?g|webp)$/i, '');

export function PlateTitle({ browser, image, current }: { browser: ProofBrowser; image: FixedImage; current?: boolean }) {
  const { t } = useUiText();
  const index = image.id ? browser.shelf.order.indexOf(image.id) : -1;
  const title = titleOf((image.id && browser.shelf.rows.get(image.id)?.item?.name) || image.name) || t('cv.src');
  return <>{index >= 0 && <span className="ui-num">{folio(index)}</span>}
    <b title={title} data-testid={current ? 'cv-current-name' : 'proof-name'}>{title}</b></>;
}

export function PlateInfo({ browser, image, history }: { browser: ProofBrowser; image: ViewableImage; history: HistoryItem | null }) {
  const { t, lang } = useUiText();
  const row = history && browser.shelf.rows.get(history.id);
  const time = row?.createdAt ?? history?.createdAt;
  const author = row?.agent || history?.generationOrigin ? row?.client || t('cv.proof.agent') : t('c.manual');
  return <>{time && <span>{author} · {formatDay(time, lang)} {formatTime(time)}</span>}
    <span className="ui-num">{image.width} × {image.height}</span></>;
}

/** A window-level listener must stand down for controls that own these keys, including canvas popovers. */
export function proofShortcut(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Escape', 'x'].includes(event.key) || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="slider"],[role="separator"]')) return null;
  if (document.querySelector(`${SHORTCUT_BLOCKERS}, :popover-open, .cv-pop, .cv-sheet, .cv-position, .cv-param-desk, [data-mask-drawing="true"]`)) return null;
  return event.key;
}

function Recipe({ history }: { history: HistoryItem }) {
  const { t } = useUiText();
  return <div className="cv-proof-recipe">
    <b>{t('cv.proof.recipe')}</b><span className="ui-num">{modelName(history.model)}{history.actualSeed != null && ` · Seed ${history.actualSeed}`}</span>
    <span className="cv-proof-prompt" title={history.params?.positivePrompt}><PromptReadout raw={history.params?.positivePrompt ?? ''} /></span>
  </div>;
}

export function ProofViewport({ browser, proof }: { browser: ProofBrowser; proof: OpenProof }) {
  const { t } = useUiText();
  const { api, active, close, move, pin, flip, togglePair } = browser;
  const { bId } = proof;
  const detail = useItemDetail(api, { kind: 'history', id: bId }, active);
  const original = detail.isSuccess ? proofOriginal(detail.data, bId) : null;
  const [decoded, setDecoded] = useState<{ url: string; ok: boolean } | null>(null);
  const image = original?.image;
  const loaded = image && decoded?.url === image.fileUrl;
  const ready = loaded && decoded.ok;
  const failed = detail.isError || (detail.isSuccess && !image) || (loaded && !decoded.ok);
  const decode = (ok: boolean) => setDecoded({ url: image!.fileUrl, ok });
  const a = proof.kind === 'pair' ? proof.a : null;
  const solo = proof.kind === 'pair' ? proof.solo : undefined;
  const candidate = solo !== 'A' && ready ? original : null;
  const [recipe, setRecipe] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!active) return;
    const key = (event: KeyboardEvent) => {
      const shortcut = proofShortcut(event);
      if (!shortcut || (shortcut === 'x' && !a)) return;
      event.preventDefault();
      if (shortcut === 'Escape') close();
      else if (shortcut === 'x') { if (!event.repeat) flip(); }
      else move(shortcut === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [active, close, move, a, flip]);

  const readonly = <span className="cv-readonly"><Icon name="eye" size={14} />{!a && 'B · '}{t('cv.proof.single')}</span>;
  const actions = <div className="cv-proof-actions">
    {a && <>
      {readonly}
      <Button size="sm" variant="ghost" onClick={flip} title={t('cv.proof.flip')} aria-label={t('cv.proof.flip')} data-testid="proof-flip">A ↔ B</Button>
      <Button size="sm" variant="ghost" icon="compare" onClick={togglePair} data-testid="proof-compare">{t(solo ? 'cv.proof.pair' : 'cv.proof.solo')}</Button>
    </>}
    {proof.kind === 'single' && candidate && (proof.anchor?.id === bId && proof.anchor.fromProof
      ? <span title={t('cv.proof.pinned')}><Icon name="lock" title={t('cv.proof.pinned')} /></span>
      : <Button size="sm" variant="ghost" icon="lock" onClick={() => pin(candidate.image)} data-testid="proof-pin">{t('cv.proof.pin')}</Button>)}
    {(a || !original || failed) && <HandoffStatus browser={browser} />}
    {candidate && <ShareProof target={candidate.handoff} />}
    <DraftUndoChip candidateId={candidate?.history.id}>
      {candidate && <AdoptProofButton item={candidate.history} />}
    </DraftUndoChip>
    <IconButton size="sm" icon="x" label={t('cv.proof.close')} onClick={close} data-testid="proof-close" />
  </div>;
  const waiting = failed ? <div className="cv-proof-error" role="alert">{t('cv.proof.original')}<Button size="sm" onClick={() => { setDecoded(null); void detail.refetch(); }}>{t('c.retry')}</Button></div> : <Spinner size={24} />;
  const ratio = (item: FixedImage) => item.width / item.height || 1;
  const pane = (side: 'A' | 'B', item?: FixedImage) => <div className="cv-proof-pane" data-page={side} style={{ ['--ratio' as string]: item ? ratio(item) : 1 }}>
    <div className="cv-proof-frame" data-side={side} data-history-id={item?.id ?? bId}>
      {item && !(side === 'B' && failed) ? <img key={item.fileUrl} draggable={false} src={item.fileUrl} alt={`${side} · ${item.name}`}
        onLoad={side === 'B' ? () => decode(true) : undefined} onError={side === 'B' ? () => decode(false) : undefined} /> : waiting}
    </div>
    <div className="cv-proof-label"><b>{side}</b>{item && <><span title={item.name}>{titleOf(item.name) || t('cv.src')}</span><small className="ui-num">{item.width} × {item.height}</small></>}</div>
  </div>;
  return <div className="cv-proof-viewport" data-testid="proof-viewport" data-view={proof.kind} data-solo={solo ?? undefined}>
    {a ? <>
      <div className="cv-proof-panes" style={{ ['--sum' as string]: ratio(a) + (image ? ratio(image) : 1) }}>
        {solo !== 'B' && pane('A', a)}{solo !== 'A' && pane('B', image)}
      </div>
      <div className="cv-proof-foot">{!solo && original && <Recipe history={original.history} />}{actions}</div>
    </> : original && !failed && proof.kind === 'single' ?
      <ImageView key={bId} image={original.image} alt={original.image.name} onDecode={decode}
        title={<PlateTitle browser={browser} image={original.image} />}
        meta={<><PlateInfo browser={browser} image={original.image} history={original.history} /><HandoffStatus browser={browser} />{readonly}</>}
        tools={<>
          {proof.anchor && proof.anchor.id !== bId && <IconButton icon="compare" onClick={togglePair} label={t(proof.anchor.fromProof ? 'cv.proof.resume' : 'cv.proof.compare')} data-testid="proof-compare" />}
          <IconButton ref={more} icon="more" label={t('cv.proof.recipe')} aria-expanded={recipe} onClick={() => setRecipe(!recipe)} />
          <Popover open={recipe} anchor={more} onClose={() => setRecipe(false)} label={t('cv.proof.recipe')} placement="bottom-end"><Recipe history={original.history} /></Popover>
        </>}>{actions}</ImageView>
      : <><div className="cv-proof-wait">{waiting}</div>{actions}</>}
  </div>;
}
