import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { Button, Icon, IconButton, showToast } from '../ui';
import { appLanguageOf, uiText, useUiText, type UiText } from '../ui/i18n';
import { PromptReadout } from '../ui/PromptReadout';
import { useAppStore } from '../store';
import { hostErrorText } from '../host-errors';
import { agentClientLabel, type AgentActivity } from '../agent-clients';
import { relativeWhen } from '../settings/mcp/model';
import { navigate } from '../shell/route';
import { WorkspaceError } from '../workspace/protocol';
import type { WorkspaceController, WorkspaceDraft, WorkspaceView } from '../workspace/controller';
import { DIRECTOR_TOOLS, NAI_INPAINT_MODELS, NAI_MODELS, NAI_SAMPLERS, NAI_UC_PRESETS, type CharCaptionItem } from '../types';
import { agentDraftOf, elide, isStale, promptDiff, reviewRows, useWorkspaceController, useWorkspaceView, type DiffPart, type ReviewRow } from './draft-model';
import { optionLabel } from './controls';

/** The event the old pending-changes entries send (queue page, old panels): it opens the review on the canvas. */
export const REVIEW_EVENT = 'novelai:review-changes';

// ── Who sent a draft ─────────────────────────────────────────────────────────
// The host records the agent calls (client, tool, time; never arguments): the draft's sender is the client of the
// latest draft_edit call up to the moment the canvas first saw that draft. Kept per draft id for this run.
const senders = new Map<string, { name: string; at: number }>();
async function senderOf(draftId: string): Promise<{ name: string; at: number }> {
  const known = senders.get(draftId);
  if (known) return known;
  const seenAt = Date.now();
  let name = agentClientLabel(null);
  try {
    const activity = await window.naiDesktop.agentActivity?.() as AgentActivity | undefined;
    const call = (activity?.recent ?? []).filter(item => (item.tool === 'draft_edit' || item.method === 'draft_edit') && Date.parse(item.at) <= seenAt + 2_000)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    if (call) name = agentClientLabel(call.client);
  } catch { /* the name stays Agent */ }
  const value = { name, at: seenAt };
  senders.set(draftId, value);
  while (senders.size > 50) senders.delete(senders.keys().next().value!);
  return value;
}
function useSender(draft: WorkspaceDraft | null) {
  const [sender, setSender] = useState<{ id: string; name: string; at: number } | null>(null);
  useEffect(() => {
    if (!draft) { setSender(null); return; }
    let live = true;
    void senderOf(draft.draftId).then(value => { if (live) setSender({ id: draft.draftId, ...value }); });
    return () => { live = false; };
  }, [draft?.draftId]);
  return sender && draft && sender.id === draft.draftId ? sender : null;
}
/** A clock that ticks every 30 s, for "2 分钟前". */
function useMinuteClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = window.setInterval(() => setNow(new Date()), 30_000); return () => window.clearInterval(timer); }, []);
  return now;
}

// ── Applying, discarding, undoing ────────────────────────────────────────────
/** The text of a refusal of apply_edit / undo_edit in the interface language. */
export function draftErrorText(error: unknown, t: UiText, language: string): string {
  const code = error instanceof WorkspaceError ? error.code : (error as { code?: unknown } | null)?.code;
  if (code === 'conflict') return t('cv.draft.conflict');
  if (code === 'draft_not_found') return t('cv.draft.gone');
  if (code === 'workspace_busy') return t('cv.draft.busy');
  if (code === 'undo_unavailable') return t('cv.draft.undoGone');
  return hostErrorText(error, language);
}

/** Both controls capture the identity of their own transaction, even for two adoptions at the same revision. */
export function undoLastApplied(controller: WorkspaceController, action: { actionId: string; revision: number }, name?: string) {
  try {
    controller.undoAction(action.actionId, action.revision);
    showToast({ message: lang => name === undefined ? uiText(lang, 'hp.adoptionUndone') : uiText(lang, 'cv.draft.undone', { name }) });
  } catch (error) {
    showToast({ message: lang => {
      const t: UiText = (key, params) => uiText(lang, key, params);
      if (error instanceof WorkspaceError) {
        if (error.code === 'undo_unavailable') return t('cv.undo.notLast');
        if (error.code === 'conflict' || error.code === 'workspace_mismatch') return t('cv.draft.undoGone');
        if (error.code === 'input_locked') return t('hp.unlockFirst');
      }
      return t('cv.draft.undoFailed', { reason: draftErrorText(error, t, appLanguageOf(lang)) });
    }, tone: 'warn' });
  }
}

function useDraftActions(controller: WorkspaceController | null, view: WorkspaceView | null, draft: WorkspaceDraft | null, name: string) {
  const { t, language } = useUiText();
  const [busy, setBusy] = useState(false);
  const apply = async () => {
    if (!controller || !view || !draft || busy) return false;
    setBusy(true);
    try {
      const result = await controller.execute('apply_edit', { workspaceId: view.workspaceId, expectedRevision: controller.getView().revision, draftId: draft.draftId }) as { revision: number };
      const applied = { actionId: draft.draftId, revision: result.revision };
      showToast({ message: lang => uiText(lang, 'cv.draft.applied', { name }), tone: 'ok', durationMs: 8000, action: { label: lang => uiText(lang, 'cv.draft.undo'), onClick: () => undoLastApplied(controller, applied, name) } });
      return true;
    } catch (error) {
      showToast({ message: t('cv.draft.failed', { reason: draftErrorText(error, t, language) }), tone: 'danger' });
      return false;
    } finally { setBusy(false); }
  };
  const discard = () => {
    if (!controller || !draft) return;
    // Only the draft shown (a newer one may have replaced it meanwhile).
    if (controller.getView().draft?.draftId !== draft.draftId) return;
    controller.discardDraft();
    showToast({ message: t('cv.draft.discarded') });
  };
  return { busy, apply, discard };
}

// ── The layer on the stage: banner, review sheet, undo chip ─────────────────
/**
 * The agent draft on the stage (prototype 13–15): a cyan banner (discard / review / apply), the review sheet with
 * the fields side by side, and a yellow banner once the draft is out of date (it can then only be discarded). The
 * canvas's values never change before 应用; the left column only marks the fields (DraftBadge). Applying is
 * apply_edit of the workspace controller and can be undone (undo_edit) until the canvas changes again.
 */
export function DraftLayer() {
  const { t, lang } = useUiText();
  const controller = useWorkspaceController();
  const view = useWorkspaceView(controller);
  const draft = agentDraftOf(view);
  const stale = isStale(view, draft);
  const sender = useSender(draft);
  const name = sender?.name ?? agentClientLabel(null);
  const now = useMinuteClock();
  const [sheet, setSheet] = useState(false);
  const actions = useDraftActions(controller, view, draft, name);
  // Closing the sheet (Esc, ×) puts the focus back on the banner's 查看改动 it was opened from.
  const reviewButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const closeSheet = () => { returnFocus.current = true; setSheet(false); };
  useEffect(() => {
    if (sheet || !returnFocus.current) return;
    returnFocus.current = false;
    reviewButton.current?.focus({ preventScroll: true });
  }, [sheet]);
  useEffect(() => { if (!draft) setSheet(false); }, [draft?.draftId]);
  // The old entries (queue page, old panels) ask for the review: show the canvas with it.
  // With no agent draft the canvas alone answers (its header offers the undo of the last applied draft), and no
  // review sheet is left armed for the next draft.
  const hasDraft = useRef(false);
  hasDraft.current = !!draft;
  useEffect(() => {
    const open = () => { navigate('canvas'); if (hasDraft.current) setSheet(true); };
    window.addEventListener(REVIEW_EVENT, open);
    return () => window.removeEventListener(REVIEW_EVENT, open);
  }, []);
  if (!draft) return null;
  const fields = [...new Set(draft.changes.map(change => fieldText(t, change.field)))];
  const shown = fields.slice(0, 3).join(t('c.listSep')) + (fields.length > 3 ? ` ${t('cv.draft.more', { n: fields.length - 3 })}` : '');
  const when = sender ? relativeWhen(new Date(sender.at).toISOString(), lang, now) : '';
  // The sheet takes the banner's place while it is open (prototype 14); it has the same actions.
  return <>
    {!sheet && <div className={clsx('cv-banner', stale && 'is-warn')} role="status" data-testid="cv-draft-banner" data-stale={stale || undefined}>
      <span className="cv-banner-icon"><Icon name={stale ? 'alert' : 'agent'} size={18} /></span>
      <div className="cv-banner-text">
        <b>{stale ? t('cv.draft.staleTitle', { name }) : t('cv.draft.title', { name })}</b>
        <span>{stale ? t('cv.draft.stale') : t('cv.draft.sum', { n: fields.length, fields: shown, when })}</span>
      </div>
      <Button size="sm" variant={stale ? 'default' : 'ghost'} onClick={actions.discard} data-testid="cv-draft-discard">{t('cv.draft.discard')}</Button>
      {!stale && <Button ref={reviewButton} size="sm" onClick={() => setSheet(true)} data-testid="cv-draft-review">{t('cv.draft.review')}</Button>}
      {!stale && <Button size="sm" variant="primary" busy={actions.busy} onClick={() => void actions.apply()} data-testid="cv-draft-apply">{t('cv.draft.apply')}</Button>}
    </div>}
    {sheet && <ReviewSheet draft={draft} name={name} when={when} stale={stale} busy={actions.busy} onClose={closeSheet}
      onDiscard={() => { actions.discard(); setSheet(false); }} onApply={async () => { if (await actions.apply()) setSheet(false); }} />}
  </>;
}

/** The last transaction follows the user; only its own proof swaps Adopt for the confirmation. */
export function DraftUndoChip({ candidateId, preview = false, children }: { candidateId?: string; preview?: boolean; children?: ReactNode }) {
  const { t } = useUiText();
  const controller = useWorkspaceController();
  const view = useWorkspaceView(controller);
  const applied = view?.lastApplied;
  if (!controller || !view?.undoAvailable || !applied || applied.kind === 'source_selection' || agentDraftOf(view)) return children;
  const adopted = applied.kind === 'history_adoption';
  const current = adopted && applied.historyId === candidateId;
  const name = adopted ? undefined : senders.get(applied.draftId)?.name ?? agentClientLabel(null);
  return <>
    <button type="button" className="cv-hact cv-undo-chip" title={t(adopted ? 'hp.undoAdoptionTip' : 'cv.draft.undoTip')} data-testid="cv-draft-undo" onClick={() => undoLastApplied(controller, applied, name)}>
      <Icon name={current ? 'check' : 'undo'} size={13} />
      {current ? <>{t(preview ? 'cv.proof.previewAdopted' : 'hp.adopted')} · <u>{t('cv.draft.undo')}</u></> : t(adopted ? 'hp.undoAdoption' : 'cv.draft.undoChip')}
    </button>
    {!current && children}
  </>;
}

function ReviewSheet({ draft, name, when, stale, busy, onClose, onDiscard, onApply }: { draft: WorkspaceDraft; name: string; when: string; stale: boolean; busy: boolean; onClose(): void; onDiscard(): void; onApply(): void }) {
  const { t, language } = useUiText();
  const params = useAppStore(state => state.params);
  const rows = useMemo(() => reviewRows(draft, { width: params.width, height: params.height, seed: params.seed, seedMode: params.seedMode }), [draft, params.width, params.height, params.seed, params.seedMode]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('[role="dialog"][aria-modal="true"]')) { event.preventDefault(); onClose(); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  // Opened (also with Enter on 查看改动), the focus moves into the sheet.
  const panel = useRef<HTMLElement>(null);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);
  return <aside ref={panel} tabIndex={-1} className="cv-sheet" role="complementary" aria-label={t('cv.draft.sheet', { name })} data-testid="cv-draft-sheet">
    <div className="cv-sheet-h">
      <span className="cv-banner-icon"><Icon name="agent" size={16} /></span>
      <div className="cv-grow"><b>{t('cv.draft.sheet', { name })}</b><div className="ui-faint">{when}</div></div>
      <IconButton icon="x" label={t('cv.draft.close')} onClick={onClose} />
    </div>
    <div className="cv-sheet-b">
      <p className={clsx('cv-note', stale ? 'cv-note--warn' : 'cv-note--agent')}><Icon name={stale ? 'alert' : 'info'} size={14} /><span>{stale ? t('cv.draft.stale') : t('cv.draft.note')}</span></p>
      {rows.map(row => <DiffCard key={row.id} row={row} language={language} />)}
    </div>
    <div className="cv-sheet-f">
      <Button onClick={onDiscard} data-testid="cv-sheet-discard">{t('cv.draft.discard')}</Button>
      <Button variant="primary" icon="check" disabled={stale} busy={busy} onClick={onApply} data-testid="cv-sheet-apply">{t('cv.draft.apply')}</Button>
    </div>
  </aside>;
}

function PromptLine({ parts, t }: { parts: DiffPart[]; t: UiText }) {
  const [expanded, setExpanded] = useState(false);
  if (!parts.length) return <span className="ui-faint">{t('cv.draft.empty')}</span>;
  const preview = !expanded && parts.length > 80 && parts.some(part => part.op !== 'same') ? elide(parts) : parts;
  return <>
    <PromptReadout tokens={preview} />
    {preview.some(part => part.op === 'gap') && <Button size="sm" variant="ghost" onClick={() => setExpanded(true)}>{t('c.showDetails')}</Button>}
  </>;
}

/** Captions are applied in saved order. Compare both directions in each slot, including slots
 * that only exist on one side, without conflating a missing character with an empty prompt. */
function characterChanges(t: UiText, before: CharCaptionItem[], after: CharCaptionItem[]) {
  const diffs = Array.from({ length: Math.max(before.length, after.length) }, (_, index) => ({
    positive: promptDiff(before[index]?.prompt ?? '', after[index]?.prompt ?? ''),
    negative: promptDiff(before[index]?.negativePrompt ?? '', after[index]?.negativePrompt ?? ''),
  }));
  const list = (captions: CharCaptionItem[], side: 'before' | 'after') => !captions.length ? t('cv.draft.chars', { n: 0 }) : captions.map((caption, index) => {
    const { positive, negative } = diffs[index];
    const position = caption.useCoords ? t('cv.draft.charAt', { x: caption.x.toFixed(2), y: caption.y.toFixed(2) }) : t('cv.chars.auto');
    return <div key={index}>
      <div className="ui-muted">{t('d.char', { n: index + 1 })} · <span className="ui-num">{position}</span></div>
      <PromptLine parts={positive[side]} t={t} />
      <div className="ui-muted">{t('d.charNegative', { n: index + 1 })}</div>
      <PromptLine parts={negative[side]} t={t} />
    </div>;
  });
  return { before: list(before, 'before'), after: list(after, 'after') };
}

function reviewValues(t: UiText, row: ReviewRow, language: string) {
  if (row.kind === 'text') {
    const diff = promptDiff(String(row.before ?? ''), String(row.after ?? ''));
    return { before: <PromptLine parts={diff.before} t={t} />, after: <PromptLine parts={diff.after} t={t} /> };
  }
  if (row.id === 'charCaptions' && Array.isArray(row.before) && Array.isArray(row.after)) return characterChanges(t, row.before, row.after);
  return {
    before: <span className="ui-mono cv-pre">{valueText(t, row, row.before, language)}</span>,
    after: <span className="ui-mono cv-pre"><span className="cv-ins">{valueText(t, row, row.after, language)}</span></span>,
  };
}

export function DiffCard({ row, language }: { row: ReviewRow; language: string }) {
  const { t } = useUiText();
  const { before, after } = useMemo(() => reviewValues(t, row, language), [t, row, language]);
  return <div className="cv-diff" data-testid={`cv-diff-${row.id}`}>
    <div className="cv-diff-h">{rowLabel(t, row)}</div>
    <div className="cv-diff-r"><span className="cv-diff-k">{t('cv.draft.now')}</span><div>{before}</div></div>
    <div className="cv-diff-r"><span className="cv-diff-k is-agent">{t('cv.draft.after')}</span><div>{after}</div></div>
  </div>;
}

// ── Text of fields and values ────────────────────────────────────────────────
function rowLabel(t: UiText, row: ReviewRow) {
  const text = t(row.label.key, row.label.name ? { name: row.label.name } : undefined);
  return row.label.inpaint ? t('cv.f.in', { name: text }) : text;
}
/** The banner's name of one change field. */
export function fieldText(t: UiText, field: string) {
  const rows = reviewRows({ draftId: '', baseRevision: 0, kind: 'edit', changes: [{ field, before: null, after: null }] });
  return rowLabel(t, rows[0]);
}

const OPTION_LISTS: Record<string, ReadonlyArray<{ value: string | number; label: string }>> = {
  model: NAI_MODELS, sampler: NAI_SAMPLERS, ucPreset: NAI_UC_PRESETS, inpaintModel: NAI_INPAINT_MODELS, directorTool: DIRECTOR_TOOLS,
};

/** One value of the review in words (never image bytes): sizes, seeds, switches, options, references. */
export function valueText(t: UiText, row: ReviewRow, value: unknown, language: string): string {
  if (row.kind === 'size') { const v = value as { width?: number; height?: number }; return `${v.width ?? '?'} × ${v.height ?? '?'}`; }
  if (row.kind === 'seed') { const v = value as { seed?: number; seedMode?: string }; return v.seedMode === 'random' ? t('cv.draft.random') : String(v.seed ?? ''); }
  const [head, sub] = row.id.split('.');
  const key = sub ?? head;
  if (head === 'inpaintRecipe' && !sub) return t(value ? 'cv.draft.on' : 'cv.draft.off');
  if (value === null || value === undefined) return t('cv.draft.none');
  if (typeof value === 'boolean') return t(value ? 'cv.draft.on' : 'cv.draft.off');
  if (key === 'inpaintMask') return t(String(value).includes('changed') ? 'cv.draft.newMask' : 'cv.draft.mask');
  if (typeof value === 'string' && /^(Image present|Selected image)/.test(value)) return t(value.startsWith('Selected') ? 'cv.draft.newImage' : 'cv.draft.image');
  if (OPTION_LISTS[key]) { const item = OPTION_LISTS[key].find(option => option.value === value); return item ? optionLabel(language, item.value, item.label).name : String(value); }
  if (key === 'qualityPreset') return t(value === 'none' ? 'cv.quality.none' : value === 'light' ? 'cv.quality.light' : 'cv.quality.standard');
  if (key === 'directorTool' && typeof value === 'string') return t(`cv.pp.tool.${value}` as never);
  if ((key === 'vibeImages' || key === 'preciseReferences') && typeof value === 'object') {
    const refs = value as { count?: number; references?: Array<Record<string, unknown>> };
    const list = (refs.references ?? []).map((ref, index) => `${index + 1}. ${Object.entries(ref).filter(([name]) => !['id', 'name', 'srcWidth', 'srcHeight', 'assetId'].includes(name)).map(([name, part]) => `${name} ${part}`).join(' · ')}`);
    return [t('cv.draft.refs', { n: refs.count ?? 0 }), ...list].join('\n');
  }
  if (typeof value === 'string') return value || t('cv.draft.empty');
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(item => typeof item === 'object' ? JSON.stringify(item) : String(item)).join('\n');
  if (typeof value === 'object') return Object.entries(value as Record<string, unknown>).filter(([name]) => !['base64', 'data', 'fileUrl', 'filePath', 'assetId', 'previewUrl'].includes(name))
    .map(([name, part]) => `${name}: ${typeof part === 'object' ? JSON.stringify(part) : String(part)}`).join('\n');
  return String(value);
}
