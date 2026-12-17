import { useEffect, useSyncExternalStore } from 'react';
import clsx from 'clsx';
import { BrandMark, Icon, IconButton, MenuButton, Tooltip } from '../ui';
import { formatNumber, useUiText } from '../ui/i18n';
import { useEffectiveTheme } from '../ui/theme';
import { useSettingWriter } from '../settings/sections/common';
import { useAppStore } from '../store';
import { getWorkspaceRuntime, subscribeWorkspaceRuntime } from '../workspace/runtime';
import type { WorkspaceController } from '../workspace/controller';
import { isBatchTerminal, type BatchJob } from '../workspace/batch-types';
import { batchCounts, batchGroup, STATUS_TEXT } from '../queue/model';
import { useQueueView, type QueueMonitor } from '../workspace/queue-monitor';
import { SPACES, type ShellRoute } from './route';
import { WindowControls } from './WindowControls';
import { updateUiState } from './update-state';

/**
 * What the top bar shows of the shared queue (manual and agent batches alike): whether something is unfinished,
 * whether it is generating, and the progress of the current batch (the running one, else the oldest unfinished).
 */
export function queueSummary(batches: readonly BatchJob[]) {
  const active = batches.filter(batch => !isBatchTerminal(batch.status));
  const current = active.find(batch => batchGroup(batch.status) === 'active') ?? active.at(-1);
  const counts = current && batchCounts(current);
  const issue = counts?.unknown ? 'q.flag.unknown' : counts?.failed ? 'q.flag.failed'
    : !current && ['partial', 'blocked'].includes(batches[0]?.status) ? STATUS_TEXT[batches[0].status] : null;
  return { active: active.length, running: !!current && batchGroup(current.status) === 'active', done: counts?.ended ?? 0, total: current?.count ?? 0, issue } as const;
}

const noController = () => () => {};
const emptyView = () => null;
/** True while the canvas holds a draft an agent sent (not a source the window staged itself). */
export function useAgentDraftPending() {
  const controller = useSyncExternalStore(subscribeWorkspaceRuntime, getWorkspaceRuntime, () => null) as WorkspaceController | null;
  const view = useSyncExternalStore(controller ? controller.subscribe : noController, controller ? controller.getView : emptyView, emptyView);
  return !!view?.draft && view.draft.origin !== 'client';
}

export interface TopBarProps {
  route: ShellRoute;
  onNavigate(route: ShellRoute): void;
  onOpenAccount(): void;
  monitor: QueueMonitor | null;
  /** Capture runs never ask the host for the account or write settings. */
  capture?: boolean;
}

export function TopBar({ route, onNavigate, onOpenAccount, monitor, capture = false }: TopBarProps) {
  const { t, lang } = useUiText();
  const dark = useEffectiveTheme() === 'dark';
  const themeLabel = t(dark ? 'top.switchLight' : 'top.switchDark');
  const updateSetting = useSettingWriter();
  const account = useAppStore(state => state.account);
  const refreshAccount = useAppStore(state => state.refreshAccount);
  const updateInfo = useAppStore(state => state.updateInfo);
  const updateProgress = useAppStore(state => state.updateProgress);
  const updateNotice = useAppStore(state => state.updateNotice);
  const update = updateUiState(updateProgress, updateInfo?.hasUpdate ? updateInfo.latestVersion : undefined);
  const view = useQueueView(monitor);
  const queue = queueSummary(view.batches);
  const issue = view.error ? 'q.readFailed' : queue.issue;
  const activityTip = issue ?? (queue.running ? 'top.queueRunning' : queue.active ? 'top.queueWaiting' : 'top.queueIdle');
  const draftPending = useAgentDraftPending();

  // Opus balances refresh every minute while the window is visible (moved from the old title bar).
  useEffect(() => {
    if (capture || !account.hasToken || account.tierLevel !== 3) return;
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refreshAccount(); }, 60_000);
    return () => window.clearInterval(timer);
  }, [capture, account.hasToken, account.tierLevel, refreshAccount]);

  const anlas = typeof account.anlasBalance === 'number' ? formatNumber(account.anlasBalance, lang) : '—';
  return <header className="ui-scope as-topbar">
    <div className="as-masthead">
      <div className="as-brand"><BrandMark size={23} />{t('app.name')}</div>
      {updateNotice && !updateInfo?.hasUpdate && <MenuButton label={t(updateNotice.kind === 'updated' ? 'top.updated' : 'top.updateIncomplete', { version: updateNotice.to })} placement="bottom-end" entries={[
        { id: 'notes', icon: 'external', label: t('top.updatedNotes'), onSelect: () => { void window.naiDesktop.openExternal(updateNotice.releaseUrl); } },
        { id: 'details', icon: 'info', label: t('top.updateDetails'), onSelect: () => onNavigate('settings') },
        { id: 'dismiss', icon: 'check', label: t('top.updatedDismiss'), onSelect: () => useAppStore.getState().dismissUpdateNotice() },
      ]}>{trigger => <button type="button" className="as-update-pill" data-testid="update-notice-pill" {...trigger}><Icon name={updateNotice.kind === 'updated' ? 'check' : 'alert'} size={14} />{t(updateNotice.kind === 'updated' ? 'top.updated' : 'top.updateIncomplete', { version: updateNotice.to })}</button>}</MenuButton>}
      {updateInfo?.hasUpdate && updateInfo.latestVersion && <MenuButton label={t('top.updateMenu')} placement="bottom-end" entries={[
        ...(update.canInstall && !update.busy ? [{ id: 'install', icon: (update.retry ? 'refresh' : 'download') as 'refresh' | 'download', label: t(update.waitsForQueue ? 'top.updateWaitQueue' : update.retry ? 'top.updateRetry' : 'top.updateInstall'), disabled: update.waitsForQueue, onSelect: () => { void useAppStore.getState().startUpdate().catch(() => undefined); } }] : []),
        ...((update.busy && updateProgress?.phase !== 'installing') || update.waitsForQueue ? [{ id: 'cancel', icon: 'x' as const, label: t('top.updateCancel'), onSelect: () => { void useAppStore.getState().cancelUpdate().catch(() => undefined); } }] : []),
        ...(update.note && (updateProgress?.phase === 'failed' || update.waitsForQueue) ? [{ id: 'details', icon: 'info' as const, label: t('top.updateDetails'), onSelect: () => onNavigate('settings') }] : []),
        { id: 'download', icon: 'external', label: t('top.updateDownload'), onSelect: () => { if (updateInfo.releaseUrl) void window.naiDesktop.openExternal(updateInfo.releaseUrl); } },
        { id: 'later', icon: 'clock', label: t('top.updateLater'), onSelect: () => useAppStore.getState().dismissUpdate() },
        { id: 'ignore', icon: 'x', label: t('top.updateIgnore'), onSelect: () => { void useAppStore.getState().ignoreUpdate(updateInfo.latestVersion!).catch(() => undefined); } },
      ]}>{trigger => <button type="button" className="as-update-pill" data-testid="update-pill" {...trigger}><Icon name={update.busy ? 'download' : updateProgress?.phase === 'failed' ? 'alert' : 'sparkle'} size={14} />{update.pill ? t(update.pill.key, update.pill.params) : t('top.update', { version: updateInfo.latestVersion! })}</button>}</MenuButton>}
    </div>
    <nav className="as-nav" aria-label={t('nav.main')}>
      {SPACES.map(page => {
        const pending = page === 'canvas' && draftPending;
        const button = <button key={page} type="button" className="as-nav-item" data-nav={page} aria-current={route === page ? 'page' : undefined} onClick={() => onNavigate(page)}>
          {t(`nav.${page}`)}{pending && <i className="as-nav-badge" />}
        </button>;
        return page === 'canvas' ? <Tooltip key={page} content={t('top.draftTip')} placement="bottom" disabled={!pending}>{button}</Tooltip> : button;
      })}
    </nav>
    <div className="as-top-right">
      <Tooltip placement="bottom" content={t(activityTip)} disabled={route === 'queue'}>
        <button type="button" className={clsx('as-activity', issue && 'is-alert')} data-nav="queue" aria-current={route === 'queue' ? 'page' : undefined} onClick={() => onNavigate('queue')}>
          <Icon name={issue ? 'alert' : 'activity'} size={17} />{t('nav.queue')}
          {queue.active > 0 && <span className="ui-num" data-testid="queue-live">{t('top.queueProgress', { done: queue.done, total: queue.total })}</span>}
        </button>
      </Tooltip>
      <Tooltip placement="bottom" content={account.hasToken ? `${t('top.anlasTip', { tier: account.tierName ?? 'NovelAI', n: anlas })}${account.stale ? ` · ${t('top.anlasStale')}` : ''}` : t('top.notConnectedTip')}>
        <button type="button" className={clsx('as-anlas', !account.hasToken && 'is-off', account.stale && 'is-stale')} onClick={onOpenAccount}>
          <Icon name="bolt" size={14} />
          {account.hasToken ? <><b className="ui-num">{anlas}</b><span>Anlas</span></> : <span>{t('top.notConnected')}</span>}
        </button>
      </Tooltip>
      <Tooltip placement="bottom" content={themeLabel}>
        <IconButton icon={dark ? 'sun' : 'moon'} label={themeLabel} title="" data-testid="theme-switch"
          onClick={() => void updateSetting('theme', dark ? 'light' : 'dark')} />
      </Tooltip>
      <IconButton icon="settings" data-nav="settings" aria-current={route === 'settings' ? 'page' : undefined} label={t('nav.settings')} active={route === 'settings'} onClick={() => onNavigate('settings')} />
      <WindowControls />
    </div>
  </header>;
}
