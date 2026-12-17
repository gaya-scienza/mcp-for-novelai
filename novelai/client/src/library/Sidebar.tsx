import type { AssetCollection } from '../asset-library/types';
import { Icon, IconButton, MenuButton, type IconName, type MenuEntry } from '../ui';
import { formatNumber, useUiText } from '../ui/i18n';
import type { CategoryCounts } from './data';
import { DEFAULT_VIEW, sameView, type LibraryView } from './model';

interface DirectoryProps {
  view: LibraryView;
  onView(view: LibraryView): void;
  collections: readonly AssetCollection[];
  memberCounts: Readonly<Record<string, number>>;
  onNewCollection(): void;
}

/** Projects and collection contents are reached from the gallery's title, not a second rail. */
export function GalleryTitle({ view, onView, collections, projects, memberCounts, onNewCollection, title }: DirectoryProps & { projects: readonly AssetCollection[]; title: string }) {
  const { t, lang } = useUiText();
  const section = (type: 'collection' | 'project', items: readonly AssetCollection[]): MenuEntry[] => items.length ? [
    { kind: 'heading', id: type, label: t(type === 'project' ? 'side.projects' : 'side.collections') },
    ...items.map(({ id, name }) => ({ id, icon: type === 'project' ? 'group' as const : 'star' as const, checked: view.type === type && view.id === id,
      label: <span className="lib-dir-name"><span>{name}</span><small className="ui-num">{formatNumber(memberCounts[id], lang)}</small></span>, onSelect: () => onView({ type, id }) })),
  ] : [];
  const entries: MenuEntry[] = [
    { id: 'all', icon: 'library', checked: sameView(view, DEFAULT_VIEW), label: t('side.history'), onSelect: () => onView(DEFAULT_VIEW) },
    ...section('collection', collections), ...section('project', projects), { id: 'sep', kind: 'separator' },
    { id: 'new', icon: 'plus', label: t('side.newCollection'), onSelect: onNewCollection },
  ];
  return <MenuButton label={t('lib.directory')} entries={entries} minWidth={260}>{trigger =>
    <button type="button" {...trigger} className="lib-title" data-testid="gallery-title" title={title}><span>{title}</span><Icon name="down" size={18} /></button>}
  </MenuButton>;
}

/** Materials are indexed by use. The same folders as the gallery, here showing only their material members. */
export function Sidebar({ view, onView, counts, collections, memberCounts, onNewCollection }: DirectoryProps & { counts: CategoryCounts }) {
  const { t, lang } = useUiText();
  const row = (target: LibraryView, icon: IconName, label: string, count: number, key: string) => {
    const on = sameView(view, target);
    return <button key={key} type="button" className="lib-side-item" aria-current={on ? 'page' : undefined} onClick={() => onView(target)}>
      {on && <i className="ui-kado" />}<Icon name={icon} size={16} /><span>{label}</span><small className="ui-num">{formatNumber(count, lang)}</small>
    </button>;
  };
  return <nav className="lib-side" aria-label={t('side.label')}>
    {([['references', 'image'], ['presets', 'preset'], ['tags', 'tag'], ['combos', 'combo'], ['notes', 'note'], ['artists', 'palette']] as const).map(([category, icon]) =>
      row({ type: 'category', category }, icon, t(`side.${category}`), counts[category], category))}
    <h2>{t('side.collections')}<IconButton size="sm" icon="plus" label={t('side.newCollection')} onClick={onNewCollection} /></h2>
    {collections.map(({ id, name }) => row({ type: 'collection', id, materials: true }, 'collection', name, memberCounts[id], id))}
    {!collections.length && <p className="ui-faint">{t('side.noCollections')}</p>}
    <div className="lib-side-foot">{row({ type: 'trash' }, 'trash', t('side.trash'), counts.trash, 'trash')}</div>
  </nav>;
}
