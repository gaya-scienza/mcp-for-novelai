import { Seg, Toggle } from '../../ui';
import { appLanguageOf, uiText, useUiText, type UiLang } from '../../ui/i18n';
import { SettingsGroup, SettingsRow, useSettingWriter, useSettings } from './common';

export function AppearanceSection() {
  const { t, lang } = useUiText();
  const settings = useSettings();
  const update = useSettingWriter();
  const setLanguage = (next: UiLang) => { if (next !== lang) void update('language', appLanguageOf(next)); };
  return <section className="sp-section" data-testid="settings-appearance">
    <h2>{t('set.appearance')}</h2>
    <SettingsGroup>
      <SettingsRow label={t('top.lang')}>
        {/* Each language is named in its own language. */}
        <Seg label={t('top.lang')} value={lang} onChange={setLanguage} options={[
          { value: 'zh', label: <span lang="zh-CN">{uiText('zh', 'set.ap.langZh')}</span> },
          { value: 'en', label: <span lang="en">{uiText('en', 'set.ap.langEn')}</span> },
        ]} />
      </SettingsRow>
      {settings && <SettingsRow label={t('set.ap.theme')}>
        <Seg label={t('set.ap.theme')} value={settings.theme} onChange={theme => void update('theme', theme)} options={[
          { value: 'system', label: t('set.ap.system') },
          { value: 'light', label: t('set.ap.light') },
          { value: 'dark', label: t('set.ap.dark') },
        ]} />
      </SettingsRow>}
      {settings ? <SettingsRow label={t('set.ap.motion')} hint={t('set.ap.motionHint')}>
        <Toggle checked={settings.reduceMotion === true} label={t('set.ap.motion')} onChange={value => void update('reduceMotion', value)} />
      </SettingsRow> : null}
    </SettingsGroup>
  </section>;
}
