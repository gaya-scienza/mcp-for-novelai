import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { AssetItem } from '../asset-library/types';
import { invalidateAssetQueries } from '../asset-library/query';
import { Button, Dialog, Field, Icon, IconButton, TextArea, TextInput, showToast } from '../ui';
import { useUiText, type UiText } from '../ui/i18n';
import type { LibraryApi } from './api';
import { ensureReferenceGroup, useReferenceGroups } from './data';
import { libraryErrorText } from './errors';
import { checkImageFile, fileBase64, IMAGE_BATCH_LIMIT } from './image-meta';
import { DEFAULT_REFERENCE_PARAMS, referenceParamsPatch, type ReferenceParams } from './reference-params';
import { ReferenceParamsFields } from './ReferenceParamsFields';
import { Thumb } from './Thumb';

/**
 * 添加参考图 / 存为参考图: one dialog for every way a 参考图 is made: image files (dropped or chosen), a history image,
 * or one recorded input of a history image (its inputSnapshot). Each gets a name; the group, the reference values
 * and the notes are shared. The host copies the image; nothing else changes.
 */
export type ReferenceSource =
  | { kind: 'files'; files: File[] }
  | { kind: 'history'; item: AssetItem; assetId: string }
  | { kind: 'history_input'; history: Pick<AssetItem, 'id' | 'revision'>; slot: 'source' | 'reference'; index?: number; sha256: string; previewUrl?: string; name?: string };

/** The image argument of asset_library create (kind reference_preset) of one source; files are read here. */
export async function referenceImageArg(source: ReferenceSource, file?: File): Promise<Record<string, unknown>> {
  if (source.kind === 'files') return { kind: 'inline', data: await fileBase64(file!), originalName: file!.name };
  if (source.kind === 'history') return { kind: 'history', id: source.item.id, revision: source.item.revision, assetId: source.assetId };
  return { kind: 'history_input', id: source.history.id, revision: source.history.revision, slot: source.slot, ...(source.index !== undefined ? { index: source.index } : {}), sha256: source.sha256 };
}

/** Creates the 参考图 of one image: the host's create (its group made first when it is new). */
export async function createReference(api: LibraryApi, image: Record<string, unknown>, fields: { name: string; group: string; params: ReferenceParams; notes: string }): Promise<AssetItem> {
  const patch = { name: fields.name.trim(), group: fields.group.trim(), ...referenceParamsPatch(fields.params), ...(fields.notes.trim() ? { notes: fields.notes.trim() } : {}) };
  const result = await api.assetLibrary({ action: 'create', kind: 'reference_preset', image, patch }) as { item: AssetItem };
  return result.item;
}

/** The files a 参考图 can be made of, and the messages of those refused (type, size, too many at once). */
export function acceptReferenceFiles(files: readonly File[], t: UiText) {
  const accepted: File[] = [], refused: string[] = [];
  for (const file of files) {
    const check = checkImageFile(file);
    if (check.ok) accepted.push(file); else refused.push(check.reason === 'size' ? t('rf.tooLarge', { name: file.name }) : t('rf.badType', { name: file.name }));
  }
  if (accepted.length > IMAGE_BATCH_LIMIT) { refused.push(t('rf.tooMany', { n: IMAGE_BATCH_LIMIT })); accepted.length = IMAGE_BATCH_LIMIT; }
  return { accepted, refused };
}

const baseName = (name: string) => name.replace(/\.[a-z0-9]+$/i, '');

export interface AddReferenceDialogProps {
  api: LibraryApi;
  source: ReferenceSource;
  /** The group it starts in (the 参考图 view's group filter). */
  initialGroup?: string;
  initialParams?: ReferenceParams;
  onClose(): void;
  onSaved?(items: AssetItem[]): void;
}

export function AddReferenceDialog({ api, source, initialGroup = '', initialParams = DEFAULT_REFERENCE_PARAMS, onClose, onSaved }: AddReferenceDialogProps) {
  const { t, lang } = useUiText();
  const groups = useReferenceGroups(api);
  const [files, setFiles] = useState<File[]>(() => source.kind === 'files' ? source.files : []);
  const [names, setNames] = useState<string[]>(() => source.kind === 'files' ? source.files.map(file => baseName(file.name)) : [source.kind === 'history' ? (source.item.name && source.item.name !== source.item.id ? source.item.name : '') : baseName(source.name ?? '')]);
  const [group, setGroup] = useState(initialGroup);
  const [params, setParams] = useState<ReferenceParams>(initialParams);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(0);
  const first = useRef<HTMLInputElement | null>(null);
  const listId = `rf-groups-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const urls = useMemo(() => files.map(file => typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : ''), [files]);
  useEffect(() => () => { for (const url of urls) if (url) URL.revokeObjectURL?.(url); }, [urls]);
  const count = source.kind === 'files' ? files.length : 1;
  const save = async () => {
    if (names.some(name => !name.trim())) { setError(t('rf.nameRequired')); return; }
    setBusy(true); setError('');
    const created: AssetItem[] = [];
    let index = saved;
    try {
      const target = await ensureReferenceGroup(api, group, groups);
      // One by one, so a refusal names the image it stopped at; those before it stay saved (and are not sent again).
      for (; index < count; index++) {
        created.push(await createReference(api, await referenceImageArg(source, files[index]), { name: names[index], group: target, params, notes }));
        setSaved(index + 1);
      }
      await invalidateAssetQueries();
      showToast({ message: t('rf.saved', { n: created.length }), tone: 'ok' });
      onSaved?.(created); onClose();
    } catch (failure) {
      if (created.length) void invalidateAssetQueries();
      setError(`${count > 1 ? `${names[index] ?? ''} · ` : ''}${libraryErrorText(failure, t, lang)}`);
      setBusy(false);
    }
  };
  const title = source.kind === 'files' ? t('rf.addTitle') : t('rf.saveTitle');
  return <Dialog open onClose={onClose} busy={busy} icon="image" width={720} title={title} description={source.kind === 'files' ? t('rf.addDesc', { n: count }) : t('rf.saveDesc')} initialFocusRef={first}
    footer={<><Button onClick={onClose} disabled={busy}>{t('c.cancel')}</Button><Button variant="primary" busy={busy} disabled={count === 0} onClick={() => void save()} data-testid="rf-save">{count > 1 ? t('rf.saveN', { n: count - saved }) : t('c.save')}</Button></>}>
    <div className="lib-rfadd" data-testid="reference-add">
      <div className="lib-rfadd-imgs">
        {source.kind === 'files' && files.map((file, index) => <div key={`${file.name}-${index}`} className="lib-rfadd-img">
          {urls[index] ? <img src={urls[index]} alt={file.name} /> : <Icon name="image" size={22} />}
          {index < saved && <span className="lib-rfadd-done"><Icon name="check" size={14} /></span>}
        </div>)}
        {source.kind === 'history' && <div className="lib-rfadd-img is-one"><Thumb api={api} item={source.item} alt="" /></div>}
        {source.kind === 'history_input' && <div className="lib-rfadd-img is-one">{source.previewUrl ? <img src={source.previewUrl} alt="" /> : <Icon name="image" size={22} />}</div>}
      </div>
      <div className="lib-rfadd-fields">
        {count === 1 ? <Field label={t('rf.name')}><TextInput ref={first} value={names[0]} onChange={event => setNames([event.target.value])} data-testid="rf-name" /></Field>
          : <Field label={t('rf.names')}><div className="lib-rfadd-names">{names.map((name, index) => <div key={index} className="lib-rfadd-name">
            <TextInput ref={index === 0 ? first : undefined} value={name} disabled={index < saved} aria-label={t('rf.nameOf', { n: index + 1 })} onChange={event => setNames(current => current.map((value, at) => at === index ? event.target.value : value))} />
            {index >= saved && <IconButton size="sm" icon="x" label={t('rf.leaveOut', { name: name || files[index].name })} disabled={busy} onClick={() => { setNames(current => current.filter((_, at) => at !== index)); setFiles(current => current.filter((_, at) => at !== index)); }} />}
          </div>)}</div></Field>}
        <Field label={t('rf.group')}><TextInput list={listId} value={group} placeholder={t('rf.group.none')} onChange={event => setGroup(event.target.value)} data-testid="rf-group" /></Field>
        <datalist id={listId}>{groups.map(value => <option key={value} value={value} />)}</datalist>
        <ReferenceParamsFields value={params} onChange={setParams} testId="rf-params" />
        <Field label={t('rf.notes')}><TextArea rows={2} value={notes} onChange={event => setNotes(event.target.value)} data-testid="rf-notes" /></Field>
        {error && <p className="lib-error" role="alert"><Icon name="alert" size={14} />{error}</p>}
      </div>
    </div>
  </Dialog>;
}
