import type { AssetCollection } from '../asset-library/types';
import { Icon, IconButton, MenuButton, type IconName, type MenuEntry } from '../ui';
import { formatNumber, useUiText } from '../ui/i18n';
import type { CategoryCounts } from './data';
import { openInLibrary } from './intent';
import { MiddleName } from './MiddleName';
import { DEFAULT_VIEW, sameView, type LibraryView } from './model';

interface DirectoryProps {
  view: LibraryView;
  onView(view: LibraryView): void;
  collections: readonly AssetCollection[];
  memberCounts: Readonly<Record<string, number>>;
  workCounts: Readonly<Record<string, number>>;
  onNewCollection(): void;
  collectionMenu(collection: AssetCollection): MenuEntry[];
  counts: CategoryCounts;
  gallery?: {
    projects: readonly AssetCollection[];
    projectMenu(project: AssetCollection): MenuEntry[];
    onNewProject(): void;
    inert: boolean;
  };
}

/** The gallery directory is optional. Materials keep their own categories and fold work-only folders. */
export function Sidebar({ view, onView, counts, collections, memberCounts, workCounts, onNewCollection, collectionMenu, gallery }: DirectoryProps) {
  const { t, lang } = useUiText();
  const row = (target: LibraryView, icon: IconName, label: string, count?: number, menu?: MenuEntry[], jump?: () => void) => {
    const on = !jump && sameView(view, target);
    const key = target.type === 'category' ? target.category : target.type === 'trash' ? 'trash' : target.id;
    const actions = t('side.actions', { name: label });
    return <div className="lib-side-row" key={key}>
      <button type="button" className="lib-side-item" aria-current={on ? 'page' : undefined} onClick={jump ?? (() => onView(target))}>
        {on && <i className="ui-kado" />}<Icon name={icon} size={16} /><MiddleName name={label} />
        {count !== undefined && <small className="ui-num">{jump ? t('side.works', { n: count }) : formatNumber(count, lang)}</small>}
      </button>
      {menu && <MenuButton label={actions} entries={menu} placement="bottom-start">{trigger =>
        <IconButton {...trigger} icon="more" label={actions} size="sm" />}
      </MenuButton>}
    </div>;
  };
  const here = (item: AssetCollection) => memberCounts[item.id] > 0 || (view.type === 'collection' && view.id === item.id);
  const local = collections.filter(here);
  const rest = collections.filter(item => !here(item));
  const elsewhere = gallery ? [] : rest.filter(item => workCounts[item.id] > 0);
  // Empty folders are manageable in either space, including the one just created.
  const folders = local.concat(rest.filter(item => gallery || workCounts[item.id] === 0));
  return <nav className="lib-side" aria-label={t(gallery ? 'lib.directory' : 'side.label')} inert={gallery?.inert}>
    {gallery ? row(DEFAULT_VIEW, 'library', t('side.history'))
      : ([['references', 'image'], ['presets', 'preset'], ['tags', 'tag'], ['combos', 'combo'], ['notes', 'note'], ['artists', 'palette']] as const).map(([category, icon]) =>
        row({ type: 'category', category }, icon, t(`side.${category}`), counts[category]))}
    <h2>{t('side.collections')}<IconButton size="sm" icon="plus" label={t('side.newCollection')} onClick={onNewCollection} /></h2>
    {folders.map(item => row({ type: 'collection', id: item.id, materials: !gallery }, 'collection', item.name, memberCounts[item.id], collectionMenu(item)))}
    {!collections.length && <p className="ui-faint">{t('side.noCollections')}</p>}
    {elsewhere.length > 0 && <details className="lib-side-other">
      <summary>{t('side.galleryFolders')} · {formatNumber(elsewhere.length, lang)}</summary>
      {elsewhere.map(item => {
        const target = { type: 'collection', id: item.id } as const;
        return row(target, 'library', item.name, workCounts[item.id], undefined, () => openInLibrary({ view: target }));
      })}
    </details>}
    {gallery && <>
      <h2>{t('side.projects')}<IconButton size="sm" icon="plus" label={t('side.newProject')} onClick={gallery.onNewProject} /></h2>
      {gallery.projects.map(item => row({ type: 'project', id: item.id }, 'group', item.name, memberCounts[item.id], gallery.projectMenu(item)))}
    </>}
    <div className="lib-side-foot">{row({ type: 'trash' }, 'trash', t('side.trash'), counts.trash || undefined)}</div>
  </nav>;
}
