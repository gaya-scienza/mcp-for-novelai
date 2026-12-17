import { Icon, MenuButton, Seg } from '../ui';
import { useUiText } from '../ui/i18n';
import { returnToCanvas } from './proof-intent';
import { useAppStore } from '../store';
import { creativeMode, selectCreativeMode, useWorkbenchNavigation, type CreativeMode } from '../app/workbench-navigation';

const POST = ['enhance', 'upscale', 'director'] as const;
export const isPostMode = (mode: CreativeMode) => POST.some(value => value === mode);

export function useCanvasMode(): CreativeMode {
  const activeTab = useAppStore(state => state.activeTab);
  const generateMode = useAppStore(state => state.generateMode);
  const postprocessMode = useAppStore(state => state.postprocessMode);
  const lastCreative = useWorkbenchNavigation(state => state.lastCreative);
  return creativeMode({ activeTab, generateMode, postprocessMode }) ?? lastCreative;
}

export function ModeSwitch() {
  const mode = useCanvasMode();
  const { t } = useUiText();
  const choose = (next: CreativeMode) => { returnToCanvas(); selectCreativeMode(next); };
  const tools = POST.map(id => ({ id, label: t(`cv.post.${id}`), checked: mode === id, onSelect: () => choose(id) }));
  const selected = tools.find(tool => tool.checked);
  return <header className="cv-modes" data-testid="canvas-mode-switch">
    <h1 id="cv-heading">{t(selected ? 'cv.print' : 'cv.manuscript')}</h1>
    <Seg<CreativeMode> label={t('cv.mode.label')} value={mode} onChange={choose} options={[
      { value: 't2i', label: t('cv.mode.t2i') }, { value: 'i2i', label: t('cv.mode.i2i') }, { value: 'inpaint', label: t('cv.mode.inpaint') },
    ]} />
    <MenuButton entries={tools} label={t('cv.mode.post')} placement="bottom-end" minWidth={140}>
      {trigger => <button {...trigger} type="button" className="cv-hact" data-testid="cv-post" aria-pressed={!!selected}>{selected?.label ?? t('cv.mode.post')}<Icon name="down" size={13} /></button>}
    </MenuButton>
  </header>;
}
