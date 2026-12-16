import { useState } from 'react';
import clsx from 'clsx';
import type { AssetItem } from '../asset-library/types';
import { useQuery } from '@tanstack/react-query';
import { assetQueryClient, assetQueryKey } from '../asset-library/query';
import { addInputReference, inputImageUrl, readInputImage, restoreInputSnapshot, snapshotPreciseType, stageInputSource, type InputImageData, type InputSlotName } from '../asset-library/reference-input';
import type { InputImageSlot, InputOrigin, InputReferenceSlot, InputSnapshot } from '../types';
import { Button, Icon, Spinner, Tag, showToast } from '../ui';
import { useUiText } from '../ui/i18n';
import { navigate } from '../shell/route';
import { hostErrorText } from '../host-errors';
import type { LibraryApi } from './api';
import { AddReferenceDialog, type ReferenceSource } from './AddReference';
import { scheduleThumbnail } from './thumb-loader';
import { DEFAULT_REFERENCE_PARAMS, type ReferenceParams } from './reference-params';
import { croppedSize, originLabel, referenceSlotLabel, sourceSlotLabel } from './input-labels';
export { hasInputSnapshot } from './input-labels';

/**
 * 本次参考与底图 of a history image (its inputSnapshot): every input it was made from — the source, the mask and each
 * reference — with its recorded thumbnail, what it was used as (mode and strength, reference type and strength), where
 * it came from, and the size it was sent at when the request cropped it. Each one can open the 参考图 or history image
 * it came from (a deleted one is said so; the recorded image still shows), go back on the canvas with the values it
 * was used with, or become a 参考图.
 */
function useInputThumb(api: LibraryApi, history: Pick<AssetItem, 'id' | 'revision'>, slot: InputSlotName, index?: number) {
  return useQuery<InputImageData, Error>({
    queryKey: assetQueryKey(api, 'input-image', history.id, history.revision, slot, index ?? null, 'thumbnail'),
    queryFn: ({ signal }) => scheduleThumbnail(() => readInputImage(api, history, slot, index, 'thumbnail'), signal),
  }, assetQueryClient);
}

/** Whether the item an origin names is still in the library (null while it is read; archived counts as there). */
function useOriginExists(api: LibraryApi, origin: InputOrigin) {
  const target = origin.kind === 'reference_preset' || origin.kind === 'history' ? origin : null;
  // A known-gone item is not read again on every mount (a host change still re-reads it: the drawer's detail key).
  const query = useQuery<unknown, Error>({ queryKey: assetQueryKey(api, 'detail', target?.kind, target?.id, undefined), queryFn: () => api.assetLibrary({ action: 'ui-read', kind: target!.kind, id: target!.id }), enabled: !!target, retryOnMount: false }, assetQueryClient);
  if (!target) return false;
  return query.isError ? false : query.isSuccess ? true : null;
}

type Slot = { name: InputSlotName; index?: number; slot: InputImageSlot; label: string; reference?: InputReferenceSlot };

export function InputSnapshotSection({ api, history, snapshot, onOpenItem }: { api: LibraryApi; history: AssetItem; snapshot: InputSnapshot; onOpenItem?(target: { kind: AssetItem['kind']; id: string }): void }) {
  const { t, language } = useUiText();
  const [busy, setBusy] = useState(false);
  const slots: Slot[] = [
    ...(snapshot.source ? [{ name: 'source' as const, slot: snapshot.source, label: sourceSlotLabel(t, snapshot.settings, snapshot.mode) }] : []),
    ...(snapshot.mask ? [{ name: 'mask' as const, slot: snapshot.mask, label: t('in.mask') }] : []),
    ...snapshot.references.map((reference, index) => ({ name: 'reference' as const, index, slot: reference, reference, label: referenceSlotLabel(t, reference) })),
  ];
  const restore = async () => {
    setBusy(true);
    try {
      const done = await restoreInputSnapshot(api, history, snapshot);
      navigate('canvas');
      showToast({ message: t('in.restored', { n: done.references }), tone: 'ok' });
    } catch (error) { showToast({ message: hostErrorText(error, language), tone: 'danger' }); }
    finally { setBusy(false); }
  };
  return <section className="lib-sect lib-input" data-testid="input-snapshot">
    <div className="lib-sect-h"><h3>{t('in.title')}</h3>
      <Button size="sm" variant="ghost" icon="canvas" busy={busy} onClick={() => void restore()} data-testid="input-restore">{t('in.restore')}</Button></div>
    {snapshot.replayIssues?.length ? <p className="lib-input-note ui-faint">{t('in.issues')}</p> : null}
    <ul className="lib-input-list">{slots.map(slot => <InputSlotRow key={`${slot.name}:${slot.index ?? ''}`} api={api} history={history} snapshot={snapshot} entry={slot} onOpenItem={onOpenItem} />)}</ul>
  </section>;
}

function InputSlotRow({ api, history, snapshot, entry, onOpenItem }: { api: LibraryApi; history: AssetItem; snapshot: InputSnapshot; entry: Slot; onOpenItem?(target: { kind: AssetItem['kind']; id: string }): void }) {
  const { t, language } = useUiText();
  const thumb = useInputThumb(api, history, entry.name, entry.index);
  const origin = entry.slot.origin;
  const exists = useOriginExists(api, origin);
  const [saving, setSaving] = useState<ReferenceSource | null>(null);
  const [busy, setBusy] = useState(false);
  const linked = origin.kind === 'reference_preset' || origin.kind === 'history';
  const gone = linked && exists === false;
  const cropped = croppedSize(entry.slot);
  const url = thumb.data ? inputImageUrl(thumb.data) : undefined;
  const toCanvas = async () => {
    setBusy(true);
    try {
      if (entry.reference && entry.index !== undefined) await addInputReference(api, history, entry.reference, entry.index);
      else await stageInputSource(api, history, snapshot);
      navigate('canvas');
      showToast({ message: entry.reference ? t('in.added') : t('in.staged'), tone: 'ok' });
    } catch (error) { showToast({ message: hostErrorText(error, language), tone: 'danger' }); }
    finally { setBusy(false); }
  };
  const defaults: ReferenceParams = entry.reference?.kind === 'vibe' ? { ...DEFAULT_REFERENCE_PARAMS, kind: 'vibe', strength: entry.reference.strength, infoExtracted: entry.reference.infoExtracted }
    : entry.reference ? { ...DEFAULT_REFERENCE_PARAMS, preciseType: snapshotPreciseType(entry.reference), strength: entry.reference.strength, fidelity: entry.reference.fidelity ?? 1 } : DEFAULT_REFERENCE_PARAMS;
  const savable = entry.name !== 'mask' && (origin.kind === 'file' || origin.kind === 'canvas' || gone);
  return <li className={clsx('lib-input-slot', gone && 'is-gone')} data-testid={`input-slot-${entry.name}${entry.index ?? ''}`}>
    <span className="lib-input-thumb">{url ? <img src={url} alt="" /> : thumb.isError ? <Icon name="alert" size={18} /> : <Spinner size={14} />}</span>
    <span className="lib-input-tx">
      <b>{entry.label}</b>
      <span className="ui-faint lib-input-origin">{originLabel(t, origin)}</span>
      {cropped && <span className="ui-faint ui-num">{t('in.cropped', { size: cropped, source: `${entry.slot.width}×${entry.slot.height}` })}</span>}
      {gone && <span><Tag tone="warn">{origin.kind === 'reference_preset' ? t('in.presetGone') : t('in.historyGone')}</Tag></span>}
    </span>
    {entry.name !== 'mask' && <span className="lib-input-acts">
      {linked && !gone && onOpenItem && <Button size="sm" variant="ghost" icon="external" disabled={exists === null} onClick={() => onOpenItem({ kind: origin.kind as AssetItem['kind'], id: (origin as { id: string }).id })} data-testid="input-open">{t('in.open')}</Button>}
      <Button size="sm" variant="ghost" icon="canvas" busy={busy} onClick={() => void toCanvas()} data-testid="input-canvas">{t('in.toCanvas')}</Button>
      {savable && <Button size="sm" variant="ghost" icon="star" onClick={() => setSaving({ kind: 'history_input', history, slot: entry.name as 'source' | 'reference', ...(entry.index !== undefined ? { index: entry.index } : {}), sha256: entry.slot.sha256, previewUrl: url, name: origin.kind === 'file' || origin.kind === 'reference_preset' ? origin.name : undefined })} data-testid="input-save">{t('in.save')}</Button>}
    </span>}
    {saving && <AddReferenceDialog api={api} source={saving} initialParams={defaults} onClose={() => setSaving(null)} />}
  </li>;
}
