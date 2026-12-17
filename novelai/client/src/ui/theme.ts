import { useSyncExternalStore } from 'react';
import { useAppStore } from '../store';

// Electron's nativeTheme already reflects the saved preference before the settings IPC returns.
let query: MediaQueryList;
const systemTheme = () => query ??= window.matchMedia('(prefers-color-scheme: dark)');
const prefersDark = () => systemTheme().matches;
function subscribe(onChange: () => void) {
  const media = systemTheme();
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

export function useEffectiveTheme(): 'light' | 'dark' {
  const preference = useAppStore(state => state.settings?.theme);
  const dark = useSyncExternalStore(subscribe, prefersDark, () => false);
  return preference === 'light' || preference === 'dark' ? preference : dark ? 'dark' : 'light';
}
