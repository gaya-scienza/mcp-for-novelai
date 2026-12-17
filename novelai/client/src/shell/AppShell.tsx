import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { isMacPlatform, ToastHost, showToast } from '../ui';
import { useUiText } from '../ui/i18n';
import { useAppStore } from '../store';
import { compactRemoteErrorText } from '../error-message';
import { windowQueueMonitor } from '../workspace/queue-monitor';
import type { CaptureFixture } from '../library/capture-fixture';
import { capturePage, captureQueue, hostCapture } from './capture';
import { AppErrorBoundary } from '../components/AppErrorBoundary';
import { LibraryPage } from '../library/LibraryPage';
import type { LibraryApi } from '../library/api';
import { ProofDataContext } from '../canvas/proof-intent';
import { TopBar } from './TopBar';
import { QueuePage } from '../queue/QueuePage';
import { SettingsPage } from '../settings/SettingsPage';
import { Onboarding, OnboardingFailure } from '../onboarding/Onboarding';
import { navigate, navigateBack, navigateFromTopBar, SHELL_ROUTES, useShellRoute, type ShellRoute } from './route';
import type { CaptureRequest } from './capture';
import './shell.css';

export interface AppShellProps {
  /** The existing canvas workspace: mounted from the start and kept mounted (its review dialog and canvases live there). */
  canvas: ReactNode;
  /** Dialogs and notices above every page (image save notices). */
  overlays?: ReactNode;
  libraryApi: LibraryApi;
  capture?: CaptureRequest | null;
}

/** The settings section a capture name opens (settings-mcp-codex → mcp; settings-about-update → about). */
const captureSection = (page: string) => page.startsWith('settings-') ? page.slice('settings-'.length).split('-')[0] : undefined;

export function handleBackShortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.shiftKey) return;
  const back = isMacPlatform()
    ? event.metaKey && !event.altKey && (event.key === '[' || event.code === 'BracketLeft')
    : event.altKey && !event.metaKey && event.key === 'ArrowLeft';
  if (!back) return;
  const focus = document.activeElement;
  if (focus instanceof HTMLElement && (focus.isContentEditable || focus.closest('input, textarea, select, [role="textbox"]'))) return;
  if (document.querySelector(':is([aria-modal="true"], dialog[open], [role="menu"], :popover-open):not([inert] *)')) return;
  if (navigateBack()) event.preventDefault();
}

/** Canvas stays mounted from launch. Other pages keep their local state after their first visit. */
export function AppShell({ canvas, overlays, libraryApi, capture = null }: AppShellProps) {
  const { t, lang } = useUiText();
  const page = useShellRoute(state => state.page);
  const settingsSection = useShellRoute(state => state.settingsSection);
  const showOnboarding = useAppStore(state => state.showOnboarding);
  useEffect(() => {
    if (showOnboarding) return;
    window.addEventListener('keydown', handleBackShortcut);
    return () => window.removeEventListener('keydown', handleBackShortcut);
  }, [showOnboarding]);
  const target = capture ? capturePage(capture.page) : 'library';
  const [visited, setVisited] = useState<Partial<Record<ShellRoute, boolean>>>({ canvas: true, [target]: true });
  // Capture runs show the sample library and queue (capture-fixture.ts, loaded only then) instead of the host's.
  const [fixture, setFixture] = useState<CaptureFixture | null>(null);
  const sample = !!capture && !hostCapture(capture.page);
  useEffect(() => {
    if (!sample) return;
    let live = true;
    void import('../library/capture-fixture').then(module => { if (live) setFixture(module.createCaptureFixture(capture.lang ?? 'zh', new Date(), capture.page === 'library-clear-archived-round' ? { archivedTotal: 112 } : {})); });
    return () => { live = false; };
  }, [capture]);
  const monitor = useMemo(() => sample ? fixture && captureQueue(capture.page, fixture.batches) : windowQueueMonitor(), [sample, fixture, capture]);
  useEffect(() => { if (sample && monitor) void monitor.refresh(); }, [sample, monitor]);
  const api = fixture?.api ?? libraryApi;
  const ready = !sample || !!fixture;
  useEffect(() => {
    if (ready) setVisited(previous => previous[page] ? previous : { ...previous, [page]: true });
  }, [page, ready]);

  // Capture runs open the page they name, in the language they name, with sample data (see capture.ts).
  const captured = useRef(false);
  useEffect(() => {
    if (!capture || captured.current) return;
    captured.current = true;
    if (capture.lang) useAppStore.setState(state => ({ settings: state.settings ? { ...state.settings, language: capture.lang === 'zh' ? 'zh-CN' : 'en-US' } : state.settings }));
    if (!hostCapture(capture.page)) useAppStore.setState({ account: { hasToken: true, tierName: 'Opus', tierLevel: 3, anlasBalance: 8240, opusUsage: { percent: 73, isNegative: false, timeUntilNextPercent: 6042 }, opusUsageUpdatedAt: Date.now() } });
    // The about page of the prototype announces a newer release (a sample: capture runs never ask GitHub).
    if (capture.page === 'settings-about-update') useAppStore.setState({ updateInfo: { status: 'available', hasUpdate: true, currentVersion: '0.1.0', latestVersion: '0.2.0', releaseUrl: 'https://github.com/lwyq1209/mcp-for-novelai/releases/latest' } });
    useAppStore.getState().setShowOnboarding(capture.page.startsWith('onboarding-'));
    navigate(target, target === 'settings' ? captureSection(capture.page) : undefined);
  }, [capture]);

  // The old settings entries (store.showSettings: a run without a token, the canvas's account button) open the page.
  const showSettings = useAppStore(state => state.showSettings);
  useEffect(() => {
    if (!showSettings) return;
    useAppStore.getState().setShowSettings(false);
    navigate('settings', 'account');
  }, [showSettings]);

  // Messages of the existing canvas and store (store.toast) show as toasts of the new frame.
  // A toast with a key (store.toastKey) replaces the one shown under that key: a placeholder and its result are one toast.
  const toast = useAppStore(state => state.toast);
  const toastKey = useAppStore(state => state.toastKey);
  useEffect(() => {
    if (!toast) return;
    showToast({ message: compactRemoteErrorText(toast, { maxLength: 360, language: useAppStore.getState().settings?.language }), ...(toastKey ? { key: toastKey } : {}) });
    useAppStore.getState().clearToast();
  }, [toast, toastKey]);

  return <div className="as-shell" data-route={page}>
    <TopBar route={page} onNavigate={navigateFromTopBar} onOpenAccount={() => navigate('settings', 'account')} monitor={monitor} capture={!!capture} />
    <main className="as-pages">
      {SHELL_ROUTES.map(route => {
        const active = page === route;
        if (!active && !visited[route]) return null;
        return <section key={route} className={clsx('as-page', active && 'is-active')} aria-hidden={!active || undefined} inert={!active} data-page={route}>
          {route === 'canvas'
            ? <ProofDataContext.Provider value={{ api, monitor, active: active && ready }}>{canvas}</ProofDataContext.Provider>
            : ready && <AppErrorBoundary scope={`page:${route}`}>
              {route === 'settings' ? <SettingsPage section={settingsSection} active={active} capture={capture} />
                : route === 'queue' ? <QueuePage monitor={monitor} api={api} active={active} capture={capture} />
                : <LibraryPage api={api} active={active} monitor={monitor} materials={route === 'materials'} capture={target === route ? capture : null} sampleImport={fixture?.importFile} />}
            </AppErrorBoundary>}
        </section>;
      })}
    </main>
    <ToastHost closeLabel={t('c.close')} lang={lang} />
    {overlays}
    {showOnboarding && <ErrorOverlay><Onboarding capture={capture} /></ErrorOverlay>}
  </div>;
}

/**
 * The guide's error boundary (second rework, P2): a failure shows one card over the pages, under the top bar, so the
 * window buttons (frameless window) and the top bar stay usable; the card retries, skips the guide or copies the error.
 */
function ErrorOverlay({ children }: { children: ReactNode }) {
  return <AppErrorBoundary scope="onboarding" renderFallback={failure => <OnboardingFailure {...failure} />}
    fallbackWrap={node => <div className="as-overlay-error" data-testid="onboarding-error">{node}</div>}>{children}</AppErrorBoundary>;
}
