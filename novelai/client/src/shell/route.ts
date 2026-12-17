import { create } from 'zustand';

export const SPACES = ['library', 'canvas', 'materials'] as const;
export const SHELL_ROUTES = [...SPACES, 'queue', 'settings'] as const;
export type ShellRoute = typeof SHELL_ROUTES[number];
export const DEFAULT_SHELL_PAGE: ShellRoute = 'library';

/** The seven sections of the settings page, in the order of its navigation. */
export const SETTINGS_SECTIONS = ['account', 'mcp', 'queue', 'canvas', 'storage', 'appearance', 'about'] as const;
export type SettingsSection = typeof SETTINGS_SECTIONS[number];
export const DEFAULT_SETTINGS_SECTION: SettingsSection = 'account';

/** The old settings dialog's section names (and the new ones) → the section of the settings page. */
const LEGACY_SECTIONS: Record<string, SettingsSection> = {
  api: 'account', account: 'account', mcp: 'mcp', queue: 'queue', canvas: 'canvas', prompt: 'canvas', performance: 'canvas',
  storage: 'storage', backup: 'storage', language: 'appearance', appearance: 'appearance', about: 'about',
};
export const settingsSectionOf = (value: unknown): SettingsSection => typeof value === 'string' && Object.hasOwn(LEGACY_SECTIONS, value) ? LEGACY_SECTIONS[value] : DEFAULT_SETTINGS_SECTION;

export const isShellRoute = (value: unknown): value is ShellRoute => typeof value === 'string' && (SHELL_ROUTES as readonly string[]).includes(value);

interface ShellRouteState {
  page: ShellRoute;
  settingsSection: SettingsSection;
  history: ShellRoute[];
  /** Increments on a deliberate reselect. Only the currently active page should respond. */
  resetNonce: number;
}
const HISTORY_LIMIT = 32;
export const useShellRoute = create<ShellRouteState>(() => ({
  page: DEFAULT_SHELL_PAGE, settingsSection: DEFAULT_SETTINGS_SECTION, history: [], resetNonce: 0,
}));

/** Opens a page of the frame; settings may name a section (an old dialog section name works too). */
export function navigate(route: ShellRoute, section?: string) {
  const state = useShellRoute.getState();
  const settingsSection = route === 'settings' && section !== undefined ? settingsSectionOf(section) : state.settingsSection;
  if (state.page !== route) {
    const history = [...state.history, state.page].slice(-HISTORY_LIMIT);
    useShellRoute.setState({ page: route, settingsSection, history });
  } else if (state.settingsSection !== settingsSection) useShellRoute.setState({ settingsSection });
}

/** Programmatic same-page handoffs (open an image, review a draft) must not clear that page. */
export function navigateFromTopBar(route: ShellRoute) {
  const { page, resetNonce } = useShellRoute.getState();
  if (page === route) useShellRoute.setState({ resetNonce: resetNonce + 1 });
  else navigate(route);
}

export function navigateBack(): boolean {
  const { history } = useShellRoute.getState();
  const page = history.at(-1);
  if (!page) return false;
  useShellRoute.setState({ page, history: history.slice(0, -1) });
  return true;
}

/** Opens the settings page at a section (the old openSettings(section) entries). */
export const openSettingsSection = (section?: string) => navigate('settings', section ?? useShellRoute.getState().settingsSection);
