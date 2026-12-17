import { Icon, isMacPlatform } from '../ui';
import { useUiText } from '../ui/i18n';

/** macOS uses the native traffic lights, including during setup. */
export function WindowControls() {
  const { t } = useUiText();
  if (isMacPlatform()) return null;
  return <div className="as-winctl" data-testid="window-controls">
    <button type="button" aria-label={t('win.min')} title={t('win.min')} onClick={() => window.naiDesktop.minimize()}><Icon name="minimize" size={14} /></button>
    <button type="button" aria-label={t('win.max')} title={t('win.max')} onClick={() => window.naiDesktop.maximize()}><Icon name="maximize" size={14} /></button>
    <button type="button" aria-label={t('win.close')} title={t('win.close')} className="is-close" onClick={() => window.naiDesktop.close()}><Icon name="x" size={14} /></button>
  </div>;
}
