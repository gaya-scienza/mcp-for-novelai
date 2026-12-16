import { useId, useRef, useState } from 'react';
import type { AssetItem } from '../asset-library/types';
import { invalidateAssetQueries } from '../asset-library/query';
import { hostErrorText } from '../host-errors';
import { Button, Dialog, Field, TextInput, showToast } from '../ui';
import { useUiText } from '../ui/i18n';
import type { LibraryApi } from '../library/api';
import { createReference } from '../library/AddReference';
import { ensureReferenceGroup, useReferenceGroups } from '../library/data';
import type { ReferenceParams } from '../library/reference-params';
import { ReferenceParamsFields } from '../library/ReferenceParamsFields';
import { imageMime } from '../workspace/state';
import './dialogs.css';

/** One reference of the canvas to save as a 参考图: its image and the values it has on the canvas. */
export interface QuickPresetSource { previewUrl: string; base64: string; params: ReferenceParams; name?: string }

const api = () => window.naiDesktop as unknown as LibraryApi;

/**
 * 参考图 › 存为参考图: a name, a group (an existing one offered, or a new one typed) and the reference values (V5:
 * the four Precise kinds with the same-outfit switch, strength 0–5) for one reference of the canvas; the library keeps
 * its image. onSaved gets the new 参考图 (the canvas then names it as the reference's origin).
 */
export function ReferencePresetQuickSaveDialog({ source, onClose, onSaved }: { source: QuickPresetSource; onClose: () => void; onSaved?: (item: AssetItem) => void }) {
  const { t, language } = useUiText();
  const groups = useReferenceGroups(api());
  const [name, setName] = useState(source.name ?? '');
  const [group, setGroup] = useState('');
  const [params, setParams] = useState<ReferenceParams>(source.params);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement | null>(null);
  const listId = `rq-groups-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const save = async () => {
    if (!name.trim()) { showToast({ message: t('rp.chooseRequired'), tone: 'warn' }); return; }
    setBusy(true);
    try {
      const target = await ensureReferenceGroup(api(), group, groups);
      const item = await createReference(api(), { kind: 'inline', data: source.base64, originalName: `${name.trim()}.${imageMime(source.base64) === 'image/jpeg' ? 'jpg' : imageMime(source.base64).split('/')[1]}` }, { name, group: target, params, notes: '' });
      await invalidateAssetQueries();
      showToast({ message: t('rp.saved'), tone: 'ok' });
      onSaved?.(item); onClose();
    } catch (error) { showToast({ message: hostErrorText(error, language), tone: 'danger' }); setBusy(false); }
  };
  return <Dialog open onClose={onClose} busy={busy} icon="star" width={600} title={t('rp.quickSave')} initialFocusRef={first}
    footer={<><Button onClick={onClose} disabled={busy}>{t('rp.cancel')}</Button><Button variant="primary" busy={busy} onClick={() => void save()} data-testid="rq-save">{t('rp.save')}</Button></>}>
    <form className="rq-body" data-testid="reference-quick-save" onSubmit={event => { event.preventDefault(); void save(); }}>
      <img className="rq-thumb" src={source.previewUrl} alt="" />
      <div className="rq-fields">
        <Field label={t('rp.name')}><TextInput ref={first} value={name} onChange={event => setName(event.target.value)} data-testid="rq-name" /></Field>
        <Field label={t('rp.group')}><TextInput list={listId} value={group} placeholder={t('rf.group.none')} onChange={event => setGroup(event.target.value)} data-testid="rq-group" /></Field>
        <datalist id={listId}>{groups.map(item => <option key={item} value={item} />)}</datalist>
        <ReferenceParamsFields value={params} onChange={setParams} kindLocked testId="rq-params" />
      </div>
    </form>
  </Dialog>;
}
