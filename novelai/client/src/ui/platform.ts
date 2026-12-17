/** Use the host OS, not a user-agent guess. SSR and browser previews have no desktop bridge. */
export function isMacPlatform(): boolean {
  return typeof window !== 'undefined' && window.naiDesktop?.platform === 'darwin';
}

export function modShortcut(key: string): string {
  return isMacPlatform() ? `⌘${key}` : `Ctrl+${key}`;
}
