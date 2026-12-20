import { useMemo, useState, type RefObject } from 'react';
import clsx from 'clsx';
import { Button, Dialog, Field, Icon, TextInput, Toggle, showToast } from '../../ui';
import { useUiText } from '../../ui/i18n';
import { hostErrorText } from '../../host-errors';
import { useAppStore } from '../../store';
import { saveAssetSetting } from '../../asset-library/legacy-settings';
import { StylePresetImagesManager } from '../StylePresetImages';
import type { StylePromptPreset } from '../../types';
import { Popover, Select } from '../controls';
import type { RecipeScope } from '../scope';
import { findActiveStylePreset, matchStylePresetApplication, resolveStyleModules, stylePresetAppliedStyle, stylePresetHas, writableModules, type MatchedStylePresetApplication } from '../../style-preset';
import { applyStylePresetToCanvas, stylePresetApplyOptions, toggleStylePresetOnCanvas, type LockableField } from '../style-preset-apply';
export { stylePresetApplyOptions };
import { showStepToast } from '../guarded-undo';

const EMPTY: StylePromptPreset[] = [];
const EMPTY_GROUPS: string[] = [];
const DEFAULT_GROUP = 'Default';
const presetId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** The groups of the Style presets, Default first (the old picker's order: saved groups, then groups only presets name). */
function useStyleGroups(presets: readonly StylePromptPreset[]) {
  const saved = useAppStore(state => state.settings?.stylePromptPresetGroups ?? EMPTY_GROUPS);
  return useMemo(() => {
    const groups = new Set<string>([DEFAULT_GROUP, ...saved]);
    presets.forEach(preset => groups.add(preset.group || DEFAULT_GROUP));
    return [...groups];
  }, [saved, presets]);
}

/**
 * The Style presets of the canvas (prototype: the Style field's 预设): pick one to apply it (its style replaces the
 * Style, its negative text the negative prompt when it has any; a locked field also updates its saved copy), see
 * its sample images, manage those, or save the current Style as a new preset. Two switches, remembered, say how a
 * preset is applied: with its recommended sampling settings, and with text allowed in the image (its
 * text-suppressing negative left out). Editing, regrouping and deleting presets live in the library (预设).
 */
export function StylePresetPicker({ open, anchor, onClose, scope = 'base' }: { open: boolean; anchor: RefObject<HTMLElement | null>; onClose(): void; scope?: RecipeScope }) {
  const { t, language } = useUiText();
  const presets = useAppStore(state => state.settings?.stylePromptPresets ?? EMPTY);
  const current = useAppStore(state => scope === 'inpaint' && state.inpaintRecipe ? state.inpaintRecipe.stylePrompt : state.params.stylePrompt);
  const currentNegative = useAppStore(state => scope === 'inpaint' && state.inpaintRecipe ? state.inpaintRecipe.negativePrompt : state.params.negativePrompt);
  const groups = useStyleGroups(presets);
  const [hovered, setHovered] = useState('');
  const [imagesFor, setImagesFor] = useState('');
  const [saving, setSaving] = useState(false);
  const settings = useAppStore(state => state.settings);
  // The picker keeps a locked Style or negative prompt (the library's apply takes the preset's text into a locked field).
  const options = { ...stylePresetApplyOptions(settings), keepLocked: true };
  // The locks only hold the base recipe (the separate inpaint recipe has none).
  const lockedStyle = useAppStore(state => !(scope === 'inpaint' && state.inpaintRecipe) && !!state.settings?.lockStylePrompt);
  const lockedNegative = useAppStore(state => !(scope === 'inpaint' && state.inpaintRecipe) && !!state.settings?.lockNegativePrompt);
  const partName = (field: LockableField) => t(field === 'stylePrompt' ? 'cv.style.part.style' : 'cv.style.part.negative');
  const lockedParts = [...(lockedStyle ? ['stylePrompt' as const] : []), ...(lockedNegative ? ['negativePrompt' as const] : [])].map(partName).join(t('c.listSep'));
  // The presets in use: the ones the current Style is an application of (any module switches, text allowed or not).
  const inUse = (preset: StylePromptPreset) => matchStylePresetApplication(preset, current, currentNegative, { preferredAllowText: options.allowText }) !== null;
  const active = findActiveStylePreset(presets, current, currentNegative, options.allowText);
  const shown = presets.find(preset => preset.id === hovered) ?? active?.preset;
  const groupName = (group: string) => group === DEFAULT_GROUP ? t('cv.style.default') : group;
  async function apply(preset: StylePromptPreset) {
    let written;
    try {
      written = await applyStylePresetToCanvas(preset, scope, options);
      // The family switch of a recommended model is a setting: read back what the host holds now.
      if (written.params.includes('model')) await useAppStore.getState().refreshSettings();
    } catch (error) { showToast({ message: hostErrorText(error, language), tone: 'danger' }); return; }
    onClose();
    const kept = written.kept.map(partName).join(t('c.listSep'));
    // Nothing changed: every part it has is locked, or the recipe already holds all of it.
    if (!written.step) {
      showToast(written.kept.length ? { message: t('cv.style.lockedNothing', { name: preset.name, parts: kept }), tone: 'warn' } : { message: t('cv.style.unchanged', { name: preset.name }) });
      return;
    }
    const parts = [...(written.style ? [t('cv.style.part.style')] : []), ...(written.negative ? [t('cv.style.part.negative')] : []), ...(written.params.length ? [t('cv.style.part.params')] : []), ...(written.character ? [t('cv.style.part.character')] : [])];
    const message = parts.length === 1 && written.style ? t('cv.style.applied', { name: preset.name }) : t('cv.style.appliedParts', { name: preset.name, parts: parts.join(t('c.listSep')) });
    // One step: 撤销 puts the settings and the first character from before back, unless they were edited since.
    showStepToast(t, written.kept.length ? message + t('cv.style.keptLocked', { parts: kept }) : message, written.step);
  }
  async function setOption(key: 'stylePresetApplyParams' | 'stylePresetAllowText', value: boolean) {
    const state = useAppStore.getState();
    if (state.settings) useAppStore.setState({ settings: { ...state.settings, [key]: value } });
    await window.naiDesktop.setSetting(key, value);
  }
  return <>
    <Popover open={open} anchor={anchor} onClose={onClose} label={t('cv.style.presets')} width={340} className="cv-style-pop">
      <div className="cv-pop-scroll">
        {presets.length === 0 && <p className="cv-pop-empty ui-faint">{t('cv.style.none')}</p>}
        {groups.map(group => {
          const members = presets.filter(preset => (preset.group || DEFAULT_GROUP) === group);
          if (!members.length) return null;
          return <div key={group} className="cv-pop-group">
            <div className="cv-pop-gh">{groupName(group)}<span className="ui-faint">{members.length}</span></div>
            {members.map(preset => <div key={preset.id} className={clsx('cv-pop-item', inUse(preset) && 'is-on')} onMouseEnter={() => setHovered(preset.id)} onMouseLeave={() => setHovered(value => value === preset.id ? '' : value)}>
              <button type="button" className="cv-pop-main" onFocus={() => setHovered(preset.id)} onClick={() => void apply(preset)} data-testid={`cv-style-preset-${preset.id}`}>
                <b>{preset.name}<StylePresetMarks preset={preset} /></b><span className="ui-mono">{stylePresetAppliedStyle(preset, options.allowText)}</span>
              </button>
              <button type="button" className="cv-iconbtn" title={t('cv.style.images', { n: (preset.previewImages ?? []).length })} aria-label={t('cv.style.images', { n: (preset.previewImages ?? []).length })} onClick={() => { setImagesFor(preset.id); onClose(); }}>
                <Icon name="image" size={14} /><small className="ui-num">{(preset.previewImages ?? []).length}</small>
              </button>
            </div>)}
          </div>;
        })}
      </div>
      {shown && (shown.previewImages ?? []).length > 0 && <div className="cv-pop-preview">{(shown.previewImages ?? []).map(image => <img key={image.id} src={image.fileUrl} title={image.label || undefined} alt={`${shown.name} · ${image.label || image.name}`} />)}</div>}
      {active && writableModules(active.preset).length > 0 && <div className="cv-pop-mods">
        <div className="cv-pop-gh"><span>{t('cv.style.mods.of', { name: active.preset.name })}</span></div>
        <StyleModuleChips scope={scope} preset={active.preset} match={active.match} testId="cv-style-pop-modules" />
      </div>}
      {lockedParts && <div className="cv-note" data-testid="cv-style-locked"><Icon name="lock" size={13} /><span>{t('cv.style.lockNote', { parts: lockedParts })}</span></div>}
      <div className="cv-pop-opts" data-testid="cv-style-options">
        <label className="cv-inline-toggle cv-inline-toggle--row" title={t('cv.style.withParamsTip')}><span>{t('cv.style.withParams')}</span><Toggle checked={options.withParams} label={t('cv.style.withParams')} onChange={value => void setOption('stylePresetApplyParams', value)} /></label>
        <label className="cv-inline-toggle cv-inline-toggle--row" title={t('cv.style.allowTextTip')}><span>{t('cv.style.allowText')}</span><Toggle checked={options.allowText} label={t('cv.style.allowText')} onChange={value => void setOption('stylePresetAllowText', value)} /></label>
      </div>
      <div className="cv-pop-foot">
        <Button size="sm" variant="ghost" icon="plus" onClick={() => { onClose(); setSaving(true); }}>{t('cv.style.saveCurrent')}</Button>
      </div>
    </Popover>
    {imagesFor && <StylePresetImagesManager presetId={imagesFor} onClose={() => setImagesFor('')} />}
    {saving && <SaveStyleDialog scope={scope} groups={groups} groupName={groupName} onClose={() => setSaving(false)} />}
  </>;
}

/** What a preset holds beside its style text, as small marks after its name: negative text, recommended settings. */
function StylePresetMarks({ preset }: { preset: StylePromptPreset }) {
  const { t } = useUiText();
  const has = stylePresetHas(preset);
  if (!has.negative && !has.textNegative && !has.params && !has.character && !has.modules) return null;
  return <span className="cv-pop-marks">
    {has.modules > 0 && <i title={t('cv.style.hasModules', { n: has.modules })}>{t('cv.style.mods')}</i>}
    {has.character && <i title={t('cv.style.hasCharacter')}>{t('cv.style.part.character')}</i>}
    {(has.negative || has.textNegative) && <i title={t('cv.style.hasNegative')}>{t('cv.style.part.negative')}</i>}
    {has.params > 0 && <i title={t('cv.style.hasParams')}>{t('cv.style.part.params')}</i>}
  </span>;
}

/**
 * The module switches of the preset in use, as a row of chips (the Style section and the picker): each module on or
 * off, the text choice when the preset has text-suppressing tags, and a way back to the preset's defaults. The live
 * texts are the only state: `match` is read from them, and a click rewrites only the text that changes (one undo).
 */
export function StyleModuleChips({ scope, preset, match, testId = 'cv-style-modules' }: { scope: RecipeScope; preset: StylePromptPreset; match: MatchedStylePresetApplication; testId?: string }) {
  const { t } = useUiText();
  const modules = resolveStyleModules(preset, match.mods).modules;
  if (!modules.length) return null;
  const partName = (field: LockableField) => t(field === 'stylePrompt' ? 'cv.style.part.style' : 'cv.style.part.negative');
  const defaults = modules.every(mod => mod.on === mod.defaultOn);
  function run(next: { mods?: Record<string, boolean>; allowText?: boolean }, message: string) {
    const done = toggleStylePresetOnCanvas(preset, match, next, scope);
    const kept = done.kept.map(partName).join(t('c.listSep'));
    if (!done.step) { showToast(done.kept.length ? { message: t('cv.style.mod.nothing', { parts: kept }), tone: 'warn' } : { message: t('cv.style.mod.noop') }); return; }
    showStepToast(t, done.kept.length ? message + t('cv.style.mod.kept', { parts: kept }) : message, done.step);
  }
  const tip = (mod: typeof modules[number]) => [`${mod.name} · ${mod.id}`, mod.prompt && `${t('cv.style.mod.style')}: ${mod.prompt}`, mod.negativePrompt && `${t('cv.style.mod.negative')}: ${mod.negativePrompt}`].filter(Boolean).join('\n');
  return <div className="cv-mods" role="group" aria-label={t('cv.style.mods.of', { name: preset.name })} data-testid={testId}>
    {modules.map(mod => <button key={mod.id} type="button" className={clsx('cv-mod', mod.on && 'is-on')} aria-pressed={mod.on} title={tip(mod)} data-testid={`${testId}-${mod.id}`}
      onClick={() => run({ mods: { ...match.mods, [mod.id]: !mod.on } }, t(mod.on ? 'cv.style.mod.off' : 'cv.style.mod.on', { name: mod.name }))}><span>{mod.name}</span></button>)}
    {match.hasTextBlock && <button type="button" className={clsx('cv-mod cv-mod--text', match.allowText && 'is-on')} aria-pressed={match.allowText} title={t('cv.style.allowTextTip')} data-testid={`${testId}-text`}
      onClick={() => run({ allowText: !match.allowText }, t(match.allowText ? 'cv.style.mod.textOff' : 'cv.style.mod.textOn'))}><span>{t('cv.style.mod.text')}</span></button>}
    {!defaults && <button type="button" className="cv-mod-reset" title={t('cv.style.mod.resetTip', { name: preset.name })} data-testid={`${testId}-reset`}
      onClick={() => run({ mods: {} }, t('cv.style.mod.resetDone', { name: preset.name }))}><Icon name="undo" size={12} />{t('cv.style.mod.reset')}</button>}
  </div>;
}

/** The old confirmSaveStylePromptPreset: a new preset with this Style, a name (the Style's first 28 characters by default) and a group. */
function SaveStyleDialog({ groups, groupName, onClose, scope }: { groups: string[]; groupName(group: string): string; onClose(): void; scope: RecipeScope }) {
  const { t, language } = useUiText();
  const style = useAppStore(state => (scope === 'inpaint' && state.inpaintRecipe ? state.inpaintRecipe.stylePrompt : state.params.stylePrompt).trim());
  const presets = useAppStore(state => state.settings?.stylePromptPresets ?? EMPTY);
  const [name, setName] = useState(() => style.slice(0, 28) || `Style ${presets.length + 1}`);
  const [group, setGroup] = useState(DEFAULT_GROUP);
  const [busy, setBusy] = useState(false);
  async function save() {
    const trimmed = name.trim();
    if (!style) { showToast({ message: t('cv.style.needText'), tone: 'warn' }); return; }
    if (!trimmed) return;
    setBusy(true);
    try {
      const preset: StylePromptPreset = { id: presetId(), name: trimmed, prompt: style, group, createdAt: new Date().toISOString(), previewImages: [] };
      await saveAssetSetting(window.naiDesktop, 'stylePromptPresets', presets, [...presets, preset]);
      await useAppStore.getState().refreshSettings();
      showToast({ message: t('cv.style.saved', { name: trimmed }), tone: 'ok' });
      onClose();
    } catch (error) {
      showToast({ message: hostErrorText(error, language), tone: 'danger' });
    } finally { setBusy(false); }
  }
  return <Dialog open onClose={onClose} busy={busy} title={t('cv.style.saveTitle')} width={440} footer={<>
    <Button onClick={onClose} disabled={busy}>{t('c.cancel')}</Button>
    <Button variant="primary" busy={busy} disabled={!name.trim() || !style} onClick={() => void save()}>{t('c.save')}</Button>
  </>}>
    <div className="cv-form">
      <Field label={t('cv.style.saveName')}><TextInput autoFocus value={name} onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void save(); }} /></Field>
      <Field label={t('cv.style.saveGroup')}><Select<string> label={t('cv.style.saveGroup')} value={group} onChange={setGroup} options={groups.map(value => ({ value, label: groupName(value) }))} /></Field>
      <p className="cv-form-prev ui-mono">{style || t('cv.style.needText')}</p>
    </div>
  </Dialog>;
}
