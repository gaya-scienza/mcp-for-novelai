import { create } from 'zustand';
import type { AssetItem } from '../asset-library/types';
import { navigate } from '../shell/route';
import { CATEGORY_KINDS, DEFAULT_VIEW, LIBRARY_CATEGORIES, type ArchivedFilter, type LibraryView } from './model';

interface Target { view?: LibraryView; open?: Pick<AssetItem, 'kind' | 'id'>; query?: string; archived?: ArchivedFilter }
interface LibraryIntent extends Target { view: LibraryView; materials: boolean }
export const useLibraryIntent = create<{ intent: LibraryIntent | null }>(() => ({ intent: null }));

/** A jump belongs to one space. Plain tab changes never reset either space's filters, reader or scroll. */
export function openInLibrary(target: Target) {
  const kind = target.open?.kind;
  const view: LibraryView = target.view ?? (kind ? { type: 'category', category: LIBRARY_CATEGORIES.find(key => CATEGORY_KINDS[key].includes(kind))! } : DEFAULT_VIEW);
  const materials = view.type === 'trash' || (view.type === 'category' && view.category !== 'history') || (view.type === 'collection' && !!view.materials);
  useLibraryIntent.setState({ intent: { ...target, view, materials } });
  navigate(materials ? 'materials' : 'library');
}

/** Identity, not item id: repeated jumps work and an older effect cannot consume a newer request. */
export function consumeLibraryIntent(intent: LibraryIntent, materials: boolean) {
  if (intent.materials !== materials || intent !== useLibraryIntent.getState().intent) return false;
  useLibraryIntent.setState({ intent: null });
  return true;
}
