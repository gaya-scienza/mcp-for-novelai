import { useRef, useState } from 'react';
import clsx from 'clsx';
import { hostMessageText } from '../host-errors/compose';
import type { ReferenceImportCommitResult, ReferenceImportDecision, ReferenceImportPreview } from '../types';
import { Button, Dialog, Disclosure, Icon, Seg, Tag, type SegOption } from '../ui';
import { useUiText } from '../ui/i18n';
import type { UiStringKey } from '../ui/strings';
import './reference-presets.css';

/*
 * The .nairp import of 参考图 (the mobile apps' reference archive): its preview with a choice per entry, then the
 * commit and its result. The 参考图 themselves live in the library's own 参考图 view (LibraryPage.tsx).
 */

const STATUS_KEYS: Record<'new' | 'identical' | 'conflict' | 'invalid', UiStringKey> = {
  new: 'rpi.status.new', identical: 'rpi.status.identical', conflict: 'rpi.status.conflict', invalid: 'rpi.status.invalid',
};
const STATUS_TONES = { new: 'ok', identical: 'neutral', conflict: 'warn', invalid: 'danger' } as const;

/** The outcome of an import commit: the host's summary, each failed entry and whether to choose the package again. */
export function ImportResult({ result }: { result: ReferenceImportCommitResult }) {
  const { t, language } = useUiText();
  return <div className={clsx('rpi-result', !result.ok && 'is-bad')} role={result.ok ? 'status' : 'alert'} data-testid="rpi-result">
    <p><strong>{hostMessageText(result, language)}</strong></p>
    {result.entries.filter(entry => entry.status === 'failed').map(entry => <p key={entry.entryId}>{t('rpi.failedEntry', { name: entry.name, reason: hostMessageText(entry, language) })}</p>)}
    {result.requiresReview && <p>{t('rpi.requiresReview')}</p>}
  </div>;
}

/**
 * The .nairp import preview (rebuilt in step 4c2, same flow as before): each entry with what the package holds and
 * what this device already has, a choice per entry (new: import or skip; conflict: save a copy or keep the local one;
 * identical and invalid: skipped), then one commit of exactly those choices and its result.
 */
export function ReferenceImportReview({ preview, onClose, onCommitted }: { preview: ReferenceImportPreview; onClose: () => void; onCommitted: () => Promise<void> }) {
  const { t, language } = useUiText();
  const [decisions, setDecisions] = useState<Record<string, ReferenceImportDecision>>(() => Object.fromEntries((preview.entries ?? []).map(entry => [entry.entryId, entry.defaultAction])));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ReferenceImportCommitResult | null>(null);
  const [error, setError] = useState('');
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const listSeparator = t('rpi.listSep');
  const entries = preview.entries ?? [], toImport = Object.values(decisions).filter(action => action !== 'skip').length;
  const commit = () => {
    setBusy(true); setError('');
    void window.naiDesktop.commitReferenceImport({ importId: preview.importId!, libraryRevision: preview.libraryRevision!, decisions: entries.map(entry => ({ entryId: entry.entryId, action: decisions[entry.entryId] })) })
      .then(async outcome => { setResult(outcome); await onCommitted(); })
      .catch(failure => setError(hostMessageText(failure, language, t('rpi.commitFailed'))))
      .finally(() => setBusy(false));
  };
  return <Dialog open onClose={onClose} busy={busy} icon="upload" width={780} title={t('rpi.title')} initialFocusRef={closeRef}
    description={t(result ? 'rpi.summaryResult' : 'rpi.summaryPreview', { name: preview.packageName ?? '', n: entries.length })}
    footer={<><Button ref={closeRef} disabled={busy} onClick={onClose}>{t(result ? 'rpi.close' : 'rpi.cancel')}</Button>
      {!result && <Button variant="primary" busy={busy} onClick={commit} data-testid="rpi-confirm">{busy ? t('rpi.importing') : t('rpi.confirm', { n: toImport, m: entries.length - toImport })}</Button>}</>}>
    <div className="rpi-body" data-testid="reference-import">
      <p className="rpi-hint">{t('rpi.hint')}</p>
      <ul className="rpi-list">{entries.map(entry => {
        const fixed = entry.status === 'invalid' || entry.status === 'identical';
        const options: Array<SegOption<ReferenceImportDecision>> = [{ value: 'skip', label: t(entry.status === 'conflict' ? 'rpi.keepLocal' : 'rpi.skip') }];
        if (entry.status === 'new') options.push({ value: 'import', label: t('rpi.importNew') });
        if (entry.status === 'conflict') options.push({ value: 'copy', label: t('rpi.saveCopy') });
        const off = busy || !!result || fixed;
        return <li className="rpi-entry" key={entry.entryId} data-testid={`rpi-entry-${entry.entryId}`}>
          <div className="rpi-entry-head">
            <span className="rpi-thumb">{entry.previewUrl ? <img src={entry.previewUrl} alt={t('rpi.previewAlt', { name: entry.name })} /> : <Icon name="image" size={20} />}</span>
            <div className="rpi-entry-text">
              <strong>{entry.name}</strong>
              <span className="rpi-entry-meta"><Tag tone={STATUS_TONES[entry.status]}>{t(STATUS_KEYS[entry.status])}</Tag><span>{t(entry.kind === 'precise' ? 'rpi.kind.precise' : entry.kind === 'vibe' ? 'rpi.kind.vibe' : 'rpi.kind.unknown')}</span>{entry.group && <span>{entry.group}</span>}</span>
            </div>
          </div>
          <p className="rpi-msg">{hostMessageText(entry, language)}</p>
          {!!entry.localNames?.length && <p className="rpi-local">{t('rpi.local', { names: entry.localNames.join(listSeparator) })}</p>}
          {entry.parameters && <Disclosure summary={t('rpi.details')} className="rpi-details">
            <pre className="ui-mono">{JSON.stringify(entry.parameters, null, 2)}</pre>
            {entry.localParameters?.map((local, index) => <div key={index}><strong>{t('rpi.local', { names: local.name })}</strong><pre className="ui-mono">{JSON.stringify(local.parameters, null, 2)}</pre></div>)}
          </Disclosure>}
          <div className="rpi-action"><span className="rpi-action-l">{t('rpi.action')}</span>
            <Seg<ReferenceImportDecision> size="sm" label={t('rpi.actionLabel', { name: entry.name })} value={decisions[entry.entryId]} options={options.map(option => ({ ...option, disabled: off }))}
              onChange={action => setDecisions(current => ({ ...current, [entry.entryId]: action }))} />
          </div>
        </li>;
      })}</ul>
      {error && <p className="rpi-alert" role="alert">{error}</p>}
      {result && <ImportResult result={result} />}
    </div>
  </Dialog>;
}
