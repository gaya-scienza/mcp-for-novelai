import { useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import clsx from 'clsx';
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
import { machineName, proofOriginal, type FixedImage, type OpenProof } from './proof-model';
import { draftRecipe, historyRecipe, type RecipeSide } from './proof-recipe';
import { ProofRecipe } from './ProofRecipe';
import { useActiveProofCandidate } from './ProofCherryPick';
import { FIT, pixelScale, useZoomSurface, type ZoomView } from './zoom';
import { useAppStore } from '../store';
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
  const image = state.kind === 'pair' && state.bId === id ? 'B' : state.kind === 'pair' && state.a.id === id ? 'A'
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
const fileBase = (path?: string) => path ? titleOf(path.split(/[\\/]/).pop() ?? '') : '';

/** Who made it and when, and whether its name is only the output template's. */
function usePlate(browser: ProofBrowser, id: string | undefined, name: string, history?: HistoryItem | null) {
  const { t, lang } = useUiText();
  const row = id ? browser.shelf.rows.get(id) : undefined;
  const title = titleOf(row?.item?.name || name || fileBase(history?.filePath));
  const time = row?.createdAt || history?.createdAt || '';
  const author = row?.agent || (!row && history?.generationOrigin) ? row?.client || t('cv.proof.agent') : t('c.manual');
  const when = time ? `${formatDay(time, lang)} ${formatTime(time)}` : '';
  const machine = !!(row || history) && !!machineName(title);
  return { title, author, when, machine };
}

/** 「来源 · 时间」 over a template name; the machine name itself moves to the second line. */
export function PlateTitle({ browser, image, current, history }: { browser: ProofBrowser; image: FixedImage; current?: boolean; history?: HistoryItem | null }) {
  const { t } = useUiText();
  const canvas = useAppStore(state => current ? state.currentImage : null);
  const plate = usePlate(browser, image.id, image.name, history ?? (canvas && canvas.id === image.id ? canvas : null));
  const index = image.id ? browser.shelf.order.indexOf(image.id) : -1;
  const title = plate.machine ? [plate.author, plate.when].filter(Boolean).join(' · ') : plate.title || t('cv.src');
  return <>{index >= 0 && <span className="ui-num">{folio(index)}</span>}
    <b title={plate.machine ? plate.title : title} data-testid={current ? 'cv-current-name' : 'proof-name'}>{title}</b></>;
}

export function PlateInfo({ browser, image, history, showSize = true }: { browser: ProofBrowser; image: ViewableImage; history: HistoryItem | null; showSize?: boolean }) {
  const plate = usePlate(browser, history?.id, '', history);
  return <>{plate.machine ? <span className="cv-plate-file" title={plate.title} data-testid="cv-plate-file">{plate.title}</span>
    : plate.when && <span>{plate.author} · {plate.when}</span>}
    {showSize && <span className="ui-num">{image.width} × {image.height}</span>}</>;
}

/** A window-level listener must stand down for controls that own these keys, including canvas popovers. The parameter
 * desk is a side panel: it owns Escape and X, and arrows only while focus is inside it. */
export function proofShortcut(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Escape', 'x'].includes(event.key) || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="slider"],[role="separator"],[data-block-chip]')) return null;
  if (document.querySelector(`${SHORTCUT_BLOCKERS}, :popover-open, .cv-pop, .cv-sheet, .cv-position, [data-mask-drawing="true"]`)) return null;
  const arrow = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
  if ((!arrow || target?.closest('.cv-param-desk')) && document.querySelector('.cv-param-desk')) return null;
  return event.key;
}

function Recipe({ history }: { history: HistoryItem }) {
  const { t } = useUiText();
  return <div className="cv-proof-recipe">
    <b>{t('cv.proof.recipe')}</b><span className="ui-num">{modelName(history.model)}{history.actualSeed != null && ` · Seed ${history.actualSeed}`}</span>
    <span className="cv-proof-prompt" title={history.params?.positivePrompt}><PromptReadout raw={history.params?.positivePrompt ?? ''} /></span>
  </div>;
}

function useManuscript(): RecipeSide {
  const params = useAppStore(state => state.params);
  const characters = useAppStore(state => state.charCaptions);
  return useMemo(() => draftRecipe(params, characters), [params, characters]);
}

const ratio = (item: { width: number; height: number } | undefined) => item && item.width > 0 && item.height > 0 ? item.width / item.height : 0;

/** One leaf of the spread. Both leaves share one view; each clamps it to its own print. */
function Leaf({ browser, side, item, id, aspect, view, onView, ready, waiting, onDecode }: {
  browser: ProofBrowser; side: 'A' | 'B'; item?: FixedImage; id: string; aspect: number; view: ZoomView; onView: Dispatch<SetStateAction<ZoomView>>;
  ready: boolean; waiting: ReactNode; onDecode?(ok: boolean): void;
}) {
  const { t } = useUiText();
  const plate = usePlate(browser, id || item?.id, item?.name ?? '');
  const shownTitle = plate.machine ? [plate.author, plate.when].filter(Boolean).join(' · ') : plate.title || t('cv.src');
  const natural = { width: item?.width || aspect, height: item?.height || 1 };
  const zoom = useZoomSurface({ ratio: aspect, natural, view, onView });
  return <div className="cv-proof-pane" data-page={side} style={{ ['--ratio' as string]: aspect }}>
    <div ref={zoom.shellRef} className={clsx('cv-proof-frame', zoom.grab && 'is-zoomed', zoom.panning && 'is-panning')} data-side={side} data-history-id={id} {...zoom.shellProps}>
      <div className="cv-zoom-frame cv-proof-leaf" style={zoom.frameStyle}>
        {item && <img key={item.fileUrl} className={clsx('cv-zoom-img', !ready && 'is-decoding')} draggable={false} src={item.fileUrl} alt={`${side} · ${item.name}`}
          onLoad={onDecode && (() => onDecode(true))} onError={onDecode && (() => onDecode(false))} />}
      </div>
      {!ready && <div className="cv-proof-leaf-wait">{waiting}</div>}
    </div>
    <div className="cv-proof-label"><b>{side}</b>{item && <><span title={plate.title || item.name}>{shownTitle}</span>
      {side === 'A' && zoom.zoomed && <small className="ui-num">{t('cv.img.zoom', { n: Math.round(pixelScale(zoom.view.zoom, zoom.box, natural) * 100) })}</small>}
      <small className="ui-num">{item.width} × {item.height}</small></>}</div>
  </div>;
}

export function ProofViewport({ browser, proof }: { browser: ProofBrowser; proof: OpenProof }) {
  const { t } = useUiText();
  const { api, active, close, move, pin, flip, togglePair } = browser;
  const { bId } = proof;
  const detail = useItemDetail(api, { kind: 'history', id: bId }, active);
  const original = useMemo(() => detail.isSuccess ? proofOriginal(detail.data, bId) : null, [detail.isSuccess, detail.data, bId]);
  const [decoded, setDecoded] = useState<{ url: string; ok: boolean } | null>(null);
  const image = original?.image;
  const loaded = image && decoded?.url === image.fileUrl;
  const ready = !!loaded && decoded.ok;
  const failed = detail.isError || (detail.isSuccess && !image) || (loaded && !decoded.ok);
  const decode = (ok: boolean) => setDecoded({ url: image!.fileUrl, ok });
  const a = proof.kind === 'pair' ? proof.a : null;
  const solo = proof.kind === 'pair' ? proof.solo : undefined;
  const candidate = solo !== 'A' && ready ? original : null;
  const [recipe, setRecipe] = useState(false);
  const [view, setView] = useState<ZoomView>(FIT);
  const more = useRef<HTMLButtonElement>(null);
  const index = browser.shelf?.order.indexOf(bId) ?? -1;
  const preview = t('cv.proof.preview', { n: folio(index) }).trim();
  // A's recipe when A is a saved image; otherwise (a source, or a single preview) the manuscript on the canvas.
  const aDetail = useItemDetail(api, a?.id ? { kind: 'history', id: a.id } : null, active && !!a?.id);
  const aHistory = useMemo(() => a?.id && aDetail.isSuccess ? proofOriginal(aDetail.data, a.id)?.history : null, [a?.id, aDetail.isSuccess, aDetail.data]);
  const manuscript = useManuscript();
  const aRecipe = useMemo(() => aHistory ? historyRecipe(aHistory) : null, [aHistory]);
  const bRecipe = useMemo(() => original ? historyRecipe(original.history) : null, [original]);
  // While the next B is read, keep the last comparison (dimmed) rather than collapsing the foot under the spread.
  const lastB = useRef<{ id: string; recipe: RecipeSide | null } | null>(null);
  if (original) lastB.current = { id: bId, recipe: bRecipe };
  const stale = !original && !!lastB.current && lastB.current.id !== bId;
  const shownB = failed ? null : original ? bRecipe : lastB.current?.recipe ?? null;
  const [diffOpen, setDiffOpen] = useState(false);
  const before = a ? aRecipe ?? (a.id && aDetail.isPending ? null : manuscript) : manuscript;
  const names: [string, string] = a ? [aRecipe ? 'A' : t('cv.proof.manuscript'), 'B'] : [t('cv.proof.manuscript'), preview];
  // Reserve B's leaf from the strip's slot before its original is read, and keep the last known shape for a print with none.
  const reserved = useRef(1);
  const bAspect = ratio(image) || ratio(browser.shelf?.rows.get(bId)) || reserved.current;
  reserved.current = bAspect;
  const candidateTag = a ? 'B' : (folio(index) || 'B');
  useEffect(() => {
    if (!active || !original || failed) {
      useActiveProofCandidate.setState(null);
      return;
    }
    useActiveProofCandidate.setState({ id: bId, label: candidateTag, recipe: bRecipe });
    return () => { useActiveProofCandidate.setState(null); };
  }, [active, original, failed, bId, candidateTag, bRecipe]);
  useEffect(() => {
    if (!active) return;
    const key = (event: KeyboardEvent) => {
      const shortcut = proofShortcut(event);
      if (!shortcut || (shortcut === 'x' && !a)) return;
      event.preventDefault();
      if (shortcut === 'Escape') { if (diffOpen) setDiffOpen(false); else close(); }
      else if (shortcut === 'x') { if (!event.repeat) flip(); }
      else move(shortcut === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [active, close, move, a, flip, diffOpen]);

  const diff = (a || bRecipe) && <ProofRecipe before={before} after={shownB} names={names} open={diffOpen} onOpen={setDiffOpen} stale={stale} />;
  // B's own actions keep their place while B is read, or while A is shown alone: the same buttons, disabled.
  const reserve = !candidate && !failed && (!!a || !original);
  const actions = <div className="cv-proof-actions">
    {a && <>
      <span className="cv-readonly"><Icon name="eye" size={14} />{t('cv.proof.single')}</span>
      <Button size="sm" variant="ghost" onClick={flip} title={t('cv.proof.flip')} aria-label={t('cv.proof.flip')} data-testid="proof-flip">A ↔ B</Button>
      <Button size="sm" variant="ghost" icon="compare" onClick={togglePair} data-testid="proof-compare">{t(solo ? 'cv.proof.pair' : 'cv.proof.solo')}</Button>
    </>}
    {proof.kind === 'single' && candidate && (proof.anchor?.id === bId && proof.anchor.fromProof
      ? <span title={t('cv.proof.pinned')}><Icon name="lock" title={t('cv.proof.pinned')} /></span>
      : <Button size="sm" variant="ghost" icon="lock" onClick={() => pin(candidate.image)} data-testid="proof-pin">{t('cv.proof.pin')}</Button>)}
    {(a || !original || failed) && <HandoffStatus browser={browser} />}
    {candidate ? <ShareProof target={candidate.handoff} />
      : reserve && <Button size="sm" variant="ghost" icon="agent" disabled data-testid="proof-handoff-slot">{t('cv.proof.handoff')}</Button>}
    <DraftUndoChip candidateId={candidate?.history.id} preview={!a}>
      {candidate ? <AdoptProofButton item={candidate.history} preview={!a} />
        : reserve && <Button size="sm" variant="agent" disabled data-testid="proof-adopt-slot">{t(a ? 'cv.proof.adopt' : 'cv.proof.adoptPreview')}</Button>}
    </DraftUndoChip>
    {(a || !original || failed) && <IconButton size="sm" icon="x" label={t('cv.proof.close')} onClick={close} data-testid="proof-close" />}
  </div>;
  const waiting = failed ? <div className="cv-proof-error" role="alert">{t('cv.proof.original')}<Button size="sm" onClick={() => { setDecoded(null); void detail.refetch(); }}>{t('c.retry')}</Button></div> : <Spinner size={24} />;
  const aAspect = ratio(a ?? undefined) || 1;
  return <div className="cv-proof-viewport" data-testid="proof-viewport" data-view={proof.kind} data-solo={solo ?? undefined}>
    {a ? <>
      <div className="cv-proof-panes" style={{ ['--sum' as string]: aAspect + bAspect }}>
        {solo !== 'B' && <Leaf browser={browser} side="A" item={a} id={a.id ?? ''} aspect={aAspect} view={view} onView={setView} ready waiting={null} />}
        {solo !== 'A' && <Leaf browser={browser} side="B" item={failed ? undefined : image} id={bId} aspect={bAspect} view={view} onView={setView} ready={ready} waiting={waiting} onDecode={decode} />}
      </div>
      <div className="cv-proof-foot">{diff}{actions}</div>
    </> : original && !failed && proof.kind === 'single' ?
      <ImageView key={bId} image={original.image} alt={original.image.name} onDecode={decode}
        title={<PlateTitle browser={browser} image={original.image} history={original.history} />}
        meta={<><PlateInfo browser={browser} image={original.image} history={original.history} /><HandoffStatus browser={browser} />
          <span className="cv-readonly" data-testid="proof-preview"><Icon name="eye" size={14} />{preview} ·
            <button type="button" className="cv-hact" onClick={close} title={t('cv.proof.close')} data-testid="proof-close">{t('cv.proof.back')}</button></span></>}
        tools={<>
          {proof.anchor && proof.anchor.id !== bId && <IconButton icon="compare" onClick={togglePair} label={t(proof.anchor.fromProof ? 'cv.proof.resume' : 'cv.proof.compare')} data-testid="proof-compare" />}
          <IconButton ref={more} icon="more" label={t('cv.proof.recipe')} aria-expanded={recipe} onClick={() => setRecipe(!recipe)} />
          <Popover open={recipe} anchor={more} onClose={() => setRecipe(false)} label={t('cv.proof.recipe')} placement="bottom-end"><Recipe history={original.history} /></Popover>
        </>}>{diff}{actions}</ImageView>
      : <><div className="cv-proof-wait">{waiting}</div>{actions}</>}
  </div>;
}
